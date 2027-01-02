import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { describeHistoryError } from "../threads/archiveHistory";
import type { DaemonConnState } from "../daemon/daemon";
import { t } from "../i18n/runtime";
import type { SchedulesSettingsData } from "./settingsData";
import { createInterval } from "../platform/clock";
import {
  applyScheduleState,
  isThreadSchedule,
  keepEarlierRuns,
  sortSchedules,
  toSchedule,
  type Schedule,
  type ScheduleCreateInput,
  type SchedulesClient,
  type ScheduleUpdateInput,
  type StoredSchedule,
} from "./scheduleModel";

type ScheduleSaveResult = { id: string; error: null } | { id: null; error: string };

export type ScheduleAction = "pause" | "resume" | "delete";

interface ScheduleActionError {
  id: string;
  title: string;
  message: string;
}

type SchedulesLoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "error"; message: string };

type ScheduleMutationState =
  | { kind: "idle"; error: ScheduleActionError | null }
  | { kind: "acting"; id: string; action: ScheduleAction }
  | { kind: "saving" }
  | { kind: "starting"; id: string };

type ScheduleRunsLoadState =
  | { kind: "idle"; error: ScheduleActionError | null }
  | { kind: "loading"; id: string };

const CLOCK_TICK_MS = 30_000;
const RUN_POLL_MS = 3000;
const DUE_GRACE_MS = 2000;
const MAX_DUE_WAIT_MS = 24 * 60 * 60 * 1000;

const ACTION_RPCS = {
  pause: "schedulePause",
  resume: "scheduleResume",
  delete: "scheduleDelete",
} as const;

export type SchedulesStore = ReturnType<typeof createSchedulesStore>;

export const openSchedulesStore = (data: SchedulesSettingsData, isOpen: () => boolean) =>
  createSchedulesStore({
    client: () => data.client,
    clientEpoch: () => data.clientEpoch,
    connState: () => data.connState,
    isOpen,
    reconnect: () => data.onReconnect(),
  });

export function createSchedulesStore(options: {
  client: Accessor<SchedulesClient | null>;
  clientEpoch: Accessor<number>;
  connState: Accessor<DaemonConnState>;
  isOpen: Accessor<boolean>;
  reconnect: () => void;
}) {
  const [schedules, setSchedules] = createSignal<readonly Schedule[] | null>(null);
  const [loadState, setLoadState] = createSignal<SchedulesLoadState>({ kind: "idle" });
  const [mutationState, setMutationStateSignal] = createSignal<ScheduleMutationState>({
    kind: "idle",
    error: null,
  });
  let latestMutation: ScheduleMutationState = { kind: "idle", error: null };
  const setMutationState = (
    next: ScheduleMutationState | ((prev: ScheduleMutationState) => ScheduleMutationState),
  ) => {
    setMutationStateSignal((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      latestMutation = value;
      return value;
    });
  };
  const [runsLoadState, setRunsLoadStateSignal] = createSignal<ScheduleRunsLoadState>({
    kind: "idle",
    error: null,
  });
  let latestRunsLoad: ScheduleRunsLoadState = { kind: "idle", error: null };
  const setRunsLoadState = (
    next: ScheduleRunsLoadState | ((prev: ScheduleRunsLoadState) => ScheduleRunsLoadState),
  ) => {
    setRunsLoadStateSignal((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      latestRunsLoad = value;
      return value;
    });
  };
  const [nowMs, setNowMs] = createSignal(Date.now());
  let token = 0;
  let loadedFromMs = 0;
  let loadedEpoch: number | null = null;
  let inFlight: { token: number; promise: Promise<void> } | null = null;

  const clearMutationError = () =>
    setMutationState((prev) =>
      prev.kind === "idle" && prev.error !== null ? { kind: "idle", error: null } : prev,
    );
  const finishMutation = () =>
    setMutationState((prev) => (prev.kind === "idle" ? prev : { kind: "idle", error: null }));
  const clearRunsError = () =>
    setRunsLoadState((prev) =>
      prev.kind === "idle" && prev.error !== null ? { kind: "idle", error: null } : prev,
    );
  const finishRunsLoad = () =>
    setRunsLoadState((prev) => (prev.kind === "idle" ? prev : { kind: "idle", error: null }));

  const loading = () => loadState().kind === "loading";
  const pending = () => {
    const current = mutationState();
    return current.kind === "acting" ? { id: current.id, action: current.action } : null;
  };
  const saving = () => mutationState().kind === "saving";
  const startingId = () => {
    const current = mutationState();
    return current.kind === "starting" ? current.id : null;
  };
  const loadingRunsId = () => {
    const current = runsLoadState();
    return current.kind === "loading" ? current.id : null;
  };
  const actionError = () => {
    const mutation = mutationState();
    if (mutation.kind === "idle" && mutation.error) return mutation.error;
    const runs = runsLoadState();
    return runs.kind === "idle" ? runs.error : null;
  };
  const clearActionError = () => {
    clearMutationError();
    clearRunsError();
  };

  const connected = createMemo(() => options.connState() === "connected");
  const hasActiveRun = createMemo(
    () => schedules()?.some((schedule) => schedule.isRunning) ?? false,
  );

  const requireClient = () => {
    const client = untrack(options.client);
    if (!client) throw new Error(t("errors.common.notConnected"));
    return client;
  };

  const titleOf = (id: string) =>
    schedules()?.find((schedule) => schedule.id === id)?.title ??
    t("settings.schedules.fallbackTitle");

  const hasDuePassed = (now: number) =>
    (untrack(schedules) ?? []).some(
      (schedule) =>
        schedule.status === "active" &&
        [schedule.nextRunAt, schedule.expiresAt].some((due) => {
          const check = Date.parse(due ?? "") + DUE_GRACE_MS;
          return check > loadedFromMs && check <= now;
        }),
    );

  const forceRefresh = async () => {
    if (!untrack(options.isOpen) || !untrack(connected)) return;
    const current = ++token;
    const epoch = untrack(options.clientEpoch);
    const startedMs = Date.now();
    setLoadState({ kind: "loading" });
    const run = (async () => {
      try {
        const list = await requireClient().scheduleList();
        if (current !== token) return;
        if (list.error) throw new Error(list.error);
        const known = new Map(untrack(schedules)?.map((schedule) => [schedule.id, schedule]));
        const loaded = list.schedules.filter(isThreadSchedule).map((stored) => {
          const previous = known.get(stored.id);
          if (previous?.revision === stored.updatedAt) return previous;
          const next = toSchedule(stored);
          return next && keepEarlierRuns(next, previous);
        });
        loadedFromMs = startedMs;
        loadedEpoch = epoch;
        setSchedules(sortSchedules(loaded.filter((schedule) => schedule !== null)));
        setNowMs(Date.now());
        setLoadState({ kind: "ready" });
      } catch (err) {
        if (current !== token) return;
        setLoadState({ kind: "error", message: describeHistoryError(err) });
      } finally {
        if (inFlight?.token === current) inFlight = null;
      }
    })();
    inFlight = { token: current, promise: run };
    return run;
  };

  const ensureLoaded = async () => {
    if (!untrack(options.isOpen) || !untrack(connected)) return;
    if (inFlight?.token === token) return inFlight.promise;
    const epoch = untrack(options.clientEpoch);
    if (
      untrack(loadState).kind === "ready" &&
      untrack(schedules) !== null &&
      loadedEpoch === epoch &&
      !untrack(hasActiveRun) &&
      !hasDuePassed(Date.now())
    ) {
      return;
    }
    return forceRefresh();
  };

  const act = async (id: string, action: ScheduleAction) => {
    if (latestMutation.kind !== "idle") return;
    const title = titleOf(id);
    clearRunsError();
    setMutationState({ kind: "acting", id, action });
    try {
      const result = await requireClient()[ACTION_RPCS[action]]({ id });
      if (result.error) throw new Error(result.error);
      const stored = "schedule" in result ? result.schedule : null;
      setSchedules((prev) => {
        if (!prev) return prev;
        if (action === "delete") return prev.filter((schedule) => schedule.id !== id);
        return stored
          ? sortSchedules(
              prev.map((schedule) =>
                schedule.id === id ? applyScheduleState(schedule, stored) : schedule,
              ),
            )
          : prev;
      });
      await forceRefresh();
      finishMutation();
    } catch (err) {
      setMutationState({
        kind: "idle",
        error: { id, title, message: describeHistoryError(err) },
      });
    }
  };

  const commit = async (
    send: (client: SchedulesClient) => Promise<{
      schedule: (Omit<StoredSchedule, "runs"> & Partial<Pick<StoredSchedule, "runs">>) | null;
      error: string | null;
    }>,
  ): Promise<ScheduleSaveResult> => {
    if (latestMutation.kind === "saving")
      return { id: null, error: t("settings.schedules.alreadySaving") };
    if (latestMutation.kind !== "idle")
      return { id: null, error: t("settings.schedules.alreadyBusy") };
    clearRunsError();
    setMutationState({ kind: "saving" });
    try {
      const { schedule: stored, error } = await send(requireClient());
      if (error) throw new Error(error);
      if (!stored) throw new Error(t("settings.schedules.readSavedFailed"));
      const saved = toSchedule({ ...stored, runs: stored.runs ?? [] });
      if (saved) {
        setSchedules((prev) =>
          sortSchedules([...(prev ?? []).filter((schedule) => schedule.id !== saved.id), saved]),
        );
      }
      await forceRefresh();
      return { id: stored.id, error: null };
    } catch (err) {
      return { id: null, error: describeHistoryError(err) };
    } finally {
      finishMutation();
    }
  };

  const create = (input: ScheduleCreateInput) => commit((client) => client.scheduleCreate(input));

  const update = (input: ScheduleUpdateInput) => commit((client) => client.scheduleUpdate(input));

  const runNow = async (id: string) => {
    if (latestMutation.kind !== "idle") return;
    const title = titleOf(id);
    clearRunsError();
    setMutationState({ kind: "starting", id });
    try {
      const { schedule, error } = await requireClient().scheduleRunOnce({ id });
      if (error) throw new Error(error);
      const started = schedule && toSchedule(schedule);
      if (started) {
        setSchedules((prev) => prev?.map((entry) => (entry.id === id ? started : entry)) ?? null);
      }
      finishMutation();
    } catch (err) {
      setMutationState({
        kind: "idle",
        error: { id, title, message: describeHistoryError(err) },
      });
    }
    void forceRefresh();
  };

  const loadEarlierRuns = async (id: string): Promise<boolean> => {
    if (latestRunsLoad.kind !== "idle") return false;
    const title = titleOf(id);
    clearMutationError();
    setRunsLoadState({ kind: "loading", id });
    try {
      const { schedule, error } = await requireClient().scheduleInspect({ id });
      if (error) throw new Error(error);
      const full = schedule && toSchedule(schedule);
      if (!full) throw new Error(t("settings.schedules.notFound"));
      setSchedules(
        (prev) =>
          prev?.map((entry) => {
            if (entry.id !== id) return entry;
            const fullIds = new Set(full.runs.map((run) => run.id));
            const unchanged =
              entry.revision === full.revision &&
              entry.status === full.status &&
              entry.isRunning === full.isRunning &&
              entry.runs.every((run) => fullIds.has(run.id));
            return unchanged ? full : keepEarlierRuns(entry, full);
          }) ?? null,
      );
      finishRunsLoad();
      return true;
    } catch (err) {
      setRunsLoadState({
        kind: "idle",
        error: { id, title, message: describeHistoryError(err) },
      });
      return false;
    }
  };

  createEffect(
    () => [options.isOpen(), connected(), options.clientEpoch()] as const,
    ([isOpen, isConnected], previous) => {
      if (!isConnected) loadedEpoch = null;
      if (isOpen) {
        if (!previous?.[0]) clearActionError();
        setNowMs(Date.now());
      }
      if (isOpen && isConnected) void ensureLoaded();
      else {
        token++;
        inFlight = null;
        setLoadState((prev) => (prev.kind === "loading" ? { kind: "idle" } : prev));
      }
    },
  );

  createEffect(
    () => options.isOpen() && connected() && hasActiveRun() && !loading(),
    (shouldPoll) => {
      if (!shouldPoll) return undefined;
      const timer = setTimeout(() => void forceRefresh(), RUN_POLL_MS);
      return () => clearTimeout(timer);
    },
  );

  createEffect(
    () => {
      if (!options.isOpen() || !connected()) return null;
      const checks = (schedules() ?? [])
        .flatMap((schedule) =>
          schedule.status === "active" ? [schedule.nextRunAt, schedule.expiresAt] : [],
        )
        .map((due) => Date.parse(due ?? "") + DUE_GRACE_MS)
        .filter((check) => check > loadedFromMs);
      return checks.length > 0 ? Math.min(...checks) : null;
    },
    (due) => {
      if (due === null) return undefined;
      let timer: ReturnType<typeof setTimeout>;
      const scheduleCheck = () => {
        const wait = due - Date.now();
        timer =
          wait > MAX_DUE_WAIT_MS
            ? setTimeout(scheduleCheck, MAX_DUE_WAIT_MS)
            : setTimeout(() => void forceRefresh(), Math.max(0, wait));
      };
      scheduleCheck();
      return () => clearTimeout(timer);
    },
  );

  createInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS, { when: options.isOpen });

  return {
    schedules,
    pending,
    saving,
    startingId,
    loadingRunsId,
    nowMs,
    connected,
    actionError,
    loadError: () => {
      if (options.connState() === "error") return t("errors.common.notConnected");
      const current = loadState();
      return current.kind === "error" ? current.message : null;
    },
    clearActionError,
    ensureLoaded,
    forceRefresh,
    retry: () => {
      if (options.connState() === "error") {
        options.reconnect();
        return;
      }
      setLoadState((prev) => (prev.kind === "error" ? { kind: "idle" } : prev));
      void forceRefresh();
    },
    act,
    runNow,
    loadEarlierRuns,
    create,
    update,
  };
}
