import type { Logger } from "pino";

import type { RenSpeechConfig } from "../bootstrap.js";
import type { LocalSpeechModelId } from "./providers/local/config.js";
import {
  LocalSpeechModelLibrary,
  type LocalSpeechModelEntry,
} from "./providers/local/model-library.js";
import { initializeLocalSpeechServices } from "./providers/local/runtime.js";
import { DICTATION_ENABLED_BY_DEFAULT } from "./speech-config-resolver.js";
import type { SpeechToTextProvider } from "./speech-provider.js";

export type SpeechReadinessReasonCode =
  | "ready"
  | "disabled"
  | "model_download_in_progress"
  | "models_missing"
  | "model_download_failed"
  | "stt_unavailable";

export interface SpeechReadinessState {
  enabled: boolean;
  available: boolean;
  reasonCode: SpeechReadinessReasonCode;
  message: string;
  retryable: boolean;
  missingModelIds: LocalSpeechModelId[];
}

function joinModelIds(modelIds: LocalSpeechModelId[]): string {
  if (modelIds.length === 0) {
    return "none";
  }
  return modelIds.join(", ");
}

function buildDictationReadiness(params: {
  dictationEnabled: boolean;
  dictationSttService: SpeechToTextProvider | null;
}): SpeechReadinessState {
  if (!params.dictationEnabled) {
    return {
      enabled: false,
      available: false,
      reasonCode: "disabled",
      message: "Dictation is off. Turn it on in Settings > General > Voice dictation.",
      retryable: false,
      missingModelIds: [],
    };
  }
  if (!params.dictationSttService) {
    return {
      enabled: true,
      available: false,
      reasonCode: "stt_unavailable",
      message: "Dictation is unavailable: speech-to-text service is not ready.",
      retryable: false,
      missingModelIds: [],
    };
  }
  return {
    enabled: true,
    available: true,
    reasonCode: "ready",
    message: "Dictation is ready.",
    retryable: false,
    missingModelIds: [],
  };
}

export interface LocalSpeechModelStatus extends LocalSpeechModelEntry {
  // Selected for dictation, so the runtime keeps it installed.
  inUse: boolean;
}

export class LocalSpeechModelInUseError extends Error {
  constructor(public readonly modelId: LocalSpeechModelId) {
    super(`${modelId} is selected for dictation. Choose another model first.`);
    this.name = "LocalSpeechModelInUseError";
  }
}

export interface SpeechServiceConfig {
  speechConfig?: RenSpeechConfig;
}

export interface SpeechService {
  resolveDictationStt: () => SpeechToTextProvider | null;
  getReadiness: () => SpeechReadinessState;
  onReadinessChange: (listener: (readiness: SpeechReadinessState) => void) => () => void;
  // Applies new dictation settings without restarting the daemon. Resolves once the running
  // services use them, so a model they dropped can be deleted. Never downloads a missing model.
  reconfigure: (config: SpeechServiceConfig) => Promise<void>;
  listLocalModels: () => Promise<LocalSpeechModelStatus[]>;
  downloadLocalModel: (modelId: LocalSpeechModelId) => void;
  downloadMissingLocalModels: () => void;
  deleteLocalModel: (modelId: LocalSpeechModelId) => Promise<void>;
  start: () => void;
  stop: () => Promise<void>;
  ready: Promise<void>;
}

export function createSpeechService(
  params: SpeechServiceConfig & {
    logger: Logger;
  },
): SpeechService {
  const logger = params.logger.child({ module: "speech-runtime" });
  let speechConfig = params.speechConfig ?? null;
  let dictationEnabled = speechConfig?.dictationEnabled ?? DICTATION_ENABLED_BY_DEFAULT;
  // The models directory is fixed for the daemon's lifetime; settings changes only pick
  // which of its models are used.
  const modelLibrary = speechConfig
    ? new LocalSpeechModelLibrary(speechConfig.local.modelsDir, logger)
    : null;

  let dictationSttService: SpeechToTextProvider | null = null;
  let requiredModelIds: LocalSpeechModelId[] = [];
  let localCleanup = () => {};

  const installedModelIds = new Set<LocalSpeechModelId>();
  let stopped = false;
  let reconcileQueue: Promise<void> = Promise.resolve();
  const readinessListeners = new Set<(readiness: SpeechReadinessState) => void>();
  let lastPublishedReadiness: SpeechReadinessState | null = null;
  let started = false;
  let readySettled = false;
  let resolveReady!: () => void;
  let rejectReady!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const listMissingRequiredModels = (): LocalSpeechModelId[] =>
    requiredModelIds.filter((modelId) => !installedModelIds.has(modelId));

  const describeMissingModels = (): SpeechReadinessState | null => {
    const missingModelIds = listMissingRequiredModels();
    if (!modelLibrary || missingModelIds.length === 0) {
      return null;
    }
    const downloading = missingModelIds.filter((modelId) => modelLibrary.isDownloading(modelId));
    const failures = missingModelIds.flatMap((modelId) => modelLibrary.getFailure(modelId) ?? []);
    const state = { enabled: true, available: false, missingModelIds };
    if (downloading.length + failures.length < missingModelIds.length) {
      return {
        ...state,
        reasonCode: "models_missing",
        message: `Dictation is unavailable: missing local models (${joinModelIds(missingModelIds)}).`,
        retryable: true,
      };
    }
    if (downloading.length > 0) {
      return {
        ...state,
        reasonCode: "model_download_in_progress",
        message: `Dictation is unavailable while models download in the background (${joinModelIds(downloading)}). Try again in a few minutes.`,
        retryable: true,
      };
    }
    return {
      ...state,
      reasonCode: "model_download_failed",
      message: `Dictation is unavailable: model download failed (${failures[0]}).`,
      retryable: false,
    };
  };

  const computeReadiness = (): SpeechReadinessState =>
    describeMissingModels() ?? buildDictationReadiness({ dictationEnabled, dictationSttService });

  const publishReadinessIfChanged = (): void => {
    const readiness = computeReadiness();
    if (JSON.stringify(readiness) === JSON.stringify(lastPublishedReadiness)) {
      return;
    }
    lastPublishedReadiness = readiness;
    for (const listener of readinessListeners) {
      try {
        listener(readiness);
      } catch (error) {
        logger.warn({ err: error }, "Speech readiness listener threw an error");
      }
    }
  };

  const subscribeSpeechReadiness = (
    listener: (readiness: SpeechReadinessState) => void,
  ): (() => void) => {
    readinessListeners.add(listener);
    lastPublishedReadiness ??= computeReadiness();
    try {
      listener(lastPublishedReadiness);
    } catch (error) {
      logger.warn({ err: error }, "Speech readiness listener threw an error during subscribe");
    }
    return () => {
      readinessListeners.delete(listener);
    };
  };

  const refreshInstalledModels = async (): Promise<void> => {
    if (!modelLibrary) {
      return;
    }
    const checked = requiredModelIds;
    const missing = await modelLibrary.listMissing(checked);
    for (const modelId of checked) {
      if (missing.includes(modelId)) {
        installedModelIds.delete(modelId);
      } else {
        installedModelIds.add(modelId);
      }
    }
  };

  const reconcileServices = async (): Promise<void> => {
    const nextLocalSpeech = initializeLocalSpeechServices({ speechConfig, logger });

    const previousLocalCleanup = localCleanup;
    dictationSttService = nextLocalSpeech.dictationSttService;
    requiredModelIds = nextLocalSpeech.requiredModelIds;
    localCleanup = nextLocalSpeech.cleanup;
    previousLocalCleanup();

    await refreshInstalledModels();

    if (dictationEnabled && !dictationSttService) {
      logger.warn(
        { missingLocalModelIds: listMissingRequiredModels() },
        "Speech reconciliation completed without dictation",
      );
    } else {
      logger.info({ dictationEnabled }, "Speech reconciliation completed");
    }
  };

  // Reconciles run one after another, and each starts after it was requested, so a
  // reconfigure that lands mid-reconcile is applied instead of joining the stale run.
  const runReconcile = async (): Promise<void> => {
    const next = reconcileQueue.catch(() => undefined).then(reconcileServices);
    reconcileQueue = next;
    await next;
    publishReadinessIfChanged();
  };

  const reconfigure = async (next: SpeechServiceConfig): Promise<void> => {
    speechConfig = next.speechConfig ?? null;
    dictationEnabled = speechConfig?.dictationEnabled ?? DICTATION_ENABLED_BY_DEFAULT;
    if (!started || stopped) {
      return;
    }
    try {
      await runReconcile();
    } catch (error) {
      logger.error({ err: error }, "Speech runtime failed to apply new configuration");
    }
  };

  const requireModelLibrary = (): LocalSpeechModelLibrary => {
    if (!modelLibrary) {
      throw new Error("Local speech models are unavailable on this daemon");
    }
    return modelLibrary;
  };

  const listLocalModels = async (): Promise<LocalSpeechModelStatus[]> => {
    const inUse = new Set(requiredModelIds);
    const entries = await requireModelLibrary().list();
    return entries.map(({ spec, state }) => ({ spec, state, inUse: inUse.has(spec.id) }));
  };

  const downloadLocalModel = (modelId: LocalSpeechModelId): void => {
    const download = requireModelLibrary().download(modelId);
    publishReadinessIfChanged();
    void download
      .then(refreshInstalledModels)
      .catch((error) => {
        logger.warn({ err: error, modelId }, "Local speech model download failed");
      })
      .finally(publishReadinessIfChanged);
  };

  const downloadMissingLocalModels = (): void => {
    if (stopped) {
      return;
    }
    for (const modelId of listMissingRequiredModels()) {
      downloadLocalModel(modelId);
    }
  };

  const deleteLocalModel = async (modelId: LocalSpeechModelId): Promise<void> => {
    if (requiredModelIds.includes(modelId)) {
      throw new LocalSpeechModelInUseError(modelId);
    }
    await requireModelLibrary().delete(modelId);
  };

  const start = (): void => {
    if (started || stopped) {
      return;
    }
    started = true;
    void (async () => {
      try {
        await runReconcile();
        if (!readySettled) {
          readySettled = true;
          resolveReady();
        }
      } catch (error) {
        if (!readySettled) {
          readySettled = true;
          rejectReady(error);
        }
        logger.error({ err: error }, "Speech runtime failed during initial reconcile");
      }
    })();
  };

  const stop = async (): Promise<void> => {
    stopped = true;
    localCleanup();
    await modelLibrary?.stop();
  };

  return {
    resolveDictationStt: () => dictationSttService,
    getReadiness: () => lastPublishedReadiness ?? computeReadiness(),
    onReadinessChange: subscribeSpeechReadiness,
    reconfigure,
    listLocalModels,
    downloadLocalModel,
    downloadMissingLocalModels,
    deleteLocalModel,
    start,
    stop,
    ready,
  };
}
