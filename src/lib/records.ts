export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function readRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function isSafeRecordKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  return (
    !FORBIDDEN_RECORD_KEYS.has(key) &&
    !FORBIDDEN_RECORD_KEYS.has(trimmed) &&
    !(key in Object.prototype) &&
    !(trimmed in Object.prototype)
  );
}

export function isInsideSurrogatePair(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const prev = text.charCodeAt(index - 1);
  const next = text.charCodeAt(index);
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}
