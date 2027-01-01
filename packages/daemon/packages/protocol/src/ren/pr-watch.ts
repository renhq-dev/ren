import type { z } from "zod";
import type {
  CheckBriefSchema,
  CheckStateSchema,
  PrActivityTypeSchema,
  PrStateSchema,
  PrStatusSchema,
  TargetBriefSchema,
  WakeEventSchema,
  WakeViewSchema,
  WatchedStatusSchema,
  WatchViewSchema,
  WatchSnapshotSchema,
} from "./pr-watch-schemas.js";
import { WAKE_EVENTS, END_REASONS } from "./plugin-rpc-values.js";

export { WAKE_EVENTS, END_REASONS };

export const PR_WATCH_PLUGIN_ID = "ren-pr-watch";

export type WakeEventKind = (typeof WAKE_EVENTS)[number];

export type EndReason = (typeof END_REASONS)[number];

export type CheckState = z.infer<typeof CheckStateSchema>;
export type PrState = z.infer<typeof PrStateSchema>;
export type PrActivityType = z.infer<typeof PrActivityTypeSchema>;
export type TargetBrief = z.infer<typeof TargetBriefSchema>;
export type CheckBrief = z.infer<typeof CheckBriefSchema>;
export type WakeEvent = z.infer<typeof WakeEventSchema>;
export type PrStatus = z.infer<typeof PrStatusSchema>;
export type WakeView = z.infer<typeof WakeViewSchema>;
export type WatchedStatus = z.infer<typeof WatchedStatusSchema>;
export type WatchView = z.infer<typeof WatchViewSchema>;

export type PrRef = Pick<EventRef, "repo" | "number">;

export type EventRef = Pick<WakeEvent, "repo" | "number" | "title">;

export type WatchSnapshot = z.infer<typeof WatchSnapshotSchema>;

const MESSAGE_PREFIX = "pr-watch:";

export function wakeMessageId(watchId: string, seq: number): string {
  return `${MESSAGE_PREFIX}${watchId}:${seq}`;
}

export function parseWakeMessageId(
  messageId: string | null | undefined,
): { watchId: string; seq: number } | null {
  if (typeof messageId !== "string" || !messageId.startsWith(MESSAGE_PREFIX)) return null;
  const sep = messageId.lastIndexOf(":");
  if (sep <= MESSAGE_PREFIX.length) return null;
  const watchId = messageId.slice(MESSAGE_PREFIX.length, sep);
  if (/[\r\n]/.test(watchId)) return null;
  const seqRaw = messageId.slice(sep + 1);
  if (!/^[1-9]\d*$/.test(seqRaw)) return null;
  const seq = Number(seqRaw);
  return Number.isSafeInteger(seq) ? { watchId, seq } : null;
}

export function prWatchWorkId(watchId: string, prUrl: string): string {
  return `${watchId}:${prUrl}`;
}
