import { dateFormat, GREGORIAN_LATIN_LOCALE } from "../dateFormat";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatUsageDuration } from "./usageFormat";
import type { UsageProblem, UsageUnresolved } from "./usageReconcile";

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

const USAGE_STALE_MS = 10 * 60_000;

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
