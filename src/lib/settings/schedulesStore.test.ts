import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import type { SchedulesClient, StoredSchedule } from "./schedules";
import { createSchedulesStore } from "./schedulesStore";
import { must } from "../../test/assert";

const START = Date.parse("2026-12-15T10:00:00.000Z");
const stored = (id: string, over: Partial<StoredSchedule> = {}): StoredSchedule => ({
  id,
  name: id,
  prompt: id,
  cadence: { type: "cron", expression: "0 7 * * *" },
  target: { type: "new-agent", config: { provider: "claude", cwd: "/home/me/ren" } },
  status: "active",
  createdAt: "",
  updatedAt: "v1",
  nextRunAt: null,
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
  runs: [],
  ...over,
});
const activeRun: StoredSchedule["runs"][number] = {
  id: "r1",
  scheduledFor: "",
  startedAt: "2026-12-15T10:00:00.000Z",
  endedAt: null,
  status: "running",
  agentId: null,
  output: null,
  error: null,
};
const createInput = {
  name: "Flake patrol",
  prompt: "Check CI",
  cadence: { type: "cron" as const, expression: "0 9 * * 1-5", timezone: "America/New_York" },
  target: { type: "new-agent" as const, config: { provider: "claude", cwd: "/home/me/ren" } },
};

describe("createSchedulesStore", () => {
  let dispose = () => {};
  beforeEach(() => vi.useFakeTimers({ now: START }));
  afterEach(() => {
    dispose();
    vi.useRealTimers();
  });
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    flush();
  };
  const ids = (store: ReturnType<typeof createSchedulesStore>) =>
    store.schedules()?.map((s) => s.id);

  const setup = (initial: StoredSchedule[], { open = true } = {}) => {
    const host = new Map(initial.map((s) => [s.id, s]));
    const change = (state: Partial<StoredSchedule>) =>
      vi.fn<SchedulesClient["schedulePause"]>(async ({ id }) => {
        const schedule = { ...host.get(id)!, ...state, updatedAt: "changed" };
        host.set(id, schedule);
        return { requestId: "", schedule, error: null };
      });
    const api = {
      scheduleList: vi.fn<SchedulesClient["scheduleList"]>(async () => ({
        requestId: "",
        schedules: [...host.values()],
        error: null,
      })),
      scheduleInspect: vi.fn<SchedulesClient["scheduleInspect"]>(async ({ id }) => ({
        requestId: "",
        schedule: host.get(id) ?? null,
        error: null,
      })),
      schedulePause: change({ status: "paused", nextRunAt: null }),
      scheduleResume: change({ status: "active" }),
      scheduleDelete: vi.fn<SchedulesClient["scheduleDelete"]>(
        async ({ id }) => (host.delete(id), { requestId: "", scheduleId: id, error: null }),
      ),
      scheduleRunOnce: vi.fn<SchedulesClient["scheduleRunOnce"]>(async ({ id }) => {
        const schedule = stored(id, { updatedAt: "started", runs: [activeRun] });
        host.set(id, schedule);
        return { requestId: "", schedule, runId: activeRun.id, error: null };
      }),
      scheduleCreate: vi.fn<SchedulesClient["scheduleCreate"]>(async (input) => {
        const id = `new${host.size}`;
        const schedule = stored(id, {
          name: input.name ?? null,
          prompt: input.prompt,
          cadence: input.cadence,
          target: input.target,
          updatedAt: "created",
        });
        host.set(id, schedule);
        const { runs: _r, ...summary } = schedule;
        return { requestId: "", schedule: summary, error: null };
      }),
      scheduleUpdate: vi.fn<SchedulesClient["scheduleUpdate"]>(async ({ id, name, prompt }) => {
        const cur = host.get(id);
        if (!cur) return { requestId: "", schedule: null, error: "Schedule not found" };
        const schedule = {
          ...cur,
          ...(name !== undefined ? { name } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          updatedAt: "updated",
        };
        host.set(id, schedule);
        return { requestId: "", schedule, error: null };
      }),
    };
    const [isOpen, setOpen] = createSignal(open);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const reconnect = vi.fn();
    const store = createRoot(
      (d) => (
        (dispose = d),
        createSchedulesStore({
          client: () => api,
          clientEpoch: () => 1,
          connState,
          isOpen,
          reconnect,
        })
      ),
    );
    flush();
    return {
      api,
      host,
      store,
      setOpen: (next: boolean) => {
        setOpen(next);
        flush();
      },
      setConnState: (next: DaemonConnState) => {
        setConnState(next);
        flush();
      },
      reconnect,
    };
  };

  it("loads lazily on open, revalidates external creates between visits, keeps unchanged revisions, and clears isCurrent on leave", async () => {
    const heartbeat = stored("beat", { target: { type: "agent", agentId: "a" } });
    const { api, host, store, setOpen } = setup([heartbeat], {
      open: false,
    });
    await settle(60_000);
    expect(api.scheduleList).not.toHaveBeenCalled();
    expect(store.isCurrent()).toBe(false);

    setOpen(true);
    await settle();
    expect(ids(store)).toEqual([]);
    expect(store.isCurrent()).toBe(true);
    expect(api.scheduleList).toHaveBeenCalledTimes(1);

    await store.ensureLoaded();
    expect(api.scheduleList).toHaveBeenCalledTimes(1);

    setOpen(false);
    expect(store.isCurrent()).toBe(false);

    host.set("a", stored("a"));
    host.set("b", stored("b"));
    setOpen(true);
    await settle();
    expect(api.scheduleList).toHaveBeenCalledTimes(2);
    expect(ids(store)).toEqual(["a", "b"]);
    expect(store.isCurrent()).toBe(true);

    const [unchanged] = store.schedules()!;
    host.set("b", stored("b", { updatedAt: "v2", name: "b renamed" }));
    setOpen(false);
    setOpen(true);
    await settle();
    expect(api.scheduleList).toHaveBeenCalledTimes(3);
    expect([store.schedules()![0] === unchanged, must(store.schedules()![1]).title]).toEqual([
      true,
      "b renamed",
    ]);
  });

  it("polls only while open with an active run", async () => {
    const { api, host, setOpen } = setup([stored("a", { runs: [activeRun] })]);
    await settle();
    await settle(3000);
    expect(api.scheduleList).toHaveBeenCalledTimes(2);
    setOpen(false);
    await settle(30_000);
    expect(api.scheduleList).toHaveBeenCalledTimes(2);
    setOpen(true);
    await settle();
    host.set("a", stored("a", { updatedAt: "v2" }));
    await settle(3000);
    await settle(30_000);
    expect(api.scheduleList).toHaveBeenCalledTimes(4);
  });

  it("checks once on due or expiry times", async () => {
    const due = setup([stored("d", { nextRunAt: new Date(START + 60_000).toISOString() })]);
    await settle();
    await settle(61_000);
    expect(due.api.scheduleList).toHaveBeenCalledTimes(1);
    await settle(1000);
    expect(due.api.scheduleList).toHaveBeenCalledTimes(2);
    await settle(60_000);
    expect(due.api.scheduleList).toHaveBeenCalledTimes(2);

    dispose();
    vi.setSystemTime(START);
    const exp = setup([
      stored("e", {
        nextRunAt: new Date(START + 600_000).toISOString(),
        expiresAt: new Date(START + 60_000).toISOString(),
      }),
    ]);
    await settle();
    await settle(62_000);
    await settle(600_000);
    expect(exp.api.scheduleList).toHaveBeenCalledTimes(2);
  });

  it("checks a daily schedule even when the grace period puts it beyond one day", async () => {
    const day = 86_400_000;
    const { api } = setup([stored("a", { nextRunAt: new Date(START + day).toISOString() })]);
    await settle();
    vi.advanceTimersByTime(day);
    expect(api.scheduleList).toHaveBeenCalledTimes(1);
    await settle(2000);
    expect(api.scheduleList).toHaveBeenCalledTimes(2);
  });

  it("keeps the last known list if the client disconnects during a refresh", async () => {
    const { api, store, setConnState } = setup([stored("a")]);
    await settle();
    api.scheduleList.mockResolvedValueOnce({ requestId: "", schedules: [], error: null });
    store.retry();
    setConnState("reconnecting");
    await settle();
    expect(ids(store)).toEqual(["a"]);
  });

  it("preserves prior items on failed refresh, ignores closed-dialog list, and reconnects on error state", async () => {
    const { api, store, setOpen } = setup([stored("a"), stored("b")]);
    await settle();
    api.scheduleList.mockRejectedValueOnce(new Error("Timed out"));
    store.retry();
    await settle();
    expect([ids(store), store.loadError()]).toEqual([["a", "b"], "Timed out"]);

    let finish = () => {};
    api.scheduleList.mockImplementationOnce(
      () =>
        new Promise(
          (resolve) => (finish = () => resolve({ requestId: "", schedules: [], error: null })),
        ),
    );
    setOpen(false);
    setOpen(true);
    setOpen(false);
    finish();
    await settle();
    expect(ids(store)).toEqual(["a", "b"]);

    dispose();
    const err = setup([], { open: false });
    err.setConnState("error");
    expect(err.store.loadError()).toBe("Not connected");
    err.store.retry();
    expect([err.reconnect.mock.calls.length, err.api.scheduleList.mock.calls.length]).toEqual([
      1, 0,
    ]);
  });

  it("handles confirmed pause/delete over failed refresh and reports refused actions", async () => {
    const { api, store, setOpen } = setup([stored("a")]);
    await settle();
    let finish = () => {};
    api.scheduleList.mockImplementationOnce(
      () =>
        new Promise(
          (resolve) => (finish = () => resolve({ requestId: "", schedules: [], error: null })),
        ),
    );
    const pausing = store.act("a", "pause");
    await settle();
    expect(store.pending()).toEqual({ id: "a", action: "pause" });
    api.scheduleList.mockRejectedValueOnce(new Error("Timed out"));
    setOpen(false);
    setOpen(true);
    finish();
    await pausing;
    expect([store.pending(), must(store.schedules()![0]).status]).toEqual([null, "paused"]);

    api.scheduleDelete.mockRejectedValueOnce(new Error("Schedule is locked"));
    await store.act("a", "delete");
    flush();
    expect(store.actionError()).toEqual({ id: "a", title: "a", message: "Schedule is locked" });
    store.clearActionError();
    flush();
    api.scheduleList.mockRejectedValueOnce(new Error("Timed out"));
    await store.act("a", "delete");
    flush();
    expect(ids(store)).toEqual([]);
  });

  it("shows a manual run as soon as the host starts it, and reports a refused start", async () => {
    const { api, store } = setup([stored("a"), stored("b")]);
    await settle();
    api.scheduleList.mockRejectedValueOnce(new Error("Timed out"));
    const running = store.runNow("a");
    flush();
    expect(store.startingId()).toBe("a");
    await running;
    flush();
    expect([store.startingId(), store.schedules()!.find((s) => s.id === "a")!.isRunning]).toEqual([
      null,
      true,
    ]);

    api.scheduleRunOnce.mockResolvedValueOnce({
      requestId: "",
      schedule: null,
      runId: null,
      error: "Schedule not found",
    });
    await store.runNow("b");
    flush();
    expect([store.startingId(), store.actionError()]).toEqual([
      null,
      { id: "b", title: "b", message: "Schedule not found" },
    ]);
  });

  it("loads earlier runs on demand and keeps them while the host lists only recent ones", async () => {
    const run = (day: number) => ({
      ...activeRun,
      id: `r${day}`,
      startedAt: `2026-12-0${day}T10:00:00.000Z`,
      endedAt: "x",
      status: "succeeded" as const,
    });
    const listed = (updatedAt: string, ...days: number[]) =>
      stored("a", { updatedAt, runs: days.map(run), hasEarlierRuns: true });
    const { api, host, store } = setup([listed("v1", 3, 4)]);
    await settle();
    const shown = () => [
      must(store.schedules()![0])
        .runs.map((r) => r.id)
        .join(" "),
      must(store.schedules()![0]).hasEarlierRuns,
    ];
    const refreshTo = async (next: StoredSchedule) => {
      host.set("a", next);
      store.retry();
      await settle();
    };

    api.scheduleInspect.mockRejectedValueOnce(new Error("Timed out"));
    const failedLoad = await store.loadEarlierRuns("a");
    flush();
    expect([failedLoad, store.actionError()?.message, shown()]).toEqual([
      false,
      "Timed out",
      ["r4 r3", true],
    ]);

    api.scheduleInspect.mockResolvedValueOnce({
      requestId: "",
      schedule: stored("a", { updatedAt: "v1", runs: [1, 2, 3, 4].map(run) }),
      error: null,
    });
    const loading = store.loadEarlierRuns("a");
    flush();
    expect(store.loadingRunsId()).toBe("a");
    const loadedEarlier = await loading;
    flush();
    expect([loadedEarlier, store.loadingRunsId(), store.actionError(), shown()]).toEqual([
      true,
      null,
      null,
      ["r4 r3 r2 r1", false],
    ]);

    await refreshTo(listed("v2", 4, 5));
    expect(shown()).toEqual(["r5 r4 r3 r2 r1", false]);
    await refreshTo(listed("v3", 8, 9));
    expect(shown()).toEqual(["r9 r8", true]);
  });

  it("creates/updates in place, blocks concurrent saves, and surfaces host errors without mutating list", async () => {
    const { api, store } = setup([
      stored("a", { runs: [{ ...activeRun, endedAt: "x", status: "succeeded" }] }),
    ]);
    await settle();
    const first = store.create(createInput);
    flush();
    expect(store.saving()).toBe(true);
    expect(await store.create(createInput)).toEqual({ id: null, error: "Already saving" });
    expect(await first).toEqual({ id: "new1", error: null });
    flush();
    expect([store.saving(), ids(store)]).toEqual([false, ["a", "new1"]]);

    expect(await store.update({ id: "a", name: "Renamed" })).toEqual({ id: "a", error: null });
    flush();
    const updatedA = store.schedules()!.find((s) => s.id === "a")!;
    expect([updatedA.title, updatedA.runs.length]).toEqual(["Renamed", 1]);

    api.scheduleCreate.mockResolvedValueOnce({
      requestId: "",
      schedule: null,
      error: "Invalid cron expression",
    });
    const before = store.schedules();
    expect(await store.create(createInput)).toEqual({ id: null, error: "Invalid cron expression" });
    flush();
    expect([store.schedules(), store.saving()]).toEqual([before, false]);
  });

  it("does not re-run the open effect across disconnected connection-state transitions", async () => {
    const { api, store, setConnState } = setup([stored("a")], { open: true });
    await settle();
    expect(api.scheduleList).toHaveBeenCalledTimes(1);

    setConnState("connecting");
    vi.setSystemTime(START + 10_000);
    const nowAfterConnecting = store.nowMs();
    setConnState("reconnecting");
    vi.setSystemTime(START + 20_000);
    setConnState("error");
    expect(store.nowMs()).toBe(nowAfterConnecting);
    expect(api.scheduleList).toHaveBeenCalledTimes(1);

    setConnState("connected");
    await settle();
    expect(api.scheduleList).toHaveBeenCalledTimes(2);
    expect(store.nowMs()).toBe(START + 20_000);
  });

  it("rejects concurrent schedule mutations and runs loads while in flight", async () => {
    const { api, store } = setup([stored("a"), stored("b")]);
    await settle();

    let resolveCreate!: () => void;
    api.scheduleCreate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = () =>
            resolve({
              requestId: "",
              schedule: stored("new", { updatedAt: "created" }),
              error: null,
            });
        }),
    );

    const creating = store.create(createInput);
    flush();
    expect(store.saving()).toBe(true);
    await store.act("a", "pause");
    await store.runNow("a");
    expect(api.schedulePause).not.toHaveBeenCalled();
    expect(api.scheduleRunOnce).not.toHaveBeenCalled();
    resolveCreate();
    await creating;
    flush();
    expect(store.saving()).toBe(false);

    let resolveInspect!: () => void;
    api.scheduleInspect.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInspect = () =>
            resolve({
              requestId: "",
              schedule: stored("a", { updatedAt: "v1" }),
              error: null,
            });
        }),
    );
    const firstInspect = store.loadEarlierRuns("a");
    flush();
    expect(store.loadingRunsId()).toBe("a");
    expect(await store.loadEarlierRuns("b")).toBe(false);
    expect(api.scheduleInspect).toHaveBeenCalledTimes(1);
    resolveInspect();
    expect(await firstInspect).toBe(true);
    flush();
    expect(store.loadingRunsId()).toBeNull();
  });

  it("allows schedule mutations while earlier runs are loading without overwriting newer state", async () => {
    const run = (day: number) => ({
      ...activeRun,
      id: `r${day}`,
      startedAt: `2026-12-0${day}T10:00:00.000Z`,
      endedAt: "x",
      status: "succeeded" as const,
    });
    const { api, host, store } = setup([
      stored("a", { updatedAt: "v1", runs: [run(4), run(3)], hasEarlierRuns: true }),
    ]);
    await settle();

    let finishInspect = () => {};
    api.scheduleInspect.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishInspect = () =>
            resolve({
              requestId: "",
              schedule: stored("a", {
                updatedAt: "v1",
                status: "active",
                runs: [run(4), run(3), run(2), run(1)],
                hasEarlierRuns: false,
              }),
              error: null,
            });
        }),
    );

    const loadingRuns = store.loadEarlierRuns("a");
    flush();
    expect(store.loadingRunsId()).toBe("a");

    await store.act("a", "pause");
    flush();
    expect(api.schedulePause).toHaveBeenCalledTimes(1);
    expect(must(store.schedules()![0]).status).toBe("paused");
    expect(must(store.schedules()![0]).revision).toBe("changed");
    expect(store.loadingRunsId()).toBe("a");

    finishInspect();
    expect(await loadingRuns).toBe(true);
    flush();
    expect(store.loadingRunsId()).toBeNull();
    expect(must(store.schedules()![0]).status).toBe("paused");
    expect(must(store.schedules()![0]).revision).toBe("changed");
    expect(must(store.schedules()![0]).runs.map((r) => r.id)).toEqual(["r4", "r3", "r2", "r1"]);
    expect(must(store.schedules()![0]).hasEarlierRuns).toBe(false);

    let finishRunInspect = () => {};
    api.scheduleInspect.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRunInspect = () =>
            resolve({
              requestId: "",
              schedule: stored("a", {
                updatedAt: "changed",
                status: "active",
                runs: [run(4), run(3), run(2), run(1)],
                hasEarlierRuns: false,
              }),
              error: null,
            });
        }),
    );

    let finishResume = () => {};
    api.scheduleResume.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishResume = () =>
            resolve({
              requestId: "",
              schedule: stored("a", {
                updatedAt: "v2",
                status: "active",
                runs: [run(4), run(3)],
                hasEarlierRuns: true,
              }),
              error: null,
            });
        }),
    );

    const resuming = store.act("a", "resume");
    flush();
    expect(store.pending()).toEqual({ id: "a", action: "resume" });
    const loadingDuringResume = store.loadEarlierRuns("a");
    expect(api.scheduleInspect).toHaveBeenCalledTimes(2);
    finishResume();
    await resuming;
    flush();
    expect(store.pending()).toBeNull();

    const startedSchedule = stored("a", {
      updatedAt: "v3",
      status: "active",
      runs: [{ ...activeRun, id: "r5" }, run(4), run(3)],
      hasEarlierRuns: true,
    });
    api.scheduleRunOnce.mockImplementationOnce(async () => {
      host.set("a", startedSchedule);
      return {
        requestId: "",
        schedule: startedSchedule,
        runId: "r5",
        error: null,
      };
    });
    await store.runNow("a");
    await settle();
    expect(must(store.schedules()![0]).isRunning).toBe(true);

    finishRunInspect();
    expect(await loadingDuringResume).toBe(true);
    flush();
    expect(must(store.schedules()![0]).isRunning).toBe(true);
    expect(must(store.schedules()![0]).runs.map((r) => r.id)).toEqual([
      "r5",
      "r4",
      "r3",
      "r2",
      "r1",
    ]);
    expect(must(store.schedules()![0]).hasEarlierRuns).toBe(false);
  });
});
