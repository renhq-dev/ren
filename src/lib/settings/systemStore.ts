import { createSignal } from "solid-js";
import type { FleetUpdate } from "../platform/hostUpdates";
import { fetchAutoPick, type AutoPluginId } from "./autoModel";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { RenDaemonClient } from "../daemon/daemon";
import { getHostConfigStore } from "../daemon/hostConfigStore";
import {
  isInstalling,
  readServerSummary,
  readDictation,
  readMainCheckoutAutoUpdate,
  readPromptPredictions,
  readThreadTitles,
  readVisuals,
  titlesChanges,
  type DaemonConfig,
  type ServerSummary,
  type SpeechModel,
  NO_TITLES_EDIT,
  type ThreadTitlesEdit,
} from "./systemAdmin";

export type SystemLoadSource = "config" | "models" | "status" | "clients";

const MODEL_POLL_MS = 1000;
const MODEL_IN_USE = /selected for dictation/i;

const isModelInUse = (err: unknown) => MODEL_IN_USE.test(errorText(err, { fallback: "" }));

type RenFeatures = DaemonConfig["ren"];
type SystemToggleFeature = keyof RenFeatures;

const FEATURE_ERROR_KEYS = {
  threadTitles: {
    on: "settings.system.error.turnOnThreadTitles",
    off: "settings.system.error.turnOffThreadTitles",
  },
  visuals: {
    on: "settings.system.error.turnOnVisuals",
    off: "settings.system.error.turnOffVisuals",
  },
  mainCheckoutAutoUpdate: {
    on: "settings.system.error.turnOnMainCheckoutUpdates",
    off: "settings.system.error.turnOffMainCheckoutUpdates",
  },
  promptPredictions: {
    on: "settings.system.error.turnOnPromptPredictions",
    off: "settings.system.error.turnOffPromptPredictions",
  },
} as const;

export async function updateAllHosts(targets: readonly FleetUpdate[], primaryId: string | null) {
  const peers = targets.filter((host) => host.id !== primaryId);
  await Promise.allSettled(peers.map((host) => host.act("update-all")));
  await targets.find((host) => host.id === primaryId)?.act("update-all");
}

export function createSystemStore(client: RenDaemonClient) {
  const hostConfig = getHostConfigStore(client);
  const [loaded, setLoaded] = createSignal(false);
  const [pendingDictation, setPendingDictationSignal] = createSignal<boolean | null>(null);
  let activePendingDictation: boolean | null = null;
  const setPendingDictation = (next: boolean | null) => {
    activePendingDictation = next;
    setPendingDictationSignal(next);
  };
  const [models, setModelsSignal] = createSignal<readonly SpeechModel[] | null>(null);
  let latestModels: readonly SpeechModel[] | null = null;
  const setModels = (
    next:
      | readonly SpeechModel[]
      | null
      | ((prev: readonly SpeechModel[] | null) => readonly SpeechModel[] | null),
  ) => {
    setModelsSignal((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      latestModels = value;
      return value;
    });
  };
  const [pendingModels, setPendingModels] = createSignal<ReadonlySet<string>>(new Set());
  const activePendingModels = new Set<string>();
  const [summary, setSummary] = createSignal<ServerSummary | null>(null);
  const [pendingFeatures, setPendingFeatures] = createSignal<
    ReadonlyMap<SystemToggleFeature, boolean>
  >(new Map());
  const activePendingFeatures = new Set<SystemToggleFeature>();
  const pendingFeature = (feature: SystemToggleFeature) => pendingFeatures().get(feature) ?? null;
  const [savingPredictions, setSavingPredictionsSignal] = createSignal(false);
  let activeSavingPredictions = false;
  const setSavingPredictions = (next: boolean) => {
    activeSavingPredictions = next;
    setSavingPredictionsSignal(next);
  };
  const [savingTitles, setSavingTitlesSignal] = createSignal(false);
  let activeSavingTitles = false;
  const setSavingTitles = (next: boolean) => {
    activeSavingTitles = next;
    setSavingTitlesSignal(next);
  };
  const [diagnostics, setDiagnostics] = createSignal<string | null>(null);
  const [modelError, setModelError] = createSignal<string | null>(null);
  const [statusError, setStatusError] = createSignal<string | null>(null);
  const [clientsError, setClientsError] = createSignal<string | null>(null);
  const loadError = (sources?: readonly SystemLoadSource[]) => {
    const include = (source: SystemLoadSource) => !sources || sources.includes(source);
    return (
      (include("config") && hostConfig.error()) ||
      (include("models") && modelError()) ||
      (include("status") && statusError()) ||
      (include("clients") && clientsError()) ||
      null
    );
  };
  const [actionError, setActionError] = createSignal<string | null>(null);

  let isOpen = false;
  let modelsOpenCount = 0;
  const isPollingModels = () => isOpen || modelsOpenCount > 0;
  let loadSeq = 0;
  let modelSeq = 0;
  let summarySeq = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  const serverInfo = () => client.admin.getLastServerInfoMessage();
  const dictation = () => {
    const config = hostConfig.config();
    return config ? readDictation(config) : null;
  };
  const titles = () => {
    const config = hostConfig.config();
    return config && readThreadTitles(config);
  };
  const visuals = () => {
    const config = hostConfig.config();
    return config && readVisuals(config);
  };
  const mainCheckoutAutoUpdate = () => {
    const config = hostConfig.config();
    return config && readMainCheckoutAutoUpdate(config);
  };
  const predictions = () => {
    const config = hostConfig.config();
    return config && readPromptPredictions(config);
  };

  const startModels = () => {
    clearTimeout(pollTimer);
    return ++modelSeq;
  };
  const pollModels = (seq: number) => {
    if (seq === modelSeq && isPollingModels() && latestModels?.some(isInstalling)) {
      pollTimer = setTimeout(() => void loadModels().catch(() => {}), MODEL_POLL_MS);
    }
  };
  const loadModels = async () => {
    const seq = startModels();
    try {
      const next = await client.admin.listLocalSpeechModels();
      if (seq !== modelSeq) return;
      setModels(next);
      setModelError(null);
    } finally {
      pollModels(seq);
    }
  };
  const refreshModels = async () => {
    const seq = startModels();
    setModelError(null);
    try {
      const next = await client.admin.listLocalSpeechModels();
      if (seq !== modelSeq) return;
      setModels(next);
      setModelError(null);
    } catch (err) {
      if (seq !== modelSeq) return;
      setModelError(errorText(err));
    } finally {
      pollModels(seq);
    }
  };
  const openModels = () => {
    modelsOpenCount += 1;
    void refreshModels();
    return () => {
      modelsOpenCount -= 1;
      if (!isPollingModels()) clearTimeout(pollTimer);
    };
  };

  const readStatus = () => client.admin.getDaemonStatus({ includeProviders: false });
  const readClients = () => client.admin.listConnectedClients();
  const applySummary = (
    status: PromiseSettledResult<Awaited<ReturnType<typeof readStatus>>>,
    clients: PromiseSettledResult<Awaited<ReturnType<typeof readClients>>>,
  ) => {
    setSummary(
      readServerSummary(
        serverInfo(),
        status.status === "fulfilled" ? status.value : null,
        clients.status === "fulfilled" ? clients.value.sessions : null,
      ),
    );
    setStatusError(status.status === "rejected" ? errorText(status.reason) : null);
    setClientsError(clients.status === "rejected" ? errorText(clients.reason) : null);
  };
  const refreshSummary = async () => {
    const seq = ++summarySeq;
    const [status, clients] = await Promise.allSettled([readStatus(), readClients()]);
    if (seq === summarySeq) applySummary(status, clients);
  };

  const load = async (options?: { reuseConfig?: boolean }) => {
    const seq = ++loadSeq;
    const summaryAt = ++summarySeq;
    const modelsAt = startModels();
    setModelError(null);
    setStatusError(null);
    setClientsError(null);
    const [configCapture, modelList, status, clients] = await Promise.allSettled([
      hostConfig.capture(
        options?.reuseConfig !== undefined ? { reuseLoaded: options.reuseConfig } : undefined,
      ),
      client.admin.listLocalSpeechModels(),
      readStatus(),
      readClients(),
    ]);
    if (seq !== loadSeq) return;
    const captured = configCapture.status === "fulfilled" ? configCapture.value : null;
    const configCurrent = captured?.isCurrent() ?? false;
    if (modelsAt === modelSeq) {
      if (modelList.status === "fulfilled") setModels(modelList.value);
      else setModelError(errorText(modelList.reason));
    }
    captured?.commit();
    if (summaryAt === summarySeq) applySummary(status, clients);
    if (
      (configCurrent && captured?.status === "fulfilled") ||
      hostConfig.loaded() ||
      status.status === "fulfilled" ||
      latestModels
    ) {
      setLoaded(true);
    }
    pollModels(modelsAt);
  };

  const act = async (problem: string, run: () => Promise<void>): Promise<boolean> => {
    setActionError(null);
    try {
      await run();
      return true;
    } catch (err) {
      setActionError(t("settings.system.actionFailed", { problem, error: errorText(err) }));
      return false;
    }
  };

  const patchFeature = async <Feature extends keyof RenFeatures>(
    feature: Feature,
    change: Partial<RenFeatures[Feature]>,
  ) => {
    await hostConfig.patch({
      ren: { [feature]: change },
    });
  };

  const readFeature = (feature: SystemToggleFeature) => {
    const readers: Record<SystemToggleFeature, () => { enabled: boolean } | null | undefined> = {
      threadTitles: titles,
      visuals,
      mainCheckoutAutoUpdate,
      promptPredictions: predictions,
    };
    return readers[feature]();
  };

  const toggleFeature = async (feature: SystemToggleFeature) => {
    const current = readFeature(feature);
    if (!current || activePendingFeatures.has(feature)) return;
    const next = !current.enabled;
    activePendingFeatures.add(feature);
    setPendingFeatures((prev) => new Map(prev).set(feature, next));
    try {
      await act(t(FEATURE_ERROR_KEYS[feature][next ? "on" : "off"]), () =>
        patchFeature(feature, { enabled: next }),
      );
    } finally {
      activePendingFeatures.delete(feature);
      setPendingFeatures((prev) => {
        const copy = new Map(prev);
        copy.delete(feature);
        return copy;
      });
    }
  };

  const changeModel = async (
    id: string,
    problem: string,
    accepted: SpeechModel["status"],
    send: () => Promise<void>,
    refreshAfter?: boolean,
  ) => {
    if (activePendingModels.has(id)) return;
    activePendingModels.add(id);
    setPendingModels((prev) => new Set(prev).add(id));
    const settle = () =>
      refreshAfter ? Promise.allSettled([refreshDictation(), loadModels()]) : loadModels();
    if (await act(problem, send)) {
      setModels((prev) => prev?.map((m) => (m.id === id ? { ...m, status: accepted } : m)) ?? null);
      await settle().catch(() => {});
    } else if (refreshAfter) {
      await settle().catch(() => {});
    }
    activePendingModels.delete(id);
    setPendingModels((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const writeDictation = async (enabled: boolean) => {
    await hostConfig.patch({ features: { dictation: { enabled } } });
  };
  const refreshDictation = async () => {
    await hostConfig.forceRefresh();
  };

  const deleteFromHost = async (model: SpeechModel) => {
    try {
      await client.admin.deleteLocalSpeechModel(model.id);
    } catch (err) {
      throw isModelInUse(err) ? new Error(t("settings.system.error.modelInUse")) : err;
    }
  };

  const releaseAndDelete = async (model: SpeechModel) => {
    try {
      await writeDictation(false);
    } catch (err) {
      throw new Error(t("settings.system.error.disableDictationFirst", { error: errorText(err) }), {
        cause: err,
      });
    }
    await deleteFromHost(model);
  };

  const deleteInUse = async (model: SpeechModel) => {
    setPendingDictation(false);
    try {
      await releaseAndDelete(model);
    } finally {
      setPendingDictation(null);
    }
  };

  const loadConfig = async (options?: { reuseLoaded?: boolean }) => {
    const res = await hostConfig.capture(options);
    if (!res.isCurrent()) return;
    res.commit();
    if (res.status === "fulfilled" || hostConfig.loaded()) setLoaded(true);
  };

  const ensureConfig = () => loadConfig({ reuseLoaded: hostConfig.isLive() });

  const store = {
    loaded: () => loaded() || hostConfig.loaded(),
    dictation,
    pendingDictation,
    models,
    pendingModels,
    summary,
    titles,
    visuals,
    mainCheckoutAutoUpdate,
    predictions,
    pendingFeatures,
    pendingFeature,
    pendingTitles: () => pendingFeature("threadTitles"),
    pendingVisuals: () => pendingFeature("visuals"),
    pendingMainCheckoutAutoUpdate: () => pendingFeature("mainCheckoutAutoUpdate"),
    pendingPredictions: () => pendingFeature("promptPredictions"),
    savingTitles,
    savingPredictions,
    diagnostics,
    loadError,
    actionError,
    dismissError: () => setActionError(null),
    load,
    loadConfig,
    ensureConfig,
    refreshModels,
    openModels,
    refreshSummary,
    open: (options?: { scope?: "all" | "config" }) => {
      setActionError(null);
      if (options?.scope === "config") {
        void ensureConfig();
        return () => {};
      }
      isOpen = true;
      void load({ reuseConfig: hostConfig.isLive() });
      return () => {
        isOpen = false;
        if (!isPollingModels()) clearTimeout(pollTimer);
      };
    },
    setDictationEnabled: async (enabled: boolean) => {
      if (activePendingDictation !== null)
        throw new Error(t("settings.system.error.dictationChanging"));
      setPendingDictation(enabled);
      try {
        await writeDictation(enabled);
      } finally {
        setPendingDictation(null);
        await loadModels().catch(() => {});
      }
    },
    toggleFeature,
    toggleTitles: () => toggleFeature("threadTitles"),
    toggleVisuals: () => toggleFeature("visuals"),
    toggleMainCheckoutAutoUpdate: () => toggleFeature("mainCheckoutAutoUpdate"),
    togglePredictions: () => toggleFeature("promptPredictions"),
    autoPick: (pluginId: AutoPluginId) => fetchAutoPick(client.admin, pluginId),
    savePredictionModel: async (model: string | null, turnOn = false) => {
      if (activeSavingPredictions) return;
      setSavingPredictions(true);
      await act(t("settings.system.error.savePredictionsModel"), () =>
        patchFeature("promptPredictions", { model, ...(turnOn ? { enabled: true } : {}) }),
      );
      setSavingPredictions(false);
    },
    saveTitles: async (edit: ThreadTitlesEdit, turnOn = false): Promise<ThreadTitlesEdit> => {
      const current = titles();
      if (!current || activeSavingTitles) return edit;
      const changes = titlesChanges(current, edit);
      if (!changes.models && changes.instructions === null) return NO_TITLES_EDIT;
      setSavingTitles(true);
      const { models, instructions } = changes;
      const ok = await act(t("settings.system.error.saveThreadTitles"), async () => {
        const enable = !current.enabled && turnOn && models !== null;
        const threadTitles = {
          ...(enable ? { enabled: true } : {}),
          ...(instructions !== null ? { instructions } : {}),
        };
        await hostConfig.patch({
          ...(models ? { metadataGeneration: models } : {}),
          ...(Object.keys(threadTitles).length > 0 ? { ren: { threadTitles } } : {}),
        });
      });
      setSavingTitles(false);
      return ok ? NO_TITLES_EDIT : edit;
    },
    downloadModel: (model: SpeechModel) =>
      changeModel(
        model.id,
        t("settings.system.error.downloadModel", { model: model.label }),
        "downloading",
        () => client.admin.downloadLocalSpeechModel(model.id),
      ),
    deleteModel: async (model: SpeechModel) => {
      const held = model.inUse;
      if (held && activePendingDictation !== null) return;
      const problem = t("settings.system.error.deleteModel", { model: model.label });
      return held && dictation()?.enabled === true
        ? changeModel(model.id, problem, "not_installed", () => deleteInUse(model), true)
        : changeModel(model.id, problem, "not_installed", () => deleteFromHost(model));
    },
    collectDiagnostics: () =>
      act(t("settings.system.error.collectDiagnostics"), async () => {
        const { diagnostic } = await client.admin.collectDiagnostics();
        setDiagnostics(diagnostic);
      }),
    restart: (run?: () => Promise<void>) =>
      act(
        t("settings.system.error.restartFailed"),
        run ??
          (async () => {
            await client.admin.restartServer("Requested in ren settings");
          }),
      ),
  };

  return store;
}

export type SystemStore = ReturnType<typeof createSystemStore>;

const stores = new WeakMap<RenDaemonClient, SystemStore>();

export function getSystemStore(client: RenDaemonClient): SystemStore {
  const existing = stores.get(client);
  if (existing) return existing;
  const store = createSystemStore(client);
  stores.set(client, store);
  return store;
}
