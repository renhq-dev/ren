import { dateFormat } from "../dateFormat";
import type { SchedulesClient } from "../daemon/client";
import { fileBaseName, formatHomePath } from "../links";
import { formatDuration } from "../timeline/turns";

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

export function formatScheduleRunDuration(run: Pick<ScheduleRun, "durationMs">): string {
  return run.durationMs === null ? "" : formatDuration(run.durationMs);
}

export function formatScheduleRunSnippet(run: Pick<ScheduleRun, "state" | "text">): string {
  return formatRunSnippet(run.text) || (run.state === "failed" ? "Failed" : "No output");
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

export function toSchedule(stored: StoredSchedule): Schedule | null {
  if (stored.target.type !== "new-agent") return null;
  const { config } = stored.target;
  const path = formatHomePath(config.cwd);
  const runs = stored.runs
    .map(toScheduleRun)
    .reverse()
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const isRunning = runs.some((run) => run.state === "running");
  return {
    id: stored.id,
    revision: stored.updatedAt,
    name: stored.name?.trim() ?? "",
    title: stored.name?.trim() || stored.prompt.replace(/\s+/g, " ").trim(),
    prompt: stored.prompt.trim(),
    status: stored.status,
    cadence: stored.cadence,
    nextRunAt: upcomingRunAt(stored),
    expiresAt: stored.expiresAt,
    maxRuns: stored.maxRuns,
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
    isRunning,
    lastRunFailed: !isRunning && runs[0]?.state === "failed",
    runs,
    hasEarlierRuns: stored.hasEarlierRuns ?? false,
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

function plural(count: number, unit: string): string {
  return count === 1 ? `1 ${unit}` : `${count} ${unit}s`;
}

export function formatClock(ms: number, timeZone: string, locale?: string): string {
  return dateFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(ms);
}

function dayNumber(ms: number, timeZone: string): number {
  const parts = dateFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(ms);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(read("year"), read("month") - 1, read("day")) / DAY_MS;
}

const NEAR_DAYS: Partial<Record<number, string>> = { [-1]: "Yesterday", 0: "Today", 1: "Tomorrow" };

function formatDayTime(iso: string, context: TimeContext, style: "short" | "long"): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const { nowMs, timeZone, locale } = context;
  const days = dayNumber(ms, timeZone) - dayNumber(nowMs, timeZone);
  const time = formatClock(ms, timeZone, locale);
  const format = (options: Intl.DateTimeFormatOptions) =>
    dateFormat(locale, {
      timeZone,
      ...options,
    }).format(ms);
  const isFar = Math.abs(days) > 300;
  const date = () =>
    isFar
      ? format({ month: "short", day: "numeric", year: "numeric" })
      : format({ month: "short", day: "numeric" });
  const near = NEAR_DAYS[days];
  if (style === "long") {
    const day = near ?? (days > 0 ? `${format({ weekday: "long" })}, ${date()}` : date());
    return `${day} at ${time}`;
  }
  if (near) return `${near} ${time}`;
  return days > 0 && days < 7 ? `${format({ weekday: "short" })} ${time}` : `${date()}, ${time}`;
}

export function formatRunTime(iso: string, context: TimeContext): string {
  return formatDayTime(iso, context, "long");
}

function formatTimeUntil(ms: number): string {
  if (ms <= 0) return "Due now";
  const minutes = Math.ceil(ms / MINUTE_MS);
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `in ${hours < 24 ? plural(hours, "hour") : plural(Math.round(hours / 24), "day")}`;
}

export function formatScheduleState(schedule: Schedule, context: TimeContext): string {
  if (schedule.status === "completed") return "Finished";
  if (schedule.status === "paused") return "Paused";
  if (!schedule.nextRunAt) return "No more runs";
  const untilMs = Date.parse(schedule.nextRunAt) - context.nowMs;
  return untilMs < 59 * MINUTE_MS
    ? formatTimeUntil(untilMs)
    : formatDayTime(schedule.nextRunAt, context, "short");
}

export function describeNextRun(
  schedule: Schedule,
  context: TimeContext,
): { text: string; side: string | null } {
  if (schedule.isRunning) return { text: "Running now", side: null };
  if (schedule.status === "completed") return { text: "None, all runs finished", side: null };
  if (schedule.status === "paused") return { text: "Paused", side: null };
  if (!schedule.nextRunAt) return { text: "No more runs", side: null };
  return {
    text: formatDayTime(schedule.nextRunAt, context, "long"),
    side: formatTimeUntil(Date.parse(schedule.nextRunAt) - context.nowMs),
  };
}

export function describeEnds(
  schedule: Pick<Schedule, "maxRuns" | "expiresAt">,
  context: TimeContext,
): string | null {
  const ends = [
    schedule.maxRuns === null ? "" : `After ${plural(schedule.maxRuns, "run")}`,
    schedule.expiresAt ? formatDayTime(schedule.expiresAt, context, "long") : "",
  ].filter(Boolean);
  return ends.join(" or ") || null;
}
