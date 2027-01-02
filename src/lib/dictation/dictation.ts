import { createEffect, createSignal, onSettled, untrack, type Accessor } from "solid-js";
import {
  createDownsampler,
  describeMicrophoneError,
  DICTATION_SAMPLE_RATE,
  MicrophoneError,
  openMicrophone,
  type AudioCapture,
  type AudioCaptureHandlers,
} from "./dictationAudio";
import { coverTouchedMentions, reconcileMentionBindings } from "../composer/mentionEditing";
import { splitDraftMentions, type DraftTextSegment, type TextRange } from "../composer/mentionWire";
import type { DraftContent } from "../composer/draftStore";
import type { RenDaemonClient } from "../daemon/daemon";
import { findSkillTokens, type SkillEntry } from "../composer/skills";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { EdgeErrorParams, DictationLiveErrorReason } from "../platform/edgeContract";
import { onNetworkWake, onVisibilityChange } from "../platform/wake";
import type { GeminiFailureCode } from "./dictationConfig";
import { joinTranscript } from "./dictationLiveProtocol";

export const DICTATION_FORMAT = `audio/pcm;rate=${DICTATION_SAMPLE_RATE};bits=16`;

const CHUNK_SAMPLES = DICTATION_SAMPLE_RATE / 5;
const MAX_TAKE_SAMPLES = DICTATION_SAMPLE_RATE * 600;
const MAX_LIVE_REPLAY_SAMPLES = DICTATION_SAMPLE_RATE * 20;
const LIVE_RECONNECT_DELAYS_MS: readonly number[] = [400, 1200, 2500];
const MAX_LIVE_RECONNECTS_PER_TAKE = 6;
const LEVEL_FLOOR_DB = -55;
const LEVEL_CEILING_DB = -10;
const BASE64_SLICE = 0x8000;
const CLICK_GUARD_MS = 350;
export const WAVEFORM_BARS = 72;
const WAVEFORM_COLUMN_SECONDS = 0.075;
const SILENT_WAVEFORM: readonly number[] = Array.from({ length: WAVEFORM_BARS }, () => 0);
export const liveQuotaFallbackMessage = (): string => t("composer.dictation.liveQuotaFallback");

const NO_SPACE_AFTER_RE = /[\s([{<“‘/]$|(?:^|\s)["'`]$/;
const NO_SPACE_BEFORE_RE = /^(?:[\s,.;:!?…%)\]}>”’]|["'`](?:$|[\s,.;:!?)]))/;

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing";

interface DictationInput extends Pick<DraftContent, "text"> {
  mentions: Readonly<DraftContent["mentions"]>;
}

export interface DictationAnchor {
  targetKey: string;
  text: string;
  range: TextRange;
}

interface SplicedDictation extends DraftContent, TextRange {
  replaced: TextRange;
  inserted: string;
}

interface DictationPreview {
  before: DraftTextSegment[];
  spoken: string;
  after: DraftTextSegment[];
}

type DictationClient = Pick<
  RenDaemonClient,
  | "startDictationStream"
  | "sendDictationStreamChunk"
  | "finishDictationStream"
  | "cancelDictationStream"
  | "subscribeDictationEvents"
>;

type DictationEngineKind = "host" | "live";

export class DictationFailure extends Error {
  readonly code: GeminiFailureCode | undefined;
  readonly reason: DictationLiveErrorReason | undefined;
  readonly params: EdgeErrorParams | undefined;
  readonly resolveMessage: (() => string) | undefined;
  readonly partialMessage: (() => string) | undefined;
  readonly recoverable: boolean;

  constructor(
    message: string,
    code?: GeminiFailureCode,
    detail?: Partial<
      Pick<
        DictationFailure,
        "reason" | "params" | "resolveMessage" | "partialMessage" | "recoverable"
      >
    >,
  ) {
    super(message);
    this.code = code;
    this.reason = detail?.reason;
    this.params = detail?.params;
    this.resolveMessage = detail?.resolveMessage;
    this.partialMessage = detail?.partialMessage;
    this.recoverable = detail?.recoverable ?? false;
  }
}

export interface DictationStreamEvents {
  onPartial: (text: string) => void;
  onError: (err: unknown) => void;
  onFinal?: (text: string) => void;
}

export interface DictationStream {
  chunkSamples: number;
  open: () => Promise<void>;
  send: (pcm: Int16Array<ArrayBuffer>) => void;
  finish: () => Promise<string>;
  cancel: () => void;
  release: () => void;
  bufferedSamples?: () => number;
}

export type DictationStreamFactory = (events: DictationStreamEvents) => DictationStream;

interface DictationOptions {
  client: () => DictationClient | null;
  live?: () => DictationStreamFactory | null;
  onTranscript: (transcript: string, anchor: DictationAnchor) => void;
  onError: (message: string) => void;
  onNotice?: (message: string) => void;
  onQuota?: () => void;
  openCapture?: (handlers: AudioCaptureHandlers) => AudioCapture;
  liveReconnectDelaysMs?: readonly number[];
  onNetworkWake?: (handler: () => void) => () => void;
}

interface LiveReconnectHandle {
  timer: ReturnType<typeof setTimeout> | null;
  wake: () => void;
  cancel: () => void;
  unbindWake: (() => void) | null;
}

interface LiveSourceState {
  kind: "live";
  take: Int16Array[];
  takeBaseSample: number;
  takeEndSample: number;
  committed: string;
  legPartial: string;
  fallbackPartial: string;
  legStartSample: number;
  lastPartialSample: number;
  hadReady: boolean;
  consecutiveReconnects: number;
  totalReconnects: number;
  rootFailure: DictationFailure | null;
  reconnecting: LiveReconnectHandle | null;
}

interface DictationSession {
  source:
    | { kind: "host" }
    | LiveSourceState
    | { kind: "fallback"; error: DictationFailure; salvage: string };
  stream: DictationStream;
  anchor: DictationAnchor;
  capture: AudioCapture;
  started: Promise<void>;
  accepted: boolean;
  downsample: ReturnType<typeof createDownsampler> | null;
  waveform: Waveform;
  queued: Int16Array;
  captured: number;
  sent: number;
  partialText: string;
}

function sliceTakeFrom(
  take: readonly Int16Array[],
  baseSample: number,
  endSample: number,
  fromSample: number,
): Int16Array {
  const start = Math.max(fromSample, baseSample);
  if (start >= endSample) return new Int16Array(0);
  const out = new Int16Array(endSample - start);
  let cursor = baseSample;
  let offset = 0;
  for (const part of take) {
    const partEnd = cursor + part.length;
    if (partEnd > start) {
      const sliceStart = Math.max(0, start - cursor);
      const slice = sliceStart === 0 ? part : part.subarray(sliceStart);
      out.set(slice, offset);
      offset += slice.length;
    }
    cursor = partEnd;
  }
  return out;
}

function hostDictationEngine(client: DictationClient): DictationStreamFactory {
  return (events) => {
    const id = crypto.randomUUID();
    let seq = 0;
    let unsubscribe: (() => void) | null = client.subscribeDictationEvents({
      onPartial: (payload) => {
        if (payload.dictationId === id) events.onPartial(payload.text);
      },
      onError: (payload) => {
        if (payload.dictationId === id) events.onError(payload.error);
      },
    });
    const release = () => {
      unsubscribe?.();
      unsubscribe = null;
    };
    return {
      chunkSamples: CHUNK_SAMPLES,
      open: () => client.startDictationStream(id, DICTATION_FORMAT),
      send: (pcm) => {
        client
          .sendDictationStreamChunk(id, seq, encodePcm16Base64(pcm), DICTATION_FORMAT)
          .catch(events.onError);
        seq += 1;
      },
      finish: async () => (await client.finishDictationStream(id, seq - 1)).text,
      cancel: () => {
        try {
          client.cancelDictationStream(id);
        } catch {
          return;
        }
      },
      release,
    };
  };
}

function joinPcm16(parts: readonly Int16Array[]): Int16Array {
  const joined = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

export function encodePcm16Base64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_SLICE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_SLICE));
  }
  return btoa(binary);
}

function levelFromPower(power: number): number {
  const decibels = 10 * Math.log10(power);
  const level = (decibels - LEVEL_FLOOR_DB) / (LEVEL_CEILING_DB - LEVEL_FLOOR_DB);
  return Math.max(0, Math.min(1, level));
}

interface Waveform {
  push: (samples: Float32Array, sampleRate: number) => boolean;
  levels: () => number[];
}

export function createWaveform(
  bars = WAVEFORM_BARS,
  columnSeconds = WAVEFORM_COLUMN_SECONDS,
): Waveform {
  const ring = new Float32Array(bars);
  let head = 0;
  let power = 0;
  let count = 0;
  return {
    push(samples, sampleRate) {
      const span = Math.max(1, Math.round(sampleRate * columnSeconds));
      let added = false;
      for (const sample of samples) {
        power += sample * sample;
        count += 1;
        if (count < span) continue;
        ring[head] = levelFromPower(power / count);
        head = (head + 1) % bars;
        power = 0;
        count = 0;
        added = true;
      }
      return added;
    },
    levels: () => Array.from({ length: bars }, (_, i) => ring[(head + i) % bars] ?? 0),
  };
}

export function formatDictationTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function createDictationAnchor(
  targetKey: string,
  draft: DictationInput,
  selection: TextRange,
): DictationAnchor {
  return {
    targetKey,
    text: draft.text,
    range: coverTouchedMentions(selection, draft.mentions),
  };
}

function resolveRange(anchor: DictationAnchor, text: string): TextRange {
  return anchor.text === text ? anchor.range : { start: text.length, end: text.length };
}

export function spliceDictationText(
  draft: DictationInput,
  anchor: DictationAnchor,
  transcript: string,
): SplicedDictation | null {
  const spoken = transcript.trim();
  if (!spoken) return null;
  const range = resolveRange(anchor, draft.text);
  const prefix = draft.text.slice(0, range.start);
  const suffix = draft.text.slice(range.end);
  const spaceBefore =
    prefix && !NO_SPACE_AFTER_RE.test(prefix) && !NO_SPACE_BEFORE_RE.test(spoken) ? " " : "";
  const spaceAfter =
    suffix && !NO_SPACE_AFTER_RE.test(spoken) && !NO_SPACE_BEFORE_RE.test(suffix) ? " " : "";
  const inserted = spaceBefore + spoken + spaceAfter;
  const text = prefix + inserted + suffix;
  const start = range.start + spaceBefore.length;
  return {
    text,
    mentions: reconcileMentionBindings(draft.text, text, draft.mentions, {
      prevStart: range.start,
      prevEnd: range.end,
      nextCaret: range.start + inserted.length,
    }),
    start,
    end: start + spoken.length,
    replaced: range,
    inserted,
  };
}

export function previewDictation(
  draft: DictationInput,
  anchor: DictationAnchor,
  spoken: string,
  skills: readonly SkillEntry[] | null = null,
): DictationPreview {
  const spliced = spliceDictationText(draft, anchor, spoken);
  const { end: caret } = resolveRange(anchor, draft.text);
  const { text, mentions, start, end } = spliced ?? { ...draft, start: caret, end: caret };
  const slashes = findSkillTokens(text, skills, mentions);
  const shift = <T extends TextRange>(r: T): T => ({
    ...r,
    start: r.start - end,
    end: r.end - end,
  });
  return {
    before: splitDraftMentions(
      text.slice(0, start),
      mentions.filter((m) => m.end <= start),
      slashes.filter((r) => r.end <= start),
    ),
    spoken: text.slice(start, end),
    after: splitDraftMentions(
      text.slice(end),
      mentions.filter((m) => m.start >= end).map(shift),
      slashes.filter((r) => r.start >= end).map(shift),
    ),
  };
}

export function createDictation(options: DictationOptions) {
  const openCapture = options.openCapture ?? openMicrophone;
  const liveReconnectDelays = options.liveReconnectDelaysMs ?? LIVE_RECONNECT_DELAYS_MS;
  const watchNetwork = options.onNetworkWake ?? onNetworkWake;
  const [phase, setPhase] = createSignal<DictationPhase>("idle");
  const [engine, setEngine] = createSignal<DictationEngineKind | null>(null);
  const [anchor, setAnchor] = createSignal<DictationAnchor | null>(null);
  const [partial, setPartial] = createSignal("");
  const [waveform, setWaveform] = createSignal<readonly number[]>(SILENT_WAVEFORM);
  const [seconds, setSeconds] = createSignal(0);
  const [noticeResolver, setNoticeResolver] = createSignal<(() => string) | null>(null);
  let currentPhase: DictationPhase = "idle";
  let currentNoticeResolver: (() => string) | null = null;
  let session: DictationSession | null = null;
  let endedAt = -Infinity;

  const updatePhase = (next: DictationPhase) => {
    currentPhase = next;
    setPhase(next);
  };

  const updateNoticeResolver = (next: (() => string) | null) => {
    currentNoticeResolver = next;
    setNoticeResolver(() => next);
  };

  const setSessionPartial = (current: DictationSession, text: string) => {
    current.partialText = text;
    setPartial(text);
  };

  const clearReconnect = (current: DictationSession) => {
    if (current.source.kind !== "live" || !current.source.reconnecting) return;
    const pending = current.source.reconnecting;
    current.source.reconnecting = null;
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.unbindWake?.();
    pending.cancel();
  };

  const end = (ended: DictationSession) => {
    session = null;
    endedAt = performance.now();
    clearReconnect(ended);
    void ended.capture.stop();
    ended.stream.release();
    updatePhase("idle");
    setEngine(null);
    setAnchor(null);
    setPartial("");
    setWaveform(SILENT_WAVEFORM);
    setSeconds(0);
  };

  const cancel = (message?: string | (() => string)) => {
    const current = session;
    if (!current) return;
    current.stream.cancel();
    end(current);
    if (!message) return;
    const resolver = typeof message === "function" ? message : () => message;
    updateNoticeResolver(resolver);
    options.onError(resolver());
  };

  const salvageText = (current: DictationSession): string => {
    const live = current.partialText.trim();
    if (current.source.kind === "fallback") {
      const prior = current.source.salvage.trim();
      if (!live) return prior;
      if (!prior) return live;
      return live.length >= prior.length ? live : prior;
    }
    if (current.source.kind === "live") {
      const prior = current.source.fallbackPartial.trim();
      if (!live) return prior;
      if (!prior) return live;
      return live.length >= prior.length ? live : prior;
    }
    return live;
  };

  const fail = (message: string | (() => string), partialMessage?: string | (() => string)) => {
    const current = session;
    if (!current) return;
    const salvaged = salvageText(current);
    const baseResolver = typeof message === "function" ? message : () => message;
    current.stream.cancel();
    end(current);
    if (salvaged) {
      const resolver = partialMessage
        ? typeof partialMessage === "function"
          ? partialMessage
          : () => partialMessage
        : () => t("composer.dictation.partialKept", { error: baseResolver() });
      options.onTranscript(salvaged, current.anchor);
      updateNoticeResolver(resolver);
      options.onError(resolver());
      return;
    }
    updateNoticeResolver(baseResolver);
    options.onError(baseResolver());
  };

  const resolveErrorText = (err: unknown): string => {
    if (err instanceof MicrophoneError) return describeMicrophoneError(err.rawError);
    if (err instanceof DictationFailure && err.resolveMessage) return err.resolveMessage();
    return errorText(err);
  };

  const failureResolver = ({ source }: DictationSession, err: unknown): (() => string) =>
    source.kind === "fallback"
      ? () => `${resolveErrorText(source.error)} ${resolveErrorText(err)}`
      : () => resolveErrorText(err);

  const salvageResolver = (current: DictationSession, err: unknown): (() => string) => {
    if (
      current.source.kind !== "fallback" &&
      err instanceof DictationFailure &&
      err.partialMessage
    ) {
      return err.partialMessage;
    }
    const base = failureResolver(current, err);
    return () => t("composer.dictation.partialKept", { error: base() });
  };

  const failSession = (failed: DictationSession, err: unknown) => {
    if (session !== failed) return;
    const reportedErr =
      failed.source.kind === "live" && failed.source.rootFailure ? failed.source.rootFailure : err;
    const salvaged = salvageText(failed);
    failed.stream.cancel();
    end(failed);
    if (salvaged) {
      const resolver = salvageResolver(failed, reportedErr);
      options.onTranscript(salvaged, failed.anchor);
      updateNoticeResolver(resolver);
      options.onError(resolver());
      return;
    }
    const resolver = failureResolver(failed, reportedErr);
    updateNoticeResolver(resolver);
    options.onError(resolver());
  };

  const failIfCurrent = (failed: DictationSession, err: unknown) => {
    if (session === failed && !recover(failed, err)) failSession(failed, err);
  };

  const bindStream = (
    getCurrent: () => DictationSession | null,
    factory: DictationStreamFactory,
  ): DictationStream => {
    const ref: { stream: DictationStream | null } = { stream: null };
    const active = (): DictationSession | null => {
      const current = getCurrent();
      return current && session === current && current.stream === ref.stream ? current : null;
    };
    ref.stream = factory({
      onPartial: (text) => {
        const current = active();
        if (!current) return;
        if (current.source.kind === "live") {
          const changed = text.trim() !== current.source.legPartial.trim();
          current.source.legPartial = text;
          if (changed && text.trim()) {
            const unsent = current.queued.length + (current.stream.bufferedSamples?.() ?? 0);
            current.source.lastPartialSample = Math.max(
              current.source.legStartSample,
              current.source.takeEndSample - unsent,
            );
          }
          const combined = joinTranscript([current.source.committed, text]);
          if (combined) current.source.fallbackPartial = "";
          setSessionPartial(current, combined || current.source.fallbackPartial);
          return;
        }
        setSessionPartial(current, text);
      },
      onError: (err) => {
        const current = active();
        if (current) failIfCurrent(current, err);
      },
      onFinal: (text) => {
        const current = active();
        if (current) deliver(current, text);
      },
    });
    return ref.stream;
  };

  const openStream = (current: DictationSession): Promise<void> => {
    const stream = current.stream;
    current.started = stream.open().then(() => {
      if (session !== current || current.stream !== stream) return;
      current.accepted = true;
      if (current.source.kind === "live") {
        current.source.hadReady = true;
        current.source.consecutiveReconnects = 0;
        current.source.rootFailure = null;
      }
      sendQueued(current);
    });
    return current.started;
  };

  const scheduleLiveReconnect = (current: DictationSession, err: DictationFailure): boolean => {
    if (current.source.kind !== "live") return false;
    const src = current.source;
    if (src.reconnecting) return true;
    if (
      !src.hadReady ||
      !err.recoverable ||
      src.consecutiveReconnects >= liveReconnectDelays.length ||
      src.totalReconnects >= MAX_LIVE_RECONNECTS_PER_TAKE
    ) {
      return false;
    }
    if (!options.live?.()) return false;

    const failed = current.stream;
    src.rootFailure ??= err;
    if (current.accepted) {
      const legSamples = src.takeEndSample - src.legStartSample;
      const replayWholeLeg =
        currentPhase === "transcribing" && legSamples > 0 && legSamples <= MAX_LIVE_REPLAY_SAMPLES;
      if (replayWholeLeg) {
        if (src.legPartial.trim()) {
          src.fallbackPartial = joinTranscript([src.committed, src.legPartial]);
          src.legPartial = "";
        }
        current.queued = sliceTakeFrom(
          src.take,
          src.takeBaseSample,
          src.takeEndSample,
          src.legStartSample,
        );
      } else {
        if (src.legPartial.trim()) {
          src.committed = joinTranscript([src.committed, src.legPartial]);
          src.legPartial = "";
          src.legStartSample = src.lastPartialSample;
        }
        const replayFrom = Math.max(
          src.legStartSample,
          src.takeEndSample - MAX_LIVE_REPLAY_SAMPLES,
        );
        if (currentPhase === "transcribing" && replayFrom >= src.takeEndSample) {
          return false;
        }
        current.queued = sliceTakeFrom(src.take, src.takeBaseSample, src.takeEndSample, replayFrom);
      }
      current.accepted = false;
    }
    failed.release();

    let resolveGate = () => {};
    let rejectGate = (_reason?: unknown) => {};
    const gatePromise = new Promise<void>((resolve, reject) => {
      resolveGate = resolve;
      rejectGate = reject;
    });
    gatePromise.catch(() => {});
    current.started = gatePromise;
    const delayMs = liveReconnectDelays[src.consecutiveReconnects] ?? 0;
    src.consecutiveReconnects += 1;
    src.totalReconnects += 1;

    let started = false;
    const attempt = () => {
      if (started) return;
      started = true;
      if (src.reconnecting) {
        if (src.reconnecting.timer !== null) clearTimeout(src.reconnecting.timer);
        src.reconnecting.unbindWake?.();
        src.reconnecting = null;
      }
      if (session !== current) {
        resolveGate();
        return;
      }
      const factory = options.live?.();
      if (!factory) {
        rejectGate(err);
        if (currentPhase !== "transcribing") failSession(current, err);
        return;
      }
      current.stream = bindStream(() => current, factory);
      void openStream(current)
        .then(() => resolveGate())
        .catch((reason: unknown) => {
          rejectGate(reason);
          if (currentPhase !== "transcribing") failIfCurrent(current, reason);
        });
    };

    const handle: LiveReconnectHandle = {
      timer: null,
      wake: attempt,
      cancel: () => {
        started = true;
        resolveGate();
      },
      unbindWake: null,
    };
    src.reconnecting = handle;
    handle.unbindWake = watchNetwork(attempt);
    handle.timer = setTimeout(attempt, delayMs);
    return true;
  };

  const recover = (current: DictationSession, err: unknown): boolean => {
    if (err instanceof DictationFailure && err.code === "quota") {
      if (current.source.kind === "fallback") return true;
      options.onQuota?.();
      if (current.source.kind !== "live") return false;
      const client = options.client();
      if (!client) return false;
      const failed = current.stream;
      const priorSalvage = salvageText(current);
      clearReconnect(current);
      current.queued = joinPcm16(current.source.take);
      current.source = { kind: "fallback", error: err, salvage: priorSalvage };
      current.sent = 0;
      current.accepted = false;
      current.stream = bindStream(() => current, hostDictationEngine(client));
      failed.release();
      setEngine("host");
      setSessionPartial(current, "");
      openStream(current).catch((reason: unknown) => failIfCurrent(current, reason));
      return true;
    }
    if (err instanceof DictationFailure) return scheduleLiveReconnect(current, err);
    return false;
  };

  const deliver = (current: DictationSession, text: string) => {
    if (session !== current) return;
    const finalText =
      current.source.kind === "live"
        ? joinTranscript([current.source.committed, text]) || current.source.fallbackPartial
        : text;
    end(current);
    options.onTranscript(finalText, current.anchor);
    if (current.source.kind === "fallback") {
      updateNoticeResolver(liveQuotaFallbackMessage);
      options.onNotice?.(liveQuotaFallbackMessage());
    }
  };

  const queueSamples = (current: DictationSession, pcm: Int16Array) => {
    if (current.source.kind === "live" && pcm.length > 0) {
      current.source.take.push(pcm);
      current.source.takeEndSample += pcm.length;
      while (
        current.source.takeEndSample - current.source.takeBaseSample > MAX_TAKE_SAMPLES &&
        current.source.take.length > 1
      ) {
        const dropped = current.source.take.shift();
        if (dropped) current.source.takeBaseSample += dropped.length;
      }
    }
    current.queued = current.queued.length ? joinPcm16([current.queued, pcm]) : pcm;
  };

  const canSend = (current: DictationSession, stream: DictationStream): boolean =>
    session === current && current.stream === stream && current.accepted;

  const sendQueued = (current: DictationSession, flush = false) => {
    const stream = current.stream;
    if (!canSend(current, stream)) return;
    const size = stream.chunkSamples;
    const queued = current.queued;
    let offset = 0;
    const limit = flush ? queued.length : queued.length - (queued.length % size);
    while (offset < limit) {
      const chunk = queued.slice(offset, offset + size);
      offset += size;
      current.queued = queued.subarray(Math.min(offset, queued.length));
      current.sent += 1;
      stream.send(chunk);
      if (!canSend(current, stream)) return;
    }
    if (offset > 0 && current.queued.buffer === queued.buffer) {
      current.queued = current.queued.length > 0 ? current.queued.slice() : new Int16Array(0);
    }
  };

  const pickEngine = (): { kind: DictationEngineKind; engine: DictationStreamFactory } | null => {
    const live = options.live?.() ?? null;
    if (live) return { kind: "live", engine: live };
    const client = options.client();
    return client ? { kind: "host", engine: hostDictationEngine(client) } : null;
  };

  const start = async (startAnchor: DictationAnchor) => {
    if (session) return;
    const picked = pickEngine();
    if (!picked) return;
    updateNoticeResolver(null);

    const onSamples = (samples: Float32Array, sampleRate: number) => {
      if (session !== current) return;
      current.downsample ??= createDownsampler(sampleRate);
      current.captured += samples.length;
      queueSamples(current, current.downsample(samples));
      if (current.waveform.push(samples, sampleRate)) setWaveform(current.waveform.levels());
      setSeconds(Math.floor(current.captured / sampleRate));
      try {
        sendQueued(current);
      } catch (err) {
        failIfCurrent(current, err);
      }
    };

    let currentRef: DictationSession | null = null;
    const current: DictationSession = {
      source:
        picked.kind === "live"
          ? {
              kind: "live",
              take: [],
              takeBaseSample: 0,
              takeEndSample: 0,
              committed: "",
              legPartial: "",
              fallbackPartial: "",
              legStartSample: 0,
              lastPartialSample: 0,
              hadReady: false,
              consecutiveReconnects: 0,
              totalReconnects: 0,
              rootFailure: null,
              reconnecting: null,
            }
          : { kind: "host" },
      stream: bindStream(() => currentRef, picked.engine),
      anchor: startAnchor,
      capture: openCapture({ onSamples, onEnded: () => void finish() }),
      started: Promise.resolve(),
      accepted: false,
      downsample: null,
      waveform: createWaveform(),
      queued: new Int16Array(0),
      captured: 0,
      sent: 0,
      partialText: "",
    };
    currentRef = current;
    session = current;
    setAnchor(startAnchor);
    setEngine(picked.kind);
    updatePhase("starting");

    try {
      await current.capture.ready;
      if (session !== current) return;
      const opening = openStream(current);
      updatePhase("recording");
      await opening;
    } catch (err) {
      failIfCurrent(current, err);
    }
  };

  const finish = async () => {
    const current = session;
    if (!current || currentPhase === "transcribing") return;
    if (currentPhase === "starting") {
      cancel();
      return;
    }
    const flushed = current.capture.stop({ flush: true });
    updatePhase("transcribing");
    try {
      await flushed;
    } catch (err) {
      failIfCurrent(current, err);
      return;
    }
    if (session !== current) return;
    const tail = current.downsample?.(new Float32Array(0), true) ?? new Int16Array(0);
    queueSamples(current, tail);
    if (current.sent === 0 && current.queued.length === 0) {
      if (current.source.kind === "live" && current.source.committed.trim()) {
        deliver(current, "");
        return;
      }
      cancel();
      options.onTranscript("", current.anchor);
      return;
    }
    if (current.source.kind === "live" && current.source.reconnecting) {
      current.source.reconnecting.wake();
    }
    for (;;) {
      try {
        await current.started;
        if (session !== current) return;
        sendQueued(current, true);
        deliver(current, await current.stream.finish());
        return;
      } catch (err) {
        if (session !== current) return;
        if (!recover(current, err)) {
          failSession(current, err);
          return;
        }
      }
    }
  };

  const notice = () => noticeResolver()?.() ?? null;
  const dismissNotice = () => {
    if (!currentNoticeResolver) return false;
    updateNoticeResolver(null);
    return true;
  };

  const blocksClick = ({ detail, timeStamp }: Pick<MouseEvent, "detail" | "timeStamp">) =>
    session === null && detail > 0 && timeStamp - endedAt < CLICK_GUARD_MS;

  return {
    phase,
    engine,
    anchor,
    partial,
    waveform,
    seconds,
    notice,
    dismissNotice,
    start,
    finish,
    cancel,
    fail,
    blocksClick,
  };
}

export function bindDictationGuards(
  dictation: {
    engine: Accessor<DictationEngineKind | null>;
    cancel: (message?: string | (() => string)) => void;
    fail?: (message: string | (() => string), partialMessage?: string | (() => string)) => void;
  },
  guards: {
    sessionKey: Accessor<string | null>;
    held: Accessor<boolean>;
    locked: Accessor<boolean>;
    offline: Accessor<boolean>;
    offlineHostMessage: string | (() => string);
    offlineHostPartialMessage?: string | (() => string);
  },
): void {
  createEffect(guards.sessionKey, () => dictation.cancel(), { defer: true });
  createEffect(guards.held, (held) => {
    if (held) dictation.cancel();
  });
  createEffect(
    guards.locked,
    (locked) => {
      if (locked) dictation.cancel();
    },
    { defer: true },
  );
  createEffect(guards.offline, (offline) => {
    if (offline && untrack(dictation.engine) === "host") {
      if (dictation.fail) {
        dictation.fail(guards.offlineHostMessage, guards.offlineHostPartialMessage);
      } else {
        dictation.cancel(guards.offlineHostMessage);
      }
    }
  });
  createEffect(dictation.engine, (activeEngine) => {
    if (!activeEngine) return undefined;
    return onVisibilityChange((hidden) => {
      if (hidden) dictation.cancel();
    });
  });
  onSettled(() => () => dictation.cancel());
}
