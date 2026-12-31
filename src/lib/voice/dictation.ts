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
import {
  coverTouchedMentions,
  reconcileMentionBindings,
  splitDraftMentions,
  type DraftTextSegment,
  type TextRange,
} from "../composer/mentions";
import type { DraftContent } from "../composer/composerDrafts";
import type { RenDaemonClient } from "../daemon/daemon";
import { findSkillTokens, type SkillEntry } from "../composer/skills";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { EdgeErrorParams, VoiceLiveErrorReason } from "../platform/edgeContract";
import { onVisibilityChange } from "../platform/wake";
import type { GeminiFailureCode } from "./voiceConfig";

export const DICTATION_FORMAT = `audio/pcm;rate=${DICTATION_SAMPLE_RATE};bits=16`;

const CHUNK_SAMPLES = DICTATION_SAMPLE_RATE / 5;
const LEVEL_FLOOR_DB = -55;
const LEVEL_CEILING_DB = -10;
const BASE64_SLICE = 0x8000;
const CLICK_GUARD_MS = 350;
export const WAVEFORM_BARS = 72;
const WAVEFORM_COLUMN_SECONDS = 0.075;
const SILENT_WAVEFORM: readonly number[] = Array.from({ length: WAVEFORM_BARS }, () => 0);
export const liveQuotaFallbackMessage = (): string => t("composer.voice.liveQuotaFallback");

const NO_SPACE_AFTER_RE = /[\s([{<“‘/]$|(?:^|\s)["'`]$/;
const NO_SPACE_BEFORE_RE = /^(?:[\s,.;:!?…%)\]}>”’]|["'`](?:$|[\s,.;:!?)]))/;

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing";

interface DictationDraft extends Pick<DraftContent, "text"> {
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
  readonly reason: VoiceLiveErrorReason | undefined;
  readonly params: EdgeErrorParams | undefined;
  readonly resolveMessage: (() => string) | undefined;

  constructor(
    message: string,
    code?: GeminiFailureCode,
    detail?: Partial<Pick<DictationFailure, "reason" | "params" | "resolveMessage">>,
  ) {
    super(message);
    this.code = code;
    this.reason = detail?.reason;
    this.params = detail?.params;
    this.resolveMessage = detail?.resolveMessage;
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
  send: (pcm: Int16Array) => void;
  finish: () => Promise<string>;
  cancel: () => void;
  release: () => void;
}

export type DictationEngine = (events: DictationStreamEvents) => DictationStream;

interface DictationOptions {
  client: () => DictationClient | null;
  live?: () => DictationEngine | null;
  onTranscript: (transcript: string, anchor: DictationAnchor) => void;
  onError: (message: string) => void;
  onNotice?: (message: string) => void;
  onQuota?: () => void;
  openCapture?: (handlers: AudioCaptureHandlers) => AudioCapture;
}

interface DictationSession {
  kind: DictationEngineKind;
  stream: DictationStream;
  anchor: DictationAnchor;
  capture: AudioCapture;
  started: Promise<void>;
  accepted: boolean;
  downsample: ReturnType<typeof createDownsampler> | null;
  waveform: Waveform;
  queued: Int16Array;
  take: Int16Array[] | null;
  fellBack: unknown;
  captured: number;
  sent: number;
}

function daemonDictationEngine(client: DictationClient): DictationEngine {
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

function concatPcm16(a: Int16Array, b: Int16Array): Int16Array {
  const joined = new Int16Array(a.length + b.length);
  joined.set(a);
  joined.set(b, a.length);
  return joined;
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
  draft: DictationDraft,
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
  draft: DictationDraft,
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
  draft: DictationDraft,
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

  const end = (ended: DictationSession) => {
    session = null;
    endedAt = performance.now();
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

  const resolveErrorText = (err: unknown): string => {
    if (err instanceof MicrophoneError) return describeMicrophoneError(err.rawError);
    if (err instanceof DictationFailure && err.resolveMessage) return err.resolveMessage();
    return errorText(err);
  };

  const failureResolver = ({ fellBack }: DictationSession, err: unknown): (() => string) =>
    fellBack !== null
      ? () => `${resolveErrorText(fellBack)} ${resolveErrorText(err)}`
      : () => resolveErrorText(err);

  const failIfCurrent = (failed: DictationSession, err: unknown) => {
    if (session === failed && !recover(failed, err)) cancel(failureResolver(failed, err));
  };

  const streamEvents = (current: DictationSession): DictationStreamEvents => ({
    onPartial: (text) => {
      if (session === current) setPartial(text);
    },
    onError: (err) => failIfCurrent(current, err),
    onFinal: (text) => deliver(current, text),
  });

  const openStream = (current: DictationSession): Promise<void> => {
    const stream = current.stream;
    current.started = stream.open().then(() => {
      if (session !== current || current.stream !== stream) return;
      current.accepted = true;
      sendQueued(current);
    });
    return current.started;
  };

  const recover = (current: DictationSession, err: unknown): boolean => {
    if (!(err instanceof DictationFailure) || err.code !== "quota") return false;
    if (current.fellBack !== null) return true;
    options.onQuota?.();
    const client = current.kind === "live" && current.take ? options.client() : null;
    if (!client || !current.take) return false;
    const failed = current.stream;
    current.kind = "host";
    current.fellBack = err;
    current.queued = joinPcm16(current.take);
    current.take = null;
    current.sent = 0;
    current.accepted = false;
    current.stream = daemonDictationEngine(client)(streamEvents(current));
    failed.release();
    setEngine("host");
    setPartial("");
    openStream(current).catch((reason: unknown) => failIfCurrent(current, reason));
    return true;
  };

  const deliver = (current: DictationSession, text: string) => {
    if (session !== current) return;
    end(current);
    options.onTranscript(text, current.anchor);
    if (current.fellBack !== null) {
      updateNoticeResolver(liveQuotaFallbackMessage);
      options.onNotice?.(liveQuotaFallbackMessage());
    }
  };

  const sendQueued = (current: DictationSession, flush = false) => {
    if (!current.accepted) return;
    const size = current.stream.chunkSamples;
    const queued = current.queued;
    let offset = 0;
    const limit = flush ? queued.length : queued.length - (queued.length % size);
    while (offset < limit) {
      current.stream.send(queued.slice(offset, offset + size));
      current.sent += 1;
      offset += size;
    }
    if (offset > 0) current.queued = queued.slice(Math.min(offset, queued.length));
  };

  const pickEngine = (): { kind: DictationEngineKind; engine: DictationEngine } | null => {
    const live = options.live?.() ?? null;
    if (live) return { kind: "live", engine: live };
    const client = options.client();
    return client ? { kind: "host", engine: daemonDictationEngine(client) } : null;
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
      const pcm = current.downsample(samples);
      current.take?.push(pcm);
      current.queued = concatPcm16(current.queued, pcm);
      if (current.waveform.push(samples, sampleRate)) setWaveform(current.waveform.levels());
      setSeconds(Math.floor(current.captured / sampleRate));
      try {
        sendQueued(current);
      } catch (err) {
        failIfCurrent(current, err);
      }
    };

    const current: DictationSession = {
      kind: picked.kind,
      stream: picked.engine({
        onPartial: (text) => events.onPartial(text),
        onError: (err) => events.onError(err),
        onFinal: (text) => events.onFinal?.(text),
      }),
      anchor: startAnchor,
      capture: openCapture({ onSamples, onEnded: () => void finish() }),
      started: Promise.resolve(),
      accepted: false,
      downsample: null,
      waveform: createWaveform(),
      queued: new Int16Array(0),
      take: picked.kind === "live" ? [] : null,
      fellBack: null,
      captured: 0,
      sent: 0,
    };
    const events = streamEvents(current);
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
    current.take?.push(tail);
    current.queued = concatPcm16(current.queued, tail);
    if (current.sent === 0 && current.queued.length === 0) {
      cancel();
      options.onTranscript("", current.anchor);
      return;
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
          cancel(failureResolver(current, err));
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
    blocksClick,
  };
}

export function bindDictationGuards(
  dictation: {
    engine: Accessor<DictationEngineKind | null>;
    cancel: (message?: string | (() => string)) => void;
  },
  guards: {
    sessionKey: Accessor<string | null>;
    held: Accessor<boolean>;
    locked: Accessor<boolean>;
    offline: Accessor<boolean>;
    offlineHostMessage: string | (() => string);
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
      dictation.cancel(guards.offlineHostMessage);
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
