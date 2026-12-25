import { batch, createRoot, createSignal, type Accessor } from "solid-js";
import { onWake, type WakeSource } from "../platform/wake";
import {
  DEFAULT_VOICE_CONFIG_VIEW,
  isGeminiFailureCode,
  parseVoiceConfigView,
  type VoiceConfigUpdate,
  type VoiceConfigView,
  type VoiceTestRequest,
  type VoiceTestResult,
  usesGemini,
} from "./voiceConfig";

const CONFIG_ENDPOINT = "/api/voice-config";
const TEST_ENDPOINT = "/api/voice-config/test";

async function readJsonError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error) return body.error;
  } catch {
    return fallback;
  }
  return fallback;
}

export interface VoiceConfigStore {
  config: Accessor<VoiceConfigView>;
  loaded: Accessor<boolean>;
  loadError: Accessor<string | null>;
  engineKnown: Accessor<boolean>;
  geminiActive: Accessor<boolean>;
  load: () => Promise<void>;
  save: (update: VoiceConfigUpdate) => Promise<VoiceConfigView>;
  test: (request: VoiceTestRequest) => Promise<VoiceTestResult>;
  dispose: () => void;
}

interface VoiceConfigStoreOptions {
  fetch?: typeof fetch;
  onWake?: WakeSource;
}

export function createVoiceConfigStore(options: VoiceConfigStoreOptions = {}): VoiceConfigStore {
  const doFetch =
    options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const [config, setConfig] = createSignal<VoiceConfigView>(DEFAULT_VOICE_CONFIG_VIEW);
  const [engineKnown, setEngineKnown] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  let loadSeq = 0;
  let inflight: Promise<void> | null = null;

  const apply = (view: VoiceConfigView) => {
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
      let result: VoiceConfigView | string;
      try {
        const res = await doFetch(CONFIG_ENDPOINT, {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        if (!res.ok) {
          result = await readJsonError(res, `The host answered ${res.status}.`);
        } else {
          result =
            parseVoiceConfigView(await res.json().catch(() => null)) ??
            "The host sent settings ren can't read.";
        }
      } catch {
        result = "Couldn't reach ren.";
      }
      if (seq !== loadSeq) return;
      if (typeof result === "string") {
        batch(() => {
          setLoadError(result);
          setLoaded(true);
        });
        return;
      }
      batch(() => apply(result));
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const save = async (update: VoiceConfigUpdate): Promise<VoiceConfigView> => {
    const res = await doFetch(CONFIG_ENDPOINT, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(update),
    });
    if (!res.ok)
      throw new Error(await readJsonError(res, `Couldn't save voice settings (${res.status}).`));
    const view = parseVoiceConfigView(await res.json());
    if (!view) throw new Error("Couldn't read the saved voice settings.");
    apply(view);
    return view;
  };

  const test = async (request: VoiceTestRequest): Promise<VoiceTestResult> => {
    const result = await runTest(request);
    if (result.ok || result.code === "quota") void load();
    return result;
  };

  const runTest = async (request: VoiceTestRequest): Promise<VoiceTestResult> => {
    try {
      const res = await doFetch(TEST_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(request),
      });
      if (!res.ok)
        return { ok: false, error: await readJsonError(res, `The test failed (${res.status}).`) };
      const body = (await res.json()) as Record<string, unknown>;
      if (
        body.ok === true &&
        typeof body.model === "string" &&
        typeof body.latencyMs === "number"
      ) {
        return { ok: true, model: body.model, latencyMs: body.latencyMs };
      }
      const error = typeof body.error === "string" ? body.error : "The test failed.";
      return isGeminiFailureCode(body.code)
        ? { ok: false, error, code: body.code }
        : { ok: false, error };
    } catch {
      return { ok: false, error: "Couldn't reach ren." };
    }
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

let shared: VoiceConfigStore | null = null;

export function getVoiceConfigStore(): VoiceConfigStore {
  shared ??= createRoot(() => createVoiceConfigStore());
  return shared;
}
