import type pino from "pino";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import {
  DictationStreamManager,
  type DictationStreamOutboundMessage,
} from "../../dictation/dictation-stream-manager.js";
import type { Resolvable } from "../../speech/provider-resolver.js";
import type { SpeechToTextProvider } from "../../speech/speech-provider.js";
import type { SpeechReadinessState } from "../../speech/speech-runtime.js";
import type { OwnedOperation, SessionDelivery } from "../owned-subscriptions/index.js";

type DictationMessage = Extract<
  SessionInboundMessage,
  {
    type:
      | "dictation_stream_start"
      | "dictation_stream_chunk"
      | "dictation_stream_finish"
      | "dictation_stream_cancel";
  }
>;

export interface DictationOptions {
  finalTimeoutMs?: number;
  stt?: Resolvable<SpeechToTextProvider | null>;
  getSpeechReadiness?: () => SpeechReadinessState;
  downloadMissingSpeechModels?: () => void;
}

export interface DictationSessionsOptions extends DictationOptions {
  logger: pino.Logger;
}

interface ActiveDictationSource {
  streams: DictationStreamManager;
  owner: OwnedOperation;
  pending: Set<Promise<void>>;
  closing: boolean;
}

/** Dictation streams belong to their requesting socket, including bootstrap and finalization. */
export class DictationSessions {
  private readonly sources = new Map<object, ActiveDictationSource>();

  constructor(
    private readonly options: DictationSessionsOptions,
    private readonly delivery: SessionDelivery,
  ) {}

  handleMessage(message: DictationMessage): Promise<void> {
    const source = this.delivery.currentSource;
    if (!source) throw new Error("Dictation request has no source");
    const existing = this.sources.get(source);
    if (existing?.closing) return existing.owner.release().then(() => this.handleMessage(message));
    const active = existing ?? this.startSource(source);
    const pending = Promise.resolve().then(() => {
      return active.closing ? undefined : this.dispatch(active, message);
    });
    active.pending.add(pending);
    const finished = () => {
      active.pending.delete(pending);
      this.releaseIdle(active);
      return undefined;
    };
    void pending.then(finished, finished);
    return pending;
  }

  private startSource(source: object): ActiveDictationSource {
    const owner = this.delivery.operation(isDictationOutput, async () => {
      active.closing = true;
      try {
        active.streams.cleanupAll();
      } finally {
        await Promise.allSettled(active.pending);
      }
      if (this.sources.get(source) === active) this.sources.delete(source);
    });
    const active: ActiveDictationSource = {
      owner,
      pending: new Set(),
      closing: false,
      streams: new DictationStreamManager({
        logger: this.options.logger,
        emit: (message: DictationStreamOutboundMessage) => owner.emit(message),
        stt: this.options.stt ?? null,
        finalTimeoutMs: this.options.finalTimeoutMs,
        onIdle: () => this.releaseIdle(active),
      }),
    };
    this.sources.set(source, active);
    return active;
  }

  private releaseIdle(source: ActiveDictationSource): void {
    if (source.closing || source.pending.size > 0 || source.streams.hasDemand) return;
    void source.owner
      .release()
      .catch((error) =>
        this.options.logger.error({ err: error }, "Failed to release dictation source"),
      );
  }

  private async dispatch(source: ActiveDictationSource, message: DictationMessage): Promise<void> {
    switch (message.type) {
      case "dictation_stream_start":
        return this.startStream(source, message);
      case "dictation_stream_chunk":
        return source.streams.handleChunk({
          dictationId: message.dictationId,
          seq: message.seq,
          audioBase64: message.audio,
          format: message.format,
        });
      case "dictation_stream_finish":
        return source.streams.handleFinish(message.dictationId, message.finalSeq);
      case "dictation_stream_cancel":
        return source.streams.handleCancel(message.dictationId);
    }
  }

  private async startStream(
    source: ActiveDictationSource,
    message: Extract<DictationMessage, { type: "dictation_stream_start" }>,
  ): Promise<void> {
    const unavailable = this.resolveUnavailableState();
    if (unavailable) {
      source.owner.emit({
        type: "dictation_stream_error",
        payload: {
          dictationId: message.dictationId,
          error: unavailable.message,
          retryable: unavailable.retryable,
          reasonCode: unavailable.reasonCode,
          missingModelIds: [...unavailable.missingModelIds],
        },
      });
      return;
    }
    await source.streams.handleStart(message.dictationId, message.format);
  }

  private resolveUnavailableState(): SpeechReadinessState | null {
    const { getSpeechReadiness, downloadMissingSpeechModels } = this.options;
    let state = getSpeechReadiness?.();
    if (state?.reasonCode === "models_missing") {
      downloadMissingSpeechModels?.();
      state = getSpeechReadiness?.();
    }
    return !state || state.available ? null : state;
  }
}

function isDictationOutput(message: SessionOutboundMessage): boolean {
  switch (message.type) {
    case "dictation_stream_ack":
    case "dictation_stream_partial":
    case "dictation_stream_final":
    case "dictation_stream_error":
    case "dictation_stream_finish_accepted":
      return true;
    default:
      return false;
  }
}
