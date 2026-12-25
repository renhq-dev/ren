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

function readLines(block: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const line of block.split(/\r?\n/)) {
    const match = /^([\w-]+):\s*(.+?)\s*$/.exec(line);
    const key = match?.[1];
    const value = match?.[2];
    if (key && value !== undefined) fields[key] = value.replace(/^(['"])(.*)\1$/, "$2");
  }
  return fields;
}

function readFields(block: string): Record<string, unknown> {
  try {
    const parsed: unknown = parse(block);
    if (isRecord(parsed)) return parsed;
  } catch {
    return readLines(block);
  }
  return {};
}

const text = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

export function parseSkillDocument(source: string): SkillDocument {
  const match = FRONT_MATTER.exec(source);
  const fields = match ? readFields(match.at(1) ?? "") : {};
  return {
    name: text(fields.name) || null,
    description: text(fields.description),
    modelInvocable: String(fields["disable-model-invocation"]) !== "true",
    userInvocable: String(fields["user-invocable"]) !== "false",
    body: (match ? source.slice(match[0].length) : source).trim(),
  };
}
