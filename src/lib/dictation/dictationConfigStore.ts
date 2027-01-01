import { createRoot, createSignal } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { callEdgeRoute, type EdgeCallResult, type EdgeFetcher } from "../platform/edgeClient";
import { onWake, type WakeSource } from "../platform/wake";
import { asRecord } from "@ren/protocol/ren/records";
import {
  DEFAULT_DICTATION_CONFIG_VIEW,
  isGeminiFailureCode,
  parseDictationConfigView,
  type DictationConfigUpdate,
  type DictationConfigView,
  type DictationTestRequest,
  type DictationTestResult,
  usesGemini,
} from "./dictationConfig";

function parseDictationTestResult(raw: unknown): DictationTestResult | null {
  const body = asRecord(raw);
  if (!body) return null;
  if (body.ok === true && typeof body.model === "string" && typeof body.latencyMs === "number") {
    return { ok: true, model: body.model, latencyMs: body.latencyMs };
  }
  const error = typeof body.error === "string" ? body.error : t("composer.dictation.testFailed");
  return isGeminiFailureCode(body.code)
    ? { ok: false, error, code: body.code }
    : { ok: false, error };
}

export type DictationConfigStore = StoreAccessors<ReturnType<typeof createDictationConfigStore>>;

interface DictationConfigStoreOptions {
  fetch?: EdgeFetcher;
  onWake?: WakeSource;
}

function formatDictationHttpError<T>(
  response: Extract<EdgeCallResult<T>, { ok: false; kind: "http" }>,
): string | null {
  if (response.errorCode) {
    return errorText({
      code: response.errorCode,
      ...(response.errorParams ? { params: response.errorParams } : {}),
      error: response.errorMessage ?? response.text.trim(),
    });
  }
  return response.errorMessage;
}

export function createDictationConfigStore(options: DictationConfigStoreOptions = {}) {
  const fetcher = options.fetch;
  const [config, setConfig] = createSignal<DictationConfigView>(DEFAULT_DICTATION_CONFIG_VIEW);
  const [engineKnown, setEngineKnown] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  let loadSeq = 0;
  let inflight: Promise<void> | null = null;

  const apply = (view: DictationConfigView) => {
    loadSeq += 1;
    setConfig(view);
    setEngineKnown(true);
    setLoaded(true);
    setLoadError(null);
  };

  const load = (): Promise<void> => {
    if (inflight) return inflight;
    const seq = ++loadSeq;
    inflight = (async () => {
      const response = await callEdgeRoute("voiceConfigGet", {
        cache: "no-store",
        acceptJson: true,
        fetcher,
        parse: parseDictationConfigView,
      });
      const result: DictationConfigView | string = response.ok
        ? response.data
        : response.kind === "network"
          ? t("composer.dictation.unreachable")
          : response.kind === "http"
            ? (formatDictationHttpError(response) ??
              t("composer.dictation.hostAnswered", { status: response.status }))
            : t("composer.dictation.unreadableSettings");
      if (seq !== loadSeq) return;
      if (typeof result === "string") {
        setLoadError(result);
        setLoaded(true);
        return;
      }
      apply(result);
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const save = async (update: DictationConfigUpdate): Promise<DictationConfigView> => {
    const response = await callEdgeRoute("voiceConfigPut", {
      body: update,
      acceptJson: true,
      fetcher,
      parse: parseDictationConfigView,
    });
    if (response.ok) {
      apply(response.data);
      return response.data;
    }
    if (response.kind === "network") throw response.error;
    if (response.kind === "http") {
      throw new Error(
        formatDictationHttpError(response) ??
          t("composer.dictation.saveFailedStatus", { status: response.status }),
      );
    }
    throw new Error(t("composer.dictation.readSavedFailed"));
  };

  const test = async (request: DictationTestRequest): Promise<DictationTestResult> => {
    const result = await runTest(request);
    if (result.ok || result.code === "quota") void load();
    return result;
  };

  const runTest = async (request: DictationTestRequest): Promise<DictationTestResult> => {
    const response = await callEdgeRoute("voiceConfigTest", {
      body: request,
      acceptJson: true,
      fetcher,
      parse: parseDictationTestResult,
    });
    if (response.ok) return response.data;
    if (response.kind === "network")
      return { ok: false, error: t("composer.dictation.unreachable") };
    if (response.kind === "http") {
      return {
        ok: false,
        error:
          formatDictationHttpError(response) ??
          t("composer.dictation.testFailedStatus", { status: response.status }),
      };
    }
    return { ok: false, error: t("composer.dictation.testFailed") };
  };

  const dispose = (options.onWake ?? onWake)(() => void load());
  void load();

  return {
    config,
    loaded,
    loadError,
    engineKnown,
    geminiActive: () => usesGemini(config()),
    load,
    save,
    test,
    dispose,
  };
}

let shared: DictationConfigStore | null = null;

export function getDictationConfigStore(): DictationConfigStore {
  shared ??= createRoot(() => createDictationConfigStore());
  return shared;
}
