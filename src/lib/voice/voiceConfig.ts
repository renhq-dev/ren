import { getActiveTranslator } from "../i18n/messages.ts";
import type {
  GeminiFailureCode,
  GeminiUpdate,
  GeminiView,
  VoiceConfigUpdate,
  VoiceConfigView,
  VoiceEngine,
  VoiceTestRequest,
  VoiceTestResult,
} from "../platform/edgeContract.ts";
import { readRecord } from "../records.ts";

export type {
  GeminiFailureCode,
  VoiceConfigUpdate,
  VoiceConfigView,
  VoiceEngine,
  VoiceTestRequest,
  VoiceTestResult,
};

const VOICE_ENGINES: readonly VoiceEngine[] = ["host", "gemini"];
export type VoiceChoice = VoiceEngine | "off";

export function voiceChoice(engine: VoiceEngine, hostDictation: boolean | null): VoiceChoice {
  return engine === "host" && hostDictation === false ? "off" : engine;
}
export const DEFAULT_GEMINI_MODEL = "gemini-transcribe-live-1";
const GEMINI_KEY_ENV = "GEMINI_API_KEY";
export const GEMINI_BILLING_URL = "https://aistudio.google.com/billing";
export const VOICE_ENGINE_LABELS: Readonly<Record<VoiceEngine, string>> = {
  get host() {
    return getActiveTranslator().t("composer.voice.engine.host");
  },
  get gemini() {
    return getActiveTranslator().t("composer.voice.engine.gemini");
  },
};
export const MAX_VOICE_CONFIG_BODY_BYTES = 16384;
const MAX_VOICE_KEY_LENGTH = 512;

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const KEY_RE = /^[\x21-\x7e]+$/;
const HINT_MIN_KEY_LENGTH = 8;

interface StoredGeminiConfig {
  apiKey?: string;
  model?: string;
}

export interface StoredVoiceConfig {
  engine: VoiceEngine;
  gemini?: StoredGeminiConfig;
}

const DEFAULT_VOICE_CONFIG: StoredVoiceConfig = { engine: "host" };

export function isGeminiFailureCode(value: unknown): value is GeminiFailureCode {
  return value === "quota" || value === "rate-limit";
}

export interface VoiceTarget {
  apiKey: string;
  model: string;
}

export type VoiceEnv = Readonly<Record<string, string | undefined>>;

function isVoiceEngine(value: unknown): value is VoiceEngine {
  return typeof value === "string" && (VOICE_ENGINES as readonly string[]).includes(value);
}

function validKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim();
  return key && key.length <= MAX_VOICE_KEY_LENGTH && KEY_RE.test(key) ? key : undefined;
}

function validModel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const model = value.trim();
  return MODEL_RE.test(model) ? model : undefined;
}

function storedGemini(raw: unknown): StoredGeminiConfig | undefined {
  const rec = readRecord(raw);
  if (!rec) return undefined;
  const out: StoredGeminiConfig = {};
  const apiKey = validKey(rec.apiKey);
  const model = validModel(rec.model);
  if (apiKey) out.apiKey = apiKey;
  if (model) out.model = model;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeStoredVoiceConfig(raw: unknown): StoredVoiceConfig {
  const rec = readRecord(raw);
  if (!rec) return { ...DEFAULT_VOICE_CONFIG };
  const out: StoredVoiceConfig = {
    engine: isVoiceEngine(rec.engine) ? rec.engine : DEFAULT_VOICE_CONFIG.engine,
  };
  const gemini = storedGemini(rec.gemini);
  if (gemini) out.gemini = gemini;
  return out;
}

function parseGeminiFields(raw: unknown): GeminiUpdate | null {
  const rec = readRecord(raw);
  if (!rec) return null;
  if (Object.keys(rec).some((key) => key !== "apiKey" && key !== "model")) return null;
  const out: GeminiUpdate = {};
  if (rec.apiKey !== undefined) {
    if (typeof rec.apiKey !== "string") return null;
    if (rec.apiKey.trim() === "") out.apiKey = "";
    else {
      const key = validKey(rec.apiKey);
      if (!key) return null;
      out.apiKey = key;
    }
  }
  if (rec.model !== undefined) {
    if (typeof rec.model !== "string") return null;
    if (rec.model.trim() === "") out.model = "";
    else {
      const model = validModel(rec.model);
      if (!model) return null;
      out.model = model;
    }
  }
  return out;
}

export function parseVoiceConfigUpdate(body: unknown): VoiceConfigUpdate | null {
  const rec = readRecord(body);
  if (!rec) return null;
  if (Object.keys(rec).some((key) => key !== "engine" && key !== "gemini")) return null;
  if (rec.engine !== undefined && !isVoiceEngine(rec.engine)) return null;
  const out: VoiceConfigUpdate = {};
  if (rec.engine !== undefined) out.engine = rec.engine;
  if (rec.gemini !== undefined) {
    const gemini = parseGeminiFields(rec.gemini);
    if (!gemini) return null;
    out.gemini = gemini;
  }
  return out;
}

export function applyVoiceConfigUpdate(
  current: StoredVoiceConfig,
  update: VoiceConfigUpdate,
): StoredVoiceConfig {
  const next: StoredVoiceConfig = { engine: update.engine ?? current.engine };
  const gemini: StoredGeminiConfig = { ...current.gemini };
  for (const field of ["apiKey", "model"] as const) {
    const value = update.gemini?.[field];
    if (value === undefined) continue;
    if (value === "" || (field === "model" && value === DEFAULT_GEMINI_MODEL)) delete gemini[field];
    else gemini[field] = value;
  }
  if (Object.keys(gemini).length > 0) next.gemini = gemini;
  return normalizeStoredVoiceConfig(next);
}

export function voiceKeyHint(key: string | undefined | null): string | undefined {
  return key && key.length >= HINT_MIN_KEY_LENGTH ? `…${key.slice(-4)}` : undefined;
}

export function redactVoiceConfig(
  stored: StoredVoiceConfig,
  env: VoiceEnv = {},
  outOfCredit = false,
): VoiceConfigView {
  const saved = stored.gemini?.apiKey;
  const fallback = saved ? undefined : validKey(env[GEMINI_KEY_ENV]);
  const key = saved ?? fallback;
  const gemini: GeminiView = {
    configured: Boolean(key),
    source: saved ? "saved" : fallback ? "env" : "none",
    model: stored.gemini?.model ?? DEFAULT_GEMINI_MODEL,
  };
  const hint = voiceKeyHint(key);
  if (hint) gemini.hint = hint;
  if (outOfCredit && key) gemini.outOfCredit = true;
  return { engine: stored.engine, gemini };
}

export const DEFAULT_VOICE_CONFIG_VIEW: VoiceConfigView = redactVoiceConfig(DEFAULT_VOICE_CONFIG);

export function parseVoiceConfigView(raw: unknown): VoiceConfigView | null {
  const rec = readRecord(raw);
  const gemini = readRecord(rec?.gemini);
  if (!rec || !isVoiceEngine(rec.engine)) return null;
  if (!gemini || typeof gemini.configured !== "boolean") return null;
  const view: GeminiView = {
    configured: gemini.configured,
    source: gemini.source === "saved" || gemini.source === "env" ? gemini.source : "none",
    model: typeof gemini.model === "string" && gemini.model ? gemini.model : DEFAULT_GEMINI_MODEL,
  };
  if (typeof gemini.hint === "string" && gemini.hint) view.hint = gemini.hint;
  if (gemini.outOfCredit === true) view.outOfCredit = true;
  return { engine: rec.engine, gemini: view };
}

export function usesGemini(view: VoiceConfigView): boolean {
  return view.engine === "gemini" && view.gemini.configured;
}

export function parseVoiceTestRequest(body: unknown): VoiceTestRequest | null {
  const fields = parseGeminiFields(body ?? {});
  if (!fields) return null;
  const out: VoiceTestRequest = {};
  if (fields.apiKey !== undefined) out.apiKey = fields.apiKey;
  if (fields.model) out.model = fields.model;
  return out;
}

export function resolveVoiceTarget(
  stored: StoredVoiceConfig,
  env: VoiceEnv,
  override: VoiceTestRequest = {},
): VoiceTarget | { error: string } {
  const saved =
    override.apiKey === undefined ? stored.gemini?.apiKey : override.apiKey || undefined;
  const apiKey = saved ?? validKey(env[GEMINI_KEY_ENV]);
  if (!apiKey) return { error: "Add a Gemini API key first." };
  return { apiKey, model: override.model ?? stored.gemini?.model ?? DEFAULT_GEMINI_MODEL };
}

function isValidVoiceModel(value: string): boolean {
  return MODEL_RE.test(value.trim());
}

export interface VoiceEdit {
  engine?: VoiceEngine;
  apiKey?: string;
  clearKey?: boolean;
  model?: string;
}

export const NO_VOICE_EDIT: VoiceEdit = {};

export type GeminiFieldsEdit = {
  [K in "apiKey" | "clearKey" | "model"]?: VoiceEdit[K] | undefined;
};

export function editGeminiFields(edit: VoiceEdit, patch: GeminiFieldsEdit): VoiceEdit {
  const next: VoiceEdit = { ...edit };
  if ("apiKey" in patch) {
    if (patch.apiKey === undefined) delete next.apiKey;
    else next.apiKey = patch.apiKey;
  }
  if ("clearKey" in patch) {
    if (patch.clearKey === undefined) delete next.clearKey;
    else next.clearKey = patch.clearKey;
  }
  if ("model" in patch) {
    if (patch.model === undefined) delete next.model;
    else next.model = patch.model;
  }
  return next;
}

export interface VoiceDraft {
  engine: VoiceEngine;
  apiKey: string;
  clearKey: boolean;
  model: string;
}

export function voiceDraft(view: VoiceConfigView, edit: VoiceEdit): VoiceDraft {
  return {
    engine: edit.engine ?? view.engine,
    apiKey: edit.apiKey ?? "",
    clearKey: edit.clearKey ?? false,
    model: edit.model ?? view.gemini.model,
  };
}

export function voiceUpdateFrom(view: VoiceConfigView, edit: VoiceEdit): VoiceConfigUpdate {
  const out: VoiceConfigUpdate = {};
  if (edit.engine !== undefined && edit.engine !== view.engine) out.engine = edit.engine;
  const gemini: GeminiUpdate = {};
  const typed = edit.apiKey?.trim();
  if (typed) gemini.apiKey = typed;
  else if (edit.clearKey && view.gemini.source === "saved") gemini.apiKey = "";
  if (edit.model !== undefined && edit.model.trim() !== view.gemini.model)
    gemini.model = edit.model.trim();
  if (Object.keys(gemini).length > 0) out.gemini = gemini;
  return out;
}

export function voiceDraftProblems(draft: VoiceDraft): {
  model: string | null;
  apiKey: string | null;
} {
  if (draft.engine !== "gemini") return { model: null, apiKey: null };
  const tr = getActiveTranslator();
  return {
    model:
      draft.model.trim() && !isValidVoiceModel(draft.model)
        ? tr.t("composer.voice.invalidModel")
        : null,
    apiKey:
      draft.apiKey.trim() && !validKey(draft.apiKey) ? tr.t("composer.voice.invalidApiKey") : null,
  };
}

export function voiceDraftProblem(draft: VoiceDraft): string | null {
  const problems = voiceDraftProblems(draft);
  return problems.model ?? problems.apiKey;
}

export function voiceTestRequest(draft: VoiceDraft): VoiceTestRequest {
  const request: VoiceTestRequest = {};
  const typed = draft.apiKey.trim();
  if (typed) request.apiKey = typed;
  else if (draft.clearKey) request.apiKey = "";
  request.model = draft.model.trim() || DEFAULT_GEMINI_MODEL;
  return request;
}

export function describeVoiceKey(view: VoiceConfigView, draft: VoiceDraft): string | null {
  const saved = view.gemini;
  const tr = getActiveTranslator();
  if (draft.apiKey.trim()) return null;
  if (draft.clearKey && saved.source === "saved") return tr.t("composer.voice.keyRemovedOnSave");
  if (saved.source === "saved") {
    return saved.hint
      ? tr.t("composer.voice.keySavedWithHint", { hint: saved.hint })
      : tr.t("composer.voice.keySaved");
  }
  if (saved.source === "env") {
    return tr.t("composer.voice.keyFromEnv", { envVar: GEMINI_KEY_ENV });
  }
  return null;
}

type GeminiKeyStatus = "no-key" | "out-of-credit";

export function geminiKeyStatus(view: VoiceConfigView, draft: VoiceDraft): GeminiKeyStatus | null {
  if (draft.apiKey.trim() || draft.clearKey) return null;
  if (!view.gemini.configured) return "no-key";
  return view.gemini.outOfCredit ? "out-of-credit" : null;
}
