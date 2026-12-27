import { dateFormat, GREGORIAN_LATIN_LOCALE } from "../dateFormat";
import type { SchedulesClient } from "../daemon/client";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { fileBaseName, formatHomePath } from "../links";
import { formatDuration, formatElapsedSeconds } from "../timeFormat";

export type { SchedulesClient };

export type ScheduleCreateInput = Parameters<SchedulesClient["scheduleCreate"]>[0];
export type ScheduleUpdateInput = Parameters<SchedulesClient["scheduleUpdate"]>[0];

export type StoredSchedule = Awaited<
  ReturnType<SchedulesClient["scheduleList"]>
>["schedules"][number];

export type ScheduleCadence = StoredSchedule["cadence"];

export interface ScheduleRun {
  id: string;
  state: "running" | "succeeded" | "failed";
  startedAt: string;
  durationMs: number | null;
  text: string;
  threadId: string | null;
}

export interface Schedule {
  id: string;
  revision: string;
  name: string;
  title: string;
  prompt: string;
  status: StoredSchedule["status"];
  cadence: ScheduleCadence;
  nextRunAt: string | null;
  expiresAt: string | null;
  maxRuns: number | null;
  provider: string;
  model: string | undefined;
  thinkingOptionId: string | undefined;
  modeId: string | undefined;
  options: Record<string, unknown> | null;
  systemPrompt: string;
  cwd: string;
  path: string;
  locationName: string;
  usesWorktree: boolean;
  archivesThread: boolean;
  isRunning: boolean;
  lastRunFailed: boolean;
  runs: ScheduleRun[];
  hasEarlierRuns: boolean;
}

export interface TimeContext {
  nowMs: number;
  timeZone: string;
  locale?: string;
  translator?: Translator;
}

export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
const SNIPPET_LENGTH = 240;

export function isThreadSchedule(schedule: Pick<StoredSchedule, "target">): boolean {
  return schedule.target.type === "new-agent";
}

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

function toScheduleRun(run: StoredSchedule["runs"][number]): ScheduleRun {
  const text = (run.status === "failed" ? (run.error ?? run.output) : run.output)?.trim() ?? "";
  let durationMs: number | null = null;
  if (run.endedAt) {
    const diff = Date.parse(run.endedAt) - Date.parse(run.startedAt);
    if (Number.isFinite(diff) && diff >= 0) durationMs = diff;
  }
  return {
    id: run.id,
    state: run.status,
    startedAt: run.startedAt,
    durationMs,
    text,
    threadId: run.agentId,
  };
}

function upcomingRunAt(stored: Pick<StoredSchedule, "nextRunAt" | "expiresAt">): string | null {
  const { nextRunAt, expiresAt } = stored;
  const isPastEnd = nextRunAt && expiresAt && Date.parse(nextRunAt) >= Date.parse(expiresAt);
  return isPastEnd ? null : nextRunAt;
}

export function applyScheduleState(
  schedule: Schedule,
  stored: Pick<StoredSchedule, "status" | "nextRunAt" | "expiresAt">,
): Schedule {
  return { ...schedule, status: stored.status, nextRunAt: upcomingRunAt(stored) };
}

export function scheduleReadout(stored: StoredSchedule) {
  const runs = stored.runs
    .map(toScheduleRun)
    .reverse()
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const isRunning = runs.some((run) => run.state === "running");
  return {
    id: stored.id,
    prompt: stored.prompt.trim(),
    status: stored.status,
    cadence: stored.cadence,
    nextRunAt: upcomingRunAt(stored),
    expiresAt: stored.expiresAt,
    maxRuns: stored.maxRuns,
    runs,
    isRunning,
    hasEarlierRuns: stored.hasEarlierRuns ?? false,
  };
}

export function toSchedule(stored: StoredSchedule): Schedule | null {
  if (stored.target.type !== "new-agent") return null;
  const { config } = stored.target;
  const path = formatHomePath(config.cwd);
  const readout = scheduleReadout(stored);
  return {
    ...readout,
    revision: stored.updatedAt,
    name: stored.name?.trim() ?? "",
    title: stored.name?.trim() || stored.prompt.replace(/\s+/g, " ").trim(),
    provider: config.provider,
    model: config.model,
    thinkingOptionId: config.thinkingOptionId,
    modeId: config.modeId,
    options: config.providerOptions ?? null,
    systemPrompt: config.systemPrompt ?? "",
    cwd: config.cwd,
    path,
    locationName: fileBaseName(path),
    usesWorktree: config.isolation === "worktree",
    archivesThread: config.archiveOnFinish ?? true,
    lastRunFailed: !readout.isRunning && readout.runs[0]?.state === "failed",
  };
}

export function keepEarlierRuns(next: Schedule, previous: Schedule | undefined): Schedule {
  if (!previous || previous.hasEarlierRuns || !next.hasEarlierRuns) return next;
  const oldestId = next.runs.at(-1)?.id;
  const joinsAt = previous.runs.findIndex((run) => run.id === oldestId);
  if (joinsAt === -1) return next;
  return {
    ...next,
    runs: [...next.runs, ...previous.runs.slice(joinsAt + 1)],
    hasEarlierRuns: false,
  };
}

const STATUS_ORDER: Record<Schedule["status"], number> = { active: 0, paused: 1, completed: 2 };

export function sortSchedules(schedules: readonly Schedule[]): Schedule[] {
  const nextRun = (schedule: Schedule) => Date.parse(schedule.nextRunAt ?? "") || Infinity;
  return schedules.toSorted((a, b) => {
    const byRank = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (byRank !== 0) return byRank;
    const [nextA, nextB] = [nextRun(a), nextRun(b)];
    if (nextA !== nextB) return nextA - nextB;
    return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  });
}

export interface PinnedScheduleRunsState {
  scheduleId: string;
  revealEpoch: number;
  pinnedIds: readonly string[];
  knownById: ReadonlyMap<string, ScheduleRun>;
  hadRuns: boolean;
  visible: readonly ScheduleRun[];
  deferredNewCount: number;
}

function capturePinnedScheduleRuns(
  scheduleId: string,
  revealEpoch: number,
  freshRuns: readonly ScheduleRun[],
): PinnedScheduleRunsState {
  const knownById = new Map<string, ScheduleRun>();
  const pinnedIds: string[] = [];
  for (const run of freshRuns) {
    if (!knownById.has(run.id)) {
      knownById.set(run.id, run);
      pinnedIds.push(run.id);
    }
  }
  return {
    scheduleId,
    revealEpoch,
    pinnedIds,
    knownById,
    hadRuns: pinnedIds.length > 0,
    visible: pinnedIds
      .map((id) => knownById.get(id))
      .filter((run): run is ScheduleRun => run !== undefined),
    deferredNewCount: 0,
  };
}

export function reconcilePinnedScheduleRuns(
  prev: PinnedScheduleRunsState | undefined,
  scheduleId: string,
  revealEpoch: number,
  freshRuns: readonly ScheduleRun[],
): PinnedScheduleRunsState {
  const shouldReset =
    !prev || prev.scheduleId !== scheduleId || prev.revealEpoch !== revealEpoch || !prev.hadRuns;
  if (shouldReset) {
    return capturePinnedScheduleRuns(scheduleId, revealEpoch, freshRuns);
  }

  if (freshRuns.length === 0) {
    return capturePinnedScheduleRuns(scheduleId, revealEpoch, freshRuns);
  }

  const freshById = new Map<string, ScheduleRun>();
  for (const run of freshRuns) {
    if (!freshById.has(run.id)) freshById.set(run.id, run);
  }

  const knownById = new Map(prev.knownById);
  for (const [id, run] of freshById) {
    knownById.set(id, run);
  }

  const keptIds: string[] = [];
  const keptSet = new Set<string>();
  for (const id of prev.pinnedIds) {
    if (knownById.has(id) && !keptSet.has(id)) {
      keptIds.push(id);
      keptSet.add(id);
    }
  }

  let lastKeptIndex = -1;
  for (let i = 0; i < freshRuns.length; i++) {
    const run = freshRuns[i];
    if (run && keptSet.has(run.id)) lastKeptIndex = i;
  }

  if (lastKeptIndex >= 0) {
    for (let i = lastKeptIndex + 1; i < freshRuns.length; i++) {
      const run = freshRuns[i];
      if (run && !keptSet.has(run.id)) {
        keptIds.push(run.id);
        keptSet.add(run.id);
      }
    }
  }

  const deferredLimit = lastKeptIndex >= 0 ? lastKeptIndex : freshRuns.length;
  let deferredNewCount = 0;
  for (let i = 0; i < deferredLimit; i++) {
    const run = freshRuns[i];
    if (run && !keptSet.has(run.id)) deferredNewCount += 1;
  }

  const visible: ScheduleRun[] = [];
  for (const id of keptIds) {
    const run = knownById.get(id);
    if (run) visible.push(run);
  }

  return {
    scheduleId,
    revealEpoch,
    pinnedIds: keptIds,
    knownById,
    hadRuns: true,
    visible,
    deferredNewCount,
  };
}

export function formatClock(ms: number, timeZone: string, locale?: string): string {
  return dateFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(ms);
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
