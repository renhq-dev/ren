import { batch, createSignal } from "solid-js";
import { fetchAutoPick, type AutoPluginId } from "./autoModel";
import { errorText } from "../errorText";
import type { RenDaemonClient } from "../daemon/daemon";
import { getHostConfigStore } from "../daemon/hostConfigStore";
import {
  isInstalling,
  readDaemonSummary,
  readDictation,
  readMainCheckoutAutoUpdate,
  readPromptPredictions,
  readThreadTitles,
  readVisuals,
  titlesChanges,
  type DaemonConfig,
  type DaemonSummary,
  type SpeechModel,
  NO_TITLES_EDIT,
  type ThreadTitlesEdit,
} from "./systemAdmin";

export type SystemLoadSource = "config" | "models" | "status" | "clients";

const MODEL_POLL_MS = 1000;
const MODEL_IN_USE = /selected for dictation/i;

const isModelInUse = (err: unknown) => MODEL_IN_USE.test(errorText(err, { fallback: "" }));

type RenFeatures = DaemonConfig["ren"];

export function createSystemStore(client: RenDaemonClient) {
  const hostConfig = getHostConfigStore(client);
  const [loaded, setLoaded] = createSignal(false);
  const [pendingDictation, setPendingDictation] = createSignal<boolean | null>(null);
  const [models, setModels] = createSignal<readonly SpeechModel[] | null>(null);
  const [pendingModels, setPendingModels] = createSignal<ReadonlySet<string>>(new Set());
  const [summary, setSummary] = createSignal<DaemonSummary | null>(null);
  const [pendingTitles, setPendingTitles] = createSignal<boolean | null>(null);
  const [pendingVisuals, setPendingVisuals] = createSignal<boolean | null>(null);
  const [pendingMainCheckoutAutoUpdate, setPendingMainCheckoutAutoUpdate] = createSignal<
    boolean | null
  >(null);
  const [pendingPredictions, setPendingPredictions] = createSignal<boolean | null>(null);
  const [savingPredictions, setSavingPredictions] = createSignal(false);
  const [savingTitles, setSavingTitles] = createSignal(false);
  const [diagnostics, setDiagnostics] = createSignal<string | null>(null);
  const [loadFailures, setLoadFailures] = createSignal<
    ReadonlyArray<{ source: SystemLoadSource; message: string }>
  >([]);
  const loadError = (sources?: readonly SystemLoadSource[]) =>
    (sources
      ? loadFailures().find((failure) => sources.includes(failure.source))
      : loadFailures()[0]
    )?.message ?? null;
  const [actionError, setActionError] = createSignal<string | null>(null);

  let isOpen = false;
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
    if (seq === modelSeq && isOpen && models()?.some(isInstalling)) {
      pollTimer = setTimeout(() => void loadModels().catch(() => {}), MODEL_POLL_MS);
    }
  };
  const loadModels = async () => {
    const seq = startModels();
    try {
      const next = await client.admin.listLocalSpeechModels();
      if (seq === modelSeq) setModels(next);
    } finally {
      pollModels(seq);
    }
  };

  const readStatus = () => client.admin.getDaemonStatus({ includeProviders: false });
  const readClients = () => client.admin.listConnectedClients();
  const applySummary = (
    status: PromiseSettledResult<Awaited<ReturnType<typeof readStatus>>>,
    clients: PromiseSettledResult<Awaited<ReturnType<typeof readClients>>>,
  ) =>
    setSummary(
      readDaemonSummary(
        serverInfo(),
        status.status === "fulfilled" ? status.value : null,
        clients.status === "fulfilled" ? clients.value.sessions : null,
      ),
    );
  const refreshSummary = async () => {
    const seq = ++summarySeq;
    const [status, clients] = await Promise.allSettled([readStatus(), readClients()]);
    if (seq === summarySeq) applySummary(status, clients);
  };

  const load = async (options?: { reuseConfig?: boolean }) => {
    const seq = ++loadSeq;
    const summaryAt = ++summarySeq;
    const modelsAt = startModels();
    setLoadFailures([]);
    const [configCapture, modelList, status, clients] = await Promise.allSettled([
      hostConfig.capture({ reuseLoaded: options?.reuseConfig }),
      client.admin.listLocalSpeechModels(),
      readStatus(),
      readClients(),
    ]);
    if (seq !== loadSeq) return;
    const captured = configCapture.status === "fulfilled" ? configCapture.value : null;
    const configCurrent = captured?.isCurrent() ?? false;
    const configFailure =
      configCapture.status === "rejected"
        ? [{ source: "config" as const, message: errorText(configCapture.reason) }]
        : configCurrent && captured?.status === "rejected" && captured.error
          ? [{ source: "config" as const, message: captured.error }]
          : [];
    const otherFailures = (
      [
        ["models", modelList],
        ["status", status],
        ["clients", clients],
      ] as const
    ).flatMap(([source, res]) =>
      res.status === "rejected" ? [{ source, message: errorText(res.reason) }] : [],
    );
    const failures = [...configFailure, ...otherFailures];
    batch(() => {
      if (modelList.status === "fulfilled" && modelsAt === modelSeq) setModels(modelList.value);
      captured?.commit();
      if (summaryAt === summarySeq) applySummary(status, clients);
      if (
        (configCurrent && captured?.status === "fulfilled") ||
        hostConfig.loaded() ||
        status.status === "fulfilled" ||
        models()
      ) {
        setLoaded(true);
      }
      setLoadFailures(failures);
    });
    pollModels(modelsAt);
  };

  const clearConfigFailure = () =>
    setLoadFailures((prev) => prev.filter((failure) => failure.source !== "config"));

  const act = async (problem: string, run: () => Promise<void>): Promise<boolean> => {
    setActionError(null);
    try {
      await run();
      return true;
    } catch (err) {
      setActionError(`${problem} ${errorText(err)}`);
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
    clearConfigFailure();
  };

  const switchFeature = async (
    feature: keyof RenFeatures,
    label: string,
    enabled: boolean,
    setPending: (value: boolean | null) => void,
  ) => {
    setPending(enabled);
    await act(`Couldn't turn ${label} ${enabled ? "on" : "off"}.`, () =>
      patchFeature(feature, { enabled }),
    );
    setPending(null);
  };

  const changeModel = async (
    id: string,
    problem: string,
    accepted: SpeechModel["status"],
    send: () => Promise<void>,
    refreshAfter?: boolean,
  ) => {
    if (pendingModels().has(id)) return;
    setPendingModels((prev) => new Set(prev).add(id));
    const settle = () =>
      refreshAfter ? Promise.allSettled([refreshDictation(), loadModels()]) : loadModels();
    if (await act(problem, send)) {
      setModels((prev) => prev?.map((m) => (m.id === id ? { ...m, status: accepted } : m)) ?? null);
      await settle().catch(() => {});
    } else if (refreshAfter) {
      await settle().catch(() => {});
    }
    setPendingModels((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const writeDictation = async (enabled: boolean) => {
    await hostConfig.patch({ features: { dictation: { enabled } } });
    clearConfigFailure();
  };
  const refreshDictation = async () => {
    await hostConfig.refresh();
  };

  const deleteFromHost = async (model: SpeechModel) => {
    try {
      await client.admin.deleteLocalSpeechModel(model.id);
    } catch (err) {
      throw isModelInUse(err) ? new Error("The host still uses it for dictation.") : err;
    }
  };

  const releaseAndDelete = async (model: SpeechModel) => {
    try {
      await writeDictation(false);
    } catch (err) {
      throw new Error(`Couldn't turn dictation off first. ${errorText(err)}`, { cause: err });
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

  const loadConfig = async () => {
    const res = await hostConfig.capture();
    if (!res.isCurrent()) return;
    batch(() => {
      res.commit();
      if (res.status === "rejected" && res.error) {
        const message = res.error;
        setLoadFailures((prev) => [
          ...prev.filter((failure) => failure.source !== "config"),
          { source: "config", message },
        ]);
      } else {
        clearConfigFailure();
      }
    });
  };

  const store = {
    loaded,
    dictation,
    pendingDictation,
    models,
    pendingModels,
    summary,
    titles,
    visuals,
    mainCheckoutAutoUpdate,
    predictions,
    pendingTitles,
    pendingVisuals,
    pendingMainCheckoutAutoUpdate,
    pendingPredictions,
    savingTitles,
    savingPredictions,
    diagnostics,
    loadError,
    actionError,
    dismissError: () => setActionError(null),
    load,
    loadConfig,
    refreshSummary,
    open: () => {
      isOpen = true;
      setActionError(null);
      void load();
      return () => {
        isOpen = false;
        clearTimeout(pollTimer);
      };
    },
    setDictationEnabled: async (enabled: boolean) => {
      if (pendingDictation() !== null) throw new Error("Dictation is still changing on this host.");
      setPendingDictation(enabled);
      try {
        await writeDictation(enabled);
      } finally {
        setPendingDictation(null);
        await loadModels().catch(() => {});
      }
    },
    toggleTitles: async () => {
      const current = titles();
      if (!current || pendingTitles() !== null) return;
      await switchFeature("threadTitles", "thread titles", !current.enabled, setPendingTitles);
    },
    toggleVisuals: async () => {
      const current = visuals();
      if (!current || pendingVisuals() !== null) return;
      await switchFeature("visuals", "visuals", !current.enabled, setPendingVisuals);
    },
    toggleMainCheckoutAutoUpdate: async () => {
      const current = mainCheckoutAutoUpdate();
      if (!current || pendingMainCheckoutAutoUpdate() !== null) return;
      await switchFeature(
        "mainCheckoutAutoUpdate",
        "main checkout updates",
        !current.enabled,
        setPendingMainCheckoutAutoUpdate,
      );
    },
    togglePredictions: async () => {
      const current = predictions();
      if (!current || pendingPredictions() !== null) return;
      await switchFeature(
        "promptPredictions",
        "prompt predictions",
        !current.enabled,
        setPendingPredictions,
      );
    },
    autoPick: (pluginId: AutoPluginId) => fetchAutoPick(client.admin, pluginId),
    savePredictionModel: async (model: string | null, turnOn = false) => {
      if (savingPredictions()) return;
      setSavingPredictions(true);
      await act("Couldn't save prompt predictions model.", () =>
        patchFeature("promptPredictions", { model, ...(turnOn ? { enabled: true } : {}) }),
      );
      setSavingPredictions(false);
    },
    saveTitles: async (edit: ThreadTitlesEdit, turnOn = false): Promise<ThreadTitlesEdit> => {
      const current = titles();
      if (!current || savingTitles()) return edit;
      const changes = titlesChanges(current, edit);
      if (!changes.models && changes.instructions === null) return NO_TITLES_EDIT;
      setSavingTitles(true);
      const { models, instructions } = changes;
      const ok = await act("Couldn't save thread titles.", async () => {
        const enable = !current.enabled && turnOn && models !== null;
        const threadTitles = {
          ...(enable ? { enabled: true } : {}),
          ...(instructions !== null ? { instructions } : {}),
        };
        await hostConfig.patch({
          ...(models ? { metadataGeneration: models } : {}),
          ...(Object.keys(threadTitles).length > 0 ? { ren: { threadTitles } } : {}),
        });
        clearConfigFailure();
      });
      setSavingTitles(false);
      return ok ? NO_TITLES_EDIT : edit;
    },
    downloadModel: (model: SpeechModel) =>
      changeModel(model.id, `Couldn't download ${model.label}.`, "downloading", () =>
        client.admin.downloadLocalSpeechModel(model.id),
      ),
    deleteModel: async (model: SpeechModel) => {
      const held = model.inUse;
      if (held && pendingDictation() !== null) return;
      return held && dictation()?.enabled === true
        ? changeModel(
            model.id,
            `Couldn't delete ${model.label}.`,
            "not_installed",
            () => deleteInUse(model),
            true,
          )
        : changeModel(model.id, `Couldn't delete ${model.label}.`, "not_installed", () =>
            deleteFromHost(model),
          );
    },
    collectDiagnostics: () =>
      act("Couldn't collect diagnostics.", async () => {
        const { diagnostic } = await client.admin.collectDiagnostics();
        setDiagnostics(diagnostic);
      }),
    restart: (run?: () => Promise<void>) =>
      act(
        "Couldn't restart ren.",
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
