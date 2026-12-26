import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  type Accessor,
} from "solid-js";
import { describeHistoryError } from "../threads/archiveHistory";
import type { DaemonConnState } from "../daemon/daemon";
import { t } from "../i18n/runtime";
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
} from "./schedules";

type ScheduleSaveResult = { id: string; error: null } | { id: null; error: string };

export type ScheduleAction = "pause" | "resume" | "delete";

interface ScheduleActionError {
  id: string;
  title: string;
  message: string;
}

export type SchedulesLoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "error"; message: string };

export type SchedulesLoadEvent =
  | { type: "start" }
  | { type: "succeed" }
  | { type: "fail"; message: string }
  | { type: "cancel" }
  | { type: "clear-error" };

export function reduceSchedulesLoad(
  prev: SchedulesLoadState,
  event: SchedulesLoadEvent,
): SchedulesLoadState {
  switch (event.type) {
    case "start":
      return { kind: "loading" };
    case "succeed":
      return { kind: "ready" };
    case "fail":
      return { kind: "error", message: event.message };
    case "cancel":
      return prev.kind === "loading" ? { kind: "idle" } : prev;
    case "clear-error":
      return prev.kind === "error" ? { kind: "idle" } : prev;
    default:
      return prev;
  }
}

export type ScheduleMutationState =
  | { kind: "idle"; error: ScheduleActionError | null }
  | { kind: "acting"; id: string; action: ScheduleAction }
  | { kind: "saving" }
  | { kind: "starting"; id: string };

export type ScheduleMutationEvent =
  | { type: "start-act"; id: string; action: ScheduleAction }
  | { type: "start-save" }
  | { type: "start-run"; id: string }
  | { type: "finish" }
  | { type: "fail"; error: ScheduleActionError }
  | { type: "clear-error" };

export function reduceScheduleMutation(
  prev: ScheduleMutationState,
  event: ScheduleMutationEvent,
): ScheduleMutationState {
  switch (event.type) {
    case "start-act":
      return prev.kind === "idle" ? { kind: "acting", id: event.id, action: event.action } : prev;
    case "start-save":
      return prev.kind === "idle" ? { kind: "saving" } : prev;
    case "start-run":
      return prev.kind === "idle" ? { kind: "starting", id: event.id } : prev;
    case "finish":
      return prev.kind === "idle" ? prev : { kind: "idle", error: null };
    case "fail":
      return { kind: "idle", error: event.error };
    case "clear-error":
      return prev.kind === "idle" && prev.error !== null ? { kind: "idle", error: null } : prev;
    default:
      return prev;
  }
}

export type ScheduleRunsLoadState =
  | { kind: "idle"; error: ScheduleActionError | null }
  | { kind: "loading"; id: string };

export type ScheduleRunsLoadEvent =
  | { type: "start"; id: string }
  | { type: "finish" }
  | { type: "fail"; error: ScheduleActionError }
  | { type: "clear-error" };

export function reduceScheduleRunsLoad(
  prev: ScheduleRunsLoadState,
  event: ScheduleRunsLoadEvent,
): ScheduleRunsLoadState {
  switch (event.type) {
    case "start":
      return prev.kind === "idle" ? { kind: "loading", id: event.id } : prev;
    case "finish":
      return prev.kind === "idle" ? prev : { kind: "idle", error: null };
    case "fail":
      return { kind: "idle", error: event.error };
    case "clear-error":
      return prev.kind === "idle" && prev.error !== null ? { kind: "idle", error: null } : prev;
    default:
      return prev;
  }
}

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

export function createSchedulesStore(options: {
  client: Accessor<SchedulesClient | null>;
  clientEpoch: Accessor<number>;
  connState: Accessor<DaemonConnState>;
  isOpen: Accessor<boolean>;
  reconnect: () => void;
}) {
  const [schedules, setSchedules] = createSignal<readonly Schedule[] | null>(null);
  const [loadState, setLoadState] = createSignal<SchedulesLoadState>({ kind: "idle" });
  const [mutationState, setMutationState] = createSignal<ScheduleMutationState>({
    kind: "idle",
    error: null,
  });
  const [runsLoadState, setRunsLoadState] = createSignal<ScheduleRunsLoadState>({
    kind: "idle",
    error: null,
  });
  const [nowMs, setNowMs] = createSignal(Date.now());
  let token = 0;
  let loadedFromMs = 0;

  const dispatchLoad = (event: SchedulesLoadEvent) =>
    setLoadState((prev) => reduceSchedulesLoad(prev, event));
  const dispatchMutation = (event: ScheduleMutationEvent) =>
    setMutationState((prev) => reduceScheduleMutation(prev, event));
  const dispatchRunsLoad = (event: ScheduleRunsLoadEvent) =>
    setRunsLoadState((prev) => reduceScheduleRunsLoad(prev, event));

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
  const clearActionError = () =>
    batch(() => {
      dispatchMutation({ type: "clear-error" });
      dispatchRunsLoad({ type: "clear-error" });
    });

  const connected = createMemo(() => options.connState() === "connected");

  const requireClient = () => {
    const client = options.client();
    if (!client) throw new Error(t("errors.common.notConnected"));
    return client;
  };

  const titleOf = (id: string) =>
    schedules()?.find((schedule) => schedule.id === id)?.title ??
    t("settings.schedules.fallbackTitle");

  const load = async (current: number) => {
    const list = await requireClient().scheduleList();
    if (current !== token) return null;
    if (list.error) throw new Error(list.error);
    const known = new Map(schedules()?.map((schedule) => [schedule.id, schedule]));
    const loaded = list.schedules.filter(isThreadSchedule).map((stored) => {
      const previous = known.get(stored.id);
      if (previous?.revision === stored.updatedAt) return previous;
      const next = toSchedule(stored);
      return next && keepEarlierRuns(next, previous);
    });
    return sortSchedules(loaded.filter((schedule) => schedule !== null));
  };

  const refresh = async () => {
    if (!options.isOpen()) return;
    const current = ++token;
    const startedMs = Date.now();
    dispatchLoad({ type: "start" });
    try {
      const loaded = await load(current);
      if (!loaded) return;
      loadedFromMs = startedMs;
      batch(() => {
        setSchedules(loaded);
        setNowMs(Date.now());
        dispatchLoad({ type: "succeed" });
      });
    } catch (err) {
      if (current !== token) return;
      dispatchLoad({ type: "fail", message: describeHistoryError(err) });
    }
  };

  const act = async (id: string, action: ScheduleAction) => {
    if (mutationState().kind !== "idle") return;
    const title = titleOf(id);
    batch(() => {
      dispatchRunsLoad({ type: "clear-error" });
      dispatchMutation({ type: "start-act", id, action });
    });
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
      await refresh();
      dispatchMutation({ type: "finish" });
    } catch (err) {
      dispatchMutation({
        type: "fail",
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
    if (saving()) return { id: null, error: t("settings.schedules.alreadySaving") };
    if (mutationState().kind !== "idle")
      return { id: null, error: t("settings.schedules.alreadyBusy") };
    batch(() => {
      dispatchRunsLoad({ type: "clear-error" });
      dispatchMutation({ type: "start-save" });
    });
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
      await refresh();
      return { id: stored.id, error: null };
    } catch (err) {
      return { id: null, error: describeHistoryError(err) };
    } finally {
      dispatchMutation({ type: "finish" });
    }
  };

  const create = (input: ScheduleCreateInput) => commit((client) => client.scheduleCreate(input));

  const update = (input: ScheduleUpdateInput) => commit((client) => client.scheduleUpdate(input));

  const runNow = async (id: string) => {
    if (mutationState().kind !== "idle") return;
    const title = titleOf(id);
    batch(() => {
      dispatchRunsLoad({ type: "clear-error" });
      dispatchMutation({ type: "start-run", id });
    });
    try {
      const { schedule, error } = await requireClient().scheduleRunOnce({ id });
      if (error) throw new Error(error);
      const started = schedule && toSchedule(schedule);
      if (started) {
        setSchedules((prev) => prev?.map((entry) => (entry.id === id ? started : entry)) ?? null);
      }
      dispatchMutation({ type: "finish" });
    } catch (err) {
      dispatchMutation({
        type: "fail",
        error: { id, title, message: describeHistoryError(err) },
      });
    }
    void refresh();
  };

  const loadEarlierRuns = async (id: string): Promise<boolean> => {
    if (runsLoadState().kind !== "idle") return false;
    const title = titleOf(id);
    batch(() => {
      dispatchMutation({ type: "clear-error" });
      dispatchRunsLoad({ type: "start", id });
    });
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
      dispatchRunsLoad({ type: "finish" });
      return true;
    } catch (err) {
      dispatchRunsLoad({
        type: "fail",
        error: { id, title, message: describeHistoryError(err) },
      });
      return false;
    }
  };

  createEffect(
    on([options.isOpen, connected, options.clientEpoch], ([isOpen, isConnected], previous) => {
      if (!isOpen) {
        token++;
        dispatchLoad({ type: "cancel" });
        return;
      }
      if (!previous?.[0]) clearActionError();
      setNowMs(Date.now());
      if (isConnected) void refresh();
    }),
  );

  const hasActiveRun = createMemo(
    () => schedules()?.some((schedule) => schedule.isRunning) ?? false,
  );

  createEffect(() => {
    if (!options.isOpen() || !connected() || !hasActiveRun() || loading()) return;
    const timer = setTimeout(() => void refresh(), RUN_POLL_MS);
    onCleanup(() => clearTimeout(timer));
  });

  createEffect(() => {
    if (!options.isOpen() || !connected()) return;
    const now = Date.now();
    const checks = (schedules() ?? [])
      .flatMap((schedule) =>
        schedule.status === "active" ? [schedule.nextRunAt, schedule.expiresAt] : [],
      )
      .map((due) => Date.parse(due ?? "") + DUE_GRACE_MS)
      .filter((check) => check > loadedFromMs && check - now < MAX_DUE_WAIT_MS);
    if (checks.length === 0) return;
    const timer = setTimeout(() => void refresh(), Math.max(0, Math.min(...checks) - now));
    onCleanup(() => clearTimeout(timer));
  });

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
    retry: () => {
      if (options.connState() === "error") {
        options.reconnect();
        return;
      }
      dispatchLoad({ type: "clear-error" });
      void refresh();
    },
    act,
    runNow,
    loadEarlierRuns,
    create,
    update,
  };
}
