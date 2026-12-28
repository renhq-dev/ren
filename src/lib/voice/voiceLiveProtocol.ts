import type { GeminiFailureCode } from "./voiceConfig";
import {
  EDGE_WS_ROUTES,
  parseEdgeErrorParams,
  parseVoiceLiveErrorReason,
  type EdgeErrorParams,
  type VoiceLiveErrorReason,
} from "../platform/edgeContract.ts";
import { asRecord } from "../../../packages/daemon/packages/protocol/src/ren/records.ts";

export const VOICE_LIVE_PATH = EDGE_WS_ROUTES.voiceLive.path;
export const VOICE_LIVE_SAMPLE_RATE = 16000;
export const VOICE_LIVE_AUDIO_FORMAT = `audio/pcm;rate=${VOICE_LIVE_SAMPLE_RATE}`;
const MAX_VOICE_LIVE_TEXT = 100000;
const MAX_VOICE_LIVE_ERROR = 300;

export type VoiceLiveServerMessage =
  | { type: "ready" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  | {
      type: "error";
      message: string;
      code?: GeminiFailureCode;
      reason?: VoiceLiveErrorReason;
      params?: EdgeErrorParams;
    };

type VoiceLiveClientMessage = { type: "finish" } | { type: "cancel" };

function parseJson(raw: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function parseVoiceLiveServerMessage(raw: string): VoiceLiveServerMessage | null {
  const rec = parseJson(raw);
  if (!rec) return null;
  if (rec.type === "ready") return { type: "ready" };
  if ((rec.type === "partial" || rec.type === "final") && typeof rec.text === "string") {
    return { type: rec.type, text: rec.text.slice(0, MAX_VOICE_LIVE_TEXT) };
  }
  if (rec.type === "error" && typeof rec.message === "string") {
    const message = rec.message.slice(0, MAX_VOICE_LIVE_ERROR);
    const code = rec.code === "quota" || rec.code === "rate-limit" ? rec.code : null;
    const reason = parseVoiceLiveErrorReason(rec.reason);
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

export function parseVoiceLiveClientMessage(raw: string): VoiceLiveClientMessage | null {
  const rec = parseJson(raw);
  return rec?.type === "finish" || rec?.type === "cancel" ? { type: rec.type } : null;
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
  return out.replace(/\s+/g, " ").trim().slice(0, MAX_VOICE_LIVE_TEXT);
}
