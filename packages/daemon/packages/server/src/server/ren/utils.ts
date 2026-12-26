import { isRecord } from "@ren/protocol/ren/records";

export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>;

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.then(task);
    tail = next.catch(() => undefined);
    return next;
  };
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown): string | number | undefined {
  if (!isRecord(error)) return undefined;
  const { code } = error;
  return typeof code === "string" || typeof code === "number" ? code : undefined;
}

export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.resolve(null);
  }
  let onAbort: (() => void) | undefined;
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
    }),
  ]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
}

export function stripControlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += text.charAt(i);
  }
  return out;
}

function isSurrogatePairAt(text: string, highIndex: number): boolean {
  if (highIndex < 0 || highIndex + 1 >= text.length) return false;
  const high = text.charCodeAt(highIndex);
  const low = text.charCodeAt(highIndex + 1);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

export function sliceSafeHead(text: string, maxChars: number): string {
  if (typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let end = Math.floor(maxChars);
  if (end <= 0) return "";
  if (isSurrogatePairAt(text, end - 1)) end -= 1;
  return text.slice(0, end);
}

export function sliceSafeTail(text: string, maxChars: number): string {
  if (typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const limit = Math.floor(maxChars);
  if (limit <= 0) return "";
  let start = text.length - limit;
  if (start > 0 && isSurrogatePairAt(text, start - 1)) start += 1;
  return text.slice(start);
}
