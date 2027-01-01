import { dateFormat } from "../dateFormat";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type {
  ApiKeyHarness,
  HarnessKeyChange,
  HarnessKeyMode,
  HarnessKeyView,
} from "@ren/protocol/ren/credentials";
import { API_KEY_SWITCH_TYPE, type TimelineItem } from "../timeline/timeline";
import { SYSTEM_ERROR_PREFIX } from "./turnFailure";
import { isRecord } from "@ren/protocol/ren/records";
import type { RenAgent } from "@ren/client";
import { isRemoteHostKey } from "../daemon/hostRef";
import {
  ANTIGRAVITY_HARNESS_ID,
  CLAUDE_HARNESS_ID,
  findDefaultClaudeUsageReport,
  isAntigravitySource,
  type UsageApiKeyContext,
} from "./usagePrefs";
import { resolveWindowRemainingPct } from "./usageFormat";
import {
  getEffectiveAvailableReport,
  type UsageReportEntry,
  type UsageReportWindow,
} from "./usageReconcile";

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

function isClaudeModel(model: string | null | undefined): boolean {
  return Boolean(model && /claude/i.test(model));
}

interface ApiKeySwitchItem {
  key: string;
  type: typeof API_KEY_SWITCH_TYPE;
  text: string;
  timestamp: string;
}

function turnErrorText(item: { type: string; text?: string } | null | undefined): string | null {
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

const GEMINI_RE = /^gemini\b/i;
const FABLE_RE = /fable/i;

export interface OutOfQuotaInput extends UsageApiKeyContext {
  harnessId: string | null | undefined;
  model: string | null | undefined;
  running: boolean;
  lastError: string | null | undefined;
  lastItem: (Pick<TimelineItem, "key" | "type"> & { text?: string }) | null | undefined;
  reports: readonly UsageReportEntry[];
  nowMs: number;
  onKey: boolean;
}

export interface OutOfQuotaCard {
  harness: ApiKeyHarness;
  turnKey: string;
  claude: boolean;
  resetsAt: string | null;
}

export function isAntigravityThread(
  thread: Pick<RenAgent, "provider"> | null | undefined,
): boolean {
  return thread?.provider === ANTIGRAVITY_HARNESS_ID;
}

export function isDefaultClaudeThread(
  thread:
    | Pick<RenAgent, "id" | "provider" | "background" | "internal" | "workspaceId">
    | null
    | undefined,
): boolean {
  return (
    thread?.provider === CLAUDE_HARNESS_ID &&
    !isRemoteHostKey(thread.id) &&
    !thread.background &&
    !thread.internal &&
    Boolean(thread.workspaceId)
  );
}

function isGeminiWindow(window: UsageReportWindow): boolean {
  return GEMINI_RE.test(window.id) || GEMINI_RE.test(window.label);
}

function isFableWindow(window: UsageReportWindow): boolean {
  return FABLE_RE.test(window.id) || FABLE_RE.test(window.label);
}

function isUnscopedClaudeWindow(window: UsageReportWindow): boolean {
  return window.id === "five_hour" || window.id === "weekly";
}

function isExhausted(window: UsageReportWindow, nowMs: number): boolean {
  const remaining = resolveWindowRemainingPct(window);
  if (remaining === null || remaining > 0) return false;
  const resetMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return !(Number.isFinite(resetMs) && resetMs <= nowMs);
}

function parsedResetMs(resetsAt: string | null | undefined): number {
  const ms = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function pickLatestExhausted(
  windows: readonly UsageReportWindow[],
  nowMs: number,
): QuotaWindow | null {
  const exhausted = windows.filter((window) => isExhausted(window, nowMs));
  if (exhausted.length === 0) return null;
  let latest = exhausted[0];
  if (!latest) return null;
  let latestMs = parsedResetMs(latest.resetsAt);
  for (let i = 1; i < exhausted.length; i++) {
    const window = exhausted[i];
    if (!window) continue;
    const resetMs = parsedResetMs(window.resetsAt);
    if (resetMs > latestMs) {
      latest = window;
      latestMs = resetMs;
    }
  }
  return {
    windowId: latest.id,
    resetsAt: Number.isFinite(latestMs) ? (latest.resetsAt ?? null) : null,
  };
}

export function findExhaustedQuotaWindow(
  reports: readonly UsageReportEntry[],
  nowMs: number,
  gemini = true,
): QuotaWindow | null {
  const report = reports.find(isAntigravitySource) ?? null;
  const available = report ? getEffectiveAvailableReport(report) : null;
  const windows = (available?.windows ?? []).filter(
    (window) => resolveWindowRemainingPct(window) !== null && isGeminiWindow(window) === gemini,
  );
  return pickLatestExhausted(windows, nowMs);
}

export function findExhaustedClaudeQuotaWindow(
  reports: readonly UsageReportEntry[],
  nowMs: number,
  model: string | null | undefined,
  options: UsageApiKeyContext = {},
): QuotaWindow | null {
  const report = findDefaultClaudeUsageReport(
    reports,
    options.accounts,
    options.parentHarnessByAccountId,
  );
  const available = report ? getEffectiveAvailableReport(report) : null;
  const fableModel = Boolean(model && FABLE_RE.test(model));
  const windows = (available?.windows ?? []).filter((window) => {
    if (resolveWindowRemainingPct(window) === null) return false;
    const fableWindow = isFableWindow(window);
    return fableModel
      ? fableWindow || isUnscopedClaudeWindow(window)
      : !fableWindow && isUnscopedClaudeWindow(window);
  });
  return pickLatestExhausted(windows, nowMs);
}

export function resolveOutOfQuotaCard(input: OutOfQuotaInput): OutOfQuotaCard | null {
  if (input.running || input.onKey) return null;
  const item = input.lastItem;
  const errText = turnErrorText(item);
  if (!item || errText === null) return null;

  if (input.harnessId === ANTIGRAVITY_HARNESS_ID) {
    const claude = isClaudeModel(input.model);
    const window = findExhaustedQuotaWindow(input.reports, input.nowMs, !claude);
    if (!window && !isQuotaErrorText(errText) && !isQuotaErrorText(input.lastError)) return null;
    return {
      harness: "antigravity",
      turnKey: item.key,
      claude,
      resetsAt: window?.resetsAt ?? null,
    };
  }

  if (input.harnessId === CLAUDE_HARNESS_ID) {
    const window = findExhaustedClaudeQuotaWindow(input.reports, input.nowMs, input.model, {
      accounts: input.accounts,
      parentHarnessByAccountId: input.parentHarnessByAccountId,
    });
    if (!window && !isClaudeQuotaErrorText(errText) && !isClaudeQuotaErrorText(input.lastError))
      return null;
    return {
      harness: "claude",
      turnKey: item.key,
      claude: false,
      resetsAt: window?.resetsAt ?? null,
    };
  }

  return null;
}
