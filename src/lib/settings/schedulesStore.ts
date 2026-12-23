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
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<ScheduleActionError | null>(null);
  const [pending, setPending] = createSignal<{ id: string; action: ScheduleAction } | null>(null);
  const [startingId, setStartingId] = createSignal<string | null>(null);
  const [loadingRunsId, setLoadingRunsId] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [nowMs, setNowMs] = createSignal(Date.now());
  let token = 0;
  let loadedFromMs = 0;

  const connected = () => options.connState() === "connected";

  const requireClient = () => {
    const client = options.client();
    if (!client) throw new Error("Not connected");
    return client;
  };

  const failAction = (id: string, title: string, message: string) =>
    setActionError({ id, title, message });

  const titleOf = (id: string) =>
    schedules()?.find((schedule) => schedule.id === id)?.title ?? "Schedule";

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
    setLoading(true);
    try {
      const loaded = await load(current);
      if (!loaded) return;
      loadedFromMs = startedMs;
      batch(() => {
        setSchedules(loaded);
        setNowMs(Date.now());
        setLoadError(null);
        setLoading(false);
      });
    } catch (err) {
      if (current !== token) return;
      batch(() => {
        setLoadError(describeHistoryError(err));
        setLoading(false);
      });
    }
  };

  const act = async (id: string, action: ScheduleAction) => {
    if (pending()) return;
    const title = titleOf(id);
    batch(() => {
      setActionError(null);
      setPending({ id, action });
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
    } catch (err) {
      failAction(id, title, describeHistoryError(err));
    } finally {
      setPending(null);
    }
  };

  const commit = async (
    send: (client: SchedulesClient) => Promise<{
      schedule: (Omit<StoredSchedule, "runs"> & Partial<Pick<StoredSchedule, "runs">>) | null;
      error: string | null;
    }>,
  ): Promise<ScheduleSaveResult> => {
    if (saving()) return { id: null, error: "Already saving" };
    batch(() => {
      setActionError(null);
      setSaving(true);
    });
    try {
      const { schedule: stored, error } = await send(requireClient());
      if (error) throw new Error(error);
      if (!stored) throw new Error("Couldn't read the saved schedule.");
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
      setSaving(false);
    }
  };

  const create = (input: ScheduleCreateInput) => commit((client) => client.scheduleCreate(input));

  const update = (input: ScheduleUpdateInput) => commit((client) => client.scheduleUpdate(input));

  const runNow = async (id: string) => {
    if (startingId()) return;
    const title = titleOf(id);
    batch(() => {
      setActionError(null);
      setStartingId(id);
    });
    try {
      const { schedule, error } = await requireClient().scheduleRunOnce({ id });
      if (error) throw new Error(error);
      const started = schedule && toSchedule(schedule);
      if (started) {
        setSchedules((prev) => prev?.map((entry) => (entry.id === id ? started : entry)) ?? null);
      }
    } catch (err) {
      failAction(id, title, describeHistoryError(err));
    } finally {
      setStartingId(null);
    }
    void refresh();
  };

  const loadEarlierRuns = async (id: string): Promise<boolean> => {
    if (loadingRunsId()) return false;
    const title = titleOf(id);
    batch(() => {
      setActionError(null);
      setLoadingRunsId(id);
    });
    try {
      const { schedule, error } = await requireClient().scheduleInspect({ id });
      if (error) throw new Error(error);
      const full = schedule && toSchedule(schedule);
      if (!full) throw new Error("Schedule not found");
      setSchedules((prev) => prev?.map((entry) => (entry.id === id ? full : entry)) ?? null);
      return true;
    } catch (err) {
      failAction(id, title, describeHistoryError(err));
      return false;
    } finally {
      setLoadingRunsId(null);
    }
  };

  createEffect(
    on(
      () => [options.isOpen(), connected(), options.clientEpoch()] as const,
      ([isOpen, isConnected], previous) => {
        if (!isOpen) {
          token++;
          setLoading(false);
          return;
        }
        if (!previous?.[0]) setActionError(null);
        setNowMs(Date.now());
        if (isConnected) void refresh();
      },
    ),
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
      .filter((schedule) => schedule.status === "active")
      .flatMap((schedule) => [schedule.nextRunAt, schedule.expiresAt])
      .map((due) => Date.parse(due ?? "") + DUE_GRACE_MS)
      .filter((check) => check > loadedFromMs && check - now < MAX_DUE_WAIT_MS);
    if (checks.length === 0) return;
    const timer = setTimeout(() => void refresh(), Math.max(0, Math.min(...checks) - now));
    onCleanup(() => clearTimeout(timer));
  });

  createEffect(() => {
    if (!options.isOpen()) return;
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);
    onCleanup(() => clearInterval(timer));
  });

  return {
    schedules,
    pending,
    saving,
    startingId,
    loadingRunsId,
    nowMs,
    connected,
    actionError,
    loadError: () => (options.connState() === "error" ? "Not connected" : loadError()),
    clearActionError: () => setActionError(null),
    retry: () => {
      if (options.connState() === "error") return options.reconnect();
      setLoadError(null);
      void refresh();
    },
    act,
    runNow,
    loadEarlierRuns,
    create,
    update,
  };
}
