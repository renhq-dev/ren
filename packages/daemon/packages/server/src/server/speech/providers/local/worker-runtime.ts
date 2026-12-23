import type pino from "pino";

import type { StreamingTranscriptionSession } from "../../speech-provider.js";
import { getLocalSpeechModelDir, type LocalSpeechModelId } from "./models.js";
import { getLocalSttEngine } from "./sherpa/model-catalog.js";
import { SherpaOfflineRecognizerEngine } from "./sherpa/sherpa-offline-recognizer.js";
import type { SherpaOnnxNodeModule } from "./sherpa/sherpa-onnx-node-loader.js";
import { SherpaParakeetRealtimeTranscriptionSession } from "./sherpa/sherpa-parakeet-realtime-session.js";
import { workerBytesToBuffer } from "./worker-bytes.js";
import { WorkerModelsDirScope } from "./worker-paths.js";
import type {
  LocalSpeechWorkerConfig,
  LocalSpeechWorkerRequest,
  LocalSpeechWorkerToParentMessage,
} from "./worker-protocol.js";

type LocalSpeechWorkerSessionRequest = Extract<
  LocalSpeechWorkerRequest,
  {
    type: "session.append" | "session.commit" | "session.clear" | "session.close";
  }
>;

export interface LocalSpeechWorkerRuntimeOptions {
  logger: pino.Logger;
  sendToParent: (message: LocalSpeechWorkerToParentMessage) => void;
  loadNative?: () => SherpaOnnxNodeModule;
  fileExists?: (filePath: string) => boolean;
  mkdirSync?: (target: string, options: { recursive: boolean }) => void;
  chdir?: (target: string) => void;
}

export class LocalSpeechWorkerRuntime {
  private readonly logger: pino.Logger;
  private readonly sendToParent: (message: LocalSpeechWorkerToParentMessage) => void;
  private readonly loadNative?: () => SherpaOnnxNodeModule;
  private readonly fileExists?: (filePath: string) => boolean;
  private readonly workerPaths: WorkerModelsDirScope;

  private readonly sttEngines = new Map<string, SherpaOfflineRecognizerEngine>();
  private readonly sessions = new Map<string, StreamingTranscriptionSession>();

  constructor(options: LocalSpeechWorkerRuntimeOptions) {
    this.logger = options.logger;
    this.sendToParent = options.sendToParent;
    this.loadNative = options.loadNative;
    this.fileExists = options.fileExists;
    this.workerPaths = new WorkerModelsDirScope({
      mkdirSync: options.mkdirSync,
      chdir: options.chdir,
    });
  }

  async handleMessage(message: LocalSpeechWorkerRequest): Promise<void> {
    try {
      await this.handleRequest(message);
    } catch (error: unknown) {
      this.sendToParent({
        type: "response",
        requestId: message.requestId,
        ok: false,
        error: error instanceof Error ? error.message : "Local speech worker request failed",
      });
    }
  }

  async handleRequest(message: LocalSpeechWorkerRequest): Promise<void> {
    if (message.type === "session.create") {
      const result = await this.createSession(message);
      this.sendOk(message.requestId, result);
      return;
    }

    this.handleSessionRequest(message);
  }

  dispose(): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.cleanupSession(sessionId);
    }
    for (const engine of this.sttEngines.values()) {
      engine.free();
    }
  }

  private getSttEngine(
    modelsDir: string,
    config: LocalSpeechWorkerConfig,
  ): SherpaOfflineRecognizerEngine {
    const modelId = config.dictationSttModel as LocalSpeechModelId;
    const key = `${modelsDir}:${modelId}`;
    const existing = this.sttEngines.get(key);
    if (existing) {
      return existing;
    }
    const modelDir = this.workerPaths.resolveRelative(
      modelsDir,
      getLocalSpeechModelDir(modelsDir, modelId),
    );
    const created = new SherpaOfflineRecognizerEngine(
      {
        modelDir,
        engine: getLocalSttEngine(modelId),
        numThreads: 2,
        debug: 0,
        loadNative: this.loadNative,
        fileExists: this.fileExists,
      },
      this.logger,
    );
    this.sttEngines.set(key, created);
    return created;
  }

  private cleanupSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    try {
      session?.close();
    } catch {
      // ignore
    }
  }

  private trackTranscriptionSession(
    sessionId: string,
    session: StreamingTranscriptionSession,
  ): void {
    session.on("committed", (payload) => {
      this.sendToParent({ type: "session.committed", sessionId, payload });
    });
    session.on("transcript", (payload) => {
      this.sendToParent({ type: "session.transcript", sessionId, payload });
    });
    session.on("error", (err) => {
      this.sendToParent({
        type: "session.error",
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  private async createSession(
    message: Extract<LocalSpeechWorkerRequest, { type: "session.create" }>,
  ): Promise<{ requiredSampleRate: number }> {
    this.cleanupSession(message.sessionId);

    const modelsDir = this.workerPaths.enterModelsDir(message.config.modelsDir);
    const engine = this.getSttEngine(modelsDir, message.config);
    const session = new SherpaParakeetRealtimeTranscriptionSession({ engine });
    this.trackTranscriptionSession(message.sessionId, session);
    await session.connect();
    this.sessions.set(message.sessionId, session);
    return { requiredSampleRate: session.requiredSampleRate };
  }

  private sendOk(requestId: string, result?: unknown): void {
    this.sendToParent({ type: "response", requestId, ok: true, result });
  }

  private handleSessionRequest(message: LocalSpeechWorkerSessionRequest): void {
    if (message.type === "session.close") {
      this.cleanupSession(message.sessionId);
      this.sendOk(message.requestId);
      return;
    }

    const session = this.sessions.get(message.sessionId);
    switch (message.type) {
      case "session.append":
        session?.appendPcm16(workerBytesToBuffer(message.audio));
        break;
      case "session.commit":
        session?.commit();
        break;
      case "session.clear":
        session?.clear();
        break;
    }
    this.sendOk(message.requestId);
  }
}
