export function parsePcmRateFromFormat(
  format: string,
  fallback: number | null = null,
): number | null {
  const match = /(?:^|[;,\s])rate\s*=\s*(\d+)(?:$|[;,\s])/i.exec(format);
  if (!match) {
    return fallback;
  }
  const rate = Number.parseInt(match[1], 10);
  return Number.isFinite(rate) && rate > 0 ? rate : fallback;
}

export function pcm16lePeakAbs(pcm16le: Buffer): number {
  if (pcm16le.length === 0) {
    return 0;
  }
  if (pcm16le.length % 2 !== 0) {
    throw new Error(`PCM16 chunk byteLength must be even, got ${pcm16le.length}`);
  }
  const samples = new Int16Array(pcm16le.buffer, pcm16le.byteOffset, pcm16le.byteLength / 2);
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    const abs = v < 0 ? -v : v;
    if (abs > peak) {
      peak = abs;
      if (peak >= 32767) {
        break;
      }
    }
  }
  return peak;
}

export const DEFAULT_SILENCE_PEAK_THRESHOLD = 300;
export const DEFAULT_NORMALIZATION_TARGET_PEAK = 0.6;
export const DEFAULT_NORMALIZATION_MAX_GAIN = 50;

export interface PeakGainOptions {
  targetPeak?: number;
  maxGain?: number;
  silencePeakThreshold?: number;
}

export function computePeakGain(pcm16le: Buffer, options?: PeakGainOptions): number {
  const peak = pcm16lePeakAbs(pcm16le);
  const silencePeakThreshold = options?.silencePeakThreshold ?? DEFAULT_SILENCE_PEAK_THRESHOLD;
  if (peak <= 0 || peak < silencePeakThreshold) {
    return 1;
  }
  const peakFloat = peak / 32768.0;
  const targetPeak = options?.targetPeak ?? DEFAULT_NORMALIZATION_TARGET_PEAK;
  const maxGain = options?.maxGain ?? DEFAULT_NORMALIZATION_MAX_GAIN;
  if (peakFloat >= targetPeak) {
    return 1;
  }
  return Math.min(maxGain, targetPeak / peakFloat);
}

export function normalizePcm16lePeakGain(pcm16le: Buffer, options?: PeakGainOptions): Buffer {
  if (pcm16le.length === 0) {
    return pcm16le;
  }
  const gain = computePeakGain(pcm16le, options);
  if (gain === 1) {
    return pcm16le;
  }
  const samples = new Int16Array(pcm16le.buffer, pcm16le.byteOffset, pcm16le.byteLength / 2);
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const scaled = Math.round(samples[i] * gain);
    out[i] = Math.max(-32768, Math.min(32767, scaled));
  }
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
}

export function pcm16leToFloat32(pcm16le: Buffer, gain: number = 1): Float32Array {
  if (pcm16le.length % 2 !== 0) {
    throw new Error(`PCM16 chunk byteLength must be even, got ${pcm16le.length}`);
  }
  const int16 = new Int16Array(pcm16le.buffer, pcm16le.byteOffset, pcm16le.byteLength / 2);
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i += 1) {
    const v = (int16[i] / 32768.0) * gain;
    out[i] = Math.max(-1, Math.min(1, v));
  }
  return out;
}
