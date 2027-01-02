import { createRenderEffect, createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../daemon/daemon";
import { getHostConfigStore, setPrimaryHostConfigStore } from "../daemon/hostConfigStore";
import { arePromptPredictionsEnabled } from "./promptPredictionsStore";
import { NO_TITLES_EDIT, type ModelPick, type SpeechModel } from "./systemAdmin";
import { createSystemStore } from "./systemStore";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  setPrimaryHostConfigStore(null);
  flush();
  vi.useRealTimers();
});

const settle = async () => {
  await vi.advanceTimersByTimeAsync(0);
  flush();
};
const SAVED = NO_TITLES_EDIT;
const models = (primary: ModelPick | null) => ({ primary, fallback: null, rest: [] });
const model = (id: string, status: string, patch: Partial<SpeechModel> = {}): SpeechModel => ({
  id,
  label: id,
  description: "",
  languages: [],
  downloadSizeBytes: 1,
  isDefault: false,
  inUse: false,
  status,
  ...patch,
});
const heldBy = (id: string) =>
  new Error(`${id} is selected for dictation. Choose another model first.`);

function setup() {
  const state = {
    enabled: true,
    models: [model("a", "installed"), model("b", "not_installed")],
    ren: {
      threadTitles: { enabled: true, instructions: "Prefer Linear keys." },
      visuals: { enabled: true },
      mainCheckoutAutoUpdate: { enabled: true },
      promptPredictions: { enabled: false },
    } as {
      threadTitles: { enabled: boolean; instructions?: string };
      visuals: { enabled: boolean };
      mainCheckoutAutoUpdate: { enabled: boolean };
      promptPredictions: { enabled: boolean; model?: string | null };
    },
    metadataGeneration: {
      providers: [
        { provider: "antigravity", model: "gemini-4-hydrogen", thinkingOptionId: "low" },
        { provider: "codex", model: "gpt-6-luna", thinkingOptionId: "low" },
      ],
    } as { providers: Array<Record<string, string>> },
  };
  const readConfig = () => ({
    config: {
      features: { dictation: { enabled: state.enabled, stt: { provider: "local", model: "a" } } },
      ren: state.ren,
      metadataGeneration: state.metadataGeneration,
    },
  });
  const config = {
    get: vi.fn(async () => readConfig()),
    patch: vi.fn(
      async (patch: {
        features?: { dictation: { enabled: boolean } };
        metadataGeneration?: { providers: Array<Record<string, string>> };
        ren?: {
          threadTitles?: Partial<typeof state.ren.threadTitles>;
          visuals?: Partial<typeof state.ren.visuals>;
          mainCheckoutAutoUpdate?: Partial<typeof state.ren.mainCheckoutAutoUpdate>;
          promptPredictions?: Partial<typeof state.ren.promptPredictions>;
        };
      }) => {
        if (patch.ren) {
          state.ren = {
            threadTitles: { ...state.ren.threadTitles, ...patch.ren.threadTitles },
            visuals: { ...state.ren.visuals, ...patch.ren.visuals },
            mainCheckoutAutoUpdate: {
              ...state.ren.mainCheckoutAutoUpdate,
              ...patch.ren.mainCheckoutAutoUpdate,
            },
            promptPredictions: { ...state.ren.promptPredictions, ...patch.ren.promptPredictions },
          };
        }
        if (patch.features) state.enabled = patch.features.dictation.enabled;
        if (patch.metadataGeneration) state.metadataGeneration = patch.metadataGeneration;
        return readConfig();
      },
    ),
  };
  const setStatus = (id: string, status: string) => {
    state.models = state.models.map((m) => (m.id === id ? { ...m, status } : m));
  };
  const admin = {
    getLastServerInfoMessage: vi.fn((): Record<string, unknown> => ({ version: "0.21.1" })),
    listLocalSpeechModels: vi.fn(async () => state.models),
    downloadLocalSpeechModel: vi.fn(async (id: string) => setStatus(id, "downloading")),
    deleteLocalSpeechModel: vi.fn(async (id: string) => setStatus(id, "not_installed")),
    getDaemonStatus: vi.fn(async () => ({ version: "0.21.1", listen: "127.0.0.1:6767" })),
    listConnectedClients: vi.fn(async () => ({ sessions: [{ socketCount: 1 }] })),
    restartServer: vi.fn(async () => {}),
    collectDiagnostics: vi.fn(async () => ({ requestId: "r", diagnostic: "daemon 0.21.1" })),
  };
  const client = { admin, config } as unknown as RenDaemonClient;
  const store = createSystemStore(client);
  return { store, client, admin, config, state, setStatus };
}

const statusOf = (store: ReturnType<typeof setup>["store"], id: string) =>
  store.models()?.find((m) => m.id === id)?.status;

describe("createSystemStore", () => {
  it("commits speech models atomically with config, tolerates partial failures, and clears visit errors on reopen", async () => {
    const { store, admin, config } = setup();
    let answerConfig!: () => void;
    const reply = config.get.getMockImplementation()!;
    config.get.mockImplementationOnce(
      () => new Promise((resolve) => (answerConfig = () => resolve(reply()))),
    );
    const seen: string[] = [];
    const dispose = createRoot((d) => {
      createRenderEffect(
        () => `${store.loaded()}:${store.models()?.length ?? 0}:${store.dictation() ? 1 : 0}`,
        (snapshot) => {
          seen.push(snapshot);
        },
      );
      return d;
    });
    flush();
    const close = store.open();
    await settle();
    expect(store.models()).toBeNull();
    answerConfig();
    await settle();
    expect(seen).toEqual(["false:0:0", "true:2:1"]);

    admin.restartServer.mockRejectedValueOnce(new Error("Not allowed"));
    expect(await store.restart()).toBe(false);
    flush();
    expect(store.actionError()).toContain("Not allowed");
    close();
    store.open();
    flush();
    expect(store.actionError()).toBeNull();
    dispose();

    const partial = setup();
    partial.config.get.mockRejectedValueOnce(new Error("locked"));
    partial.admin.getDaemonStatus.mockRejectedValueOnce(new Error("locked"));
    partial.store.open();
    await settle();
    expect([
      partial.store.models()?.length,
      partial.store.loaded(),
      partial.store.loadError(),
    ]).toEqual([2, true, "locked"]);
  });

  it("shows the handshake's host, build, and version when the status call fails, and drops a previous daemon's facts", async () => {
    const { store, admin } = setup();
    admin.getLastServerInfoMessage.mockReturnValue({
      version: "0.22.1",
      renBuild: "edc3c2275470",
      hostname: "Studio",
    });
    admin.getDaemonStatus.mockRejectedValueOnce(new Error("slow"));
    store.open();
    await settle();
    expect(store.summary()).toMatchObject({
      hostname: "Studio",
      version: "0.22.1",
      build: "edc3c2275470",
      clients: 1,
    });

    admin.getLastServerInfoMessage.mockReturnValue({ version: "0.22.2", hostname: "Peer" });
    admin.getDaemonStatus.mockRejectedValueOnce(new Error("slow"));
    admin.listConnectedClients.mockRejectedValueOnce(new Error("slow"));
    await store.load();
    flush();
    expect(store.summary()).toMatchObject({
      hostname: "Peer",
      version: "0.22.2",
      build: null,
      clients: null,
    });
  });

  it("refreshes only the summary, and never lets a stale load replace it", async () => {
    const { store, admin, config } = setup();
    let answerStatus!: () => void;
    admin.getDaemonStatus.mockImplementationOnce(
      () =>
        new Promise(
          (resolve) =>
            (answerStatus = () => resolve({ version: "0.21.1", listen: "127.0.0.1:6767" })),
        ),
    );
    const loading = store.load();
    config.get.mockClear();
    admin.getDaemonStatus.mockResolvedValueOnce({ version: "0.22.3", listen: "127.0.0.1:6767" });
    await store.refreshSummary();
    expect(config.get).not.toHaveBeenCalled();
    answerStatus();
    await loading;
    flush();
    expect(store.summary()?.version).toBe("0.22.3");
  });

  it("protects a dictation patch from stale load resolution or failure, and rejects host refusals cleanly", async () => {
    const { store, admin, config } = setup();
    store.open();
    await settle();
    const stale = await config.get();
    let answer!: (value: typeof stale) => void;
    config.get.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    admin.getDaemonStatus.mockResolvedValueOnce({ version: "0.22.0", listen: "127.0.0.1:6767" });
    const loading = store.load();
    await store.setDictationEnabled(false);
    answer(stale);
    await loading;
    flush();
    expect([store.dictation()?.enabled, store.loadError()]).toEqual([false, null]);

    let fail!: (err: Error) => void;
    let resolveStatus!: () => void;
    config.get.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    admin.getDaemonStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = () => resolve({ version: "0.22.0", listen: "127.0.0.1:6767" });
        }),
    );
    const failing = store.load();
    fail(new Error("timed out"));
    await settle();
    await store.setDictationEnabled(true);
    resolveStatus();
    await failing;
    flush();
    expect([store.dictation()?.enabled, store.loadError()]).toEqual([true, null]);

    config.patch.mockRejectedValueOnce(new Error("read-only"));
    await expect(store.setDictationEnabled(false)).rejects.toThrow("read-only");
    flush();
    expect([store.pendingDictation(), store.dictation()?.enabled]).toEqual([null, true]);
  });

  it("reuses an already-loaded HostConfigStore snapshot when asked without issuing a second config.get", async () => {
    const { client, config, store } = setup();
    const hostConfig = getHostConfigStore(client);
    await hostConfig.forceRefresh();
    flush();
    expect(config.get).toHaveBeenCalledTimes(1);

    await store.load({ reuseConfig: true });
    await settle();
    expect(config.get).toHaveBeenCalledTimes(1);
  });

  it("polls model downloads through transient errors and stops on install or close", async () => {
    const { store, admin, setStatus } = setup();
    const close = store.open();
    await settle();
    admin.listLocalSpeechModels.mockRejectedValueOnce(new Error("blip"));
    await store.downloadModel(model("b", "not_installed"));
    flush();
    expect([store.actionError(), statusOf(store, "b")]).toEqual([null, "downloading"]);
    admin.listLocalSpeechModels.mockRejectedValueOnce(new Error("blip"));
    await vi.advanceTimersByTimeAsync(1000);
    setStatus("b", "installed");
    await vi.advanceTimersByTimeAsync(1000);
    flush();
    expect(statusOf(store, "b")).toBe("installed");
    const calls = admin.listLocalSpeechModels.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(admin.listLocalSpeechModels).toHaveBeenCalledTimes(calls);
    close();
  });

  it("turns dictation off before deleting the model it uses, and explains a model the host still uses", async () => {
    const { store, admin, config, state } = setup();
    state.models = [model("a", "installed", { inUse: true })];
    store.open();
    await settle();
    let answerPatch!: () => void;
    const patchImpl = config.patch.getMockImplementation()!;
    config.patch.mockImplementationOnce(
      (next) => new Promise((resolve) => (answerPatch = () => resolve(patchImpl(next)))),
    );
    const deleting = store.deleteModel(model("a", "installed", { inUse: true }));
    await settle();
    expect(config.patch).toHaveBeenCalledWith({ features: { dictation: { enabled: false } } });
    expect(admin.deleteLocalSpeechModel).not.toHaveBeenCalled();
    await expect(store.setDictationEnabled(true)).rejects.toThrow("still changing");
    answerPatch();
    await deleting;
    flush();
    expect([
      admin.deleteLocalSpeechModel.mock.calls.length,
      statusOf(store, "a"),
      store.pendingModels().size,
    ]).toEqual([1, "not_installed", 0]);

    const held = setup();
    held.state.models = [model("a", "installed", { inUse: true })];
    held.store.open();
    await settle();
    held.admin.deleteLocalSpeechModel.mockRejectedValueOnce(heldBy("a"));
    await held.store.deleteModel(model("a", "installed", { inUse: true }));
    flush();
    expect(held.admin.deleteLocalSpeechModel).toHaveBeenCalledTimes(1);
    expect(held.store.actionError()).toContain("The host still uses it for dictation.");
  });

  it("reports whether diagnostics were collected", async () => {
    const { store, admin } = setup();
    expect(await store.collectDiagnostics()).toBe(true);
    admin.collectDiagnostics.mockRejectedValueOnce(new Error("denied"));
    expect(await store.collectDiagnostics()).toBe(false);
  });

  it("switches each feature through the config and isolates peer hosts from primary predictions", async () => {
    const { store, client, config } = setup();
    setPrimaryHostConfigStore(getHostConfigStore(client));
    flush();
    store.open();
    await settle();
    await store.toggleTitles();
    flush();
    await store.toggleVisuals();
    flush();
    await store.toggleMainCheckoutAutoUpdate();
    flush();
    await store.togglePredictions();
    flush();
    expect(config.patch.mock.calls.map(([patch]) => patch)).toEqual([
      { ren: { threadTitles: { enabled: false } } },
      { ren: { visuals: { enabled: false } } },
      { ren: { mainCheckoutAutoUpdate: { enabled: false } } },
      { ren: { promptPredictions: { enabled: true } } },
    ]);
    expect([
      store.titles()?.enabled,
      store.visuals()?.enabled,
      store.predictions()?.enabled,
    ]).toEqual([false, false, true]);
    expect(arePromptPredictionsEnabled()).toBe(true);

    const peer = setup();
    peer.state.ren.promptPredictions = { enabled: true };
    peer.store.open();
    await settle();
    await peer.store.togglePredictions();
    flush();
    expect(peer.store.predictions()?.enabled).toBe(false);
    expect(arePromptPredictionsEnabled()).toBe(true);

    let finishToggle!: () => void;
    const patchImpl = config.patch.getMockImplementation()!;
    config.patch.mockImplementationOnce(
      (patch) => new Promise((resolve) => (finishToggle = () => resolve(patchImpl(patch)))),
    );
    const toggling = store.toggleFeature("visuals");
    flush();
    expect(store.pendingFeature("visuals")).toBe(true);
    expect(store.pendingVisuals()).toBe(true);
    await store.toggleFeature("visuals");
    expect(config.patch).toHaveBeenCalledTimes(5);
    finishToggle();
    await toggling;
    flush();
    expect(store.pendingFeature("visuals")).toBeNull();
    expect(store.visuals()?.enabled).toBe(true);
  });

  it("keeps a switch where it was when the host refuses it, and keeps the edit when a title save fails", async () => {
    const { store, config } = setup();
    store.open();
    await settle();

    config.patch.mockRejectedValueOnce(new Error("timed out"));
    await store.toggleTitles();
    flush();
    expect(store.titles()?.enabled).toBe(true);
    expect(store.pendingTitles()).toBeNull();
    expect(store.actionError()).toBe("Couldn't turn thread titles off. timed out");

    const primary = { provider: "claude", model: "haiku" };
    config.patch.mockRejectedValueOnce(new Error("timed out"));
    const edit = { models: models(primary), instructions: "Short." };
    expect(await store.saveTitles(edit)).toEqual(edit);
    flush();
    expect(store.titles()).toMatchObject({ instructions: "Prefer Linear keys." });
    expect(await store.saveTitles(edit)).toEqual(SAVED);
    flush();
    expect(store.titles()).toMatchObject({ primary, instructions: "Short." });

    const stale = await config.get();
    let answer!: (value: typeof stale) => void;
    config.get.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const loading = store.load();
    await store.saveTitles({ models: models(null), instructions: "Fresh." });
    answer(stale);
    await loading;
    flush();
    expect(store.titles()).toMatchObject({ primary: null, instructions: "Fresh." });
  });

  it("turns a feature on with the model that enables it, only when asked and only once the model saved", async () => {
    const { store, config, state } = setup();
    state.ren.threadTitles = { enabled: false };
    store.open();
    await settle();
    const primary = { provider: "claude", model: "claude-opus-5-6" };

    await store.savePredictionModel("codex/gpt-6");
    flush();
    expect(store.predictions()).toMatchObject({
      enabled: false,
      model: { provider: "codex", model: "gpt-6" },
    });
    config.patch.mockRejectedValueOnce(new Error("disk full"));
    await store.savePredictionModel("claude/claude-opus-5-6", true);
    flush();
    expect(store.predictions()?.enabled).toBe(false);
    expect(store.actionError()).toContain("disk full");
    await store.savePredictionModel("claude/claude-opus-5-6", true);
    flush();
    expect(store.predictions()).toMatchObject({ enabled: true, model: primary });

    config.patch.mockClear();
    await store.saveTitles({ models: models(primary), instructions: null }, true);
    flush();
    expect(config.patch.mock.calls).toEqual([
      [{ metadataGeneration: { providers: [primary] }, ren: { threadTitles: { enabled: true } } }],
    ]);
    expect(store.titles()).toMatchObject({ enabled: true, primary });
  });

  it("sends minimal feature patches so stale toggles and saves never clobber another client", async () => {
    const shared = setup();
    const second = createSystemStore(shared.client);
    shared.store.open();
    second.open();
    await settle();

    shared.config.patch.mockClear();
    await shared.store.saveTitles({ models: null, instructions: "New instructions." });
    expect(shared.config.patch.mock.calls).toEqual([
      [{ ren: { threadTitles: { instructions: "New instructions." } } }],
    ]);

    shared.config.patch.mockClear();
    await second.toggleTitles();
    expect(shared.config.patch.mock.calls).toEqual([
      [{ ren: { threadTitles: { enabled: false } } }],
    ]);
    expect(shared.state.ren.threadTitles).toEqual({
      enabled: false,
      instructions: "New instructions.",
    });

    shared.config.patch.mockClear();
    await shared.store.savePredictionModel("codex/gpt-6");
    expect(shared.config.patch.mock.calls).toEqual([
      [{ ren: { promptPredictions: { model: "codex/gpt-6" } } }],
    ]);

    shared.config.patch.mockClear();
    await second.togglePredictions();
    expect(shared.config.patch.mock.calls).toEqual([
      [{ ren: { promptPredictions: { enabled: true } } }],
    ]);
    expect(shared.state.ren.promptPredictions).toEqual({
      enabled: true,
      model: "codex/gpt-6",
    });
  });

  it("drops stale speech model and summary failures after newer reads succeed", async () => {
    const { store, admin } = setup();
    await store.load();
    admin.listLocalSpeechModels.mockRejectedValueOnce(new Error("models offline"));
    admin.getDaemonStatus.mockRejectedValueOnce(new Error("status offline"));
    let finish!: () => void;
    admin.listConnectedClients.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ sessions: [] });
        }),
    );
    const loading = store.load();
    await Promise.all([store.setDictationEnabled(false), store.refreshSummary()]);
    finish();
    await loading;
    expect(store.loadError()).toBeNull();
  });

  it("filters load errors by source so Hosts ignores speech model failures", async () => {
    const { store, admin } = setup();
    admin.listLocalSpeechModels.mockRejectedValueOnce(
      new Error("Local speech models are unavailable"),
    );
    await store.load();
    flush();
    expect(store.loadError()).toBe("Local speech models are unavailable");
    expect(store.loadError(["status", "clients"])).toBeNull();

    admin.listLocalSpeechModels.mockRejectedValueOnce(
      new Error("Local speech models are unavailable"),
    );
    admin.getDaemonStatus.mockRejectedValueOnce(new Error("status failed"));
    await store.load();
    flush();
    expect(store.loadError(["status", "clients"])).toBe("status failed");
    await store.refreshSummary();
    flush();
    expect(store.loadError()).toBe("Local speech models are unavailable");
    await store.setDictationEnabled(false);
    flush();
    expect(store.loadError()).toBeNull();

    const shared = setup();
    shared.config.get.mockRejectedValueOnce(new Error("locked"));
    await shared.store.load();
    flush();
    expect(shared.store.loadError()).toBe("locked");
    await getHostConfigStore(shared.client).patch({ appendSystemPrompt: "Saved elsewhere." });
    flush();
    expect(shared.store.loadError()).toBeNull();
  });

  it("scopes open({ scope: 'config' }) to config only, reuses live config, and polls models independently via openModels()", async () => {
    const { client, store, admin, config, setStatus } = setup();
    const hostConfig = getHostConfigStore(client);
    const stopObserve = hostConfig.observe(
      { isConnected: true, subscribeConnectionStatus: () => () => {} },
      {
        observeEvents: () => ({
          subscriptionId: "sub-1",
          closed: Promise.resolve(),
          ready: Promise.resolve({ requestId: "req-1", subscriptionId: "sub-1" }),
          subscribe: (obs) => {
            obs.snapshot?.({ requestId: "req-1", subscriptionId: "sub-1" });
            return () => {};
          },
          release: async () => {},
        }),
      },
    );
    await hostConfig.forceRefresh();
    await settle();
    expect(config.get).toHaveBeenCalledTimes(1);

    const stopConfig = store.open({ scope: "config" });
    await settle();
    expect(config.get).toHaveBeenCalledTimes(1);
    expect(admin.listLocalSpeechModels).not.toHaveBeenCalled();
    expect(admin.getDaemonStatus).not.toHaveBeenCalled();
    expect(admin.listConnectedClients).not.toHaveBeenCalled();
    expect(store.loaded()).toBe(true);
    expect(store.summary()).toBeNull();

    setStatus("b", "downloading");
    const stopModels = store.openModels();
    await settle();
    expect(admin.listLocalSpeechModels).toHaveBeenCalledTimes(1);
    expect(store.models()?.find((m) => m.id === "b")?.status).toBe("downloading");
    await vi.advanceTimersByTimeAsync(1000);
    expect(admin.listLocalSpeechModels).toHaveBeenCalledTimes(2);
    stopModels();
    await vi.advanceTimersByTimeAsync(5000);
    expect(admin.listLocalSpeechModels).toHaveBeenCalledTimes(2);

    stopConfig();
    stopObserve();
  });
});
