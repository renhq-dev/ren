export const LIMIT_COOLDOWN_MS = 15 * 60_000;

export type SkipReason = "usage limit" | "billing/auth error";

const USAGE_LIMIT_PATTERNS: readonly RegExp[] = [
  /\bhit your (?:[\w-]+ )?limit\b/i,
  /\busage limit reached\b/i,
  /\blimit reached\b[^\n]*\bresets?\b/i,
  /\bRESOURCE_EXHAUSTED\b|\bQUOTA_EXHAUSTED\b/,
  /\bexhausted your (?:quota|capacity)\b/i,
];

const BILLING_AUTH_PATTERNS: readonly RegExp[] = [
  /\bcan(?:'t|not) use your [^\n]{0,60}\bsubscription\b/i,
  /\b(?:plan has ended|payment is past due|subscription (?:has |is )?(?:ended|expired|inactive|canceled|cancelled|lapsed)|no active subscription|active subscription required)\b/i,
  /\b(?:credit balance is too low|exceeded your current quota|check your (?:plan and )?billing details|billing account (?:is )?(?:disabled|not configured|inactive)|billing must be enabled)\b/i,
  /\b(?:not (?:logged|signed) in|not authenticated|please (?:run \/login|log ?in|sign in|re-?authenticate)|run [`'"]?(?:\/login|[\w-]+ login)[`'"]?|login required|sign[- ]in required|authentication required|re-?authenticate to continue|log ?in again|sign in again)\b/i,
  /\b(?:invalid|expired|revoked|missing|incorrect) (?:api[ -]?key|auth(?:entication)?(?: credentials| token)?|oauth(?: access| refresh)? token|access token|refresh token|credentials)\b/i,
  /\b(?:api[ -]?key|oauth(?: access| refresh)? token|access token|refresh token|auth(?:entication)? token|credentials) (?:is |are |has |have )?(?:invalid|expired|revoked|not valid|missing|could not be refreshed)\b/i,
  /\b(?:authentication failed|failed to authenticate|invalid x-api-key|401\s+unauthorized|402\s+payment required)\b/i,
  /\b(?:authentication_error|invalid_api_key|API_KEY_INVALID|invalid_grant|refresh_token_reused|UNAUTHENTICATED|insufficient_quota|billing_not_active)\b/,
];

const JSON_ERROR_OBJECT_RE = /^\{\s*"(?:type"\s*:\s*"error"|error"\s*:)/;
const IDLE_DIAGNOSTIC_PREFIX_RE =
  /^(?:\[[^\]]*error[^\]]*\]|(?:api\s+)?error\s*:|request failed\b|http\s+4(?:01|02|29)\b|4(?:01|02|29)\b|claude code can(?:'t|not) use your\b|your (?:credit balance|[\w ]+ account|access token)\b|you(?:'ve| have)? (?:hit your|exceeded your|exhausted your)\b|claude ai usage limit\b|\d+[- ]hour limit reached\b|credit balance is too low\b|(?:you are |[\w-]+(?: [\w-]+){0,2} is )?not (?:logged|signed) in\b|(?:you are |[\w-]+(?: [\w-]+){0,2} is )?not authenticated\b|(?:invalid|incorrect|expired|missing) (?:api[ -]?key|oauth|access token|refresh token|auth(?:entication)?|credentials)\b|(?:oauth|access|refresh|auth(?:entication)?) token\b|authentication (?:failed|required)\b|failed to authenticate\b|login required\b|sign[- ]in required\b|please (?:run \/login|log ?in|sign in|re-?authenticate)\b|run [`'"]?(?:\/login|[\w-]+ login)[`'"]?\b)/i;

export function isUsageLimitError(text: string | null | undefined): boolean {
  if (!text) return false;
  return USAGE_LIMIT_PATTERNS.some((pattern) => pattern.test(text));
}

export function isBillingAuthError(text: string | null | undefined): boolean {
  if (!text) return false;
  return BILLING_AUTH_PATTERNS.some((pattern) => pattern.test(text));
}

export function skipReasonForError(text: string | null | undefined): SkipReason | null {
  if (isUsageLimitError(text)) return "usage limit";
  if (isBillingAuthError(text)) return "billing/auth error";
  return null;
}

function isIdleDiagnostic(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("{")) return JSON_ERROR_OBJECT_RE.test(trimmed);
  return IDLE_DIAGNOSTIC_PREFIX_RE.test(trimmed);
}

export function skipReasonForIdleOutput(text: string | null | undefined): SkipReason | null {
  if (!text || !isIdleDiagnostic(text)) return null;
  return skipReasonForError(text);
}

interface LimitSkipEntry {
  until: number;
  reason: SkipReason;
}

export interface LimitSkips {
  record(key: string, error: string | null, nowMs: number): number | null;
  recordReason(key: string, reason: SkipReason, nowMs: number): number;
  skipped(key: string, nowMs: number): LimitSkipEntry | null;
  skippedUntil(key: string, nowMs: number): number | null;
  readonly size: number;
}

export function limitKey(providerSpec: string): string {
  const slash = providerSpec.indexOf("/");
  return slash === -1 ? providerSpec : providerSpec.slice(0, slash);
}

interface StoredLimitSkipEntry extends LimitSkipEntry {
  recordedAt: number;
}

export function createLimitSkips(): LimitSkips {
  const entries = new Map<string, StoredLimitSkipEntry>();
  const isExpired = (entry: StoredLimitSkipEntry, nowMs: number): boolean =>
    entry.until <= nowMs || nowMs < entry.recordedAt;
  const readEntry = (key: string, nowMs: number): LimitSkipEntry | null => {
    if (!Number.isFinite(nowMs)) return null;
    const entry = entries.get(key);
    if (!entry) return null;
    if (isExpired(entry, nowMs)) {
      entries.delete(key);
      return null;
    }
    return { until: entry.until, reason: entry.reason };
  };
  const recordReason = (key: string, reason: SkipReason, nowMs: number): number => {
    if (!Number.isFinite(nowMs)) return nowMs;
    for (const [existingKey, existing] of entries) {
      if (isExpired(existing, nowMs)) entries.delete(existingKey);
    }
    const until = nowMs + LIMIT_COOLDOWN_MS;
    if (!Number.isFinite(until)) return until;
    entries.set(key, { recordedAt: nowMs, until, reason });
    return until;
  };
  return {
    record(key, error, nowMs) {
      if (!Number.isFinite(nowMs)) return null;
      const reason = skipReasonForError(error);
      if (!reason) return null;
      const until = recordReason(key, reason, nowMs);
      return Number.isFinite(until) ? until : null;
    },
    recordReason,
    skipped: readEntry,
    skippedUntil(key, nowMs) {
      return readEntry(key, nowMs)?.until ?? null;
    },
    get size() {
      return entries.size;
    },
  };
}
