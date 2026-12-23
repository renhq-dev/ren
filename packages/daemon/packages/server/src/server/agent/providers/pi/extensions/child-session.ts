import { open } from "node:fs/promises";
import { limitAgentTimelineItemContent } from "../../../agent-timeline-content.js";
import type { ProviderSubagentInputEvent } from "../../../provider-subagents/store.js";
import { PiHistoryMapper } from "../history-mapper.js";
import type { PiAgentMessage } from "../rpc-types.js";
import { extractTextFromToolResult, type PiToolResult } from "../tool-call-mapper.js";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS = 200;
const PI_THINKING_SUFFIX_RE = /:(?:off|minimal|low|medium|high|xhigh|max)$/i;

export function normalizePiSubagentModel(
  model: string | undefined,
  thinking?: string,
): string | undefined {
  const trimmed = readNonEmpty(model);
  if (!trimmed) return undefined;
  const explicitThinking = readNonEmpty(thinking);
  if (explicitThinking && trimmed.endsWith(`:${explicitThinking}`)) {
    const base = trimmed.slice(0, -(explicitThinking.length + 1)).trim();
    if (base) return base;
  }
  const stripped = trimmed.replace(PI_THINKING_SUFFIX_RE, "").trim();
  return stripped || trimmed;
}

export function outputFileFromToolResult(result: PiToolResult): string | undefined {
  return extractTextFromToolResult(result)?.match(/^Output file:\s*(\S+)$/m)?.[1];
}

/** Reads a finished child transcript once, up to `maxBytes`. */
export function mapPiChildSession(
  id: string,
  file: string,
  maxBytes = MAX_BYTES,
): Promise<ProviderSubagentInputEvent[]> {
  return new PiChildSessionFollower(id, file, maxBytes).readNew();
}

function readNonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function combinePiModel(provider: unknown, model: unknown): string | undefined {
  const modelId = readNonEmpty(model);
  if (!modelId) return undefined;
  const providerId = readNonEmpty(provider);
  if (providerId && !modelId.startsWith(`${providerId}/`)) {
    return `${providerId}/${modelId}`;
  }
  return modelId;
}

function extractChildEntryModel(entry: Record<string, unknown>): string | undefined {
  if (entry.type === "model_change") {
    return combinePiModel(entry.provider, entry.modelId);
  }
  if (entry.type === "custom" && entry.customType === "pi-subagents_launch_metadata") {
    const data = entry.data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      return normalizePiSubagentModel(readNonEmpty(record.model), readNonEmpty(record.thinking));
    }
    return undefined;
  }
  const message = entry.message;
  if (
    message &&
    typeof message === "object" &&
    !Array.isArray(message) &&
    (message as Record<string, unknown>).role === "assistant"
  ) {
    return combinePiModel(
      (message as Record<string, unknown>).provider,
      (message as Record<string, unknown>).model,
    );
  }
  return undefined;
}

async function mapChildLine(
  mapper: PiHistoryMapper,
  id: string,
  line: string,
): Promise<{
  model?: string;
  timestamp?: string;
  timeline: ProviderSubagentInputEvent[];
}> {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { timeline: [] };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { timeline: [] };
  const entry = raw as Record<string, unknown> & { message?: PiAgentMessage; timestamp?: string };
  const timestamp = readNonEmpty(entry.timestamp);
  const model = extractChildEntryModel(entry);
  if (!entry.message || typeof entry.message !== "object" || !("role" in entry.message)) {
    return { model, timestamp, timeline: [] };
  }
  const timeline = (await mapper.mapMessages([entry.message])).flatMap((mapped) =>
    mapped.type === "timeline"
      ? [
          {
            type: "timeline" as const,
            id,
            item: limitAgentTimelineItemContent(mapped.item),
            ...(timestamp ? { timestamp } : {}),
          },
        ]
      : [],
  );
  return { model, timestamp, timeline };
}

/** Incrementally reads one append-only child transcript. A partial JSONL row is held until newline. */
export class PiChildSessionFollower {
  private offset = 0;
  private pending = Buffer.alloc(0);
  private readonly mapper = new PiHistoryMapper("pi");
  private items = 0;
  private lastModel: string | null = null;
  private readonly maxBytes: number;

  constructor(
    private readonly id: string,
    private readonly file: string,
    maxBytes = MAX_BYTES,
  ) {
    this.maxBytes = Math.min(maxBytes, MAX_BYTES);
  }

  async readNew(): Promise<ProviderSubagentInputEvent[]> {
    if (this.offset >= this.maxBytes || this.items >= MAX_ITEMS) return [];
    try {
      const handle = await open(this.file, "r");
      try {
        const size = Math.min((await handle.stat()).size, this.maxBytes) - this.offset;
        if (size <= 0) return [];
        const buffer = Buffer.alloc(size);
        const { bytesRead } = await handle.read(buffer, 0, size, this.offset);
        this.offset += bytesRead;
        const data = Buffer.concat([this.pending, buffer.subarray(0, bytesRead)]);
        const lastNewline = data.lastIndexOf(10);
        if (lastNewline < 0) {
          this.pending = data;
          return [];
        }
        this.pending = data.subarray(lastNewline + 1);
        const events: ProviderSubagentInputEvent[] = [];
        for (const line of data.subarray(0, lastNewline).toString("utf8").split("\n")) {
          if (this.items >= MAX_ITEMS) break;
          const mapped = await mapChildLine(this.mapper, this.id, line);
          if (mapped.model && mapped.model !== this.lastModel) {
            this.lastModel = mapped.model;
            events.push({
              type: "upsert",
              id: this.id,
              model: mapped.model,
              ...(mapped.timestamp ? { timestamp: mapped.timestamp } : {}),
            });
          }
          const timeline = mapped.timeline.slice(0, MAX_ITEMS - this.items);
          this.items += timeline.length;
          events.push(...timeline);
        }
        return events;
      } finally {
        await handle.close();
      }
    } catch {
      return [];
    }
  }
}
