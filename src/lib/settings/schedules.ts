import { dateFormat, GREGORIAN_LATIN_LOCALE } from "../dateFormat";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatDuration, formatElapsedSeconds } from "../timeFormat";
import {
  DAY_MS,
  formatClock,
  MINUTE_MS,
  type Schedule,
  type ScheduleRun,
  type TimeContext,
} from "./scheduleModel";

export type {
  Schedule,
  ScheduleCreateInput,
  ScheduleRun,
  SchedulesClient,
  ScheduleUpdateInput,
  StoredSchedule,
  TimeContext,
} from "./scheduleModel";

const SNIPPET_LENGTH = 240;

export function formatRunSnippet(text: string): string {
  return text
    .slice(0, SNIPPET_LENGTH * 4)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|[-*+]|>|```\w*)(?:\s+|$)/gm, "")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SNIPPET_LENGTH);
}

export function formatScheduleRunDuration(
  run: Pick<ScheduleRun, "durationMs">,
  translator: Translator = i18n(),
): string {
  if (run.durationMs === null) return "";
  return run.durationMs < 1000
    ? formatElapsedSeconds(run.durationMs, translator)
    : formatDuration(run.durationMs, translator);
}

export function formatScheduleRunSnippet(
  run: Pick<ScheduleRun, "state" | "text">,
  translator: Translator = i18n(),
): string {
  return (
    formatRunSnippet(run.text) ||
    (run.state === "failed"
      ? translator.t("schedules.run.failed")
      : translator.t("schedules.run.noOutput"))
  );
}

function dayNumber(ms: number, timeZone: string): number {
  const parts = dateFormat(GREGORIAN_LATIN_LOCALE, {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(ms);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(read("year"), read("month") - 1, read("day")) / DAY_MS;
}

function formatDayTime(iso: string, context: TimeContext, style: "short" | "long"): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const active = context.translator ?? i18n();
  const { nowMs, timeZone } = context;
  const formatLocale = context.locale ?? active.formatLocale;
  const days = dayNumber(ms, timeZone) - dayNumber(nowMs, timeZone);
  const time = formatClock(ms, timeZone, formatLocale);
  const format = (options: Intl.DateTimeFormatOptions) =>
    dateFormat(formatLocale, {
      timeZone,
      ...options,
    }).format(ms);
  const isFar = Math.abs(days) > 300;
  const date = () =>
    isFar
      ? format({ month: "short", day: "numeric", year: "numeric" })
      : format({ month: "short", day: "numeric" });
  if (days === -1) {
    return active.t(
      style === "long" ? "schedules.dayTime.long.yesterday" : "schedules.dayTime.short.yesterday",
      { time },
    );
  }
  if (days === 0) {
    return active.t(
      style === "long" ? "schedules.dayTime.long.today" : "schedules.dayTime.short.today",
      { time },
    );
  }
  if (days === 1) {
    return active.t(
      style === "long" ? "schedules.dayTime.long.tomorrow" : "schedules.dayTime.short.tomorrow",
      { time },
    );
  }
  if (style === "long") {
    return days > 0
      ? active.t("schedules.dayTime.long.weekdayDate", {
          weekday: format({ weekday: "long" }),
          date: date(),
          time,
        })
      : active.t("schedules.dayTime.long.date", { date: date(), time });
  }
  return days > 0 && days < 7
    ? active.t("schedules.dayTime.short.weekday", {
        weekday: format({ weekday: "short" }),
        time,
      })
    : active.t("schedules.dayTime.short.date", { date: date(), time });
}

export function formatRunTime(iso: string, context: TimeContext): string {
  return formatDayTime(iso, context, "long");
}

function formatTimeUntil(ms: number, translator: Translator): string {
  if (ms <= 0) return translator.t("schedules.timeUntil.dueNow");
  const minutes = Math.ceil(ms / MINUTE_MS);
  if (minutes < 60) {
    return translator.format.relativeTime(minutes, "minute", {
      style: "short",
      numeric: "always",
    });
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return translator.format.relativeTime(hours, "hour", {
      style: "long",
      numeric: "always",
    });
  }
  return translator.format.relativeTime(Math.round(hours / 24), "day", {
    style: "long",
    numeric: "always",
  });
}

export function formatScheduleState(schedule: Schedule, context: TimeContext): string {
  const active = context.translator ?? i18n();
  if (schedule.status === "completed") return active.t("schedules.state.finished");
  if (schedule.status === "paused") return active.t("schedules.state.paused");
  if (!schedule.nextRunAt) return active.t("schedules.state.noMoreRuns");
  const untilMs = Date.parse(schedule.nextRunAt) - context.nowMs;
  return untilMs < 59 * MINUTE_MS
    ? formatTimeUntil(untilMs, active)
    : formatDayTime(schedule.nextRunAt, context, "short");
}

export function describeNextRun(
  schedule: Pick<Schedule, "isRunning" | "status" | "nextRunAt">,
  context: TimeContext,
): { text: string; side: string | null } {
  const active = context.translator ?? i18n();
  if (schedule.isRunning) return { text: active.t("schedules.nextRun.runningNow"), side: null };
  if (schedule.status === "completed") {
    return { text: active.t("schedules.nextRun.noneFinished"), side: null };
  }
  if (schedule.status === "paused") return { text: active.t("schedules.state.paused"), side: null };
  if (!schedule.nextRunAt) return { text: active.t("schedules.state.noMoreRuns"), side: null };
  return {
    text: formatDayTime(schedule.nextRunAt, context, "long"),
    side: formatTimeUntil(Date.parse(schedule.nextRunAt) - context.nowMs, active),
  };
}

export function describeEnds(
  schedule: Pick<Schedule, "maxRuns" | "expiresAt">,
  context: TimeContext,
): string | null {
  const active = context.translator ?? i18n();
  const ends = [
    schedule.maxRuns === null
      ? ""
      : active.t("schedules.ends.afterRuns", { count: schedule.maxRuns }),
    schedule.expiresAt ? formatDayTime(schedule.expiresAt, context, "long") : "",
  ].filter(Boolean);
  if (ends.length === 0) return null;
  if (ends.length === 1) return ends[0] ?? null;
  return active.format.list(ends, { style: "long", type: "disjunction" });
}
