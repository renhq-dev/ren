import { isRecord } from "@ren/protocol/ren/records";
import { browserStorage, readStoredJson, writeStoredItem, writeStoredJson } from "./browserStorage";

export const CRASH_LOG_STORAGE_KEY = "ren.crashLog.v1";

const MAX_CRASH_ENTRIES = 10;
const MAX_MESSAGE_CHARS = 1_000;
const MAX_STACK_CHARS = 4_000;
const DEDUP_WINDOW_MS = 2_000;

export type CrashSource =
  | "root-boundary"
  | "lazy-boundary"
  | "window-error"
  | "unhandled-rejection";

const CRASH_SOURCES = new Set<string>([
  "root-boundary",
  "lazy-boundary",
  "window-error",
  "unhandled-rejection",
]);

export interface CrashEntry {
  readonly timestamp: string;
  readonly source: CrashSource;
  readonly message: string;
  readonly stack?: string;
  readonly boundary?: string;
  readonly route?: string;
  readonly bundleId?: string;
  readonly version?: string;
}

type CrashStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface RecordCrashOptions {
  readonly boundary?: string | undefined;
  readonly log?: boolean | undefined;
  readonly storage?: CrashStorage | null | undefined;
  readonly route?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly version?: string | undefined;
  readonly now?: (() => number) | undefined;
}

function truncateText(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}

function isCrashSource(value: unknown): value is CrashSource {
  return typeof value === "string" && CRASH_SOURCES.has(value);
}

function isCrashEntry(value: unknown): value is CrashEntry {
  if (!isRecord(value)) return false;
  if (
    typeof value.timestamp !== "string" ||
    !isCrashSource(value.source) ||
    typeof value.message !== "string"
  ) {
    return false;
  }
  return (
    (value.stack === undefined || typeof value.stack === "string") &&
    (value.boundary === undefined || typeof value.boundary === "string") &&
    (value.route === undefined || typeof value.route === "string") &&
    (value.bundleId === undefined || typeof value.bundleId === "string") &&
    (value.version === undefined || typeof value.version === "string")
  );
}

function currentRoute(): string | undefined {
  try {
    if (typeof location === "undefined") return undefined;
    const path = [location.pathname, location.search, location.hash].join("");
    return path || undefined;
  } catch {
    return undefined;
  }
}

function currentBundleId(): string | undefined {
  try {
    const id = __REN_BUNDLE_MANIFEST__.bundleId;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

function currentVersion(): string | undefined {
  try {
    return typeof __REN_VERSION__ === "string" && __REN_VERSION__ ? __REN_VERSION__ : undefined;
  } catch {
    return undefined;
  }
}

export function extractCrashError(error: unknown): { message: string; stack?: string } {
  let message = Error.name;
  let stack: string | undefined;
  try {
    message = error instanceof Error ? Error.prototype.toString.call(error) : String(error);
  } catch {
    message = Error.name;
  }
  try {
    const rawStack = error instanceof Error ? error.stack : undefined;
    if (typeof rawStack === "string" && rawStack) stack = truncateText(rawStack, MAX_STACK_CHARS);
  } catch {
    stack = undefined;
  }
  return {
    message: truncateText(message || Error.name, MAX_MESSAGE_CHARS),
    ...(stack ? { stack } : {}),
  };
}

export function formatCrashEntry(entry: CrashEntry): string {
  const headline = entry.stack
    ? entry.stack.startsWith(entry.message)
      ? entry.stack
      : [entry.message, entry.stack].join("\n")
    : entry.message;
  const fields = [
    `source=${entry.source}`,
    entry.boundary ? `boundary=${entry.boundary}` : null,
    entry.route ? `route=${entry.route}` : null,
    entry.bundleId ? `bundleId=${entry.bundleId}` : null,
    entry.version ? `version=${entry.version}` : null,
    `timestamp=${entry.timestamp}`,
  ].filter((part): part is string => part !== null);
  return [headline, fields.join("\n")].join("\n\n");
}

export function formatCrashLog(entries: readonly CrashEntry[]): string {
  const separator = ["", "---", ""].join("\n\n");
  return entries.toReversed().map(formatCrashEntry).join(separator);
}

export function readCrashLog(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): CrashEntry[] {
  const stored = readStoredJson(CRASH_LOG_STORAGE_KEY, storage);
  if (!Array.isArray(stored)) return [];
  return stored.filter(isCrashEntry).slice(-MAX_CRASH_ENTRIES);
}

export function clearCrashLog(
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  writeStoredItem(CRASH_LOG_STORAGE_KEY, null, storage);
}

function sameCrash(a: CrashEntry, b: CrashEntry): boolean {
  return (
    a.source === b.source &&
    a.boundary === b.boundary &&
    a.message === b.message &&
    a.stack === b.stack
  );
}

export function recordClientCrash(
  source: CrashSource,
  error: unknown,
  options: RecordCrashOptions = {},
): CrashEntry {
  if (options.log !== false) {
    try {
      globalThis.console.error(error);
    } catch {
      void 0;
    }
  }
  const nowMs = options.now ? options.now() : Date.now();
  const { message, stack } = extractCrashError(error);
  const boundary = options.boundary?.trim() || undefined;
  const route = options.route ?? currentRoute();
  const bundleId = options.bundleId ?? currentBundleId();
  const version = options.version ?? currentVersion();
  const entry: CrashEntry = {
    timestamp: new Date(nowMs).toISOString(),
    source,
    message,
    ...(stack ? { stack } : {}),
    ...(boundary ? { boundary } : {}),
    ...(route ? { route } : {}),
    ...(bundleId ? { bundleId } : {}),
    ...(version ? { version } : {}),
  };
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage) {
    const existing = readCrashLog(storage);
    const previous = existing.at(-1);
    const previousMs = previous ? Date.parse(previous.timestamp) : Number.NaN;
    const duplicate =
      previous !== undefined &&
      sameCrash(previous, entry) &&
      Number.isFinite(previousMs) &&
      Math.abs(nowMs - previousMs) < DEDUP_WINDOW_MS;
    const next = duplicate
      ? [...existing.slice(0, -1), entry]
      : [...existing, entry].slice(-MAX_CRASH_ENTRIES);
    writeStoredJson(CRASH_LOG_STORAGE_KEY, next, storage);
  }
  return entry;
}

export function bindGlobalCrashCapture(
  target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
  options: Omit<RecordCrashOptions, "boundary" | "log"> = {},
): () => void {
  const onError = (event: Event) => {
    const rawError = "error" in event ? event.error : undefined;
    const rawMessage = "message" in event ? event.message : undefined;
    const payload =
      rawError !== undefined && rawError !== null
        ? rawError
        : typeof rawMessage === "string" && rawMessage
          ? rawMessage
          : null;
    if (payload === null) return;
    recordClientCrash("window-error", payload, { ...options, log: false });
  };
  const onRejection = (event: Event) => {
    const reason = "reason" in event ? event.reason : undefined;
    recordClientCrash("unhandled-rejection", reason, { ...options, log: false });
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
