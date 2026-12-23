import { EventEmitter } from "node:events";
import pino from "pino";
import { expect, test, vi } from "vitest";
import type { SessionOutboundMessage } from "../../messages.js";
import { SessionDelivery } from "../owned-subscriptions/index.js";
import { DictationSessions, type DictationOptions } from "./index.js";
import type { StreamingTranscriptionSession } from "../../speech/speech-provider.js";
import type { SpeechReadinessState } from "../../speech/speech-runtime.js";

const FORMAT = "audio/pcm;rate=16000;bits=16";

class FakeStream extends EventEmitter implements StreamingTranscriptionSession {
  readonly requiredSampleRate = 16000;
  readonly appended: Buffer[] = [];
  async connect() {}
  appendPcm16(chunk: Buffer) {
    this.appended.push(chunk);
  }
  commit() {
    this.emit("committed", { segmentId: "segment", previousSegmentId: null });
    this.emit("transcript", { segmentId: "segment", transcript: "hello there", isFinal: true });
  }
  clear() {}
  close() {}
}

function setup(options: DictationOptions) {
  const source = {};
  const sent: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((_source, message) => {
    sent.push(message);
  });
  delivery.attach(source, true);
  const dictation = new DictationSessions(
    { logger: pino({ level: "silent" }), ...options },
    delivery,
  );
  const send = (request: Parameters<DictationSessions["handleMessage"]>[0]) =>
    delivery.request(source, request, () => dictation.handleMessage(request));
  return { source, sent, delivery, send };
}

const start = (dictationId: string) => ({
  type: "dictation_stream_start" as const,
  dictationId,
  format: FORMAT,
});

test("streams one dictation to its final transcript and releases its source", async () => {
  const stream = new FakeStream();
  const { source, sent, delivery, send } = setup({
    stt: { createSession: () => stream },
  });
  const audio = Buffer.alloc(3200);
  for (let index = 0; index < audio.length; index += 2) audio.writeInt16LE(8000, index);

  await send(start("d1"));
  expect(delivery.sourceRegistrationCount(source)).toBe(1);
  await send({
    type: "dictation_stream_chunk",
    dictationId: "d1",
    seq: 0,
    audio: audio.toString("base64"),
    format: FORMAT,
  });
  await send({ type: "dictation_stream_finish", dictationId: "d1", finalSeq: 0 });

  await vi.waitFor(() =>
    expect(sent.at(-1)).toMatchObject({
      type: "dictation_stream_final",
      payload: { dictationId: "d1", text: "hello there" },
    }),
  );
  expect(Buffer.concat(stream.appended)).toEqual(audio);
  await vi.waitFor(() => expect(delivery.sourceRegistrationCount(source)).toBe(0));
});

test("a failed speech close is reported when its source disconnects", async () => {
  class BrokenCloseStream extends FakeStream {
    override close() {
      throw new Error("Speech worker close failed");
    }
  }
  const { source, delivery, send } = setup({
    stt: { createSession: () => new BrokenCloseStream() },
  });

  await send(start("recording"));

  await expect(delivery.detach(source)).rejects.toThrow("Dictation cleanup failed");
});

test("starts the download of a missing model and reports it in progress", async () => {
  const state = (reasonCode: SpeechReadinessState["reasonCode"]) => ({
    enabled: true,
    available: reasonCode === "ready",
    reasonCode,
    message: reasonCode,
    retryable: true,
    missingModelIds: [],
  });
  let readiness = state("models_missing");
  const downloadMissingSpeechModels = vi.fn(() => {
    readiness = state("model_download_in_progress");
  });
  const { sent, send } = setup({
    getSpeechReadiness: () => readiness,
    downloadMissingSpeechModels,
  });

  await send(start("d1"));
  await send(start("d1"));

  expect(downloadMissingSpeechModels).toHaveBeenCalledExactlyOnceWith();
  expect(sent).toHaveLength(2);
  for (const message of sent) {
    expect(message).toMatchObject({
      type: "dictation_stream_error",
      payload: { reasonCode: "model_download_in_progress", retryable: true },
    });
  }
});
