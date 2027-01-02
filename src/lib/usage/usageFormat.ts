import { dateFormat, GREGORIAN_LATIN_LOCALE } from "../dateFormat";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type {
  UsageProblem,
  UsageReportBalance,
  UsageReportDetail,
  UsageReportWindow,
  UsageUnresolved,
} from "./usageReconcile";

export interface UsageResetLabel {
  label: string;
  compact: string;
  tooltip: string;
  detail: string | undefined;
  datetime: string;
}

interface UsageResetFormatOptions {
  locale?: string | string[];
  timeZone?: string;
  translator?: Translator;
}

export type UsagePaceTone = "default" | "warning" | "danger";

interface UsageWindowPace {
  tone: UsagePaceTone;
  runOutLabel: string | null;
  timeLeftPct: number | null;
}

const USAGE_STALE_MS = 10 * 60_000;

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function finiteNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function resolveWindowRemainingPct(
  window: Pick<UsageReportWindow, "remainingPct" | "usedPct">,
): number | null {
  if (typeof window.remainingPct === "number" && Number.isFinite(window.remainingPct)) {
    return clampPct(window.remainingPct);
  }
  if (typeof window.usedPct === "number" && Number.isFinite(window.usedPct)) {
    return clampPct(100 - window.usedPct);
  }
  return null;
}

export function filterVisibleUsageWindows(
  windows: readonly UsageReportWindow[],
): UsageReportWindow[] {
  return windows.filter((window) => resolveWindowRemainingPct(window) !== null);
}

export function filterVisibleUsageDetails(
  details: readonly UsageReportDetail[],
): UsageReportDetail[] {
  return details.filter((detail) => detail.value.trim().toLowerCase() !== "disabled");
}

export function formatUsagePlanLabel(planLabel: string | null | undefined): string | undefined {
  const trimmed = planLabel?.trim();
  if (!trimmed) return undefined;
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

export function formatUsageWindowLabel(label: string): string {
  const parts = label
    .split(/\s*(?:\u00b7|\u2014)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return label.trim();
  if (parts.length > 1 && parts[parts.length - 1]?.toLowerCase() === "disabled") {
    parts.pop();
  }
  return parts.join(" ");
}

function formatUsageUnit(
  value: number,
  unit: "minute" | "hour" | "day",
  translator: Translator,
): string {
  return translator.format.number(value, { style: "unit", unit, unitDisplay: "narrow" });
}

function formatUsageDuration(diffMs: number, translator: Translator): string {
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return translator.t("usage.duration.lessThanMinute");
  const totalMin = Math.floor(diffSec / 60);
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (totalMin < 60) return formatUsageUnit(totalMin, "minute", translator);
  if (totalHours < 24) {
    const major = formatUsageUnit(totalHours, "hour", translator);
    return remMin > 0
      ? translator.format.list([major, formatUsageUnit(remMin, "minute", translator)], {
          style: "narrow",
          type: "unit",
        })
      : major;
  }
  const major = formatUsageUnit(days, "day", translator);
  return remHours > 0
    ? translator.format.list([major, formatUsageUnit(remHours, "hour", translator)], {
        style: "narrow",
        type: "unit",
      })
    : major;
}

function calendarDayUtcMs(ms: number, timeZone?: string): number {
  const date = new Date(ms);
  if (!timeZone) {
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  }
  const parts = dateFormat(GREGORIAN_LATIN_LOCALE, {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  let year = 0;
  let month = 1;
  let day = 1;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
  }
  return Date.UTC(year, month - 1, day);
}

type UsageResetParts = {
  readonly time: string;
  readonly diffMs: number;
  readonly translator: Translator;
} & (
  | { readonly kind: "today" }
  | { readonly kind: "weekday"; readonly weekday: string }
  | { readonly kind: "date"; readonly monthDay: string }
);

function computeUsageResetParts(
  resetsAt: string | null | undefined,
  nowMs: number,
  options?: UsageResetFormatOptions,
): UsageResetParts | null {
  if (!resetsAt) return null;
  const targetMs = Date.parse(resetsAt);
  if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return null;
  const diffMs = targetMs - nowMs;
  if (Math.floor(diffMs / 1000) <= 0) return null;

  const active = options?.translator ?? i18n();
  const targetDate = new Date(targetMs);
  const locale = options?.locale ?? active.formatLocale;
  const timeZone = options?.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = dateFormat(locale, {
    timeStyle: "short",
    timeZone,
  })
    .format(targetDate)
    .replace(/[\u00a0\u202f]/g, " ");

  const dayDiff = Math.round(
    (calendarDayUtcMs(targetMs, timeZone) - calendarDayUtcMs(nowMs, timeZone)) / 86_400_000,
  );

  if (dayDiff <= 0) {
    return { kind: "today", time, diffMs, translator: active };
  }
  if (dayDiff <= 6) {
    const weekday = dateFormat(locale, {
      weekday: "short",
      timeZone,
    }).format(targetDate);
    return { kind: "weekday", time, weekday, diffMs, translator: active };
  }
  const monthDay = dateFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone,
  }).format(targetDate);
  return { kind: "date", time, monthDay, diffMs, translator: active };
}

export function formatUsageReset(
  resetsAt: string | null | undefined,
  nowMs: number,
  options?: UsageResetFormatOptions,
): UsageResetLabel | null {
  const parts = computeUsageResetParts(resetsAt, nowMs, options);
  if (!parts || !resetsAt) return null;
  const { translator } = parts;
  let label: string;
  let compact: string;
  switch (parts.kind) {
    case "today":
      label = translator.t("usage.reset.atTime", { time: parts.time });
      compact = parts.time;
      break;
    case "weekday":
      label = translator.t("usage.reset.weekdayAtTime", {
        weekday: parts.weekday,
        time: parts.time,
      });
      compact = translator.t("usage.reset.compactWeekdayTime", {
        weekday: parts.weekday,
        time: parts.time,
      });
      break;
    case "date":
      label = translator.t("usage.reset.dateAtTime", { date: parts.monthDay, time: parts.time });
      compact = parts.monthDay;
      break;
  }

  const tooltip =
    parts.diffMs < 60_000
      ? translator.t("usage.reset.soon")
      : translator.t("usage.reset.inDuration", {
          duration: formatUsageDuration(parts.diffMs, translator),
        });
  return {
    label,
    compact,
    tooltip,
    detail: parts.kind === "date" ? label : undefined,
    datetime: resetsAt,
  };
}

export function formatUsageResetPhrase(
  resetsAt: string | null | undefined,
  nowMs: number,
  options?: UsageResetFormatOptions,
): string | null {
  const parts = computeUsageResetParts(resetsAt, nowMs, options);
  if (!parts) return null;
  const { translator } = parts;
  switch (parts.kind) {
    case "today":
      return translator.t("usage.reset.phrase.atTime", { time: parts.time });
    case "weekday":
      return translator.t("usage.reset.phrase.weekdayAtTime", {
        weekday: parts.weekday,
        time: parts.time,
      });
    case "date":
      return translator.t("usage.reset.phrase.dateAtTime", {
        date: parts.monthDay,
        time: parts.time,
      });
  }
}

export function resolveWindowPace(
  window: UsageReportWindow,
  nowMs: number,
  translator: Translator = i18n(),
): UsageWindowPace {
  const remainingPct = resolveWindowRemainingPct(window);
  const resetsAtMs = parseMs(window.resetsAt);
  const resetsMs =
    Number.isFinite(nowMs) && resetsAtMs !== null && resetsAtMs > nowMs ? resetsAtMs : null;
  const durationSeconds = finiteNumber(window.durationSeconds);
  const durationMs =
    durationSeconds !== null && durationSeconds > 0 ? durationSeconds * 1000 : null;
  const timeLeftPct =
    resetsMs !== null && durationMs !== null
      ? Math.max(0, Math.min(100, ((resetsMs - nowMs) / durationMs) * 100))
      : null;
  const usedPct = finiteNumber(window.usedPct);
  const exactRemainingPct =
    finiteNumber(window.remainingPct) ?? (usedPct === null ? null : 100 - usedPct);
  if (exactRemainingPct !== null && exactRemainingPct <= 0) {
    return {
      tone: "danger",
      runOutLabel: translator.t("usage.pace.limitReached"),
      timeLeftPct,
    };
  }
  const runsOutMs = remainingPct !== null ? parseMs(window.runsOutAt) : null;
  const behind = runsOutMs !== null && resetsMs !== null && runsOutMs < resetsMs;
  const tone: UsagePaceTone =
    remainingPct === 0 || window.tone === "danger"
      ? "danger"
      : window.tone === "warning" || behind
        ? "warning"
        : "default";
  return {
    tone,
    runOutLabel: behind
      ? translator.t("usage.pace.runsOutIn", {
          duration: formatUsageDuration(runsOutMs - nowMs, translator),
        })
      : null,
    timeLeftPct,
  };
}

export function formatStaleUpdated(
  iso: string | null | undefined,
  nowMs: number,
  translator: Translator = i18n(),
): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || nowMs - ms < USAGE_STALE_MS) return null;
  return formatRelativeUpdated(iso, nowMs, translator);
}

function formatRelativeUpdated(
  iso: string | null | undefined,
  nowMs: number,
  translator: Translator,
): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return translator.t("usage.updated.justNow");
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    return translator.format.relativeTime(-mins, "minute", {
      style: "narrow",
      numeric: "always",
    });
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return translator.format.relativeTime(-hours, "hour", {
      style: "narrow",
      numeric: "always",
    });
  }
  const days = Math.floor(hours / 24);
  if (days < 7) {
    return translator.format.relativeTime(-days, "day", {
      style: "narrow",
      numeric: "always",
    });
  }
  const d = new Date(ms);
  const nowDate = new Date(nowMs);
  const sameYear = d.getFullYear() === nowDate.getFullYear();
  return translator.format.date(
    d,
    sameYear
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" },
  );
}

function formatCompactCount(value: number, translator: Translator): string {
  if (Math.abs(value) >= 1_000_000) {
    return translator.format.number(value, {
      notation: "compact",
      maximumFractionDigits: 1,
    });
  }
  return translator.format.number(Math.round(value));
}

function formatUsd(value: number, translator: Translator, compact: boolean): string {
  return translator.format.number(value, {
    style: "currency",
    currency: "USD",
    ...(compact
      ? { notation: "compact", maximumFractionDigits: 1 }
      : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  });
}

function formatShortAmount(
  value: number,
  unit: UsageReportBalance["unit"],
  translator: Translator,
): string {
  const abs = Math.abs(value);
  if (unit === "usd") {
    return formatUsd(value, translator, abs >= 1_000);
  }
  if (abs >= 1_000) {
    return translator.format.number(value, {
      notation: "compact",
      maximumFractionDigits: 1,
    });
  }
  return translator.format.number(Math.round(value));
}

export function formatUsageBalanceShort(
  balance: UsageReportBalance,
  translator: Translator = i18n(),
): string | null {
  const remaining = finiteNumber(balance.remaining);
  if (remaining !== null) return formatShortAmount(remaining, balance.unit, translator);
  const used = finiteNumber(balance.used);
  if (used !== null) {
    return translator.t("usage.balance.used", {
      amount: formatShortAmount(used, balance.unit, translator),
    });
  }
  return null;
}

export function formatUsageBalance(
  balance: UsageReportBalance,
  translator: Translator = i18n(),
): string {
  const formatUnit = (val: number): string =>
    balance.unit === "usd"
      ? formatUsd(val, translator, false)
      : formatCompactCount(val, translator);

  if (typeof balance.remaining === "number" && Number.isFinite(balance.remaining)) {
    if (typeof balance.limit === "number" && Number.isFinite(balance.limit) && balance.limit > 0) {
      return translator.t("usage.balance.remainingOfLimit", {
        remaining: formatUnit(balance.remaining),
        limit: formatUnit(balance.limit),
      });
    }
    return translator.t("usage.balance.remaining", { amount: formatUnit(balance.remaining) });
  }
  if (typeof balance.used === "number" && Number.isFinite(balance.used)) {
    if (typeof balance.limit === "number" && Number.isFinite(balance.limit) && balance.limit > 0) {
      return translator.t("usage.balance.usedOfLimit", {
        used: formatUnit(balance.used),
        limit: formatUnit(balance.limit),
      });
    }
    return translator.t("usage.balance.used", { amount: formatUnit(balance.used) });
  }
  return "—";
}

export function formatUsageProblem(problem: UsageProblem, translator: Translator = i18n()): string {
  if (problem.kind === "no_quota") return problem.detail;
  if (problem.kind === "expired") return translator.t("usage.problem.sessionExpired");
  return translator.t("usage.problem.accessRejected", { status: String(problem.status) });
}

export function formatUsageUnresolvedSubtitle(unresolved: UsageUnresolved): string {
  return (unresolved.shortReason ?? unresolved.title).trim();
}

export function formatUsageUnresolvedCountLabel(
  count: number,
  translator: Translator = i18n(),
): string {
  return translator.t("usage.unresolved.count", { count });
}
