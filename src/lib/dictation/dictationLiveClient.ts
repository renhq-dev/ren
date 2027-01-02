import { t } from "../i18n/runtime";
import { onNetworkWake } from "../platform/wake";
import type { DictationLiveErrorReason } from "../platform/edgeContract";
import {
  DictationFailure,
  type DictationStreamFactory,
  type DictationStream,
  type DictationStreamEvents,
} from "./dictation";
import type { GeminiFailureCode } from "./dictationConfig";
import {
  parseDictationLiveServerMessage,
  DICTATION_LIVE_PATH,
  DICTATION_LIVE_SAMPLE_RATE,
} from "./dictationLiveProtocol";

const OPEN_TIMEOUT_MS = 30_000;
const FINISH_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 3_000;
const SEND_STALL_BYTES = 64 * 1024;
const SEND_STALL_MS = 4_000;
export const LIVE_CHUNK_SAMPLES = DICTATION_LIVE_SAMPLE_RATE / 10;
export const liveUnreachableMessage = (): string => t("composer.dictation.liveUnreachable");
export const liveLostMessage = (): string => t("composer.dictation.liveLost");
export const liveLostPartialMessage = (): string => t("composer.dictation.liveLostPartial");
const liveCanceledMessage = (): string => t("composer.dictation.liveCanceled");

const RECOVERABLE_UPSTREAM_REASONS: ReadonlySet<DictationLiveErrorReason> = new Set([
  "voice.gemini_unreachable",
  "voice.gemini_timeout",
  "voice.gemini_slow",
  "voice.session_ended_code",
  "voice.session_ended_detail",
]);

type SocketFactory = (url: string) => WebSocket;
type NetworkWakeSource = (handler: () => void) => () => void;

interface DictationLiveOptions {
  url?: () => string;
  socket?: SocketFactory;
  onNetworkWake?: NetworkWakeSource;
  now?: () => number;
}

export function dictationLiveUrl(loc: Pick<Location, "protocol" | "host"> = location): string {
  return `${loc.protocol === "https:" ? "wss:" : "ws:"}//${loc.host}${DICTATION_LIVE_PATH}`;
}

export function createDictationLiveEngine(
  options: DictationLiveOptions = {},
): DictationStreamFactory {
  const makeUrl = options.url ?? (() => dictationLiveUrl());
  const makeSocket = options.socket ?? ((url: string) => new WebSocket(url));
  const watchNetwork = options.onNetworkWake ?? onNetworkWake;
  const now = options.now ?? (() => Date.now());
  return (events) => openLiveStream(makeUrl, makeSocket, watchNetwork, now, events);
}

type StreamPhase =
  | { kind: "idle" | "ready" | "done" }
  | { kind: "opening"; resolve: () => void; reject: (err: Error) => void }
  | { kind: "finishing"; resolve: (text: string) => void; reject: (err: Error) => void };

function openLiveStream(
  makeUrl: () => string,
  makeSocket: SocketFactory,
  watchNetwork: NetworkWakeSource,
  now: () => number,
  events: DictationStreamEvents,
): DictationStream {
  let socket: WebSocket | null = null;
  let phase: StreamPhase = { kind: "idle" };
  let responseTimer: ReturnType<typeof setTimeout> | undefined;
  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  let stallSince: number | null = null;
  let unbindNetwork: (() => void) | null = null;

  const clearProbe = () => {
    if (probeTimer === undefined) return;
    clearTimeout(probeTimer);
    probeTimer = undefined;
  };

  const markAlive = () => {
    clearProbe();
    stallSince = null;
  };

  const settle = () => {
    phase = { kind: "done" };
    clearTimeout(responseTimer);
    responseTimer = undefined;
    clearProbe();
    stallSince = null;
    unbindNetwork?.();
    unbindNetwork = null;
    if (!socket) return;
    socket.removeEventListener("message", onMessage);
    socket.removeEventListener("close", onClose);
    socket.removeEventListener("error", onClose);
    if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
      socket.close();
    }
    socket = null;
  };

  const fail = (
    message: string | (() => string),
    code?: GeminiFailureCode,
    detail?: Partial<
      Pick<DictationFailure, "reason" | "params" | "partialMessage" | "recoverable">
    >,
  ) => {
    if (phase.kind === "done") return;
    const pending = phase;
    settle();
    const failure =
      typeof message === "function"
        ? new DictationFailure(message(), code, { ...detail, resolveMessage: message })
        : new DictationFailure(message, code, detail);
    if ("reject" in pending) pending.reject(failure);
    else events.onError(failure);
  };

  const sendText = (text: string) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(text);
  };

  const probe = () => {
    if ((phase.kind !== "ready" && phase.kind !== "finishing") || probeTimer !== undefined) return;
    sendText(JSON.stringify({ type: "ping" }));
    probeTimer = setTimeout(onClose, PROBE_TIMEOUT_MS);
  };

  const onMessage = (event: MessageEvent) => {
    if (phase.kind === "done" || typeof event.data !== "string") return;
    markAlive();
    const message = parseDictationLiveServerMessage(event.data);
    if (!message || message.type === "pong") return;
    const current = phase;
    if (message.type === "error") {
      fail(message.message, message.code, {
        reason: message.reason,
        params: message.params,
        recoverable: Boolean(message.reason && RECOVERABLE_UPSTREAM_REASONS.has(message.reason)),
      });
    } else if (message.type === "ready") {
      if (current.kind !== "opening") return;
      clearTimeout(responseTimer);
      responseTimer = undefined;
      phase = { kind: "ready" };
      current.resolve();
    } else if (current.kind === "ready" || current.kind === "finishing") {
      if (message.type === "partial") {
        events.onPartial(message.text);
        return;
      }
      settle();
      if (current.kind === "finishing") current.resolve(message.text);
      else events.onFinal?.(message.text);
    } else if (message.type === "final") {
      fail(liveUnreachableMessage);
    }
  };

  const onClose = () => {
    if (phase.kind === "opening") {
      fail(liveUnreachableMessage, undefined, { recoverable: true });
      return;
    }
    fail(liveLostMessage, undefined, {
      partialMessage: liveLostPartialMessage,
      recoverable: true,
    });
  };

  const abandon = () => {
    if ("reject" in phase) fail(liveCanceledMessage);
    else settle();
  };

  return {
    chunkSamples: LIVE_CHUNK_SAMPLES,
    open: () =>
      new Promise<void>((resolve, reject) => {
        phase = { kind: "opening", resolve, reject };
        try {
          socket = makeSocket(makeUrl());
        } catch {
          fail(liveUnreachableMessage, undefined, { recoverable: true });
          return;
        }
        responseTimer = setTimeout(onClose, OPEN_TIMEOUT_MS);
        unbindNetwork = watchNetwork(probe);
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", onMessage);
        socket.addEventListener("close", onClose);
        socket.addEventListener("error", onClose);
      }),
    send: (pcm) => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      const buffered = typeof socket.bufferedAmount === "number" ? socket.bufferedAmount : 0;
      if (buffered >= SEND_STALL_BYTES) {
        const ts = now();
        if (stallSince === null) stallSince = ts;
        else if (ts - stallSince >= SEND_STALL_MS) {
          onClose();
          return;
        }
      } else {
        stallSince = null;
      }
      socket.send(pcm);
    },
    finish: () =>
      new Promise<string>((resolve, reject) => {
        if (phase.kind === "done") {
          reject(
            new DictationFailure(liveLostMessage(), undefined, {
              resolveMessage: liveLostMessage,
              partialMessage: liveLostPartialMessage,
              recoverable: true,
            }),
          );
          return;
        }
        phase = { kind: "finishing", resolve, reject };
        responseTimer = setTimeout(onClose, FINISH_TIMEOUT_MS);
        sendText(JSON.stringify({ type: "finish" }));
      }),
    cancel: () => {
      sendText(JSON.stringify({ type: "cancel" }));
      abandon();
    },
    release: abandon,
    bufferedSamples: () =>
      socket && typeof socket.bufferedAmount === "number"
        ? Math.ceil(socket.bufferedAmount / 2)
        : 0,
  };
}
