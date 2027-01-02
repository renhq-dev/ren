import type http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type ServerOptions, type WebSocket as WsSocket } from "ws";
import type {
  EdgeErrorParams,
  DictationLiveErrorReason,
} from "../src/lib/platform/edgeContract.ts";
import {
  DEFAULT_GEMINI_MODEL,
  type GeminiFailureCode,
  resolveDictationTarget,
  type StoredDictationConfig,
  type DictationEnv,
} from "../src/lib/dictation/dictationConfig.ts";
import {
  joinTranscript,
  parseDictationLiveClientMessage,
  DICTATION_LIVE_AUDIO_FORMAT,
  DICTATION_LIVE_PATH,
  type DictationLiveServerMessage,
} from "../src/lib/dictation/dictationLiveProtocol.ts";
import { parseJson } from "./json.ts";
import { matchOriginFormPath, rejectUpgrade } from "./httpUtils.ts";
import {
  classifyGeminiFailure,
  GEMINI_QUOTA_MESSAGE,
  GEMINI_RATE_LIMIT_MESSAGE,
  scrubSecrets,
} from "./voiceService.ts";
import { asRecord } from "../packages/daemon/packages/protocol/src/ren/records.ts";

export const GEMINI_LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const WS_NORMAL = 1000;
const MAX_CLIENT_MESSAGE_BYTES = 64 * 1024;
const MAX_CLIENT_BUFFERED_BYTES = 1024 * 1024;
const MAX_CLIENT_FRAGMENTS = 256;
const CLIENT_CLOSE_TIMEOUT_MS = 1000;
const MAX_SESSIONS = 4;
const SESSION_MS = 10 * 60 * 1000 - 15000;
const IDLE_MS = 30000;
const SETUP_MS = 15000;
const FINISH_MS = 4000;
const SETTLE_MS = 600;
const GRACE_MS = 1500;
const MAX_UPSTREAM_BACKLOG = 1024 * 1024;
const MAX_TRANSCRIPT_CHARS = 100000;
const DEFAULT_PING_INTERVAL_MS = 15000;

export interface UpstreamHandlers {
  onOpen: () => void;
  onMessage: (text: string) => void;
  onClose: (code: number, reason: string) => void;
}

interface Upstream {
  send: (text: string) => void;
  close: () => void;
  backlog?: () => number;
}

export type ConnectUpstream = (url: string, apiKey: string, handlers: UpstreamHandlers) => Upstream;

const utf8Decoder = new TextDecoder();

const connectGemini: ConnectUpstream = (url, apiKey, handlers) => {
  const socket = new WebSocket(url, {
    headers: { "x-goog-api-key": apiKey },
  });
  socket.binaryType = "arraybuffer";
  let closed = false;
  const closeOnce = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    handlers.onClose(code, reason);
  };
  socket.addEventListener("open", () => handlers.onOpen());
  socket.addEventListener("message", ({ data }) => {
    if (typeof data === "string") handlers.onMessage(data);
    else if (data instanceof ArrayBuffer) handlers.onMessage(utf8Decoder.decode(data));
  });
  socket.addEventListener("close", (event) => closeOnce(event.code, event.reason));
  socket.addEventListener("error", () => closeOnce(1006, ""));
  return {
    send: (text) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(text);
    },
    close: () => {
      closed = true;
      if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)
        socket.close(WS_NORMAL);
    },
    backlog: () => socket.bufferedAmount,
  };
};

export function geminiSetup(model: string): string {
  return JSON.stringify({
    setup: {
      model: `models/${model}`,
      generationConfig: { responseModalities: ["TEXT"] },
      inputAudioTranscription: {},
    },
  });
}

function geminiAudio(pcm: Buffer): string {
  return JSON.stringify({
    realtimeInput: {
      audio: { data: pcm.toString("base64"), mimeType: DICTATION_LIVE_AUDIO_FORMAT },
    },
  });
}

export const GEMINI_AUDIO_END = JSON.stringify({ realtimeInput: { audioStreamEnd: true } });

interface GeminiEvent {
  setupComplete: boolean;
  interim: string | null;
  final: string | null;
  turnComplete: boolean;
  activity: "start" | "end" | null;
}

function transcriptText(value: unknown): string | null {
  const rec = asRecord(value);
  if (!rec) return null;
  return typeof rec.text === "string" ? rec.text : "";
}

export function readGeminiEvent(raw: string): GeminiEvent | null {
  const rec = asRecord(parseJson(raw));
  if (!rec) return null;
  const content = asRecord(rec.serverContent);
  const activity = asRecord(rec.voiceActivity)?.type;
  return {
    setupComplete: asRecord(rec.setupComplete) !== null,
    interim: transcriptText(content?.interimInputTranscription),
    final: transcriptText(content?.inputTranscription),
    turnComplete: content?.turnComplete === true || content?.generationComplete === true,
    activity: activity === "ACTIVITY_START" ? "start" : activity === "ACTIVITY_END" ? "end" : null,
  };
}

const MODEL_REFUSED_RE = /not found|not supported/i;
const KEY_REFUSED_RE = /api key|permission denied|unauthenticated|credential/i;

interface UpstreamFailure {
  message: string;
  code?: GeminiFailureCode;
  reason: DictationLiveErrorReason;
  params?: EdgeErrorParams;
}

function describeUpstreamClose(
  code: number,
  reason: string,
  apiKey: string,
  model: string,
): UpstreamFailure {
  const detail = scrubSecrets(reason, [apiKey]);
  if (code === 1006) {
    return { message: "Couldn't reach Gemini", reason: "voice.gemini_unreachable" };
  }
  if (code === 1008 && MODEL_REFUSED_RE.test(detail)) {
    return model === DEFAULT_GEMINI_MODEL
      ? {
          message: `Gemini can't stream live with ${model}.`,
          reason: "voice.model_cannot_stream_default",
          params: { model },
        }
      : {
          message: `${model} can't stream live. Try ${DEFAULT_GEMINI_MODEL}.`,
          reason: "voice.model_cannot_stream",
          params: { model, fallbackModel: DEFAULT_GEMINI_MODEL },
        };
  }
  const failure = classifyGeminiFailure({ message: detail, closeCode: code });
  if (failure === "quota") {
    return { message: GEMINI_QUOTA_MESSAGE, code: failure, reason: "voice.gemini_quota" };
  }
  if (failure === "rate-limit") {
    return {
      message: GEMINI_RATE_LIMIT_MESSAGE,
      code: failure,
      reason: "voice.gemini_rate_limit",
    };
  }
  if (KEY_REFUSED_RE.test(detail)) {
    return { message: "Gemini rejected the API key", reason: "voice.gemini_key_rejected" };
  }
  return detail
    ? {
        message: `Gemini ended the session: ${detail}`,
        reason: "voice.session_ended_detail",
        params: { detail },
      }
    : {
        message: `Gemini ended the session (${code})`,
        reason: "voice.session_ended_code",
        params: { closeCode: code },
      };
}

export interface VoiceLiveLogEvent {
  event: "client_close" | "client_error" | "client_ping_timeout" | "client_backpressure" | "fail";
  phase: Phase;
  code?: number;
  reason?: string;
  hadActivity: boolean;
  durationMs: number;
}

interface VoiceLiveOptions {
  read: () => Promise<StoredDictationConfig>;
  env: DictationEnv;
  connect?: ConnectUpstream;
  onOutcome?: (outcome: GeminiFailureCode | "ok", apiKey: string) => void;
  onLog?: (event: VoiceLiveLogEvent) => void;
  pingIntervalMs?: number;
}

interface VoiceLive {
  accept: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
  close: () => void;
}

export function isVoiceLivePath(rawUrl: string | undefined): boolean {
  return matchOriginFormPath(rawUrl, DICTATION_LIVE_PATH);
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

interface VoiceWsServerOptions extends ServerOptions {
  closeTimeout?: number;
  maxFragments?: number;
}

type Phase = "connecting" | "streaming" | "finishing" | "done";

export function createVoiceLive(options: VoiceLiveOptions): VoiceLive {
  const connect = options.connect ?? connectGemini;
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
  const wsServerOptions: VoiceWsServerOptions = {
    noServer: true,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    maxFragments: MAX_CLIENT_FRAGMENTS,
    closeTimeout: CLIENT_CLOSE_TIMEOUT_MS,
    perMessageDeflate: false,
  };
  const wss = new WebSocketServer(wsServerOptions);
  const active = new Set<() => void>();

  const run = (client: WsSocket) => {
    const startedAt = Date.now();
    let phase: Phase = "connecting";
    let upstream: Upstream | null = null;
    const finals: string[] = [];
    let finalsChars = 0;
    let interim = "";
    let speaking = false;
    let apiKey: string | null = null;
    let confirmed = false;
    let hadActivity = false;
    let awaitingPong = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();

    const emitLog = (
      event: VoiceLiveLogEvent["event"],
      detail?: { code?: number; reason?: string },
    ) => {
      options.onLog?.({
        event,
        phase,
        ...(detail?.code !== undefined ? { code: detail.code } : {}),
        ...(detail?.reason ? { reason: detail.reason } : {}),
        hadActivity,
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    };

    const send = (message: DictationLiveServerMessage) => {
      if (client.readyState !== client.OPEN) return;
      if (client.bufferedAmount > MAX_CLIENT_BUFFERED_BYTES) {
        emitLog("client_backpressure");
        client.terminate();
        teardown();
        return;
      }
      client.send(JSON.stringify(message));
    };
    const text = () => joinTranscript([...finals, interim]);
    const clearTimer = (name: string) => {
      clearTimeout(timers.get(name));
      timers.delete(name);
    };
    const setTimer = (name: string, ms: number, fn: () => void) => {
      clearTimer(name);
      const timer = setTimeout(fn, ms);
      timer.unref();
      timers.set(name, timer);
    };

    const teardown = () => {
      if (phase === "done") return;
      phase = "done";
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      active.delete(shutdown);
      upstream?.close();
      upstream = null;
      if (client.readyState === client.OPEN || client.readyState === client.CONNECTING) {
        client.close(WS_NORMAL);
      }
    };
    const fail = (
      message: string,
      detail?: {
        code?: GeminiFailureCode | undefined;
        reason?: DictationLiveErrorReason | undefined;
        params?: EdgeErrorParams | undefined;
      },
    ) => {
      if (phase === "done") return;
      const code = detail?.code;
      const reason = detail?.reason;
      const params = detail?.params;
      emitLog("fail", reason ? { reason } : undefined);
      if (code && apiKey) options.onOutcome?.(code, apiKey);
      send({
        type: "error",
        message,
        ...(code ? { code } : {}),
        ...(reason ? { reason } : {}),
        ...(params ? { params } : {}),
      });
      teardown();
    };
    const complete = () => {
      if (phase === "done") return;
      if (phase !== "connecting" && hadActivity && apiKey) options.onOutcome?.("ok", apiKey);
      send({ type: "final", text: text() });
      teardown();
    };
    const shutdown = () => {
      if (phase === "done") return;
      if (phase !== "connecting" && text()) {
        complete();
        return;
      }
      teardown();
    };
    const armSettle = () => {
      if (interim || speaking) clearTimer("settle");
      else setTimer("settle", confirmed ? SETTLE_MS : GRACE_MS, complete);
    };
    const finish = () => {
      if (phase !== "streaming") return;
      phase = "finishing";
      clearTimer("idle");
      upstream?.send(GEMINI_AUDIO_END);
      setTimer("finish", FINISH_MS, complete);
      armSettle();
    };

    const onUpstream = (raw: string) => {
      const event = readGeminiEvent(raw);
      if (!event || phase === "done") return;
      if (event.setupComplete && phase === "connecting") {
        clearTimer("setup");
        phase = "streaming";
        setTimer("idle", IDLE_MS, finish);
        send({ type: "ready" });
        return;
      }
      if (event.activity === "start") {
        speaking = true;
        confirmed = false;
      } else if (event.activity === "end") speaking = false;
      if (event.interim !== null) {
        interim = event.interim;
        if (interim.trim()) hadActivity = true;
        if (interim) confirmed = false;
      }
      if (event.final !== null) {
        if (event.final.trim()) {
          if (finalsChars < MAX_TRANSCRIPT_CHARS) {
            finals.push(event.final);
            finalsChars += event.final.length;
          }
          hadActivity = true;
        }
        interim = "";
        speaking = false;
        confirmed = true;
      }
      if (event.interim !== null || event.final !== null) send({ type: "partial", text: text() });
      if (event.turnComplete && phase === "finishing") {
        complete();
        return;
      }
      if (
        phase === "finishing" &&
        (event.activity || event.interim !== null || event.final !== null)
      )
        armSettle();
    };

    const onClient = (data: Buffer, binary: boolean) => {
      if (phase === "done") return;
      awaitingPong = false;
      if (binary) {
        if (phase !== "streaming" || data.length === 0 || data.length % 2 !== 0) return;
        if ((upstream?.backlog?.() ?? 0) > MAX_UPSTREAM_BACKLOG) {
          fail("Gemini isn't keeping up. Try again shortly.", { reason: "voice.gemini_slow" });
          return;
        }
        upstream?.send(geminiAudio(data));
        hadActivity = true;
        setTimer("idle", IDLE_MS, finish);
        return;
      }
      const message = parseDictationLiveClientMessage(data.toString("utf8"));
      if (message?.type === "ping") send({ type: "pong" });
      else if (message?.type === "cancel") teardown();
      else if (message?.type === "finish") {
        if (phase === "connecting") complete();
        else finish();
      }
    };

    client.on("message", (raw, isBinary) => onClient(rawDataToBuffer(raw), isBinary));
    client.on("pong", () => {
      awaitingPong = false;
    });
    client.on("close", (code) => {
      if (phase !== "done") emitLog("client_close", { code });
      teardown();
    });
    client.on("error", (err) => {
      if (phase !== "done") emitLog("client_error", { reason: err.message });
      teardown();
    });
    active.add(shutdown);
    if (pingIntervalMs > 0) {
      pingTimer = setInterval(() => {
        if (phase === "done" || client.readyState !== client.OPEN) return;
        if (awaitingPong) {
          emitLog("client_ping_timeout");
          client.terminate();
          teardown();
          return;
        }
        awaitingPong = true;
        client.ping();
      }, pingIntervalMs);
      pingTimer.unref();
    }
    setTimer("session", SESSION_MS, () =>
      phase === "connecting"
        ? fail("Gemini took too long to answer", { reason: "voice.gemini_timeout" })
        : finish(),
    );
    setTimer("setup", SETUP_MS, () =>
      fail("Gemini took too long to answer", { reason: "voice.gemini_timeout" }),
    );

    void options
      .read()
      .then((stored) => {
        if (phase === "done") return;
        if (stored.engine !== "gemini") {
          fail("Choose Gemini Live in Settings first.", { reason: "voice.choose_gemini_first" });
          return;
        }
        const target = resolveDictationTarget(stored, options.env);
        if ("error" in target) {
          fail(target.error, { reason: "voice.add_api_key_first" });
          return;
        }
        apiKey = target.apiKey;
        const syncState = { opened: false, closed: false };
        const created = connect(GEMINI_LIVE_URL, target.apiKey, {
          onOpen: () => {
            if (upstream) upstream.send(geminiSetup(target.model));
            else syncState.opened = true;
          },
          onMessage: onUpstream,
          onClose: (code, reason) => {
            syncState.closed = true;
            upstream = null;
            if (phase === "done") return;
            if (phase !== "connecting" && code === WS_NORMAL) {
              complete();
              return;
            }
            const failure = describeUpstreamClose(code, reason, target.apiKey, target.model);
            fail(failure.message, {
              code: failure.code,
              reason: failure.reason,
              params: failure.params,
            });
          },
        });
        if (!syncState.closed) {
          upstream = created;
          if (syncState.opened) upstream.send(geminiSetup(target.model));
        }
      })
      .catch(() => fail("Couldn't read voice settings.", { reason: "voice.settings_read_failed" }));
  };

  return {
    accept(req, socket, head) {
      if (active.size >= MAX_SESSIONS) {
        rejectUpgrade(socket, 429, "Too Many Requests");
        return;
      }
      const version = req.headers["sec-websocket-version"];
      if (typeof version !== "string" || version.trim() !== "13") {
        rejectUpgrade(socket, 400, "Bad Request");
        return;
      }
      if (socket instanceof net.Socket) {
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 0);
      }
      wss.handleUpgrade(req, socket, head, run);
    },
    close() {
      for (const stop of active) stop();
      wss.close();
    },
  };
}
