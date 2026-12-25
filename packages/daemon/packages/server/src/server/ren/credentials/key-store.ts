import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  normalizeKey,
  type ApiKeyHarness,
  type HarnessKeyChange,
  type HarnessKeyMode,
  type HarnessKeyView,
} from "@ren/protocol/ren/credentials";
import { writePrivateFileAtomic } from "../../private-files.js";
import { renStateDir } from "../state-dir.js";
import { useGeminiForApiKey } from "./antigravity-settings.js";

const VALIDATE_TIMEOUT_MS = 15_000;
const MAX_REPLY_CHARS = 64 * 1024;
const MAX_ERROR_CHARS = 300;
const HINT_MIN_KEY_LENGTH = 8;

interface KeyIssuer {
  name: string;
  validateUrl: string;
  headers(apiKey: string): Record<string, string>;
  prepareKey(): Promise<void>;
}

const ISSUERS: Record<ApiKeyHarness, KeyIssuer> = {
  antigravity: {
    name: "Gemini",
    validateUrl: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    headers: (apiKey) => ({ "x-goog-api-key": apiKey }),
    prepareKey: () => useGeminiForApiKey(),
  },
  claude: {
    name: "Anthropic",
    validateUrl: "https://api.anthropic.com/v1/models?limit=1",
    headers: (apiKey) => ({ "x-api-key": apiKey, "anthropic-version": "2023-06-01" }),
    prepareKey: async () => undefined,
  },
};

export interface StoredKey {
  mode: HarnessKeyMode;
  key: string | null;
}

export interface KeyStore {
  view(): Promise<HarnessKeyView>;
  save(apiKey: string): Promise<HarnessKeyView>;
  remove(): Promise<HarnessKeyChange>;
  setMode(mode: HarnessKeyMode): Promise<HarnessKeyChange>;
}

async function readTrimmed(file: string): Promise<string | null> {
  try {
    return (await readFile(file, "utf8")).trim() || null;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return null;
    throw new Error(`Couldn't read ${file}${code ? ` (${code})` : ""}.`, { cause: error });
  }
}

function keyFiles(harness: ApiKeyHarness) {
  const dir = join(renStateDir(), harness);
  return { key: join(dir, "key"), mode: join(dir, "mode") };
}

export async function readStoredKey(harness: ApiKeyHarness): Promise<StoredKey> {
  const files = keyFiles(harness);
  const [key, mode] = await Promise.all([readTrimmed(files.key), readTrimmed(files.mode)]);
  return { key, mode: mode === "key" ? "key" : "subscription" };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function upstreamMessage(body: string, apiKey: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "";
  }
  const error = asRecord(parsed)?.error;
  const message = typeof error === "string" ? error : asRecord(error)?.message;
  if (typeof message !== "string") return "";
  const text = message.split(apiKey).join("…").replace(/\s+/g, " ").trim();
  return text.slice(0, MAX_ERROR_CHARS).replace(/[.\s]*$/, "");
}

async function validateKey(issuer: KeyIssuer, apiKey: string): Promise<void> {
  const { name } = issuer;
  let response: Response;
  try {
    response = await fetch(issuer.validateUrl, {
      headers: issuer.headers(apiKey),
      redirect: "error",
      signal: AbortSignal.timeout(VALIDATE_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new Error(timedOut ? `${name} took too long to answer.` : `Couldn't reach ${name}.`, {
      cause: error,
    });
  }
  if (response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return;
  }
  const { status } = response;
  if (status >= 500) throw new Error(`${name} is unavailable right now (${status}).`);
  const body = await response.text().catch(() => "");
  const detail = upstreamMessage(body.slice(0, MAX_REPLY_CHARS), apiKey);
  const suffix = detail ? ` ${detail}.` : "";
  if (status === 400 || status === 401 || status === 403) {
    throw new Error(`${name} rejected the API key.${suffix}`);
  }
  if (status === 429) {
    throw new Error(`${name} rate limit reached. Try again shortly.${suffix}`);
  }
  throw new Error(`${name} rejected the request (${status}).${suffix}`);
}

export function createKeyStore(harness: ApiKeyHarness): KeyStore {
  const issuer = ISSUERS[harness];
  const files = keyFiles(harness);
  let queue: Promise<unknown> = Promise.resolve();

  const serialize = <Result>(run: () => Promise<Result>): Promise<Result> => {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  };

  const modeSince = async (): Promise<string | null> => {
    const written = await stat(files.mode).catch(() => null);
    return written?.mtime.toISOString() ?? null;
  };

  const view = async (): Promise<HarnessKeyView> => {
    const { key, mode } = await readStoredKey(harness);
    return {
      hasKey: key !== null,
      hint: key && key.length >= HINT_MIN_KEY_LENGTH ? `…${key.slice(-4)}` : null,
      mode,
      keySince: mode === "key" ? await modeSince() : null,
    };
  };

  return {
    view,
    async save(input) {
      const apiKey = normalizeKey(input);
      if (!apiKey) throw new Error("Enter an API key.");
      await validateKey(issuer, apiKey);
      return serialize(async () => {
        await issuer.prepareKey();
        await writePrivateFileAtomic(files.key, `${apiKey}\n`);
        return view();
      });
    },
    remove: () =>
      serialize(async () => {
        const changed = (await readStoredKey(harness)).mode === "key";
        if (changed) await writePrivateFileAtomic(files.mode, "subscription\n");
        await rm(files.key, { force: true });
        return { ...(await view()), changed };
      }),
    setMode: (mode) =>
      serialize(async () => {
        const previous = await readStoredKey(harness);
        if (mode === "key") {
          if (!previous.key) throw new Error("Save an API key first.");
          await issuer.prepareKey();
        }
        const changed = previous.mode !== mode;
        if (changed) await writePrivateFileAtomic(files.mode, `${mode}\n`);
        return { ...(await view()), changed };
      }),
  };
}
