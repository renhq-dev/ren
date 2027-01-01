import { readFileSync } from "node:fs";
import fsp from "node:fs/promises";

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function readJsonFileSync(file: string): unknown {
  try {
    return parseJson(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export async function readJsonFile(file: string): Promise<unknown> {
  return fsp.readFile(file, "utf8").then(parseJson, () => null);
}

function hasField(value: unknown, key: string): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, key)
  );
}

export function field(value: unknown, key: string): string {
  let current = value;
  for (const part of key.split(".")) {
    if (!hasField(current, part)) return "";
    current = current[part];
  }
  if (typeof current === "string") return current;
  return typeof current === "number" || typeof current === "boolean" ? String(current) : "";
}
