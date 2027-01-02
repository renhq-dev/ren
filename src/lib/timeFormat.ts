import { localDateFormat } from "./dateFormat";
import type { Translator } from "./i18n/messages.ts";
import { i18n } from "./i18n/runtime";

export function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function ensureEllipsis(label: string, translator: Translator = i18n()): string {
  const trimmed = label.trim().replace(/[.:…]+$/, "");
  return trimmed
    ? translator.t("format.status.ellipsis", { label: trimmed })
    : translator.t("format.status.working");
}

export function formatRelativeTime(
  iso: string | undefined,
  nowMs = Date.now(),
  translator: Translator = i18n(),
): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return translator.t("format.relative.justNow");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return translator.format.relativeTime(-diffMin, "minute", {
      style: "narrow",
      numeric: "always",
    });
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return translator.format.relativeTime(-diffHr, "hour", {
      style: "narrow",
      numeric: "always",
    });
  }
  const date = localDateFormat({ month: "short", day: "numeric" }, translator).format(ts);
  const time = localDateFormat({ hour: "2-digit", minute: "2-digit" }, translator).format(ts);
  return translator.t("format.dateTime.short", { date, time });
}

export function formatFullTimestamp(
  iso: string | undefined,
  translator: Translator = i18n(),
): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return undefined;
  return localDateFormat({ dateStyle: "medium", timeStyle: "short" }, translator).format(ts);
}

type DurationUnit = "second" | "minute" | "hour" | "day";

function formatDurationUnit(value: number, unit: DurationUnit, translator: Translator): string {
  return translator.format.number(value, { style: "unit", unit, unitDisplay: "narrow" });
}

function joinDurationUnits(
  majorValue: number,
  majorUnit: Exclude<DurationUnit, "second">,
  minorValue: number,
  minorUnit: Exclude<DurationUnit, "day">,
  translator: Translator,
): string {
  const major = formatDurationUnit(majorValue, majorUnit, translator);
  if (minorValue <= 0) return major;
  return translator.format.list([major, formatDurationUnit(minorValue, minorUnit, translator)], {
    style: "narrow",
    type: "unit",
  });
}

function formatSeconds(totalSec: number, translator: Translator): string {
  if (totalSec < 60) return formatDurationUnit(totalSec, "second", translator);
  const min = Math.floor(totalSec / 60);
  if (min < 60) return joinDurationUnits(min, "minute", totalSec % 60, "second", translator);
  const hours = Math.floor(min / 60);
  if (hours < 24) return joinDurationUnits(hours, "hour", min % 60, "minute", translator);
  return joinDurationUnits(Math.floor(hours / 24), "day", hours % 24, "hour", translator);
}

export function formatDuration(ms: number | undefined, translator: Translator = i18n()): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1000) return "";
  return formatSeconds(Math.round(ms / 1000), translator);
}

export function formatElapsedSeconds(ms: number, translator: Translator = i18n()): string {
  if (!Number.isFinite(ms) || ms < 0) return formatDurationUnit(0, "second", translator);
  return formatSeconds(Math.floor(ms / 1000), translator);
}

export function formatElapsedRange(
  startedAt: string | undefined,
  finishedAt: string | undefined,
  translator: Translator = i18n(),
): string | undefined {
  if (!startedAt || !finishedAt) return undefined;
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  return Number.isFinite(ms) ? formatElapsedSeconds(ms, translator) : undefined;
}
