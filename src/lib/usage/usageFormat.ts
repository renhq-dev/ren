import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { UsageReportBalance, UsageReportDetail, UsageReportWindow } from "./usageReconcile";

export type UsagePaceTone = "default" | "warning" | "danger";

interface UsageWindowPace {
  tone: UsagePaceTone;
  runOutLabel: string | null;
  timeLeftPct: number | null;
}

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

export function formatUsageDuration(diffMs: number, translator: Translator): string {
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
