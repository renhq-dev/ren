import { t } from "../i18n/runtime";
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

const RESPONSE_TIMEOUT_MS = 30_000;
export const LIVE_CHUNK_SAMPLES = DICTATION_LIVE_SAMPLE_RATE / 10;
export const liveUnreachableMessage = (): string => t("composer.dictation.liveUnreachable");
export const liveLostMessage = (): string => t("composer.dictation.liveLost");
const liveCanceledMessage = (): string => t("composer.dictation.liveCanceled");

type SocketFactory = (url: string) => WebSocket;

interface DictationLiveOptions {
  url?: () => string;
  socket?: SocketFactory;
}

export function dictationLiveUrl(loc: Pick<Location, "protocol" | "host"> = location): string {
  return `${loc.protocol === "https:" ? "wss:" : "ws:"}//${loc.host}${DICTATION_LIVE_PATH}`;
}

export function createDictationLiveEngine(
  options: DictationLiveOptions = {},
): DictationStreamFactory {
  const makeUrl = options.url ?? (() => dictationLiveUrl());
  const makeSocket = options.socket ?? ((url: string) => new WebSocket(url));
  return (events) => openLiveStream(makeUrl, makeSocket, events);
}

type StreamPhase =
  | { kind: "idle" | "ready" | "done" }
  | { kind: "opening"; resolve: () => void; reject: (err: Error) => void }
  | { kind: "finishing"; resolve: (text: string) => void; reject: (err: Error) => void };

function openLiveStream(
  makeUrl: () => string,
  makeSocket: SocketFactory,
  events: DictationStreamEvents,
): DictationStream {
  let socket: WebSocket | null = null;
  let phase: StreamPhase = { kind: "idle" };
  let responseTimer: ReturnType<typeof setTimeout> | undefined;

  const settle = () => {
    phase = { kind: "done" };
    clearTimeout(responseTimer);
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
    detail?: Partial<Pick<DictationFailure, "reason" | "params">>,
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

  const onMessage = (event: MessageEvent) => {
    if (phase.kind === "done" || typeof event.data !== "string") return;
    const message = parseDictationLiveServerMessage(event.data);
    if (!message) return;
    const current = phase;
    if (message.type === "error") {
      fail(message.message, message.code, { reason: message.reason, params: message.params });
    } else if (message.type === "ready") {
      if (current.kind !== "opening") return;
      clearTimeout(responseTimer);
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

  const onClose = () => fail(phase.kind === "opening" ? liveUnreachableMessage : liveLostMessage);

  const abandon = () => {
    if ("reject" in phase) fail(liveCanceledMessage);
    else settle();
  };

  const sendText = (text: string) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(text);
  };

  return {
    chunkSamples: LIVE_CHUNK_SAMPLES,
    open: () =>
      new Promise<void>((resolve, reject) => {
        phase = { kind: "opening", resolve, reject };
        try {
          socket = makeSocket(makeUrl());
        } catch {
          fail(liveUnreachableMessage);
          return;
        }
        responseTimer = setTimeout(onClose, RESPONSE_TIMEOUT_MS);
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", onMessage);
        socket.addEventListener("close", onClose);
        socket.addEventListener("error", onClose);
      }),
    send: (pcm) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(pcm);
    },
    finish: () =>
      new Promise<string>((resolve, reject) => {
        if (phase.kind === "done") {
          reject(
            new DictationFailure(liveLostMessage(), undefined, {
              resolveMessage: liveLostMessage,
            }),
          );
          return;
        }
        phase = { kind: "finishing", resolve, reject };
        responseTimer = setTimeout(onClose, RESPONSE_TIMEOUT_MS);
        sendText(JSON.stringify({ type: "finish" }));
      }),
    cancel: () => {
      sendText(JSON.stringify({ type: "cancel" }));
      abandon();
    },
    release: abandon,
  };
}
