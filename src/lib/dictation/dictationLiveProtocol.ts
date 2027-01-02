import type { GeminiFailureCode } from "./dictationConfig";
import {
  EDGE_WS_ROUTES,
  parseEdgeErrorParams,
  parseDictationLiveErrorReason,
  type EdgeErrorParams,
  type DictationLiveErrorReason,
} from "../platform/edgeContract.ts";
import { asRecord } from "../../../packages/daemon/packages/protocol/src/ren/records.ts";

export const DICTATION_LIVE_PATH = EDGE_WS_ROUTES.voiceLive.path;
export const DICTATION_LIVE_SAMPLE_RATE = 16000;
export const DICTATION_LIVE_AUDIO_FORMAT = `audio/pcm;rate=${DICTATION_LIVE_SAMPLE_RATE}`;
const MAX_DICTATION_LIVE_TEXT = 100000;
const MAX_DICTATION_LIVE_ERROR = 300;

export type DictationLiveServerMessage =
  | { type: "ready" }
  | { type: "pong" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  | {
      type: "error";
      message: string;
      code?: GeminiFailureCode;
      reason?: DictationLiveErrorReason;
      params?: EdgeErrorParams;
    };

type DictationLiveClientMessage = { type: "finish" } | { type: "cancel" } | { type: "ping" };

function parseJson(raw: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function parseDictationLiveServerMessage(raw: string): DictationLiveServerMessage | null {
  const rec = parseJson(raw);
  if (!rec) return null;
  if (rec.type === "ready") return { type: "ready" };
  if (rec.type === "pong") return { type: "pong" };
  if ((rec.type === "partial" || rec.type === "final") && typeof rec.text === "string") {
    return { type: rec.type, text: rec.text.slice(0, MAX_DICTATION_LIVE_TEXT) };
  }
  if (rec.type === "error" && typeof rec.message === "string") {
    const message = rec.message.slice(0, MAX_DICTATION_LIVE_ERROR);
    const code = rec.code === "quota" || rec.code === "rate-limit" ? rec.code : null;
    const reason = parseDictationLiveErrorReason(rec.reason);
    const params = reason ? parseEdgeErrorParams(rec.params) : undefined;
    return {
      type: "error",
      message,
      ...(code ? { code } : {}),
      ...(reason ? { reason } : {}),
      ...(params ? { params } : {}),
    };
  }
  return null;
}

export function parseDictationLiveClientMessage(raw: string): DictationLiveClientMessage | null {
  const rec = parseJson(raw);
  return rec?.type === "finish" || rec?.type === "cancel" || rec?.type === "ping"
    ? { type: rec.type }
    : null;
}

const SPACE_EDGE_RE = /^\s|\s$/;
const ATTACHED_START_RE = /^[,.;:!?…%)\]}>”’]/;

export function joinTranscript(parts: readonly string[]): string {
  let out = "";
  for (const part of parts) {
    if (!part.trim()) continue;
    const glue =
      out &&
      !SPACE_EDGE_RE.test(out.slice(-1)) &&
      !SPACE_EDGE_RE.test(part.charAt(0)) &&
      !ATTACHED_START_RE.test(part)
        ? " "
        : "";
    out += glue + part;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, MAX_DICTATION_LIVE_TEXT);
}
