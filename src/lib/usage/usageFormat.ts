import { dateFormat } from "../dateFormat";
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
}

export interface UsageResetFormatOptions {
  locale?: string | string[];
  timeZone?: string;
}

export type UsagePaceTone = "default" | "warning" | "danger";

interface UsageWindowPace {
  tone: UsagePaceTone;
  runOutLabel: string | null;
  timeLeftPct: number | null;
}

const USAGE_STALE_MS = 10 * 60_000;

const EN_US_INTEGER_FORMAT = new Intl.NumberFormat("en-US");
const EN_US_USD_FORMAT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const SHORT_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});
const SHORT_YEAR_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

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
  if (parts.length > 1 && parts[parts.length - 1].toLowerCase() === "disabled") {
    parts.pop();
  }
  return parts.join(" ");
}

function formatUsageDuration(diffMs: number): string {
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return "<1m";
  const totalMin = Math.floor(diffSec / 60);
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (totalMin < 60) return `${totalMin}m`;
  if (totalHours < 24) return remMin > 0 ? `${totalHours}h ${remMin}m` : `${totalHours}h`;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

function calendarDayUtcMs(ms: number, timeZone?: string): number {
  const date = new Date(ms);
  if (!timeZone) {
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  }
  const parts = dateFormat("en-CA", {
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

export function formatUsageReset(
  resetsAt: string | null | undefined,
  nowMs: number,
  options?: UsageResetFormatOptions,
): UsageResetLabel | null {
  if (!resetsAt) return null;
  const targetMs = Date.parse(resetsAt);
  if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return null;
  const diffMs = targetMs - nowMs;
  if (Math.floor(diffMs / 1000) <= 0) return null;

  const targetDate = new Date(targetMs);
  let defaults: Intl.ResolvedDateTimeFormatOptions | null = null;
  const resolved = () => (defaults ??= new Intl.DateTimeFormat().resolvedOptions());
  const locale = options?.locale ?? resolved().locale;
  const timeZone = options?.timeZone ?? resolved().timeZone;
  const time = dateFormat(locale, {
    timeStyle: "short",
    timeZone,
  })
    .format(targetDate)
    .replace(/[\u00a0\u202f]/g, " ");

  const dayDiff = Math.round(
    (calendarDayUtcMs(targetMs, timeZone) - calendarDayUtcMs(nowMs, timeZone)) / 86_400_000,
  );

  let label: string;
  let compact: string;
  if (dayDiff <= 0) {
    label = `Resets at ${time}`;
    compact = time;
  } else if (dayDiff <= 6) {
    const weekday = dateFormat("en-US", {
      weekday: "short",
      timeZone,
    }).format(targetDate);
    label = `Resets ${weekday} at ${time}`;
    compact = `${weekday} ${time}`;
  } else {
    const monthDay = dateFormat("en-US", {
      month: "short",
      day: "numeric",
      timeZone,
    }).format(targetDate);
    label = `Resets ${monthDay} at ${time}`;
    compact = monthDay;
  }

  const relative = formatUsageDuration(diffMs);
  const tooltip = relative === "<1m" ? "Resets soon" : `Resets in ${relative}`;
  return { label, compact, tooltip };
}

export function resolveWindowPace(window: UsageReportWindow, nowMs: number): UsageWindowPace {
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
    return { tone: "danger", runOutLabel: "Limit reached", timeLeftPct };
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
    runOutLabel:
      behind && runsOutMs !== null ? `Runs out in ${formatUsageDuration(runsOutMs - nowMs)}` : null,
    timeLeftPct,
  };
}

export function formatStaleUpdated(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || nowMs - ms < USAGE_STALE_MS) return null;
  return formatRelativeUpdated(iso, nowMs);
}

function formatRelativeUpdated(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const d = new Date(ms);
  const nowDate = new Date(nowMs);
  const sameYear = d.getFullYear() === nowDate.getFullYear();
  return (sameYear ? SHORT_DATE_FORMAT : SHORT_YEAR_DATE_FORMAT).format(d);
}

function formatCompactCount(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  return EN_US_INTEGER_FORMAT.format(Math.round(value));
}

function formatShortAmount(value: number, unit: UsageReportBalance["unit"]): string {
  const abs = Math.abs(value);
  const prefix = unit === "usd" ? "$" : "";
  if (abs >= 1_000_000) return `${prefix}${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1_000) return `${prefix}${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  if (unit === "usd") return `$${value.toFixed(2)}`;
  return String(Math.round(value));
}

export function formatUsageBalanceShort(balance: UsageReportBalance): string | null {
  const remaining = finiteNumber(balance.remaining);
  if (remaining !== null) return formatShortAmount(remaining, balance.unit);
  const used = finiteNumber(balance.used);
  if (used !== null) return `${formatShortAmount(used, balance.unit)} used`;
  return null;
}

export function formatUsageBalance(balance: UsageReportBalance): string {
  const formatUnit = (val: number): string =>
    balance.unit === "usd" ? EN_US_USD_FORMAT.format(val) : formatCompactCount(val);

  if (typeof balance.remaining === "number" && Number.isFinite(balance.remaining)) {
    if (typeof balance.limit === "number" && Number.isFinite(balance.limit) && balance.limit > 0) {
      return `${formatUnit(balance.remaining)} / ${formatUnit(balance.limit)} left`;
    }
    return `${formatUnit(balance.remaining)} left`;
  }
  if (typeof balance.used === "number" && Number.isFinite(balance.used)) {
    if (typeof balance.limit === "number" && Number.isFinite(balance.limit) && balance.limit > 0) {
      return `${formatUnit(balance.used)} / ${formatUnit(balance.limit)} used`;
    }
    return `${formatUnit(balance.used)} used`;
  }
  return "–";
}

export function formatUsageProblem(problem: UsageProblem): string {
  if (problem.kind === "no_quota") return problem.detail;
  if (problem.kind === "expired") return "Session expired";
  return `Access rejected (${problem.status})`;
}

export function formatUsageUnresolvedSubtitle(unresolved: UsageUnresolved): string {
  return (unresolved.shortReason ?? unresolved.title).trim();
}

export function formatUsageUnresolvedCountLabel(count: number): string {
  return `${count} harnesses without usage`;
}
