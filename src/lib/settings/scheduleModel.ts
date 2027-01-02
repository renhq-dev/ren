import { dateFormat } from "../dateFormat";
import type { SchedulesClient } from "../daemon/client";
import type { Translator } from "../i18n/messages.ts";
import { fileBaseName, formatHomePath } from "../links";

export type { SchedulesClient };

export type ScheduleCreateInput = Parameters<SchedulesClient["scheduleCreate"]>[0];
export type ScheduleUpdateInput = Parameters<SchedulesClient["scheduleUpdate"]>[0];

export type StoredSchedule = Awaited<
  ReturnType<SchedulesClient["scheduleList"]>
>["schedules"][number];

export type ScheduleCadence = StoredSchedule["cadence"];

type StoredRun = StoredSchedule["runs"][number];

export interface ScheduleRun extends Pick<StoredRun, "id" | "startedAt"> {
  state: StoredRun["status"];
  durationMs: number | null;
  text: string;
  threadId: StoredRun["agentId"];
}

export interface Schedule extends ReturnType<typeof scheduleReadout> {
  revision: string;
  name: string;
  title: string;
  harnessId: string;
  model: string | undefined;
  reasoningId: string | undefined;
  permissionId: string | undefined;
  options: Record<string, unknown> | null;
  instructions: string;
  cwd: string;
  path: string;
  locationName: string;
  usesWorktree: boolean;
  archivesThread: boolean;
  lastRunFailed: boolean;
}

export interface TimeContext {
  nowMs: number;
  timeZone: string;
  locale?: string;
  translator?: Translator;
}

export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

export function isThreadSchedule(schedule: Pick<StoredSchedule, "target">): boolean {
  return schedule.target.type === "new-agent";
}

function toScheduleRun(run: StoredRun): ScheduleRun {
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
  if (!nextRunAt) return null;
  const next = Date.parse(nextRunAt);
  if (!Number.isFinite(next) || (expiresAt && next >= Date.parse(expiresAt))) return null;
  return nextRunAt;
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
    harnessId: config.provider,
    model: config.model,
    reasoningId: config.thinkingOptionId,
    permissionId: config.modeId,
    options: config.providerOptions ?? null,
    instructions: config.systemPrompt ?? "",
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
