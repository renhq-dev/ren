import { homedir } from "node:os";
import type { RenApi } from "@ren/client";
import type { ProviderSnapshotEntry } from "./curated-models.js";
import { SKIPPED_STATUS, type WarmHelper } from "./warm-helper.js";

const SAFE_MODE_PREFERENCE = ["plan", "read-only", "default"] as const;

export interface HelperCandidate {
  provider: string;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
}

interface JsonHelperRequest<T> {
  feature: string;
  title: string;
  candidate: HelperCandidate;
  systemPrompt: string;
  style?: string;
  schema: Record<string, unknown>;
  prompt: string;
  parse: (raw: string | null) => T | null;
}

export function describeCandidate(candidate: HelperCandidate): string {
  return candidate.model ? `${candidate.provider}/${candidate.model}` : candidate.provider;
}

export function selectSafeModeId(entry: ProviderSnapshotEntry | undefined): string | undefined {
  const modes = entry?.modes ?? [];
  return SAFE_MODE_PREFERENCE.find((preferred) => modes.some((mode) => mode.id === preferred));
}

export function readJsonReply<T>(
  raw: string | null | undefined,
  read: (value: unknown) => T | null,
): T | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1];
  const braced = trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1);
  for (const text of [fenced, trimmed, braced]) {
    if (!text) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    const result = read(value);
    if (result !== null) return result;
  }
  return null;
}

export async function runJsonHelper<T>(
  ren: RenApi,
  helper: WarmHelper,
  request: JsonHelperRequest<T>,
  signal: AbortSignal,
): Promise<T | null> {
  const { feature, candidate, systemPrompt, style = "", parse } = request;
  const provider = describeCandidate(candidate);
  const { modeId, thinkingOptionId } = candidate;
  const result = await helper.run(
    ren,
    {
      key: JSON.stringify([provider, modeId, thinkingOptionId, style]),
      provider,
      modeId,
      thinkingOptionId,
      systemPrompt,
      cwd: homedir(),
      title: request.title,
      metadata: { "ren.helper": feature },
      outputSchema: request.schema,
    },
    request.prompt,
    signal,
    (raw) => parse(raw) !== null,
  );
  if (!result || result.status === SKIPPED_STATUS) return null;
  if (result.status !== "idle") {
    console.error(
      `[ren-${feature}] ${provider} ended with status=${result.status}: ${result.error ?? "no output"}`,
    );
    return null;
  }
  return parse(result.lastMessage);
}
