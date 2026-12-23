import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeJsonAtomic } from "../json-file.js";

export const ANTIGRAVITY_API_CLI_DIR = "antigravity-cli-api";

export function antigravityApiSettingsFile(home = homedir()): string {
  return join(home, ".gemini", "antigravity-cli", ANTIGRAVITY_API_CLI_DIR, "settings.json");
}

async function readSettings(file: string): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return {};
    throw new Error(`Couldn't read ${file}${code ? ` (${code})` : ""}.`, { cause: error });
  }
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Couldn't update ${file}. It isn't valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Couldn't update ${file}. It isn't a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

export async function useGeminiForApiKey(file = antigravityApiSettingsFile()): Promise<void> {
  const current = await readSettings(file);
  if (current.modelProvider === "gemini") return;
  await writeJsonAtomic(file, { ...current, modelProvider: "gemini" }, 0o644);
}
