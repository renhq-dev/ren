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
import { isInsideSurrogatePair, isRecord } from "../src/lib/records.ts";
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

const GOOGLE_KEY_RE = /AIza[0-9A-Za-z_-]{10,}/g;
const QUERY_KEY_RE = /([?&](?:api[_-]?)?key=)[^&#\s"'<>)\]]+/gi;
const ENCODED_QUERY_KEY_RE =
  /(%(?:3f|26)(?:api(?:%5f|_|-)?)?key%3d)(?:(?!%(?:26|23))[^\s"'<>&#)\]])+/gi;
const HEADER_KEY_RE = /(\bx-goog-api-key\s*:\s*["']?)[^\s"',;}\]]+/gi;
const BEARER_TOKEN_RE = /(\bBearer\s+)[^\s"',;}\]]+/gi;
const JSON_KEY_RE =
  /("(?:api[_-]?key|x-goog-api-key|access[_-]?token|authorization)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi;

function expandSecretVariants(secrets: readonly (string | null | undefined)[]): string[] {
  const variants = new Set<string>();
  const add = (value: string) => {
    if (value.length >= 4) variants.add(value);
  };
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    add(secret);
    const trimmed = secret.trim();
    if (trimmed !== secret) add(trimmed);
    for (const base of trimmed !== secret && trimmed.length >= 4 ? [secret, trimmed] : [secret]) {
      try {
        const encoded = encodeURIComponent(base);
        if (encoded !== base) {
          add(encoded);
          add(encoded.replace(/%[0-9A-F]{2}/g, (match) => match.toLowerCase()));
        }
      } catch {
        continue;
      }
      const jsonEscaped = JSON.stringify(base).slice(1, -1);
      if (jsonEscaped !== base) add(jsonEscaped);
    }
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

export function scrubSecrets(
  message: string,
  secrets: readonly (string | null | undefined)[],
): string {
  let out = message;
  for (const variant of expandSecretVariants(secrets)) {
    out = out.split(variant).join("…");
  }
  out = out
    .replace(JSON_KEY_RE, "$1…$3")
    .replace(QUERY_KEY_RE, "$1…")
    .replace(ENCODED_QUERY_KEY_RE, "$1…")
    .replace(HEADER_KEY_RE, "$1…")
    .replace(BEARER_TOKEN_RE, "$1…")
    .replace(GOOGLE_KEY_RE, "…");
  out = out.replace(/\s+/g, " ").trim();
  if (out.length <= MAX_ERROR_CHARS) return out;
  const cut = isInsideSurrogatePair(out, MAX_ERROR_CHARS - 1)
    ? MAX_ERROR_CHARS - 2
    : MAX_ERROR_CHARS - 1;
  return `${out.slice(0, cut)}…`;
}

function upstreamError(body: string): { message: string; status?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { message: "" };
  }
  if (!isRecord(parsed)) return { message: "" };
  if (typeof parsed.error === "string") return { message: parsed.error };
  if (isRecord(parsed.error)) {
    const message = typeof parsed.error.message === "string" ? parsed.error.message : "";
    return typeof parsed.error.status === "string"
      ? { message, status: parsed.error.status }
      : { message };
  }
  if (typeof parsed.message === "string") return { message: parsed.message };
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
    const parsed: unknown = JSON.parse(body);
    if (!isRecord(parsed)) return true;
    const methods = parsed.supportedGenerationMethods;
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
  let writeChain: Promise<unknown> = Promise.resolve();
  const depletedKeys = new Set<string>();
  const noteOutcome = (outcome: GeminiFailureCode | "ok", apiKey: string) => {
    if (outcome === "quota") {
      if (depletedKeys.size >= 64 && !depletedKeys.has(apiKey)) {
        const oldest = depletedKeys.values().next().value;
        if (oldest !== undefined) depletedKeys.delete(oldest);
      }
      depletedKeys.add(apiKey);
    } else if (outcome === "ok") {
      depletedKeys.delete(apiKey);
    }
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
        const body = await readLimited(res, MAX_REPLY_BYTES).catch(() => "");
        throw describeStatus(target, res.status, body);
      }
      return await readLimited(res, MAX_REPLY_BYTES);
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
