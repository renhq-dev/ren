import { dateFormat } from "../dateFormat";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type {
  ApiKeyHarness,
  HarnessKeyChange,
  HarnessKeyMode,
  HarnessKeyView,
} from "@ren/protocol/ren/credentials";
import { API_KEY_SWITCH_TYPE } from "../timeline/timeline";
import { SYSTEM_ERROR_PREFIX } from "./turnFailure";
import { isRecord } from "@ren/protocol/ren/records";

export const ANTIGRAVITY_HARNESS_ID = "antigravity";
export const CLAUDE_HARNESS_ID = "claude";
export const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";
const GEMINI_SPEND_URL = "https://aistudio.google.com/spend";
export const CLAUDE_CONSOLE_KEYS_URL = "https://platform.claude.com/settings/keys";
const CLAUDE_SPEND_URL = "https://platform.claude.com/settings/billing";

export const API_KEY_SPANS_LABEL = "ren.api-key-spans";
export const CONTINUE_PROMPT = "continue";
export const API_KEY_ON_LABEL = "api_key_on";
export const API_KEY_OFF_LABEL = "api_key_off";

export function formatApiKeySwitchLabel(text: string, translator: Translator = i18n()): string {
  if (text === API_KEY_ON_LABEL) return translator.t("usage.apiKey.continuedOnKey");
  if (text === API_KEY_OFF_LABEL) return translator.t("usage.apiKey.backOnSubscription");
  return text;
}

const MAX_SPANS = 20;
const QUOTA_RE =
  /RESOURCE_EXHAUSTED|QUOTA_(?:EXCEEDED|EXHAUSTED)|exhausted your (?:quota|capacity)|out of quota|quota (?:limit )?(?:reached|exceeded|exhausted)|individual quota|\b429\b/i;
const CLAUDE_QUOTA_RE =
  /hit your limit|usage limit|out of extra usage|\brate_limit(?:_error)?\b|spend(?:ing)? limit\b/i;

export interface HarnessKeySpec {
  harness: ApiKeyHarness;
  harnessId: string;
  name: string;
  ineligibleMessageKey: "usage.apiKey.ineligible.antigravity" | "usage.apiKey.ineligible.claude";
  spendUrl: string;
}

interface ApiKeySpan {
  from: string;
  to?: string;
}

export interface QuotaWindow {
  windowId: string;
  resetsAt: string | null;
}

function isMode(value: unknown): value is HarnessKeyMode {
  return value === "subscription" || value === "key";
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function parseKeyView(value: unknown): HarnessKeyView | null {
  if (!isRecord(value) || typeof value.hasKey !== "boolean" || !isMode(value.mode)) return null;
  return {
    hasKey: value.hasKey,
    hint: typeof value.hint === "string" && value.hint ? value.hint : null,
    mode: value.mode,
    keySince: value.mode === "key" ? isoOrNull(value.keySince) : null,
  };
}

export function parseKeyChange(value: unknown): HarnessKeyChange | null {
  const view = parseKeyView(value);
  return view && isRecord(value) ? { ...view, changed: value.changed === true } : null;
}

export function isOnApiKey(
  view: Pick<HarnessKeyView, "hasKey" | "mode"> | null | undefined,
): boolean {
  return Boolean(view?.hasKey && view.mode === "key");
}

export const HARNESS_KEY_SPECS: Record<ApiKeyHarness, HarnessKeySpec> = {
  antigravity: {
    harness: "antigravity",
    harnessId: ANTIGRAVITY_HARNESS_ID,
    name: "Antigravity",
    ineligibleMessageKey: "usage.apiKey.ineligible.antigravity",
    spendUrl: GEMINI_SPEND_URL,
  },
  claude: {
    harness: "claude",
    harnessId: CLAUDE_HARNESS_ID,
    name: "Claude Code",
    ineligibleMessageKey: "usage.apiKey.ineligible.claude",
    spendUrl: CLAUDE_SPEND_URL,
  },
};

export function formatApiKeyIneligibleMessage(
  harness: ApiKeyHarness,
  translator: Translator = i18n(),
): string {
  return translator.t(HARNESS_KEY_SPECS[harness].ineligibleMessageKey);
}

export function isQuotaErrorText(text: string | null | undefined): boolean {
  return Boolean(text && QUOTA_RE.test(text));
}

export function isClaudeQuotaErrorText(text: string | null | undefined): boolean {
  return Boolean(text && (QUOTA_RE.test(text) || CLAUDE_QUOTA_RE.test(text)));
}

export function isClaudeModel(model: string | null | undefined): boolean {
  return Boolean(model && /claude/i.test(model));
}

interface ApiKeySwitchItem {
  key: string;
  type: typeof API_KEY_SWITCH_TYPE;
  text: string;
  timestamp: string;
}

export function turnErrorText(
  item: { type: string; text?: string } | null | undefined,
): string | null {
  if (!item) return null;
  const text = item.text?.trim() ?? "";
  if (item.type === "error") return text || SYSTEM_ERROR_PREFIX;
  if (item.type === "assistant_message" && text.startsWith(SYSTEM_ERROR_PREFIX)) {
    return text.slice(SYSTEM_ERROR_PREFIX.length).trim() || SYSTEM_ERROR_PREFIX;
  }
  return null;
}

export function findTrailingTurnFailure<T extends { key: string; type: string; text?: string }>(
  items: readonly T[],
  activeContinuationKey?: string | null,
): T | null {
  let crossedKeyOn = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item) continue;
    if (turnErrorText(item) !== null) {
      return !crossedKeyOn || item.key === activeContinuationKey ? item : null;
    }
    if (item.type === "tool_call" || item.type === "notification") continue;
    if (
      activeContinuationKey &&
      !crossedKeyOn &&
      item.type === API_KEY_SWITCH_TYPE &&
      (item.text === API_KEY_ON_LABEL || item.key.endsWith(":on"))
    ) {
      crossedKeyOn = true;
      continue;
    }
    return null;
  }
  return null;
}

function normalizeSpans(spans: readonly ApiKeySpan[]): ApiKeySpan[] {
  const sorted = spans.toSorted((a, b) => Date.parse(a.from) - Date.parse(b.from));
  const out = sorted.map((span, index): ApiKeySpan => {
    const next = sorted.at(index + 1);
    if (span.to || !next) return span;
    return { from: span.from, to: next.from };
  });
  return out.slice(-MAX_SPANS);
}

export function parseApiKeySpans(
  labels: Readonly<Record<string, string>> | null | undefined,
): ApiKeySpan[] {
  const raw = labels?.[API_KEY_SPANS_LABEL];
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const spans: ApiKeySpan[] = [];
  for (const entry of parsed) {
    if (!isRecord(entry)) continue;
    const from = isoOrNull(entry.from);
    if (!from) continue;
    const to = isoOrNull(entry.to);
    spans.push(to && Date.parse(to) >= Date.parse(from) ? { from, to } : { from });
  }
  return normalizeSpans(spans);
}

export function serializeApiKeySpans(spans: readonly ApiKeySpan[]): string {
  return JSON.stringify(
    normalizeSpans(spans).map((span) =>
      span.to ? { from: span.from, to: span.to } : { from: span.from },
    ),
  );
}

export function hasOpenApiKeySpan(spans: readonly ApiKeySpan[]): boolean {
  const last = spans.at(-1);
  return Boolean(last && !last.to);
}

export function openApiKeySpan(spans: readonly ApiKeySpan[], at: string): ApiKeySpan[] | null {
  if (hasOpenApiKeySpan(spans)) return null;
  return normalizeSpans([...spans, { from: at }]);
}

export function closeApiKeySpan(spans: readonly ApiKeySpan[], at: string): ApiKeySpan[] | null {
  if (!hasOpenApiKeySpan(spans)) return null;
  const last = spans[spans.length - 1];
  if (!last) return null;
  const to = Date.parse(at) >= Date.parse(last.from) ? at : last.from;
  return normalizeSpans([...spans.slice(0, -1), { from: last.from, to }]);
}

export function boundaryAt(nowMs: number, ...after: (string | null | undefined)[]): string {
  let ms = nowMs;
  for (const iso of after) {
    const parsed = iso ? Date.parse(iso) : Number.NaN;
    if (Number.isFinite(parsed) && parsed + 1 > ms) ms = parsed + 1;
  }
  return new Date(ms).toISOString();
}

export function apiKeySwitchItems(spans: readonly ApiKeySpan[]): ApiKeySwitchItem[] {
  const items: ApiKeySwitchItem[] = [];
  for (const span of spans) {
    items.push({
      key: `api-key:${span.from}:on`,
      type: API_KEY_SWITCH_TYPE,
      text: API_KEY_ON_LABEL,
      timestamp: span.from,
    });
    if (span.to) {
      items.push({
        key: `api-key:${span.from}:off`,
        type: API_KEY_SWITCH_TYPE,
        text: API_KEY_OFF_LABEL,
        timestamp: span.to,
      });
    }
  }
  return items;
}

function itemMs(item: { timestamp?: string }): number {
  const ms = item.timestamp ? Date.parse(item.timestamp) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

export function insertApiKeyDividers<T extends { timestamp?: string }>(
  items: readonly T[],
  dividers: readonly T[],
): readonly T[] {
  if (dividers.length === 0 || items.length === 0) return items;
  const firstMs = items.reduce(
    (min, item) => Math.min(min, itemMs(item)),
    Number.POSITIVE_INFINITY,
  );
  const pending = dividers.filter((divider) => itemMs(divider) >= firstMs);
  if (pending.length === 0) return items;
  const lastTimed = items.findLastIndex((item) => Number.isFinite(itemMs(item)));
  const out: T[] = [];
  let next = 0;
  items.forEach((item, index) => {
    const ms = itemMs(item);
    if (Number.isFinite(ms) || index > lastTimed) {
      while (next < pending.length) {
        const entry = pending[next];
        if (!entry || itemMs(entry) >= ms) break;
        out.push(entry);
        next++;
      }
    }
    out.push(item);
  });
  while (next < pending.length) {
    const entry = pending[next++];
    if (entry) out.push(entry);
  }
  return out;
}

export function restartSummary(
  plan: { restart: number; busy: number },
  translator: Translator = i18n(),
): string {
  if (plan.busy > 0) {
    return translator.t("usage.apiKey.restartsThreadsBusy", {
      count: plan.restart,
      busy: plan.busy,
    });
  }
  return translator.t("usage.apiKey.restartsThreads", { count: plan.restart });
}

export function formatKeySince(
  keySince: string | null,
  options?: { locale?: string; timeZone?: string; translator?: Translator },
): string {
  const active = options?.translator ?? i18n();
  const ms = keySince ? Date.parse(keySince) : Number.NaN;
  if (!Number.isFinite(ms)) return active.t("usage.apiKey.onKey");
  const locale = options?.locale ?? active.formatLocale;
  const timeZone = options?.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = dateFormat(locale, { timeStyle: "short", timeZone })
    .format(ms)
    .replace(/[\u00a0\u202f]/g, " ");
  return active.t("usage.apiKey.onKeySince", { time });
}
