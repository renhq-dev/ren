import { t } from "../i18n/runtime";
import tapWorkletUrl from "./dictationTap.worklet.js?url&no-inline";

export interface AudioCaptureHandlers {
  onSamples: (samples: Float32Array, sampleRate: number) => void;
  onEnded: () => void;
}

export interface AudioCapture {
  ready: Promise<void>;
  stop: (options?: { flush?: boolean }) => Promise<void>;
}

interface Tap {
  node: AudioWorkletNode;
  close: () => void;
  flush: () => Promise<void>;
}

export const DICTATION_SAMPLE_RATE = 16000;
const FILTER_LOBES = 8;
const FILTER_ROLLOFF = 0.9;
const FLUSH_TIMEOUT_MS = 100;
const TAP_NAME = "ren-dictation-tap";

function toPcm16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  return Math.round(clamped * (clamped < 0 ? 32768 : 32767));
}

export function createDownsampler(
  inputRate: number,
): (samples: Float32Array, flush?: boolean) => Int16Array {
  if (inputRate === DICTATION_SAMPLE_RATE) return (samples) => Int16Array.from(samples, toPcm16);

  const step = inputRate / DICTATION_SAMPLE_RATE;
  const cutoff = FILTER_ROLLOFF * Math.min(1, 1 / step);
  const reach = Math.ceil(FILTER_LOBES / cutoff);
  let history = new Float32Array(reach);
  let position = reach;

  const weightAt = (distance: number) => {
    const x = Math.PI * cutoff * distance;
    const sinc = x === 0 ? 1 : Math.sin(x) / x;
    return sinc * (0.5 + 0.5 * Math.cos((Math.PI * distance) / reach));
  };

  return (samples, flush = false) => {
    const input = new Float32Array(history.length + samples.length + (flush ? reach : 0));
    input.set(history);
    input.set(samples, history.length);

    const count = Math.max(0, Math.ceil((input.length - reach - position) / step));
    const out = new Int16Array(count);
    for (let n = 0; n < count; n++) {
      const center = position + n * step;
      const last = Math.floor(center + reach);
      let sum = 0;
      let total = 0;
      for (let i = Math.ceil(center - reach); i <= last; i++) {
        const weight = weightAt(i - center);
        sum += (input[i] ?? 0) * weight;
        total += weight;
      }
      out[n] = toPcm16(sum / total);
    }

    position += count * step;
    const consumed = Math.floor(position) - reach;
    history = input.slice(consumed);
    position -= consumed;
    return out;
  };
}

type CaptureEnvironment = Pick<Window, "isSecureContext"> & {
  navigator: { mediaDevices?: Partial<Pick<MediaDevices, "getUserMedia">> };
};

export function canDictate(env: CaptureEnvironment = window): boolean {
  return env.isSecureContext && Boolean(env.navigator.mediaDevices?.getUserMedia);
}

export class MicrophoneError extends Error {
  readonly rawError: unknown;

  constructor(rawError: unknown) {
    super(describeMicrophoneError(rawError));
    this.rawError = rawError;
  }
}

export function describeMicrophoneError(err: unknown): string {
  const { name, message } = err instanceof Error ? err : { name: "", message: String(err) };
  if (name === "NotAllowedError" || name === "SecurityError") {
    return t("composer.dictation.micBlocked");
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return t("composer.dictation.micNotFound");
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return t("composer.dictation.micInUse");
  }
  return message || t("composer.dictation.micStartFailed");
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function createWorkletTap(context: AudioContext, onBatch: (samples: Float32Array) => void): Tap {
  const node = new AudioWorkletNode(context, TAP_NAME, {
    channelCount: 1,
    channelCountMode: "explicit",
  });
  let onFlushed = () => {};
  node.port.onmessage = (e: MessageEvent<Float32Array | { type: "flushed" }>) => {
    if (e.data instanceof Float32Array) onBatch(e.data);
    else onFlushed();
  };
  return {
    node,
    close: () => {
      onFlushed();
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    },
    flush: () =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
        onFlushed = () => {
          clearTimeout(timer);
          resolve();
        };
        node.port.postMessage({ type: "flush" });
      }),
  };
}

export function openMicrophone(handlers: AudioCaptureHandlers): AudioCapture {
  let stopped = false;
  let closed = false;
  let context: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let source: AudioNode | null = null;
  let tap: Tap | null = null;

  const isStopped = () => stopped;
  const open = async () => {
    let ctx = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE });
    context = ctx;
    ctx.resume().catch(() => {});
    const input = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (isStopped()) {
      stopTracks(input);
      return;
    }
    stream = input;
    for (const track of input.getTracks()) track.addEventListener("ended", handlers.onEnded);
    try {
      source = ctx.createMediaStreamSource(input);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "NotSupportedError")) throw err;
      void ctx.close().catch(() => {});
      ctx = new AudioContext();
      context = ctx;
      source = ctx.createMediaStreamSource(input);
    }
    await ctx.audioWorklet.addModule(tapWorkletUrl);
    if (isStopped()) return;
    tap = createWorkletTap(ctx, (samples) => handlers.onSamples(samples, ctx.sampleRate));
    source.connect(tap.node);
    tap.node.connect(ctx.destination);
    await ctx.resume();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    source?.disconnect();
    tap?.close();
    context?.close().catch(() => {});
  };

  const stop: AudioCapture["stop"] = async ({ flush = false } = {}) => {
    if (!stopped && stream) {
      for (const track of stream.getTracks()) track.removeEventListener("ended", handlers.onEnded);
      stopTracks(stream);
    }
    stopped = true;
    try {
      if (flush && tap && !closed) await tap.flush();
    } finally {
      close();
    }
  };

  return {
    ready: open().catch((err: unknown) => {
      void stop();
      throw new MicrophoneError(err);
    }),
    stop,
  };
}
