export const LIMIT_COOLDOWN_MS = 15 * 60_000;

const USAGE_LIMIT_PATTERNS: readonly RegExp[] = [
  /\bhit your (?:[\w-]+ )?limit\b/i,
  /\busage limit reached\b/i,
  /\blimit reached\b[^\n]*\bresets?\b/i,
  /\bRESOURCE_EXHAUSTED\b|\bQUOTA_EXHAUSTED\b/,
  /\bexhausted your (?:quota|capacity)\b/i,
];

export function isUsageLimitError(text: string | null | undefined): boolean {
  if (!text) return false;
  return USAGE_LIMIT_PATTERNS.some((pattern) => pattern.test(text));
}

interface LimitSkips {
  record(key: string, error: string | null, nowMs: number): number | null;
  skippedUntil(key: string, nowMs: number): number | null;
}

export function limitKey(providerSpec: string): string {
  const slash = providerSpec.indexOf("/");
  return slash === -1 ? providerSpec : providerSpec.slice(0, slash);
}

export function createLimitSkips(): LimitSkips {
  const until = new Map<string, number>();
  return {
    record(key, error, nowMs) {
      if (!isUsageLimitError(error)) return null;
      const at = nowMs + LIMIT_COOLDOWN_MS;
      until.set(key, at);
      return at;
    },
    skippedUntil(key, nowMs) {
      const at = until.get(key);
      if (at === undefined) return null;
      if (at <= nowMs) {
        until.delete(key);
        return null;
      }
      return at;
    },
  };
}
