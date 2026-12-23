import { beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";

import type { RenSpeechConfig } from "../bootstrap.js";
import type { LocalSpeechModelId } from "./providers/local/models.js";
import type { InitializedLocalSpeech } from "./providers/local/runtime.js";
import type { SpeechToTextProvider } from "./speech-provider.js";
import { createSpeechService, LocalSpeechModelInUseError } from "./speech-runtime.js";

const {
  ensureSherpaOnnxModelMock,
  initializeLocalSpeechServicesMock,
  isSherpaOnnxModelInstalledMock,
} = vi.hoisted(() => ({
  isSherpaOnnxModelInstalledMock: vi.fn(async (_modelsDir: string, _modelId: string) => false),
  ensureSherpaOnnxModelMock: vi.fn(
    async (_options: { modelId: string; signal?: AbortSignal }) => "",
  ),
  initializeLocalSpeechServicesMock: vi.fn<(args: unknown) => InitializedLocalSpeech>(),
}));

vi.mock("./providers/local/runtime.js", () => ({
  initializeLocalSpeechServices: initializeLocalSpeechServicesMock,
}));

vi.mock("./providers/local/sherpa/model-downloader.js", () => ({
  ensureSherpaOnnxModel: ensureSherpaOnnxModelMock,
  isSherpaOnnxModelInstalled: isSherpaOnnxModelInstalledMock,
  deleteSherpaOnnxModel: vi.fn(async () => {}),
}));

function createStubStt(): SpeechToTextProvider {
  return {
    createSession: vi.fn(() => {
      throw new Error("not used in this test");
    }),
  };
}

function rejectWhenAborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function createSpeechConfig(dictationEnabled: boolean): RenSpeechConfig {
  return {
    dictationEnabled,
    local: {
      modelsDir: "/tmp/missing-local-speech-models",
      dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
    },
  };
}

describe("createSpeechService readiness", () => {
  beforeEach(() => {
    ensureSherpaOnnxModelMock.mockReset();
    ensureSherpaOnnxModelMock.mockResolvedValue("");
    initializeLocalSpeechServicesMock.mockReset();
    isSherpaOnnxModelInstalledMock.mockReset();
    isSherpaOnnxModelInstalledMock.mockResolvedValue(false);
  });

  it("is ready when dictation is enabled and needs no missing model", async () => {
    const dictationStt = createStubStt();

    initializeLocalSpeechServicesMock.mockReturnValue({
      dictationSttService: dictationStt,
      requiredModelIds: [],
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig(true),
    });
    runtime.start();
    await runtime.ready;

    const readiness = runtime.getReadiness();
    expect(readiness.available).toBe(true);
    expect(readiness.reasonCode).toBe("ready");

    await runtime.stop();
  });

  it("aborts and joins an in-flight model download when stopped", async () => {
    let downloadSignal: AbortSignal | undefined;
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
      downloadSignal = signal;
      return rejectWhenAborted(signal);
    });
    initializeLocalSpeechServicesMock.mockReturnValue({
      dictationSttService: null,
      requiredModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig(true),
    });
    runtime.start();
    await runtime.ready;
    runtime.downloadMissingLocalModels();
    expect(ensureSherpaOnnxModelMock).toHaveBeenCalledOnce();

    await runtime.stop();

    expect(downloadSignal?.aborted).toBe(true);
  });
});

describe("createSpeechService settings changes", () => {
  const dictationOnly = createSpeechConfig(true);
  const nothingEnabled = createSpeechConfig(false);

  function localSpeech(input: {
    dictationStt: SpeechToTextProvider | null;
    dictationModelIds: LocalSpeechModelId[];
  }): InitializedLocalSpeech {
    return {
      dictationSttService: input.dictationStt,
      requiredModelIds: input.dictationModelIds,
      cleanup: () => {},
    };
  }

  beforeEach(() => {
    ensureSherpaOnnxModelMock.mockReset();
    ensureSherpaOnnxModelMock.mockResolvedValue("");
    initializeLocalSpeechServicesMock.mockReset();
    isSherpaOnnxModelInstalledMock.mockReset();
    isSherpaOnnxModelInstalledMock.mockResolvedValue(false);
  });

  it("downloads a missing model only when asked, not on start or reconfigure", async () => {
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }) => rejectWhenAborted(signal));
    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({
        dictationStt: createStubStt(),
        dictationModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      }),
    );
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;
    await runtime.reconfigure({ speechConfig: dictationOnly });
    expect(ensureSherpaOnnxModelMock).not.toHaveBeenCalled();
    expect(runtime.getReadiness().reasonCode).toBe("models_missing");

    runtime.downloadMissingLocalModels();
    runtime.downloadMissingLocalModels();
    expect(ensureSherpaOnnxModelMock).toHaveBeenCalledOnce();
    expect(runtime.getReadiness().reasonCode).toBe("model_download_in_progress");
    await runtime.stop();
  });

  it("makes dictation ready once a model requested from Settings is installed", async () => {
    ensureSherpaOnnxModelMock.mockImplementation(async () => {
      isSherpaOnnxModelInstalledMock.mockResolvedValue(true);
      return "";
    });
    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({
        dictationStt: createStubStt(),
        dictationModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      }),
    );
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;
    expect(runtime.getReadiness().available).toBe(false);

    runtime.downloadLocalModel("parakeet-tdt-0.6b-v2-int8");
    await vi.waitFor(() => expect(runtime.getReadiness().reasonCode).toBe("ready"));
    expect(runtime.getReadiness().available).toBe(true);
    await runtime.stop();
  });

  const V2 = "parakeet-tdt-0.6b-v2-int8";
  const V3 = "parakeet-tdt-0.6b-v3-int8";
  const requested = () => ensureSherpaOnnxModelMock.mock.calls.map(([options]) => options.modelId);

  async function startRuntime(speech: Parameters<typeof localSpeech>[0]) {
    initializeLocalSpeechServicesMock.mockReturnValue(localSpeech(speech));
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;
    return runtime;
  }

  it("requests a newly selected model while the previous one is still downloading", async () => {
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }) => rejectWhenAborted(signal));
    const dictationStt = createStubStt();
    const runtime = await startRuntime({ dictationStt, dictationModelIds: [V2] });
    runtime.downloadMissingLocalModels();

    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({ dictationStt, dictationModelIds: [V3] }),
    );
    await runtime.reconfigure({ speechConfig: dictationOnly });
    expect(runtime.getReadiness().reasonCode).toBe("models_missing");

    runtime.downloadMissingLocalModels();
    expect(requested()).toEqual([V2, V3]);
    expect(runtime.getReadiness().reasonCode).toBe("model_download_in_progress");
    await runtime.stop();
  });

  it.each(["before", "after"])(
    "reports a newly selected model missing when the old model's check ends %s its own",
    async (order) => {
      const dictationStt = createStubStt();
      const runtime = await startRuntime({ dictationStt, dictationModelIds: [V2] });
      const pending: Array<{ modelId: string; finish: () => void }> = [];
      isSherpaOnnxModelInstalledMock.mockImplementation(
        (_dir, modelId) =>
          new Promise<boolean>((resolve) => {
            pending.push({ modelId, finish: () => resolve(modelId === V2) });
          }),
      );
      runtime.downloadLocalModel(V2);
      await vi.waitFor(() => expect(pending).toHaveLength(1));
      initializeLocalSpeechServicesMock.mockReturnValue(
        localSpeech({ dictationStt, dictationModelIds: [V3] }),
      );
      const reconfigured = runtime.reconfigure({ speechConfig: dictationOnly });
      await vi.waitFor(() => expect(pending).toHaveLength(2));
      runtime.downloadLocalModel(V2);
      await vi.waitFor(() => expect(pending).toHaveLength(3));
      expect(pending.map((check) => check.modelId)).toEqual([V2, V3, V3]);

      const [oldCheck, newCheck, repeatedCheck] = pending;
      for (const check of order === "before" ? [oldCheck, newCheck] : [newCheck, oldCheck]) {
        check!.finish();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      await reconfigured;
      ensureSherpaOnnxModelMock.mockClear();
      expect(runtime.getReadiness()).toMatchObject({
        reasonCode: "models_missing",
        missingModelIds: [V3],
      });
      runtime.downloadMissingLocalModels();
      expect(requested()).toEqual([V3]);

      repeatedCheck!.finish();
      isSherpaOnnxModelInstalledMock.mockResolvedValue(false);
      await runtime.stop();
    },
  );

  it("reports a failed download until Settings retries it, and only for its own model", async () => {
    ensureSherpaOnnxModelMock.mockRejectedValueOnce(new Error("offline"));
    const dictationStt = createStubStt();
    const runtime = await startRuntime({ dictationStt, dictationModelIds: [V2] });
    runtime.downloadMissingLocalModels();
    await vi.waitFor(() =>
      expect(runtime.getReadiness().reasonCode).toBe("model_download_failed"),
    );
    expect(runtime.getReadiness().message).toContain("offline");

    let finish!: () => void;
    ensureSherpaOnnxModelMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve("");
        }),
    );
    runtime.downloadLocalModel(V2);
    expect(runtime.getReadiness().reasonCode).toBe("model_download_in_progress");
    isSherpaOnnxModelInstalledMock.mockResolvedValue(true);
    finish();
    await vi.waitFor(() => expect(runtime.getReadiness().reasonCode).toBe("ready"));
    await runtime.stop();
  });

  it("applies new settings without a restart", async () => {
    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({ dictationStt: createStubStt(), dictationModelIds: [] }),
    );
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;
    expect(runtime.getReadiness().available).toBe(true);

    const disabled = new Promise<void>((resolve) => {
      runtime.onReadinessChange((readiness) => {
        if (readiness.reasonCode === "disabled") resolve();
      });
    });
    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({ dictationStt: null, dictationModelIds: [] }),
    );
    await runtime.reconfigure({ speechConfig: nothingEnabled });
    await disabled;

    expect(runtime.resolveDictationStt()).toBeNull();
    await runtime.stop();
  });

  it("has released a dropped model once reconfigure resolves", async () => {
    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({
        dictationStt: createStubStt(),
        dictationModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      }),
    );
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;
    await expect(runtime.deleteLocalModel("parakeet-tdt-0.6b-v2-int8")).rejects.toBeInstanceOf(
      LocalSpeechModelInUseError,
    );

    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({ dictationStt: null, dictationModelIds: [] }),
    );
    await runtime.reconfigure({ speechConfig: nothingEnabled });

    await expect(runtime.deleteLocalModel("parakeet-tdt-0.6b-v2-int8")).resolves.toBeUndefined();
    await runtime.stop();
  });

  it("refuses to delete the model dictation uses", async () => {
    initializeLocalSpeechServicesMock.mockReturnValue(
      localSpeech({
        dictationStt: createStubStt(),
        dictationModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      }),
    );
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }) => rejectWhenAborted(signal));
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;

    const models = await runtime.listLocalModels();
    expect(models.filter((model) => model.inUse).map((model) => model.spec.id)).toEqual([
      "parakeet-tdt-0.6b-v2-int8",
    ]);
    await expect(runtime.deleteLocalModel("parakeet-tdt-0.6b-v2-int8")).rejects.toBeInstanceOf(
      LocalSpeechModelInUseError,
    );
    await expect(runtime.deleteLocalModel("dolphin-base-int8")).resolves.toBeUndefined();

    await runtime.stop();
  });
});
