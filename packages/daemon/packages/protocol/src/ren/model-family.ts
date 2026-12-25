import type { ModelFamilyRef } from "./instructions.js";

const CLAUDE_FAMILIES: Record<string, string> = {
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  fable: "Fable",
};

const GEMINI_SKIP = new Set(["latest", "preview", "exp", "experimental", "001", "002"]);

const titleCase = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function baseModelName(modelId: string): string {
  const last = modelId.split("/").at(-1) ?? modelId;
  return last
    .replace(/\[.*\]$/, "")
    .trim()
    .toLowerCase();
}

function claudeFamily(name: string): ModelFamilyRef | null {
  for (const token of name.split(/[-_.\s]+/)) {
    const label = Object.hasOwn(CLAUDE_FAMILIES, token) ? CLAUDE_FAMILIES[token] : undefined;
    if (label !== undefined) return { key: token, label };
  }
  return null;
}

function gptFamily(name: string): ModelFamilyRef | null {
  const match = /^gpt-(\d+)(?:[.-]|$)/.exec(name);
  return match ? { key: `gpt-${match[1]}`, label: `GPT-${match[1]}` } : null;
}

function geminiFamily(name: string): ModelFamilyRef | null {
  if (!name.startsWith("gemini-")) return null;
  const tokens = name
    .slice("gemini-".length)
    .split("-")
    .filter((token) => token && !/^\d[\d.]*$/.test(token) && !GEMINI_SKIP.has(token));
  if (tokens.length === 0 || tokens.includes("orchestrator")) return null;
  return { key: `gemini-${tokens.join("-")}`, label: `Gemini ${tokens.map(titleCase).join(" ")}` };
}

export function modelFamily(modelId: string | null | undefined): ModelFamilyRef | null {
  if (!modelId) return null;
  const name = baseModelName(modelId);
  if (!name) return null;
  return geminiFamily(name) ?? gptFamily(name) ?? claudeFamily(name);
}

export function familyLabel(key: string): string {
  const label = Object.hasOwn(CLAUDE_FAMILIES, key) ? CLAUDE_FAMILIES[key] : undefined;
  if (label !== undefined) return label;
  const gpt = /^gpt-(\d+)$/.exec(key);
  if (gpt) return `GPT-${gpt[1]}`;
  if (key.startsWith("gemini-"))
    return `Gemini ${key.slice("gemini-".length).split("-").map(titleCase).join(" ")}`;
  return key;
}
