import { EventEmitter } from "node:events";
import { v4 as uuidv4 } from "uuid";

import type { StreamingTranscriptionSession } from "../speech/speech-provider.js";
import { computePeakGain, pcm16leToFloat32 } from "../speech/audio.js";
import type { SherpaOfflineRecognizerEngine } from "../speech/providers/local/sherpa/sherpa-offline-recognizer.js";

export class DictationSession extends EventEmitter implements StreamingTranscriptionSession {
  private readonly engine: SherpaOfflineRecognizerEngine;

  public readonly requiredSampleRate: number;
  private currentSegmentId: string | null = null;
  private previousSegmentId: string | null = null;

  private chunks: Buffer[] = [];

  constructor(params: { engine: SherpaOfflineRecognizerEngine }) {
    super();
    this.engine = params.engine;
    this.requiredSampleRate = this.engine.sampleRate;
  }

  async connect(): Promise<void> {
    if (this.currentSegmentId) {
      return;
    }
    this.currentSegmentId = uuidv4();
  }

  appendPcm16(chunk: Buffer): void {
    if (!this.currentSegmentId) {
      this.emit("error", new Error("Parakeet realtime session not connected"));
      return;
    }

    this.chunks.push(chunk);
  }

  commit(): void {
    if (!this.currentSegmentId) {
      this.emit("error", new Error("Parakeet realtime session not connected"));
      return;
    }

    const segmentId = this.currentSegmentId;
    const previousSegmentId = this.previousSegmentId;
    const chunks = this.chunks;
    this.previousSegmentId = segmentId;
    this.currentSegmentId = uuidv4();
    this.chunks = [];
    this.emit("committed", { segmentId, previousSegmentId });

    try {
      const transcript = this.decodePcm16(Buffer.concat(chunks));
      this.emit("transcript", { segmentId, transcript, isFinal: true });
    } catch (err) {
      this.emit("error", err instanceof Error ? err : new Error(String(err)));
    }
  }

  clear(): void {
    if (!this.currentSegmentId) {
      return;
    }
    this.chunks = [];
    this.currentSegmentId = uuidv4();
  }

  close(): void {
    this.currentSegmentId = null;
    this.chunks = [];
  }

  private decodePcm16(pcm16: Buffer): string {
    if (pcm16.length === 0) {
      return "";
    }

    const gain = computePeakGain(pcm16);

    const stream = this.engine.createStream();
    try {
      const floatSamples = pcm16leToFloat32(pcm16, gain);
      this.engine.acceptWaveform(stream, this.engine.sampleRate, floatSamples);
      this.engine.recognizer.decode(stream);
      const result = this.engine.recognizer.getResult(stream);
      return (typeof result === "string" ? result : (result?.text ?? "")).trim();
    } finally {
      stream.free?.();
    }
  }
}
