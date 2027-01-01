import { getActiveTranslator } from "../i18n/messages.ts";
import type {
  GeminiFailureCode,
  GeminiUpdate,
  GeminiView,
  DictationConfigUpdate,
  DictationConfigView,
  DictationEngine,
  DictationTestRequest,
  DictationTestResult,
} from "../platform/edgeContract.ts";
import { asRecord } from "../../../packages/daemon/packages/protocol/src/ren/records.ts";

export type {
  GeminiFailureCode,
  DictationConfigUpdate,
  DictationConfigView,
  DictationEngine,
  DictationTestRequest,
  DictationTestResult,
};

const DICTATION_ENGINES: readonly DictationEngine[] = ["host", "gemini"];
export type DictationChoice = DictationEngine | "off";

export function dictationChoice(
  engine: DictationEngine,
  hostDictation: boolean | null,
): DictationChoice {
  return engine === "host" && hostDictation === false ? "off" : engine;
}
export const DEFAULT_GEMINI_MODEL = "gemini-transcribe-live-1";
const GEMINI_KEY_ENV = "GEMINI_API_KEY";
export const GEMINI_BILLING_URL = "https://aistudio.google.com/billing";
export const DICTATION_ENGINE_LABELS: Readonly<Record<DictationEngine, string>> = {
  get host() {
    return getActiveTranslator().t("composer.dictation.engine.host");
  },
  get gemini() {
    return getActiveTranslator().t("composer.dictation.engine.gemini");
  },
};
export const MAX_DICTATION_CONFIG_BODY_BYTES = 16384;
const MAX_DICTATION_KEY_LENGTH = 512;

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const KEY_RE = /^[\x21-\x7e]+$/;
const HINT_MIN_KEY_LENGTH = 8;

type StoredGeminiConfig = Partial<DictationTarget>;

export interface StoredDictationConfig {
  engine: DictationEngine;
  gemini?: StoredGeminiConfig;
}

const DEFAULT_DICTATION_CONFIG: StoredDictationConfig = { engine: "host" };

export function isGeminiFailureCode(value: unknown): value is GeminiFailureCode {
  return value === "quota" || value === "rate-limit";
}

export interface DictationTarget {
  apiKey: string;
  model: string;
}

export type DictationEnv = Readonly<Record<string, string | undefined>>;

function isDictationEngine(value: unknown): value is DictationEngine {
  return typeof value === "string" && (DICTATION_ENGINES as readonly string[]).includes(value);
}

function validKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim();
  return key && key.length <= MAX_DICTATION_KEY_LENGTH && KEY_RE.test(key) ? key : undefined;
}

function validModel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const model = value.trim();
  return MODEL_RE.test(model) ? model : undefined;
}

function storedGemini(raw: unknown): StoredGeminiConfig | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const out: StoredGeminiConfig = {};
  const apiKey = validKey(rec.apiKey);
  const model = validModel(rec.model);
  if (apiKey) out.apiKey = apiKey;
  if (model) out.model = model;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeStoredDictationConfig(raw: unknown): StoredDictationConfig {
  const rec = asRecord(raw);
  if (!rec) return { ...DEFAULT_DICTATION_CONFIG };
  const out: StoredDictationConfig = {
    engine: isDictationEngine(rec.engine) ? rec.engine : DEFAULT_DICTATION_CONFIG.engine,
  };
  const gemini = storedGemini(rec.gemini);
  if (gemini) out.gemini = gemini;
  return out;
}

function parseGeminiFields(raw: unknown): GeminiUpdate | null {
  const rec = asRecord(raw);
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

export function parseDictationConfigUpdate(body: unknown): DictationConfigUpdate | null {
  const rec = asRecord(body);
  if (!rec) return null;
  if (Object.keys(rec).some((key) => key !== "engine" && key !== "gemini")) return null;
  if (rec.engine !== undefined && !isDictationEngine(rec.engine)) return null;
  const out: DictationConfigUpdate = {};
  if (rec.engine !== undefined) out.engine = rec.engine;
  if (rec.gemini !== undefined) {
    const gemini = parseGeminiFields(rec.gemini);
    if (!gemini) return null;
    out.gemini = gemini;
  }
  return out;
}

export function applyDictationConfigUpdate(
  current: StoredDictationConfig,
  update: DictationConfigUpdate,
): StoredDictationConfig {
  const next: StoredDictationConfig = { engine: update.engine ?? current.engine };
  const gemini: StoredGeminiConfig = { ...current.gemini };
  for (const field of ["apiKey", "model"] as const) {
    const value = update.gemini?.[field];
    if (value === undefined) continue;
    if (value === "" || (field === "model" && value === DEFAULT_GEMINI_MODEL)) delete gemini[field];
    else gemini[field] = value;
  }
  if (Object.keys(gemini).length > 0) next.gemini = gemini;
  return normalizeStoredDictationConfig(next);
}

export function dictationKeyHint(key: string | undefined | null): string | undefined {
  return key && key.length >= HINT_MIN_KEY_LENGTH ? `…${key.slice(-4)}` : undefined;
}

export function redactDictationConfig(
  stored: StoredDictationConfig,
  env: DictationEnv = {},
  outOfCredit = false,
): DictationConfigView {
  const saved = stored.gemini?.apiKey;
  const fallback = saved ? undefined : validKey(env[GEMINI_KEY_ENV]);
  const key = saved ?? fallback;
  const gemini: GeminiView = {
    configured: Boolean(key),
    source: saved ? "saved" : fallback ? "env" : "none",
    model: stored.gemini?.model ?? DEFAULT_GEMINI_MODEL,
  };
  const hint = dictationKeyHint(key);
  if (hint) gemini.hint = hint;
  if (outOfCredit && key) gemini.outOfCredit = true;
  return { engine: stored.engine, gemini };
}

export const DEFAULT_DICTATION_CONFIG_VIEW: DictationConfigView =
  redactDictationConfig(DEFAULT_DICTATION_CONFIG);

export function parseDictationConfigView(raw: unknown): DictationConfigView | null {
  const rec = asRecord(raw);
  const gemini = asRecord(rec?.gemini);
  if (!rec || !isDictationEngine(rec.engine)) return null;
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

export function usesGemini(view: DictationConfigView): boolean {
  return view.engine === "gemini" && view.gemini.configured;
}

export function parseDictationTestRequest(body: unknown): DictationTestRequest | null {
  const fields = parseGeminiFields(body ?? {});
  if (!fields) return null;
  const out: DictationTestRequest = {};
  if (fields.apiKey !== undefined) out.apiKey = fields.apiKey;
  if (fields.model) out.model = fields.model;
  return out;
}

export function resolveDictationTarget(
  stored: StoredDictationConfig,
  env: DictationEnv,
  override: DictationTestRequest = {},
): DictationTarget | { error: string } {
  const saved =
    override.apiKey === undefined ? stored.gemini?.apiKey : override.apiKey || undefined;
  const apiKey = saved ?? validKey(env[GEMINI_KEY_ENV]);
  if (!apiKey) return { error: "Add a Gemini API key first." };
  return { apiKey, model: override.model ?? stored.gemini?.model ?? DEFAULT_GEMINI_MODEL };
}

function isValidDictationModel(value: string): boolean {
  return MODEL_RE.test(value.trim());
}

export type DictationEdit = Partial<DictationDraft>;

export const NO_DICTATION_EDIT: DictationEdit = {};

export type GeminiFieldsEdit = {
  [K in Exclude<keyof DictationEdit, "engine">]?: DictationEdit[K] | undefined;
};

export function editGeminiFields(edit: DictationEdit, patch: GeminiFieldsEdit): DictationEdit {
  const next: DictationEdit = { ...edit };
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

export interface DictationDraft extends DictationTarget {
  engine: DictationEngine;
  clearKey: boolean;
}

export function dictationDraft(view: DictationConfigView, edit: DictationEdit): DictationDraft {
  return {
    engine: edit.engine ?? view.engine,
    apiKey: edit.apiKey ?? "",
    clearKey: edit.clearKey ?? false,
    model: edit.model ?? view.gemini.model,
  };
}

export function dictationUpdateFrom(
  view: DictationConfigView,
  edit: DictationEdit,
): DictationConfigUpdate {
  const out: DictationConfigUpdate = {};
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

export function dictationDraftProblems(draft: DictationDraft): {
  model: string | null;
  apiKey: string | null;
} {
  if (draft.engine !== "gemini") return { model: null, apiKey: null };
  const tr = getActiveTranslator();
  return {
    model:
      draft.model.trim() && !isValidDictationModel(draft.model)
        ? tr.t("composer.dictation.invalidModel")
        : null,
    apiKey:
      draft.apiKey.trim() && !validKey(draft.apiKey)
        ? tr.t("composer.dictation.invalidApiKey")
        : null,
  };
}

export function dictationDraftProblem(draft: DictationDraft): string | null {
  const problems = dictationDraftProblems(draft);
  return problems.model ?? problems.apiKey;
}

export function dictationTestRequest(draft: DictationDraft): DictationTestRequest {
  const request: DictationTestRequest = {};
  const typed = draft.apiKey.trim();
  if (typed) request.apiKey = typed;
  else if (draft.clearKey) request.apiKey = "";
  request.model = draft.model.trim() || DEFAULT_GEMINI_MODEL;
  return request;
}

export function describeDictationKey(
  view: DictationConfigView,
  draft: DictationDraft,
): string | null {
  const saved = view.gemini;
  const tr = getActiveTranslator();
  if (draft.apiKey.trim()) return null;
  if (draft.clearKey && saved.source === "saved")
    return tr.t("composer.dictation.keyRemovedOnSave");
  if (saved.source === "saved") {
    return saved.hint
      ? tr.t("composer.dictation.keySavedWithHint", { hint: saved.hint })
      : tr.t("composer.dictation.keySaved");
  }
  if (saved.source === "env") {
    return tr.t("composer.dictation.keyFromEnv", { envVar: GEMINI_KEY_ENV });
  }
  return null;
}

type GeminiKeyStatus = "no-key" | "out-of-credit";

export function geminiKeyStatus(
  view: DictationConfigView,
  draft: DictationDraft,
): GeminiKeyStatus | null {
  if (draft.apiKey.trim() || draft.clearKey) return null;
  if (!view.gemini.configured) return "no-key";
  return view.gemini.outOfCredit ? "out-of-credit" : null;
}
