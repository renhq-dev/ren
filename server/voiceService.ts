import fsp from "node:fs/promises";
import {
  applyVoiceConfigUpdate,
  DEFAULT_GEMINI_MODEL,
  type GeminiFailureCode,
  normalizeStoredVoiceConfig,
  redactVoiceConfig,
  resolveVoiceTarget,
  type StoredVoiceConfig,
  type VoiceConfigUpdate,
  type VoiceConfigView,
  type VoiceEnv,
  type VoiceTarget,
  type VoiceTestRequest,
  type VoiceTestResult,
} from "../src/lib/voice/voiceConfig.ts";
import { isRecord } from "../src/lib/records.ts";
import { writeAtomic } from "./fsAtomic.ts";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
const LIVE_METHOD = "bidiGenerateContent";
const TEST_TIMEOUT_MS = 15000;
const MAX_ERROR_CHARS = 240;
const MAX_REPLY_BYTES = 2 * 1024 * 1024;

export const GEMINI_QUOTA_MESSAGE =
  "Gemini's API key is out of credit. Add credit in Google AI Studio, or switch Voice dictation to Host.";
export const GEMINI_RATE_LIMIT_MESSAGE = "Gemini rate limit reached. Try again shortly";

const QUOTA_WORDING_RE = /prepay|depleted|out of credits?|insufficient (funds|balance|credits?)/i;
const RATE_WORDING_RE = /RESOURCE_EXHAUSTED|resource has been exhausted|rate limit|quota/i;

interface GeminiFailure {
  message: string;
  httpStatus?: number;
  status?: string;
  closeCode?: number;
}

export function classifyGeminiFailure(failure: GeminiFailure): GeminiFailureCode | null {
  if (failure.httpStatus === 402 || QUOTA_WORDING_RE.test(failure.message)) return "quota";
  if (failure.httpStatus === 429 || failure.status === "RESOURCE_EXHAUSTED") return "rate-limit";
  if (failure.closeCode !== undefined && RATE_WORDING_RE.test(failure.message)) return "rate-limit";
  return null;
}

class VoiceError extends Error {
  readonly code?: GeminiFailureCode;

  constructor(message: string, code?: GeminiFailureCode) {
    super(message);
    if (code !== undefined) this.code = code;
  }
}

export function scrubSecrets(
  message: string,
  secrets: readonly (string | null | undefined)[],
): string {
  let out = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join("…");
  }
  out = out.replace(/\s+/g, " ").trim();
  return out.length > MAX_ERROR_CHARS ? `${out.slice(0, MAX_ERROR_CHARS - 1)}…` : out;
}

function upstreamError(body: string): { message: string; status?: string } {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: unknown; status?: unknown } | string;
      message?: unknown;
    };
    if (typeof parsed.error === "string") return { message: parsed.error };
    if (parsed.error && typeof parsed.error === "object") {
      const message = typeof parsed.error.message === "string" ? parsed.error.message : "";
      return typeof parsed.error.status === "string"
        ? { message, status: parsed.error.status }
        : { message };
    }
    if (typeof parsed.message === "string") return { message: parsed.message };
  } catch {
    return { message: "" };
  }
  return { message: "" };
}

function describeStatus(target: VoiceTarget, httpStatus: number, body: string): VoiceError {
  const upstream = upstreamError(body);
  const code = classifyGeminiFailure({ ...upstream, httpStatus });
  if (code === "quota") return new VoiceError(GEMINI_QUOTA_MESSAGE, code);
  if (code === "rate-limit") return new VoiceError(GEMINI_RATE_LIMIT_MESSAGE, code);
  const detail = scrubSecrets(upstream.message, [target.apiKey]);
  const suffix = detail ? `: ${detail}` : "";
  if (httpStatus === 401 || httpStatus === 403)
    return new VoiceError(`Gemini rejected the API key${suffix}`);
  if (httpStatus === 404)
    return new VoiceError(`Gemini has no model named ${target.model}${suffix}`);
  if (httpStatus >= 500) return new VoiceError(`Gemini is unavailable right now (${httpStatus})`);
  return new VoiceError(`Gemini rejected the request (${httpStatus})${suffix}`);
}

function linkSignals(outer: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return outer ? AbortSignal.any([outer, timeout]) : timeout;
}

class ReplyTooLargeError extends Error {}

async function readLimited(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new ReplyTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function supportsLive(body: string): boolean {
  try {
    const methods = (JSON.parse(body) as { supportedGenerationMethods?: unknown })
      .supportedGenerationMethods;
    return !Array.isArray(methods) || methods.includes(LIVE_METHOD);
  } catch {
    return true;
  }
}

interface VoiceServiceOptions {
  file: string;
  env: VoiceEnv;
  fetch?: typeof fetch;
  testTimeoutMs?: number;
  maxReplyBytes?: number;
}

interface VoiceService {
  read: () => Promise<StoredVoiceConfig>;
  view: () => Promise<VoiceConfigView>;
  update: (update: VoiceConfigUpdate) => Promise<VoiceConfigView>;
  test: (request: VoiceTestRequest, signal?: AbortSignal) => Promise<VoiceTestResult>;
  noteOutcome: (outcome: GeminiFailureCode | "ok", apiKey: string) => void;
}

export function createVoiceService(options: VoiceServiceOptions): VoiceService {
  const doFetch = options.fetch ?? fetch;
  const testTimeout = options.testTimeoutMs ?? TEST_TIMEOUT_MS;
  const maxReply = options.maxReplyBytes ?? MAX_REPLY_BYTES;
  let writeChain: Promise<unknown> = Promise.resolve();
  const depletedKeys = new Set<string>();
  const noteOutcome = (outcome: GeminiFailureCode | "ok", apiKey: string) => {
    if (outcome === "quota") depletedKeys.add(apiKey);
    else if (outcome === "ok") depletedKeys.delete(apiKey);
  };
  const redact = (stored: StoredVoiceConfig) => {
    const target = resolveVoiceTarget(stored, options.env);
    const outOfCredit = !("error" in target) && depletedKeys.has(target.apiKey);
    return redactVoiceConfig(stored, options.env, outOfCredit);
  };

  const readStrict = async (): Promise<StoredVoiceConfig> => {
    let raw: string;
    try {
      raw = await fsp.readFile(options.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return normalizeStoredVoiceConfig(null);
      throw new Error(
        `Couldn't read voice settings: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Voice settings file is corrupted and wasn't overwritten.");
    }
    if (!isRecord(parsed)) {
      throw new Error("Voice settings file is corrupted and wasn't overwritten.");
    }
    return normalizeStoredVoiceConfig(parsed);
  };

  const read = (): Promise<StoredVoiceConfig> =>
    readStrict().catch(() => normalizeStoredVoiceConfig(null));

  const update = (patch: VoiceConfigUpdate): Promise<VoiceConfigView> => {
    const run = writeChain.then(async () => {
      const next = applyVoiceConfigUpdate(await readStrict(), patch);
      await writeAtomic(options.file, JSON.stringify(next, null, 2) + "\n", 0o600);
      return redact(next);
    });
    writeChain = run.catch(() => {});
    return run;
  };

  const fetchModel = async (target: VoiceTarget, signal?: AbortSignal): Promise<string> => {
    let res: Response;
    try {
      res = await doFetch(`${GEMINI_BASE}/models/${encodeURIComponent(target.model)}`, {
        method: "GET",
        headers: { "x-goog-api-key": target.apiKey },
        redirect: "error",
        signal: linkSignals(signal, testTimeout),
      });
      if (!res.ok) {
        const body = await readLimited(res, maxReply).catch(() => "");
        throw describeStatus(target, res.status, body);
      }
      return await readLimited(res, maxReply);
    } catch (err) {
      if (err instanceof VoiceError) throw err;
      if (signal?.aborted) throw new VoiceError("Canceled");
      if (err instanceof ReplyTooLargeError)
        throw new VoiceError("Gemini sent a reply too large to read");
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError")
        throw new VoiceError("Gemini took too long to answer");
      throw new VoiceError("Couldn't reach Gemini");
    }
  };

  const test = async (
    request: VoiceTestRequest,
    signal?: AbortSignal,
  ): Promise<VoiceTestResult> => {
    const target = resolveVoiceTarget(await read(), options.env, request);
    if ("error" in target) return { ok: false, error: target.error };
    const started = performance.now();
    try {
      const body = await fetchModel(target, signal);
      if (!supportsLive(body)) {
        return {
          ok: false,
          error: `${target.model} can't stream live. Try ${DEFAULT_GEMINI_MODEL}.`,
        };
      }
    } catch (err) {
      const message = err instanceof VoiceError ? err.message : "Couldn't reach Gemini";
      const code = err instanceof VoiceError ? err.code : undefined;
      if (code) noteOutcome(code, target.apiKey);
      const error = scrubSecrets(message, [target.apiKey]);
      return code ? { ok: false, error, code } : { ok: false, error };
    }
    noteOutcome("ok", target.apiKey);
    return { ok: true, model: target.model, latencyMs: Math.round(performance.now() - started) };
  };

  return {
    read,
    view: async () => redact(await read()),
    update,
    test,
    noteOutcome,
  };
}
