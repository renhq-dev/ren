import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";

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

describe("LocalSpeechWorkerRuntime", () => {
  it("chdirs into non-ASCII modelsDir and passes pure ASCII relative model paths", async () => {
    const parentCwdBefore = process.cwd();
    const root = makeRootWithKoreanSegment();
    const modelsDir = path.join(root, "한글사용자", ".ren-daemon", "models", "local-speech");
    populateDummyModel(modelsDir, "parakeet-tdt-0.6b-v2-int8");

    const observedChdirs: string[] = [];
    const capturedRecognizerConfigs: unknown[] = [];

    // Use a lightweight virtual cwd tracker so the Vitest process cwd never drifts,
    // while verifying the runtime creates missing files relative to the chdir target.
    let virtualCwd = parentCwdBefore;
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
      } as unknown as SherpaOnnxNodeModule["OfflineRecognizer"],
    };

    const events: LocalSpeechWorkerToParentMessage[] = [];
    const runtime = new LocalSpeechWorkerRuntime({
      logger: pino({ level: "silent" }),
      sendToParent: (msg) => events.push(msg),
      loadNative: () => fakeNative,
      fileExists: (filePath) => {
        const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(virtualCwd, filePath);
        return resolved.startsWith(modelsDir) && existsSync(resolved);
      },
      chdir: (dir) => {
        observedChdirs.push(dir);
        virtualCwd = dir;
      },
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
});
