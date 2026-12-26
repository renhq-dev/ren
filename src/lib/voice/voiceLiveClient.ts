import { t } from "../i18n/runtime";
import type { EdgeErrorParams, VoiceLiveErrorReason } from "../platform/edgeContract";
import {
  DictationFailure,
  type DictationEngine,
  type DictationStream,
  type DictationStreamEvents,
} from "./dictation";
import type { GeminiFailureCode } from "./voiceConfig";
import {
  parseVoiceLiveServerMessage,
  VOICE_LIVE_PATH,
  VOICE_LIVE_SAMPLE_RATE,
} from "./voiceLiveProtocol";

export const LIVE_CHUNK_SAMPLES = VOICE_LIVE_SAMPLE_RATE / 10;
export const liveUnreachableMessage = (): string => t("composer.voice.liveUnreachable");
export const liveLostMessage = (): string => t("composer.voice.liveLost");
const liveCanceledMessage = (): string => t("composer.voice.liveCanceled");

type SocketFactory = (url: string) => WebSocket;

export interface VoiceLiveOptions {
  url?: () => string;
  socket?: SocketFactory;
}

export function voiceLiveUrl(loc: Pick<Location, "protocol" | "host"> = location): string {
  return `${loc.protocol === "https:" ? "wss:" : "ws:"}//${loc.host}${VOICE_LIVE_PATH}`;
}

export function createVoiceLiveEngine(options: VoiceLiveOptions = {}): DictationEngine {
  const makeUrl = options.url ?? (() => voiceLiveUrl());
  const makeSocket = options.socket ?? ((url: string) => new WebSocket(url));
  return (events) => openLiveStream(makeUrl, makeSocket, events);
}

function openLiveStream(
  makeUrl: () => string,
  makeSocket: SocketFactory,
  events: DictationStreamEvents,
): DictationStream {
  let socket: WebSocket | null = null;
  let opened: { resolve: () => void; reject: (err: Error) => void } | null = null;
  let finishing: { resolve: (text: string) => void; reject: (err: Error) => void } | null = null;
  let live = false;
  let done = false;

  const settle = () => {
    done = true;
    opened = null;
    finishing = null;
  };

  const fail = (
    message: string | (() => string),
    code?: GeminiFailureCode,
    detail?: {
      readonly reason?: VoiceLiveErrorReason | undefined;
      readonly params?: EdgeErrorParams | undefined;
    },
  ) => {
    if (done) return;
    const pendingOpen = opened;
    const pendingFinish = finishing;
    settle();
    const failure =
      typeof message === "function"
        ? new DictationFailure(message(), code, { ...detail, resolveMessage: message })
        : new DictationFailure(message, code, detail);
    if (pendingOpen) pendingOpen.reject(failure);
    else if (pendingFinish) pendingFinish.reject(failure);
    else events.onError(failure);
  };

  const onMessage = (event: MessageEvent) => {
    if (done || typeof event.data !== "string") return;
    const message = parseVoiceLiveServerMessage(event.data);
    if (!message) return;
    if (message.type === "ready") {
      live = true;
      const pending = opened;
      opened = null;
      pending?.resolve();
    } else if (message.type === "partial") {
      events.onPartial(message.text);
    } else if (message.type === "final") {
      const pending = finishing;
      settle();
      if (pending) pending.resolve(message.text);
      else events.onFinal?.(message.text);
    } else {
      fail(message.message, message.code, { reason: message.reason, params: message.params });
    }
  };

  const onClose = () => fail(live ? liveLostMessage : liveUnreachableMessage);

  const abandon = () => {
    const pendingOpen = opened;
    const pendingFinish = finishing;
    settle();
    pendingOpen?.reject(
      new DictationFailure(liveCanceledMessage(), undefined, {
        resolveMessage: liveCanceledMessage,
      }),
    );
    pendingFinish?.reject(
      new DictationFailure(liveCanceledMessage(), undefined, {
        resolveMessage: liveCanceledMessage,
      }),
    );
  };

  const detach = () => {
    if (!socket) return;
    socket.removeEventListener("message", onMessage);
    socket.removeEventListener("close", onClose);
    socket.removeEventListener("error", onClose);
  };

  const close = () => {
    detach();
    const current = socket;
    socket = null;
    if (
      current &&
      current.readyState !== WebSocket.CLOSING &&
      current.readyState !== WebSocket.CLOSED
    ) {
      current.close();
    }
  };

  const sendText = (text: string) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(text);
  };

  return {
    chunkSamples: LIVE_CHUNK_SAMPLES,
    open: () =>
      new Promise<void>((resolve, reject) => {
        opened = { resolve, reject };
        try {
          socket = makeSocket(makeUrl());
        } catch {
          fail(liveUnreachableMessage);
          return;
        }
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", onMessage);
        socket.addEventListener("close", onClose);
        socket.addEventListener("error", onClose);
      }),
    send: (pcm) => {
      if (!done && socket?.readyState === WebSocket.OPEN)
        socket.send(pcm as Int16Array<ArrayBuffer>);
    },
    finish: () =>
      new Promise<string>((resolve, reject) => {
        if (done) {
          reject(
            new DictationFailure(liveLostMessage(), undefined, {
              resolveMessage: liveLostMessage,
            }),
          );
          return;
        }
        finishing = { resolve, reject };
        sendText(JSON.stringify({ type: "finish" }));
      }),
    cancel: () => {
      if (!done) sendText(JSON.stringify({ type: "cancel" }));
      abandon();
      close();
    },
    release: () => {
      abandon();
      close();
    },
  };
}
