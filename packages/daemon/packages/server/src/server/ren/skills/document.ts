import { isRecord } from "@ren/protocol/ren/records";
import { parse } from "yaml";

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/;

export interface SkillDocument {
  name: string | null;
  description: string;
  modelInvocable: boolean;
  userInvocable: boolean;
  body: string;
}

function readLines(block: string): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const line of block.split(/\r?\n/)) {
    const match = /^([\w-]+):\s*(.+?)\s*$/.exec(line);
    const key = match?.[1];
    const value = match?.[2];
    if (key && value !== undefined) fields.set(key, value.replace(/^(['"])(.*)\1$/, "$2"));
  }
  return fields;
}

function readFields(block: string): Map<string, unknown> {
  try {
    const parsed: unknown = parse(block);
    if (isRecord(parsed)) return new Map(Object.entries(parsed));
  } catch {
    return readLines(block);
  }
  return new Map();
}

const isFlag = (value: unknown, expected: boolean): boolean => {
  if (typeof value === "boolean") return value === expected;
  if (typeof value === "string") return value.trim().toLowerCase() === String(expected);
  return false;
};

const text = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

export function parseSkillDocument(source: string): SkillDocument {
  const match = FRONT_MATTER.exec(source);
  const fields = match ? readFields(match.at(1) ?? "") : new Map<string, unknown>();
  return {
    name: text(fields.get("name")) || null,
    description: text(fields.get("description")),
    modelInvocable: !isFlag(fields.get("disable-model-invocation"), true),
    userInvocable: !isFlag(fields.get("user-invocable"), false),
    body: (match ? source.slice(match[0].length) : source).trim(),
  };
}
