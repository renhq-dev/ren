import type pino from "pino";
import { Pcm16MonoResampler } from "../agent/pcm16-resampler.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../speech/speech-provider.js";
import { toResolver, type Resolvable } from "../speech/provider-resolver.js";
import { DEFAULT_SILENCE_PEAK_THRESHOLD, pcm16lePeakAbs } from "../speech/audio.js";

const PCM_CHANNELS = 1;
const PCM_BITS_PER_SAMPLE = 16;
const DEFAULT_DICTATION_FINAL_TIMEOUT_MS = 10000;
const DEFAULT_DICTATION_AUTO_COMMIT_SECONDS = 15;
const DEFAULT_DICTATION_FINAL_IDLE_TIMEOUT_MS = 90 * 1000;
const DEFAULT_DICTATION_FINAL_HARD_CEILING_MS = 30 * 60 * 1000;
const DICTATION_FINAL_TIMEOUT_PER_PENDING_SEGMENT_MS = 15 * 1000;
const DICTATION_FINAL_TIMEOUT_PER_PENDING_AUDIO_SECOND_MS = 1500;
const DICTATION_FINAL_TIMEOUT_PER_MISSING_SEQ_MS = 250;

function parseDictationInputRate(format: string): number | null {
  const match = /(?:^|[;,\s])rate\s*=\s*([^;,\s]*)/i.exec(format);
  if (!match) {
    return 16000;
  }
  const raw = match[1];
  if (raw.length === 0) {
    return null;
  }
  const rate = Number(raw);
  if (!Number.isInteger(rate) || rate <= 0) {
    return null;
  }
  return rate;
}


interface DictationStreamState {
  dictationId: string;
  inputRate: number;
  inputFormat: string;
  stt: StreamingTranscriptionSession;
  outputRate: number;
  resampler: Pcm16MonoResampler | null;
  receivedChunks: Map<number, Buffer>;
  nextSeqToForward: number;
  ackSeq: number;
  sttReady: boolean;
  connectSettled: Promise<void>;
  resolveConnectSettled: () => void;
  failed: boolean;
  autoCommitBytes: number;
  bytesSinceCommit: number;
  peakSinceCommit: number;
  committedSegmentIds: string[];
  transcriptsBySegmentId: Map<string, string>;
  finalTranscriptSegmentIds: Set<string>;
  pendingCommitByteQueue: number[];
  committedBytesBySegmentId: Map<string, number>;
  awaitingFinalCommit: boolean;
  finishRequested: boolean;
  finishSealed: boolean;
  finalSeq: number | null;
  finalTimeout: ReturnType<typeof setTimeout> | null;
  finalHardCeilingTimeout: ReturnType<typeof setTimeout> | null;
  finalWatchdogIdleMs: number | null;
}

export type DictationStreamOutboundMessage =
  | { type: "dictation_stream_ack"; payload: { dictationId: string; ackSeq: number } }
  | {
      type: "dictation_stream_finish_accepted";
      payload: { dictationId: string; timeoutMs: number };
    }
  | { type: "dictation_stream_partial"; payload: { dictationId: string; text: string } }
  | { type: "dictation_stream_final"; payload: { dictationId: string; text: string } }
  | {
      type: "dictation_stream_error";
      payload: { dictationId: string; error: string; retryable: boolean };
    };

export class DictationStreamManager {
  private readonly logger: pino.Logger;
  private readonly emit: (msg: DictationStreamOutboundMessage) => void;
  private readonly resolveStt: () => SpeechToTextProvider | null;
  private readonly finalTimeoutMs: number;
  private readonly finalIdleTimeoutMs: number;
  private readonly finalHardCeilingMs: number;
  private readonly autoCommitSeconds: number;
  private readonly onIdle: (() => void) | undefined;
  private readonly streams = new Map<string, DictationStreamState>();

  constructor(params: {
    logger: pino.Logger;
    emit: (msg: DictationStreamOutboundMessage) => void;
    stt: Resolvable<SpeechToTextProvider | null>;
    finalTimeoutMs?: number;
    finalIdleTimeoutMs?: number;
    finalHardCeilingMs?: number;
    autoCommitSeconds?: number;
    onIdle?: () => void;
  }) {
    this.onIdle = params.onIdle;
    this.logger = params.logger.child({ component: "dictation-stream-manager" });
    this.emit = params.emit;
    this.resolveStt = toResolver(params.stt);
    this.finalTimeoutMs = params.finalTimeoutMs ?? DEFAULT_DICTATION_FINAL_TIMEOUT_MS;
    this.finalIdleTimeoutMs = params.finalIdleTimeoutMs ?? DEFAULT_DICTATION_FINAL_IDLE_TIMEOUT_MS;
    this.finalHardCeilingMs = params.finalHardCeilingMs ?? DEFAULT_DICTATION_FINAL_HARD_CEILING_MS;
    this.autoCommitSeconds = params.autoCommitSeconds ?? DEFAULT_DICTATION_AUTO_COMMIT_SECONDS;
  }

  get hasDemand(): boolean {
    return this.streams.size > 0;
  }

  public cleanupAll(): void {
    const failures: unknown[] = [];
    for (const dictationId of this.streams.keys()) {
      try {
        this.cleanupDictationStream(dictationId);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Dictation cleanup failed");
  }

  public async handleStart(dictationId: string, format: string): Promise<void> {
    this.cleanupDictationStream(dictationId);

    const sttProvider = this.resolveStt();
    if (!sttProvider) {
      this.failDictationStream(dictationId, "Dictation STT not configured", false);
      return;
    }

    const inputRate = parseDictationInputRate(format);
    if (inputRate === null) {
      this.failDictationStream(
        dictationId,
        `Invalid dictation input rate in format: ${format}`,
        false,
      );
      return;
    }

    let stt: ReturnType<SpeechToTextProvider["createSession"]>;
    try {
      stt = sttProvider.createSession();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.failDictationStream(dictationId, message, false);
      return;
    }

    let resolveConnectSettled!: () => void;
    const connectSettled = new Promise<void>((resolve) => {
      resolveConnectSettled = resolve;
    });

    const state: DictationStreamState = {
      dictationId,
      inputRate,
      inputFormat: format,
      stt,
      outputRate: stt.requiredSampleRate,
      resampler: null,
      receivedChunks: new Map(),
      nextSeqToForward: 0,
      ackSeq: -1,
      sttReady: false,
      connectSettled,
      resolveConnectSettled,
      failed: false,
      autoCommitBytes: 0,
      bytesSinceCommit: 0,
      peakSinceCommit: 0,
      committedSegmentIds: [],
      transcriptsBySegmentId: new Map(),
      finalTranscriptSegmentIds: new Set(),
      pendingCommitByteQueue: [],
      committedBytesBySegmentId: new Map(),
      awaitingFinalCommit: false,
      finishRequested: false,
      finishSealed: false,
      finalSeq: null,
      finalTimeout: null,
      finalHardCeilingTimeout: null,
      finalWatchdogIdleMs: null,
    };
    this.streams.set(dictationId, state);

    stt.on("committed", ({ segmentId }) => {
      if (!this.isActiveStream(state)) {
        return;
      }
      this.resetFinalizationInactivityWatchdog(state);
      const committedBytes = state.pendingCommitByteQueue.shift();
      if (committedBytes !== undefined) {
        state.committedBytesBySegmentId.set(segmentId, committedBytes);
      }
      state.committedSegmentIds.push(segmentId);

      if (state.finishRequested && state.awaitingFinalCommit) {
        state.awaitingFinalCommit = false;
      }

      this.maybeFinalizeDictationStream(dictationId);
    });

    stt.on("transcript", ({ segmentId, transcript, isFinal }) => {
      if (!this.isActiveStream(state)) {
        return;
      }
      this.resetFinalizationInactivityWatchdog(state);
      state.transcriptsBySegmentId.set(segmentId, transcript);
      if (isFinal) {
        state.finalTranscriptSegmentIds.add(segmentId);
        state.committedBytesBySegmentId.delete(segmentId);
      }

      if (state.finishRequested && state.awaitingFinalCommit && isFinal) {
        state.awaitingFinalCommit = false;
      }

      const orderedIds = state.committedSegmentIds.includes(segmentId)
        ? state.committedSegmentIds
        : [...state.committedSegmentIds, segmentId];
      const partialText = orderedIds
        .map((id) => state.transcriptsBySegmentId.get(id) ?? "")
        .join(" ")
        .trim();
      this.emitDictationPartial(dictationId, partialText);

      this.maybeSealDictationStreamFinish(dictationId);
      this.maybeFinalizeDictationStream(dictationId);
    });

    stt.on("error", (err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (!this.isActiveStream(state)) return;
      this.failAndCleanupDictationStream(dictationId, message, true);
    });

    // Acknowledge immediately so cold STT startup (e.g. local Sherpa model load)
    // does not block the client past its start timeout; buffer chunks until connected.
    this.emitDictationAck(dictationId, -1);
    void this.connectStt(state);
  }

  private isActiveStream(state: DictationStreamState): boolean {
    return !state.failed && this.streams.get(state.dictationId) === state;
  }

  private async connectStt(state: DictationStreamState): Promise<void> {
    try {
      await state.stt.connect();
      if (!this.isActiveStream(state)) {
        return;
      }

      const outputRate = state.stt.requiredSampleRate;
      state.outputRate = outputRate;
      state.resampler =
        state.inputRate === outputRate
          ? null
          : new Pcm16MonoResampler({
              inputRate: state.inputRate,
              outputRate,
            });
      const autoCommitSeconds = this.autoCommitSeconds;
      state.autoCommitBytes =
        autoCommitSeconds > 0 ? Math.max(1, Math.round(autoCommitSeconds * outputRate * 2)) : 0;
      state.sttReady = true;

      const previousAckSeq = state.ackSeq;
      if (!this.flushBufferedChunks(state)) {
        return;
      }
      if (state.ackSeq > previousAckSeq) {
        this.emitDictationAck(state.dictationId, state.ackSeq);
      }
    } catch (error) {
      if (!this.isActiveStream(state)) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.failDictationStream(state.dictationId, message, true);
      this.cleanupDictationStream(state.dictationId);
    } finally {
      state.resolveConnectSettled();
    }
  }

  private flushBufferedChunks(state: DictationStreamState): boolean {
    let forwardedCount = 0;
    while (state.receivedChunks.has(state.nextSeqToForward)) {
      const seq = state.nextSeqToForward;
      const pcm16 = state.receivedChunks.get(seq)!;
      state.receivedChunks.delete(seq);

      let resampled: Buffer;
      try {
        resampled = state.resampler ? state.resampler.processChunk(pcm16) : pcm16;
        if (resampled.length > 0) {
          state.stt.appendPcm16(resampled);
          state.bytesSinceCommit += resampled.length;
          state.peakSinceCommit = Math.max(state.peakSinceCommit, pcm16lePeakAbs(resampled));
          this.maybeAutoCommitDictationSegment(state);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void this.failAndCleanupDictationStream(state.dictationId, message, true);
        return false;
      }


      state.nextSeqToForward += 1;
      state.ackSeq = state.nextSeqToForward - 1;
      forwardedCount += 1;
    }

    if (forwardedCount > 0) {
      this.resetFinalizationInactivityWatchdog(state);
    }

    return true;
  }

  public async handleChunk(params: {
    dictationId: string;
    seq: number;
    audioBase64: string;
    format: string;
  }): Promise<void> {
    const state = this.streams.get(params.dictationId);
    if (!state || !this.isActiveStream(state)) {
      this.emitUnknownStreamError(params.dictationId);
      return;
    }

    if (params.format !== state.inputFormat) {
      this.failAndCleanupDictationStream(
        params.dictationId,
        `Mismatched dictation stream format: ${params.format}`,
        false,
      );
      return;
    }

    if (params.seq < state.nextSeqToForward) {
      this.emitDictationAck(params.dictationId, state.ackSeq);
      return;
    }

    if (!state.receivedChunks.has(params.seq)) {
      state.receivedChunks.set(params.seq, Buffer.from(params.audioBase64, "base64"));
    }

    if (!state.sttReady) {
      this.emitDictationAck(params.dictationId, state.ackSeq);
      return;
    }

    if (!this.flushBufferedChunks(state)) {
      return;
    }

    this.emitDictationAck(params.dictationId, state.ackSeq);
    this.maybeSealDictationStreamFinish(params.dictationId);
    this.maybeFinalizeDictationStream(params.dictationId);
  }

  public async handleFinish(dictationId: string, finalSeq: number): Promise<void> {
    const state = this.streams.get(dictationId);
    if (!state || !this.isActiveStream(state)) {
      this.failDictationStream(dictationId, "Dictation stream not started", true);
      return;
    }

    state.finishRequested = true;
    state.finalSeq = finalSeq;

    if (
      finalSeq >= 0 &&
      state.ackSeq < 0 &&
      state.nextSeqToForward === 0 &&
      state.receivedChunks.size === 0
    ) {
      this.logger.debug(
        {
          dictationId,
          finalSeq,
          ackSeq: state.ackSeq,
          nextSeqToForward: state.nextSeqToForward,
          receivedChunks: state.receivedChunks.size,
          bytesSinceCommit: state.bytesSinceCommit,
        },
        "Dictation finish: no chunks received (failing fast)",
      );
      this.failDictationStream(
        dictationId,
        `Dictation finished (finalSeq=${finalSeq}) but no audio chunks were received`,
        true,
      );
      this.cleanupDictationStream(dictationId);
      return;
    }

    if (!state.sttReady) {
      await state.connectSettled;
      if (!this.isActiveStream(state)) {
        return;
      }
    }

    this.maybeSealDictationStreamFinish(dictationId);
    this.maybeFinalizeDictationStream(dictationId);

    const updatedState = this.streams.get(dictationId);
    if (!updatedState || !this.isActiveStream(updatedState)) {
      return;
    }

    const timeoutEstimate = this.estimateFinalizationTimeout(updatedState);
    this.armFinalizationWatchdog(updatedState, timeoutEstimate.timeoutMs);

    this.emit({
      type: "dictation_stream_finish_accepted",
      payload: {
        dictationId,
        timeoutMs: timeoutEstimate.timeoutMs,
      },
    });

    this.logger.debug(
      {
        dictationId,
        finalSeq,
        ackSeq: updatedState.ackSeq,
        pendingSegments: timeoutEstimate.pendingSegments,
        pendingAudioSeconds: timeoutEstimate.pendingAudioSeconds,
        missingSeqCount: timeoutEstimate.missingSeqCount,
        timeoutMs: timeoutEstimate.timeoutMs,
        idleTimeoutMs: this.finalIdleTimeoutMs,
        hardCeilingMs: this.finalHardCeilingMs,
      },
      "Accepted dictation finish request with progress-resetting watchdog",
    );
  }

  public handleCancel(dictationId: string): void {
    this.cleanupDictationStream(dictationId);
  }

  private emitDictationAck(dictationId: string, ackSeq: number): void {
    this.emit({ type: "dictation_stream_ack", payload: { dictationId, ackSeq } });
  }

  private emitDictationPartial(dictationId: string, text: string): void {
    this.emit({ type: "dictation_stream_partial", payload: { dictationId, text } });
  }

  // Chunks keep arriving for a stream the daemon already dropped, one error
  // per chunk; the failure that dropped it is logged where it happened.
  private emitUnknownStreamError(dictationId: string): void {
    this.emit({
      type: "dictation_stream_error",
      payload: { dictationId, error: "Dictation stream not started", retryable: true },
    });
  }

  private failDictationStream(dictationId: string, error: string, retryable: boolean): void {
    this.logger.warn({ dictationId, error, retryable }, "Dictation stream failed");
    this.emit({
      type: "dictation_stream_error",
      payload: { dictationId, error, retryable },
    });
  }

  private failAndCleanupDictationStream(
    dictationId: string,
    error: string,
    retryable: boolean,
  ): void {
    const state = this.streams.get(dictationId);
    if (!state || !this.isActiveStream(state)) return;
    state.failed = true;
    this.logger.warn(
      { dictationId, error, retryable, ackSeq: state.ackSeq },
      "Dictation stream failed",
    );
    this.emit({
      type: "dictation_stream_error",
      payload: { dictationId, error, retryable },
    });
    this.cleanupDictationStream(dictationId);
  }

  private armFinalizationWatchdog(state: DictationStreamState, timeoutMs: number): void {
    state.finalWatchdogIdleMs = Math.max(this.finalIdleTimeoutMs, timeoutMs);
    this.resetFinalizationInactivityWatchdog(state);

    if (state.finalHardCeilingTimeout) {
      clearTimeout(state.finalHardCeilingTimeout);
    }
    state.finalHardCeilingTimeout = setTimeout(() => {
      this.logger.warn(
        {
          dictationId: state.dictationId,
          hardCeilingMs: this.finalHardCeilingMs,
          reason: "hard_ceiling",
        },
        "Dictation finalization hit hard ceiling timeout",
      );
      void this.failAndCleanupDictationStream(
        state.dictationId,
        "Timed out waiting for final transcription",
        true,
      );
    }, this.finalHardCeilingMs);
  }

  private resetFinalizationInactivityWatchdog(state: DictationStreamState): void {
    if (state.finalWatchdogIdleMs === null || !this.isActiveStream(state)) {
      return;
    }
    if (state.finalTimeout) {
      clearTimeout(state.finalTimeout);
    }
    const idleTimeoutMs = state.finalWatchdogIdleMs;
    state.finalTimeout = setTimeout(() => {
      this.logger.warn(
        {
          dictationId: state.dictationId,
          idleTimeoutMs,
          reason: "inactivity",
        },
        "Dictation finalization timed out waiting for progress",
      );
      void this.failAndCleanupDictationStream(
        state.dictationId,
        "Timed out waiting for final transcription",
        true,
      );
    }, idleTimeoutMs);
  }

  private cleanupDictationStream(dictationId: string): void {
    const state = this.streams.get(dictationId) ?? null;
    if (!state) {
      return;
    }
    state.resolveConnectSettled();
    if (state.finalTimeout) {
      clearTimeout(state.finalTimeout);
      state.finalTimeout = null;
    }
    if (state.finalHardCeilingTimeout) {
      clearTimeout(state.finalHardCeilingTimeout);
      state.finalHardCeilingTimeout = null;
    }
    state.finalWatchdogIdleMs = null;
    this.streams.delete(dictationId);
    try {
      state.stt.close();
    } finally {
      if (this.streams.size === 0) this.onIdle?.();
    }
  }

  private estimateFinalizationTimeout(state: DictationStreamState): {
    timeoutMs: number;
    pendingSegments: number;
    pendingAudioSeconds: number;
    missingSeqCount: number;
  } {
    const bytesPerSecond = Math.max(1, state.outputRate * PCM_CHANNELS * (PCM_BITS_PER_SAMPLE / 8));
    const pendingCommittedSegments = state.committedSegmentIds.reduce((count, segmentId) => {
      return state.finalTranscriptSegmentIds.has(segmentId) ? count : count + 1;
    }, 0);
    const pendingSegments = pendingCommittedSegments + state.pendingCommitByteQueue.length;
    let pendingCommittedBytes = 0;
    for (const bytes of state.pendingCommitByteQueue) {
      pendingCommittedBytes += bytes;
    }
    for (const [segmentId, bytes] of state.committedBytesBySegmentId) {
      if (!state.finalTranscriptSegmentIds.has(segmentId)) {
        pendingCommittedBytes += bytes;
      }
    }
    const pendingAudioSeconds = Math.ceil(
      Math.max(0, state.bytesSinceCommit + pendingCommittedBytes) / bytesPerSecond,
    );
    const missingSeqCount =
      state.finalSeq === null ? 0 : Math.max(0, state.finalSeq - state.ackSeq);

    const extraMs =
      pendingSegments * DICTATION_FINAL_TIMEOUT_PER_PENDING_SEGMENT_MS +
      pendingAudioSeconds * DICTATION_FINAL_TIMEOUT_PER_PENDING_AUDIO_SECOND_MS +
      missingSeqCount * DICTATION_FINAL_TIMEOUT_PER_MISSING_SEQ_MS;

    const timeoutMs = Math.max(
      this.finalTimeoutMs,
      this.finalIdleTimeoutMs,
      Math.min(this.finalHardCeilingMs, this.finalTimeoutMs + extraMs),
    );

    return {
      timeoutMs,
      pendingSegments,
      pendingAudioSeconds,
      missingSeqCount,
    };
  }

  private maybeAutoCommitDictationSegment(state: DictationStreamState): void {
    if (state.autoCommitBytes <= 0 || state.bytesSinceCommit < state.autoCommitBytes) {
      return;
    }
    if (state.peakSinceCommit < DEFAULT_SILENCE_PEAK_THRESHOLD) {
      state.stt.clear();
      state.bytesSinceCommit = 0;
      state.peakSinceCommit = 0;
      return;
    }

    this.requestDictationCommit(state);
  }

  private requestDictationCommit(state: DictationStreamState): void {
    const commitBytes = state.bytesSinceCommit;
    state.bytesSinceCommit = 0;
    state.peakSinceCommit = 0;
    state.pendingCommitByteQueue.push(commitBytes);
    try {
      state.stt.commit();
    } catch (error) {
      state.pendingCommitByteQueue.pop();
      state.bytesSinceCommit = commitBytes;
      throw error;
    }
  }

  private maybeSealDictationStreamFinish(dictationId: string): void {
    const state = this.streams.get(dictationId);
    if (!state || !state.sttReady || !this.isActiveStream(state)) {
      return;
    }
    if (!state.finishRequested || state.finalSeq === null) {
      return;
    }
    if (state.ackSeq < state.finalSeq) {
      return;
    }
    if (state.finishSealed) {
      return;
    }

    if (state.bytesSinceCommit > 0) {
      if (state.peakSinceCommit < DEFAULT_SILENCE_PEAK_THRESHOLD) {
        this.logger.debug(
          {
            dictationId,
            bytesSinceCommit: state.bytesSinceCommit,
            peakSinceCommit: state.peakSinceCommit,
          },
          "Dictation finish: clearing silence-only tail (skip final commit)",
        );
        state.stt.clear();
        state.bytesSinceCommit = 0;
        state.peakSinceCommit = 0;
        state.awaitingFinalCommit = false;
      } else {
        state.awaitingFinalCommit = true;
        try {
          this.requestDictationCommit(state);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.failAndCleanupDictationStream(dictationId, message, true);
          return;
        }
      }
    } else {
      state.awaitingFinalCommit = false;
    }

    state.finishSealed = true;
  }

  private dropUncommittedNonFinalTranscripts(state: DictationStreamState): number {
    const committedSet = new Set(state.committedSegmentIds);
    let droppedCount = 0;
    for (const segmentId of state.transcriptsBySegmentId.keys()) {
      if (committedSet.has(segmentId)) {
        continue;
      }
      if (state.finalTranscriptSegmentIds.has(segmentId)) {
        continue;
      }
      state.transcriptsBySegmentId.delete(segmentId);
      droppedCount += 1;
    }
    return droppedCount;
  }

  private maybeFinalizeDictationStream(dictationId: string): void {
    const state = this.streams.get(dictationId);
    if (!state || !state.sttReady || !this.isActiveStream(state)) {
      return;
    }

    if (!state.finishRequested || state.finalSeq === null) {
      return;
    }
    if (state.ackSeq < state.finalSeq) {
      return;
    }
    if (state.awaitingFinalCommit) {
      return;
    }
    if (state.pendingCommitByteQueue.length > 0) {
      return;
    }

    const droppedSegments = this.dropUncommittedNonFinalTranscripts(state);
    if (droppedSegments > 0) {
      this.logger.debug(
        { dictationId, droppedSegments },
        "Dropped abandoned non-final dictation transcript segments before finalization",
      );
    }

    const committedSet = new Set(state.committedSegmentIds);
    const orderedSegmentIds: string[] = [...state.committedSegmentIds];
    for (const segmentId of state.transcriptsBySegmentId.keys()) {
      if (!committedSet.has(segmentId)) {
        orderedSegmentIds.push(segmentId);
      }
    }

    const allTranscriptsReady = orderedSegmentIds.every((segmentId) =>
      state.finalTranscriptSegmentIds.has(segmentId),
    );
    if (!allTranscriptsReady) {
      return;
    }

    const orderedText = orderedSegmentIds
      .map((segmentId) => state.transcriptsBySegmentId.get(segmentId) ?? "")
      .join(" ")
      .trim();

    this.emit({
      type: "dictation_stream_final",
      payload: { dictationId, text: orderedText },
    });
    this.cleanupDictationStream(dictationId);
  }
}
