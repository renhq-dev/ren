import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bufferToWorkerBytes } from "./worker-bytes.js";

import { getLocalSpeechModelDir, type LocalSpeechModelId } from "./models.js";
import { engineFiles, getSherpaOnnxModelSpec } from "./sherpa/model-catalog.js";
import type { SherpaOnnxNodeModule } from "./sherpa/sherpa-onnx-node-loader.js";
import { LocalSpeechWorkerRuntime } from "./worker-runtime.js";
import type {
  LocalSpeechWorkerConfig,
  LocalSpeechWorkerToParentMessage,
} from "./worker-protocol.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRootWithKoreanSegment(): string {
  const root = mkdtempSync(path.join(tmpdir(), "ren-worker-runtime-"));
  tempDirs.push(root);
  return root;
}

function populateDummyModel(modelsDir: string, modelId: LocalSpeechModelId): void {
  const spec = getSherpaOnnxModelSpec(modelId);
  const modelDir = getLocalSpeechModelDir(modelsDir, modelId);
  mkdirSync(modelDir, { recursive: true });
  for (const rel of engineFiles(spec.engine)) {
    const target = path.join(modelDir, rel);
    if (rel.includes(".")) {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "dummy");
    } else {
      mkdirSync(target, { recursive: true });
    }
  }
}

function collectStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(collectStrings);
  }
  return [];
}

function createVirtualRuntimeFixture(params: {
  native: SherpaOnnxNodeModule;
  restrictToRoot?: string;
  mkdirSync?: (target: string, options: { recursive: boolean }) => void;
}) {
  let virtualCwd = process.cwd();
  const observedChdirs: string[] = [];
  const events: LocalSpeechWorkerToParentMessage[] = [];
  const runtime = new LocalSpeechWorkerRuntime({
    logger: pino({ level: "silent" }),
    sendToParent: (msg) => events.push(msg),
    loadNative: () => params.native,
    fileExists: (filePath) => {
      const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(virtualCwd, filePath);
      if (params.restrictToRoot && !resolved.startsWith(params.restrictToRoot)) {
        return false;
      }
      return existsSync(resolved);
    },
    chdir: (dir) => {
      observedChdirs.push(dir);
      virtualCwd = dir;
    },
    ...(params.mkdirSync ? { mkdirSync: params.mkdirSync } : {}),
  });
  return { runtime, events, observedChdirs };
}

describe("LocalSpeechWorkerRuntime", () => {
  it("chdirs into non-ASCII modelsDir and passes pure ASCII relative model paths", async () => {
    const parentCwdBefore = process.cwd();
    const root = makeRootWithKoreanSegment();
    const modelsDir = path.join(root, "한글사용자", ".ren-daemon", "models", "local-speech");
    populateDummyModel(modelsDir, "parakeet-tdt-0.6b-v2-int8");

    const capturedRecognizerConfigs: unknown[] = [];

    const fakeNative: SherpaOnnxNodeModule = {
      OfflineRecognizer: class {
        config = { featConfig: { sampleRate: 16000 } };
        constructor(config: unknown) {
          capturedRecognizerConfigs.push(config);
        }
        createStream() {
          return { acceptWaveform() {}, free() {} };
        }
        decode() {}
        getResult() {
          return { text: "" };
        }
        free() {}
      },
    };

    const { runtime, observedChdirs } = createVirtualRuntimeFixture({
      native: fakeNative,
      restrictToRoot: modelsDir,
    });

    const config: LocalSpeechWorkerConfig = {
      modelsDir,
      dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
    };

    await runtime.handleRequest({
      type: "session.create",
      requestId: "req-stt",
      config,
      sessionId: "s-stt",
    });

    expect(observedChdirs).toEqual([modelsDir]);

    expect(capturedRecognizerConfigs[0]).toMatchObject({
      modelConfig: {
        transducer: {
          encoder: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/encoder.int8.onnx",
          decoder: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/decoder.int8.onnx",
          joiner: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/joiner.int8.onnx",
        },
        tokens: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/tokens.txt",
      },
    });

    for (const cfg of capturedRecognizerConfigs) {
      for (const str of collectStrings(cfg)) {
        expect(str).not.toContain("한글사용자");
      }
    }

    expect(process.cwd()).toBe(parentCwdBefore);
    runtime.dispose();
  });

  it("does not run mid-segment partial decodes on dictationStt appendPcm16 and decodes once per commit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const root = makeRootWithKoreanSegment();
    const modelsDir = path.join(root, "models");
    populateDummyModel(modelsDir, "parakeet-tdt-0.6b-v2-int8");

    let decodeCalls = 0;
    let lastSampleCount = 0;

    class FakeOfflineRecognizer {
      config = { featConfig: { sampleRate: 16000 } };
      createStream() {
        return {
          sampleCount: 0,
          acceptWaveform({ samples }: { samples: Float32Array }) {
            this.sampleCount = samples.length;
          },
          free() {},
        };
      }
      decode(stream: { sampleCount: number }) {
        decodeCalls += 1;
        lastSampleCount = stream.sampleCount;
      }
      getResult() {
        return { text: `decoded-${decodeCalls}` };
      }
      free() {}
    }

    const { runtime, events } = createVirtualRuntimeFixture({
      native: { OfflineRecognizer: FakeOfflineRecognizer },
    });
    const transcriptEvents = () => events.filter((e) => e.type === "session.transcript");

    try {
      const config: LocalSpeechWorkerConfig = {
        modelsDir,
        voiceSttModel: "parakeet-tdt-0.6b-v2-int8",
        dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
        voiceTtsModel: "kokoro-en-v0_19",
      };

      await runtime.handleRequest({
        type: "session.create",
        requestId: "req-create",
        config,
        sessionId: "s-dictation",
        kind: "dictationStt",
      });

      const speechChunk = Buffer.from(new Int16Array([4000, -4000, 4000, -4000]).buffer);
      for (let i = 0; i < 5; i += 1) {
        vi.setSystemTime(Date.now() + 500);
        await runtime.handleRequest({
          type: "session.append",
          requestId: `req-append-${i}`,
          sessionId: "s-dictation",
          audio: bufferToWorkerBytes(speechChunk),
        });
      }

      // Zero mid-segment decodes or partial transcripts on appendPcm16
      expect(decodeCalls).toBe(0);
      expect(transcriptEvents()).toEqual([]);

      await runtime.handleRequest({
        type: "session.commit",
        requestId: "req-commit-1",
        sessionId: "s-dictation",
      });
      await vi.waitFor(() => {
        expect(transcriptEvents()).toHaveLength(1);
      });

      expect(decodeCalls).toBe(1);
      expect(lastSampleCount).toBe(20);
      expect(events.filter((e) => e.type === "session.committed")).toHaveLength(1);
      expect(transcriptEvents()).toEqual([
        expect.objectContaining({
          type: "session.transcript",
          sessionId: "s-dictation",
          payload: expect.objectContaining({
            transcript: "decoded-1",
            isFinal: true,
          }),
        }),
      ]);

      // Quiet non-empty segment still decodes (silence gating belongs to DictationStreamManager)
      const quietChunk = Buffer.from(new Int16Array([100, -100]).buffer);
      await runtime.handleRequest({
        type: "session.append",
        requestId: "req-append-quiet",
        sessionId: "s-dictation",
        audio: bufferToWorkerBytes(quietChunk),
      });
      await runtime.handleRequest({
        type: "session.commit",
        requestId: "req-commit-2",
        sessionId: "s-dictation",
      });
      await vi.waitFor(() => {
        expect(transcriptEvents()).toHaveLength(2);
      });

      expect(decodeCalls).toBe(2);

      // Empty commit does not invoke native decode and still emits empty final transcript
      await runtime.handleRequest({
        type: "session.commit",
        requestId: "req-commit-empty",
        sessionId: "s-dictation",
      });
      await vi.waitFor(() => {
        expect(transcriptEvents()).toHaveLength(3);
      });

      expect(decodeCalls).toBe(2);
      expect(transcriptEvents().at(-1)).toEqual(
        expect.objectContaining({
          type: "session.transcript",
          sessionId: "s-dictation",
          payload: expect.objectContaining({
            transcript: "",
            isFinal: true,
          }),
        }),
      );
    } finally {
      runtime.dispose();
      vi.useRealTimers();
    }
  });
});
