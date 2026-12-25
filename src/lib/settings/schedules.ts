import { dateFormat } from "../dateFormat";
import type { RenProject } from "@ren/client";
import type { SchedulesClient } from "../daemon/client";
import { fileBaseName, formatHomePath, normalizePosixPath } from "../links";
import {
  pickDefaultModel,
  resolveParentHarness,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { matchProfile, resolveProfileApplication, type Profile } from "../harnesses/profiles";
import { formatDuration } from "../timeline/turns";
import { optionsKey } from "./profileEditor";

export type { SchedulesClient };

export type ScheduleCreateInput = Parameters<SchedulesClient["scheduleCreate"]>[0];
export type ScheduleUpdateInput = Parameters<SchedulesClient["scheduleUpdate"]>[0];

export type StoredSchedule = Awaited<
  ReturnType<SchedulesClient["scheduleList"]>
>["schedules"][number];

type ScheduleCadence = StoredSchedule["cadence"];

export interface ScheduleRun {
  id: string;
  state: "running" | "succeeded" | "failed";
  startedAt: string;
  duration: string;
  text: string;
  snippet: string;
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

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SNIPPET_LENGTH = 240;

const WEEKDAYS = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
];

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

function toScheduleRun(run: StoredSchedule["runs"][number]): ScheduleRun {
  const text = (run.status === "failed" ? (run.error ?? run.output) : run.output)?.trim() ?? "";
  return {
    id: run.id,
    state: run.status,
    startedAt: run.startedAt,
    duration: run.endedAt
      ? formatDuration(Date.parse(run.endedAt) - Date.parse(run.startedAt))
      : "",
    text,
    snippet: formatRunSnippet(text) || (run.status === "failed" ? "Failed" : "No output"),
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
    .slice()
    .reverse()
    .slice()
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
  return schedules
    .slice()
    .slice()
    .sort((a, b) => {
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

function joinWords(words: readonly string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function ordinal(day: number): string {
  const teen = day % 100 > 10 && day % 100 < 14;
  return `${day}${(!teen && ["th", "st", "nd", "rd"][day % 10]) || "th"}`;
}

function formatClock(ms: number, timeZone: string, locale?: string): string {
  return dateFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(ms);
}

const CRON_FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "weekday", min: 0, max: 6 },
] as const;

const cronFields = (expression: string) => expression.trim().split(/\s+/).filter(Boolean);

function normalizeCronExpression(expression: string): string {
  return cronFields(expression).join(" ");
}

function parseCronField(source: string, min: number, max: number): number[] | null {
  const values = new Set<number>();
  for (const part of source.split(",")) {
    const match = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(part);
    if (!match) return null;
    const isWildcard = Boolean(match[1]);
    const endMatch = match.at(3);
    const stepMatch = match.at(4);
    if (!isWildcard && stepMatch !== undefined && endMatch === undefined) return null;
    const start = isWildcard ? min : Number(match[2]);
    const end = isWildcard ? max : Number(endMatch ?? match[2]);
    if (start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += Number(stepMatch ?? 1)) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function evenStep(values: readonly number[], size: number): number | null {
  const first = values[0];
  if (first === undefined) return null;
  const step = size / values.length;
  return values.every((value, i) => value === first + i * step) ? step : null;
}

function describeDays(
  days: readonly number[],
  months: readonly number[],
  weekdays: readonly number[],
  locale?: string,
): { lead: string; tail: string } | null {
  const everyDay = days.length === 31;
  const everyMonth = months.length === 12;
  const everyWeekday = weekdays.length === 7;
  if (everyDay && everyMonth && everyWeekday) return { lead: "Daily", tail: "" };
  if (everyDay && everyMonth) {
    const key = weekdays.join();
    if (key === "1,2,3,4,5") return { lead: "Weekdays", tail: "weekdays" };
    if (key === "0,6") return { lead: "Weekends", tail: "weekends" };
    const names =
      weekdays.length === 1
        ? (WEEKDAYS[weekdays[0] ?? 0] ?? "")
        : joinWords(weekdays.map((weekday) => (WEEKDAYS[weekday] ?? "").slice(0, 3)));
    return { lead: names, tail: names };
  }
  if (!everyWeekday || days.length > 3) return null;
  if (everyMonth) {
    const dates = joinWords(days.map(ordinal));
    return { lead: `Monthly on the ${dates}`, tail: `on the ${dates} of each month` };
  }
  if (months.length > 1 || days.length > 1) return null;
  const firstMonth = months[0];
  const firstDay = days[0];
  if (firstMonth === undefined || firstDay === undefined) return null;
  const date = dateFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(Date.UTC(2024, firstMonth - 1, firstDay));
  return { lead: `On ${date}`, tail: `on ${date}` };
}

function describeTimes(
  minutes: readonly number[],
  hours: readonly number[],
  hourSource: string,
  locale?: string,
): { text: string; isClock: boolean } {
  const clock = (hour: number, minute: number) =>
    formatClock(Date.UTC(2000, 0, 1, hour, minute), "UTC", locale);
  const firstMinute = minutes[0] ?? 0;
  const firstHour = hours[0] ?? 0;
  const lastHour = hours[hours.length - 1] ?? firstHour;
  const lastMinute = minutes[minutes.length - 1] ?? firstMinute;
  const minuteStep = firstMinute === 0 && minutes.length > 1 ? evenStep(minutes, 60) : null;
  const atMinute = firstMinute > 0 ? ` at :${String(firstMinute).padStart(2, "0")}` : "";
  const isHourRange = hours.length > 2 && hours.every((hour, i) => hour === firstHour + i);
  const interval = (text: string) => ({ text, isClock: false });
  const minutePace = minuteStep === 1 ? "Every minute" : `Every ${minuteStep} min`;

  if (hours.length === 24) {
    if (minuteStep) return interval(minutePace);
    if (minutes.length === 1) return interval(`Hourly${atMinute}`);
  } else if (isHourRange && (minuteStep || minutes.length === 1)) {
    const pace = minuteStep ? minutePace : "Hourly";
    const last = clock(lastHour, lastMinute);
    return interval(`${pace}, ${clock(firstHour, firstMinute)} to ${last}`);
  } else if (minutes.length === 1) {
    const hourStep =
      hours.length > 2 || (hours.length === 2 && hourSource.startsWith("*/"))
        ? evenStep(hours, 24)
        : null;
    if (hourStep) {
      const start = firstHour > 0 ? ` from ${clock(firstHour, firstMinute)}` : atMinute;
      return interval(`Every ${hourStep} hours${start}`);
    }
  }
  const count = minutes.length * hours.length;
  if (count > 3) return interval(`${count} times a day`);
  const times = hours.flatMap((hour) => minutes.map((minute) => clock(hour, minute)));
  return { text: joinWords(times), isClock: true };
}

function describeCron(
  expression: string,
  locale?: string,
): { text: string; zoneSeparator: string } {
  const raw = { text: expression, zoneSeparator: ", " };
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return raw;
  const [, hourField = "", dayField = "", , weekdayField = ""] = fields;
  const matchesEitherDay = !dayField.startsWith("*") && !weekdayField.startsWith("*");
  if (matchesEitherDay) return raw;
  const parsed = fields.map((field, i) => {
    const spec = CRON_FIELDS[i];
    return spec ? parseCronField(field, spec.min, spec.max) : null;
  });
  if (parsed.some((values) => values === null)) return raw;
  const [minutes, hours, days, months, weekdays] = parsed as number[][];
  if (!minutes || !hours || !days || !months || !weekdays) return raw;
  const dayLabel = describeDays(days, months, weekdays, locale);
  if (!dayLabel) return raw;
  const times = describeTimes(minutes, hours, hourField, locale);
  if (times.isClock) return { text: `${dayLabel.lead} at ${times.text}`, zoneSeparator: " " };
  return {
    text: dayLabel.tail ? `${times.text}, ${dayLabel.tail}` : times.text,
    zoneSeparator: ", ",
  };
}

function describeInterval(everyMs: number): string {
  const units: [string, number][] = [
    ["day", DAY_MS],
    ["hour", 60 * MINUTE_MS],
    ["min", MINUTE_MS],
  ];
  const [unit, size] = units.find(([, unitMs]) => everyMs % unitMs === 0) ?? ["sec", 1000];
  const count = Math.max(1, Math.round(everyMs / size));
  if (count === 1) return `Every ${unit === "min" ? "minute" : unit === "sec" ? "second" : unit}`;
  return `Every ${count} ${unit}${unit === "day" || unit === "hour" ? "s" : ""}`;
}

export function scheduleTimeZone(cadence: ScheduleCadence): string | null {
  return cadence.type === "cron" ? (cadence.timezone ?? "UTC") : null;
}

function canonicalTimeZone(timeZone: string): string {
  try {
    const zone = dateFormat("en-US", {
      timeZone,
    }).resolvedOptions().timeZone;
    return /^(?:Etc\/)?(?:UTC|GMT|UCT|Zulu|Universal)$/.test(zone) ? "UTC" : zone;
  } catch {
    return timeZone;
  }
}

export function foreignTimeZone(
  cadence: ScheduleCadence,
  context: Pick<TimeContext, "timeZone">,
): string | null {
  const zone = scheduleTimeZone(cadence);
  return zone && canonicalTimeZone(zone) !== canonicalTimeZone(context.timeZone) ? zone : null;
}

export function formatTimeZone(timeZone: string): string {
  return timeZone.replaceAll("_", " ");
}

export function describeCadence(cadence: ScheduleCadence, locale?: string): string {
  return cadence.type === "every"
    ? describeInterval(cadence.everyMs)
    : describeCron(cadence.expression, locale).text;
}

export function cadenceSource(cadence: ScheduleCadence): string {
  return cadence.type === "every" ? formatDuration(cadence.everyMs) : cadence.expression;
}

export function describeRepeats(
  cadence: ScheduleCadence,
  locale?: string,
): { label: string; source: string | null } {
  return {
    label: describeCadence(cadence, locale),
    source: cadence.type === "cron" ? cadenceSource(cadence) : null,
  };
}

export function describeCadenceInZone(
  cadence: ScheduleCadence,
  context: Pick<TimeContext, "timeZone" | "locale">,
): string {
  if (cadence.type === "every") return describeInterval(cadence.everyMs);
  const { text, zoneSeparator } = describeCron(cadence.expression, context.locale);
  const foreign = foreignTimeZone(cadence, context);
  if (!foreign) return text;
  const zone = canonicalTimeZone(foreign);
  const city =
    zone.includes("/") && !zone.startsWith("Etc/") ? (zone.split("/").at(-1) ?? null) : null;
  return `${text}${zoneSeparator}${city ? `${formatTimeZone(city)} time` : zone}`;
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

export type CadencePreset = "hourly" | "daily" | "weekdays" | "custom";

export const CADENCE_PRESETS: readonly { id: CadencePreset; label: string }[] = [
  { id: "hourly", label: "Hourly" },
  { id: "daily", label: "Daily" },
  { id: "weekdays", label: "Weekdays" },
  { id: "custom", label: "Custom cron" },
];

const DEFAULT_SCHEDULE_EXPRESSION = "0 9 * * 1-5";

const isRealDate = (month: number, day: number) => {
  const date = new Date(Date.UTC(2024, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

export function validateCronExpression(expression: string): string | null {
  const fields = cronFields(expression);
  if (fields.length === 0) return "Enter when it runs.";
  if (fields.length !== 5) return "Use 5 fields: minute, hour, day, month, and weekday.";
  const parsed: number[][] = [];
  for (let i = 0; i < CRON_FIELDS.length; i++) {
    const spec = CRON_FIELDS[i];
    const field = fields[i];
    if (!spec || field === undefined) continue;
    const values = parseCronField(field, spec.min, spec.max);
    if (!values) return `Check the ${spec.name} field (${spec.min}-${spec.max}).`;
    parsed.push(values);
  }
  if (!fields[4]?.startsWith("*")) return null;
  const days = parsed[2] ?? [];
  const months = parsed[3] ?? [];
  const happens = months.some((month) => days.some((day) => isRealDate(month, day)));
  return happens ? null : "That day never comes in those months.";
}

const plainNumber = (source: string | undefined, min: number, max: number) => {
  if (!source || !/^\d+$/.test(source)) return null;
  const value = Number(source);
  return value >= min && value <= max ? value : null;
};

export function detectCadencePreset(expression: string): CadencePreset {
  const fields = cronFields(expression);
  if (fields.length !== 5 || plainNumber(fields[0], 0, 59) === null) return "custom";
  const [, hour, day, month, weekday] = fields;
  if (day !== "*" || month !== "*") return "custom";
  if (hour === "*") return weekday === "*" ? "hourly" : "custom";
  if (plainNumber(hour, 0, 23) === null) return "custom";
  if (weekday === "*") return "daily";
  return weekday === "1-5" ? "weekdays" : "custom";
}

export function applyCadencePreset(expression: string, preset: CadencePreset): string {
  if (preset === "custom") return expression;
  const fields = cronFields(expression);
  const minute = plainNumber(fields[0], 0, 59) ?? 0;
  const hour = plainNumber(fields[1], 0, 23) ?? 9;
  if (preset === "hourly") return `${minute} * * * *`;
  return `${minute} ${hour} * * ${preset === "weekdays" ? "1-5" : "*"}`;
}

export function describeCronPreview(
  expression: string,
  timeZone: string,
  context: Pick<TimeContext, "timeZone" | "locale">,
): string | null {
  if (validateCronExpression(expression) !== null) return null;
  const normalized = normalizeCronExpression(expression);
  if (describeCron(normalized, context.locale).text === normalized) return null;
  return describeCadenceInZone(
    { type: "cron", expression: normalized, timezone: timeZone },
    context,
  );
}

function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    dateFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function listTimeZones(pinned: readonly string[]): string[] {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([...pinned.filter(Boolean), "UTC", ...supported])];
}

export interface ScheduleProject {
  label: string;
  path: string;
  isGit: boolean | null;
}

const trimSlash = (path: string) => normalizePosixPath(path);

export function listScheduleProjects(
  projects: readonly Pick<
    RenProject,
    "projectId" | "projectDisplayName" | "projectCustomName" | "projectRootPath" | "projectKind"
  >[],
): ScheduleProject[] {
  const listed = new Map<string, ScheduleProject>();
  for (const project of projects) {
    const path = trimSlash(project.projectRootPath);
    if (!path || listed.has(path)) continue;
    const label =
      project.projectCustomName?.trim() ||
      project.projectDisplayName.trim() ||
      path.split("/").pop() ||
      project.projectId;
    listed.set(path, { label, path, isGit: project.projectKind === "git" });
  }
  return [...listed.values()];
}

export function includeScheduleProject(
  projects: readonly ScheduleProject[],
  current: string,
): readonly ScheduleProject[] {
  const own = trimSlash(current);
  if (!own || projects.some((project) => project.path === own)) return projects;
  return [{ label: formatHomePath(own), path: own, isGit: null }, ...projects];
}

export function canUseWorktree(projects: readonly ScheduleProject[], cwd: string): boolean {
  return projects.find((project) => project.path === trimSlash(cwd))?.isGit !== false;
}

export function pickScheduleProject(
  draft: ScheduleDraft,
  cwd: string,
  projects: readonly ScheduleProject[],
): ScheduleDraft {
  return { ...draft, cwd, usesWorktree: draft.usesWorktree && canUseWorktree(projects, cwd) };
}

export interface ScheduleDraft {
  name: string;
  prompt: string;
  cwd: string;
  usesWorktree: boolean;
  provider: string;
  model: string;
  thinkingOptionId: string;
  permissionId: string;
  options: Record<string, unknown> | null;
  systemPrompt: string;
  expression: string;
  timeZone: string;
}

export type ScheduleDraftField = "prompt" | "cwd" | "provider" | "expression" | "timeZone";

export function draftFromSchedule(schedule: Schedule, fallbackTimeZone: string): ScheduleDraft {
  const { cadence } = schedule;
  return {
    name: schedule.name,
    prompt: schedule.prompt,
    cwd: trimSlash(schedule.cwd),
    usesWorktree: schedule.usesWorktree,
    provider: schedule.provider,
    model: schedule.model ?? "",
    thinkingOptionId: schedule.thinkingOptionId ?? "",
    permissionId: schedule.modeId ?? "",
    options: schedule.options,
    systemPrompt: schedule.systemPrompt,
    expression: cadence.type === "cron" ? cadence.expression : "",
    timeZone: cadence.type === "cron" ? (cadence.timezone ?? "UTC") : fallbackTimeZone,
  };
}

export function pickScheduleHarness(
  draft: ScheduleDraft,
  harnessId: string,
  catalog?: readonly HarnessCatalogEntry[],
): ScheduleDraft {
  if (draft.provider === harnessId) return draft;
  const prevParent = resolveParentHarness(draft.provider) ?? draft.provider.trim().toLowerCase();
  const nextParent = resolveParentHarness(harnessId) ?? harnessId.trim().toLowerCase();
  if (prevParent && prevParent === nextParent) {
    const entry = catalog?.find((item) => item.provider === harnessId) ?? null;
    const keptModel =
      !draft.model || !entry || entry.models.some((m) => m.id === draft.model) ? draft.model : "";
    const resolvedModel = keptModel
      ? (entry?.models.find((m) => m.id === keptModel) ?? null)
      : pickDefaultModel(entry?.models ?? []);
    const keptReasoning =
      !draft.thinkingOptionId ||
      !entry ||
      (resolvedModel?.thinkingOptions.some((t) => t.id === draft.thinkingOptionId) ?? false)
        ? draft.thinkingOptionId
        : "";
    const keptPermissions =
      !draft.permissionId || !entry || entry.modes.some((m) => m.id === draft.permissionId)
        ? draft.permissionId
        : "";
    return {
      ...draft,
      provider: harnessId,
      model: keptModel,
      thinkingOptionId: keptReasoning,
      permissionId: keptPermissions,
    };
  }
  return {
    ...draft,
    provider: harnessId,
    model: "",
    thinkingOptionId: "",
    permissionId: "",
    options: null,
    systemPrompt: "",
  };
}

export function pickScheduleModel(
  draft: ScheduleDraft,
  model: string,
  catalog: readonly HarnessCatalogEntry[],
): ScheduleDraft {
  if (draft.model === model) return draft;
  const models = catalog.find((entry) => entry.provider === draft.provider)?.models ?? [];
  const option = model ? models.find((m) => m.id === model) : pickDefaultModel(models);
  const keeps = option?.thinkingOptions.some((t) => t.id === draft.thinkingOptionId) ?? false;
  return { ...draft, model, thinkingOptionId: keeps ? draft.thinkingOptionId : "" };
}

export function pickScheduleProfile(
  draft: ScheduleDraft,
  profile: Profile,
  catalog: readonly HarnessCatalogEntry[],
): ScheduleDraft {
  const applied = resolveProfileApplication(profile, catalog);
  return {
    ...draft,
    provider: applied.provider,
    model: applied.modelId ?? "",
    thinkingOptionId: applied.thinkingOptionId ?? "",
    permissionId: applied.permissionId ?? "",
    options: applied.options,
    systemPrompt: applied.systemPrompt ?? "",
  };
}

export function matchScheduleProfile(
  draft: ScheduleDraft,
  profiles: readonly Profile[],
): Profile | null {
  return matchProfile(profiles, {
    provider: draft.provider || null,
    modelId: draft.model || null,
    thinkingOptionId: draft.thinkingOptionId || null,
    permissionId: draft.permissionId || null,
    options: draft.options ?? {},
    checkSystemPrompt: true,
    systemPrompt: draft.systemPrompt,
  });
}

export function newScheduleDraft(options: {
  cwd: string;
  timeZone: string;
  profiles: readonly Profile[];
  catalog: readonly HarnessCatalogEntry[];
}): ScheduleDraft {
  const draft: ScheduleDraft = {
    name: "",
    prompt: "",
    cwd: trimSlash(options.cwd),
    usesWorktree: false,
    provider: options.catalog[0]?.provider ?? "",
    model: "",
    thinkingOptionId: "",
    permissionId: "",
    options: null,
    systemPrompt: "",
    expression: DEFAULT_SCHEDULE_EXPRESSION,
    timeZone: options.timeZone,
  };
  const profile = options.profiles.at(0);
  return profile ? pickScheduleProfile(draft, profile, options.catalog) : draft;
}

const comparable = (draft: ScheduleDraft) => ({
  ...draft,
  name: draft.name.trim(),
  prompt: draft.prompt.trim(),
  cwd: trimSlash(draft.cwd),
  expression: normalizeCronExpression(draft.expression),
  options: optionsKey(draft.options),
  systemPrompt: draft.systemPrompt.trim(),
});

function isScheduleCadenceUnchanged(initial: ScheduleDraft, draft: ScheduleDraft): boolean {
  return (
    initial.timeZone === draft.timeZone &&
    normalizeCronExpression(initial.expression) === normalizeCronExpression(draft.expression)
  );
}

export function validateScheduleDraft(
  draft: ScheduleDraft,
  initial?: ScheduleDraft,
): Partial<Record<ScheduleDraftField, string>> {
  const errors: Partial<Record<ScheduleDraftField, string>> = {};
  if (!draft.prompt.trim()) errors.prompt = "Enter a prompt.";
  if (!draft.cwd.trim()) errors.cwd = "Choose a project.";
  if (!draft.provider) errors.provider = "Choose a harness.";
  if (initial && isScheduleCadenceUnchanged(initial, draft)) return errors;
  const cron = validateCronExpression(draft.expression);
  if (cron) errors.expression = cron;
  if (!isValidTimeZone(draft.timeZone)) errors.timeZone = "Choose a time zone.";
  return errors;
}

export function isScheduleDraftDirty(initial: ScheduleDraft, draft: ScheduleDraft): boolean {
  const [a, b] = [comparable(initial), comparable(draft)];
  return (Object.keys(a) as (keyof ScheduleDraft)[]).some((key) => a[key] !== b[key]);
}

export function buildScheduleCreate(draft: ScheduleDraft): ScheduleCreateInput {
  const {
    provider: harnessId,
    model,
    thinkingOptionId: reasoningId,
    permissionId,
    options,
  } = draft;
  const systemPrompt = draft.systemPrompt.trim();
  return {
    name: draft.name.trim() || null,
    prompt: draft.prompt.trim(),
    cadence: {
      type: "cron",
      expression: normalizeCronExpression(draft.expression),
      timezone: draft.timeZone,
    },
    target: {
      type: "new-agent",
      config: {
        provider: harnessId,
        cwd: trimSlash(draft.cwd),
        isolation: draft.usesWorktree ? "worktree" : "local",
        ...(model ? { model } : {}),
        ...(reasoningId ? { thinkingOptionId: reasoningId } : {}),
        ...(permissionId ? { modeId: permissionId } : {}),
        ...(options && Object.keys(options).length > 0 ? { providerOptions: options } : {}),
        ...(systemPrompt ? { systemPrompt } : {}),
      },
    },
  };
}

export function buildScheduleUpdate(
  id: string,
  initial: ScheduleDraft,
  draft: ScheduleDraft,
): ScheduleUpdateInput | null {
  const [before, after] = [comparable(initial), comparable(draft)];
  const input: ScheduleUpdateInput = { id };
  if (after.name !== before.name) input.name = after.name || null;
  if (after.prompt !== before.prompt) input.prompt = after.prompt;
  if (after.expression !== before.expression || after.timeZone !== before.timeZone) {
    input.cadence = { type: "cron", expression: after.expression, timezone: after.timeZone };
  }
  const config: NonNullable<ScheduleUpdateInput["newAgentConfig"]> = {};
  const switched = after.provider !== before.provider;
  if (switched) config.provider = after.provider;
  for (const key of ["model", "thinkingOptionId"] as const) {
    if (switched || after[key] !== before[key]) config[key] = after[key] || null;
  }
  if (switched || after.permissionId !== before.permissionId)
    config.modeId = after.permissionId || null;
  if (switched || after.options !== before.options) config.providerOptions = draft.options;
  if (switched || after.systemPrompt !== before.systemPrompt) {
    config.systemPrompt = after.systemPrompt || null;
  }
  if (after.cwd !== before.cwd) config.cwd = after.cwd;
  if (after.usesWorktree !== before.usesWorktree) {
    config.isolation = after.usesWorktree ? "worktree" : "local";
  }
  if (Object.keys(config).length > 0) input.newAgentConfig = config;
  return Object.keys(input).length > 1 ? input : null;
}
