import { isRecord } from "./records.js";

export const INSTRUCTIONS_PLUGIN_ID = "ren-instructions";
export const MAX_INSTRUCTIONS = 4000;
const APPLIED_LIMIT = 300;

export type InstructionsScope = "harness" | "family" | "model";

export interface InstructionsEntry {
  text: string;
  updatedAt: string;
}

type InstructionsTable = Record<string, InstructionsEntry>;

export interface InstructionsFile {
  harnesses: InstructionsTable;
  families: InstructionsTable;
  models: InstructionsTable;
}

export type InstructionsChange =
  | { scope: InstructionsScope; key: string; text: string }
  | { scope: InstructionsScope; key: string; remove: true };

export interface AppliedOpen {
  provider: string;
  at: string;
}

export type AppliedOpens = Record<string, AppliedOpen>;

export interface ModelFamilyRef {
  key: string;
  label: string;
}

export interface InstructionLayer {
  scope: InstructionsScope;
  key: string;
  text: string;
}

const SCOPE_TABLE: Record<InstructionsScope, keyof InstructionsFile> = {
  harness: "harnesses",
  family: "families",
  model: "models",
};

const MAX_KEY_LENGTH = 200;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const emptyInstructions = (): InstructionsFile => ({
  harnesses: {},
  families: {},
  models: {},
});

const isKey = (key: unknown): key is string =>
  typeof key === "string" &&
  key.trim().length > 0 &&
  key.length <= MAX_KEY_LENGTH &&
  !FORBIDDEN_KEYS.has(key);

function parseTable(raw: unknown): InstructionsTable {
  if (!isRecord(raw)) return {};
  const table: InstructionsTable = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isKey(key) || !isRecord(value)) continue;
    const { text, updatedAt } = value;
    if (typeof text !== "string" || text.length > MAX_INSTRUCTIONS) continue;
    table[key] = { text, updatedAt: typeof updatedAt === "string" ? updatedAt : "" };
  }
  return table;
}

export function parseInstructionsFile(raw: unknown): InstructionsFile {
  if (!isRecord(raw)) return emptyInstructions();
  return {
    harnesses: parseTable(raw.harnesses),
    families: parseTable(raw.families),
    models: parseTable(raw.models),
  };
}

export function parseInstructionsChange(raw: unknown): InstructionsChange | null {
  if (!isRecord(raw)) return null;
  const { scope, key } = raw;
  if (scope !== "harness" && scope !== "family" && scope !== "model") return null;
  if (!isKey(key)) return null;
  if (raw.remove === true) return { scope, key, remove: true };
  if (typeof raw.text !== "string" || raw.text.length > MAX_INSTRUCTIONS) return null;
  return { scope, key, text: raw.text };
}

export function applyInstructionsChange(
  file: InstructionsFile,
  change: InstructionsChange,
  now: string,
): InstructionsFile {
  const raw: unknown = change;
  if (!isRecord(raw) || typeof raw.scope !== "string" || !Object.hasOwn(SCOPE_TABLE, raw.scope)) {
    return file;
  }
  const scope = raw.scope as InstructionsScope;
  if (!isKey(raw.key)) return file;
  const tableName = SCOPE_TABLE[scope];
  const table: InstructionsTable = {};
  for (const [key, entry] of Object.entries(file[tableName])) {
    if (isKey(key)) table[key] = entry;
  }
  if (raw.remove === true) {
    delete table[raw.key];
  } else {
    if (typeof raw.text !== "string" || raw.text.length > MAX_INSTRUCTIONS) return file;
    if (scope === "harness" && !raw.text.trim()) {
      delete table[raw.key];
    } else {
      table[raw.key] = { text: raw.text, updatedAt: typeof now === "string" ? now : "" };
    }
  }
  return { ...file, [tableName]: table };
}

export function instructionsEntry(
  file: InstructionsFile,
  scope: InstructionsScope,
  key: string,
): InstructionsEntry | null {
  if (!Object.hasOwn(SCOPE_TABLE, scope)) return null;
  const table = file[SCOPE_TABLE[scope]];
  return Object.hasOwn(table, key) ? (table[key] ?? null) : null;
}

const textOf = (table: InstructionsTable, key: string | null | undefined) => {
  const entry = key && Object.hasOwn(table, key) ? table[key] : undefined;
  const text = entry ? entry.text.trim() : "";
  return text || null;
};

export function resolveLayers(
  file: InstructionsFile,
  harness: string,
  model: string | null,
  familyOf: (model: string) => ModelFamilyRef | null,
): InstructionLayer[] {
  const layers: InstructionLayer[] = [];
  const harnessText = textOf(file.harnesses, harness);
  if (harnessText) layers.push({ scope: "harness", key: harness, text: harnessText });
  if (!model) return layers;
  const family = familyOf(model);
  if (family) {
    const familyText = textOf(file.families, family.key);
    if (familyText) layers.push({ scope: "family", key: family.key, text: familyText });
    return layers;
  }
  const modelText = textOf(file.models, model);
  if (modelText) layers.push({ scope: "model", key: model, text: modelText });
  return layers;
}

export function parseAppliedOpens(raw: unknown): AppliedOpens {
  if (!isRecord(raw)) return {};
  const opens: AppliedOpens = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!isKey(id) || !isRecord(value)) continue;
    const { provider, at } = value;
    if (typeof provider !== "string" || typeof at !== "string") continue;
    opens[id] = { provider, at };
  }
  return opens;
}

export function recordAppliedOpen(
  opens: AppliedOpens,
  threadId: string,
  open: AppliedOpen,
  limit = APPLIED_LIMIT,
): AppliedOpens {
  if (!isKey(threadId)) return opens;
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  const next: AppliedOpens = {};
  for (const [id, entry] of Object.entries(opens)) {
    if (isKey(id)) next[id] = entry;
  }
  next[threadId] = open;
  const entries = Object.entries(next)
    .sort(([, a], [, b]) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, cap);
  return Object.fromEntries(entries);
}
