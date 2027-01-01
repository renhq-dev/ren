import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import type { ThreadBackgroundWorkItem } from "../daemon/domain";
import type { RenDaemonClient, SchedulesClient } from "../daemon/client";
import { hostIdFromKey, rawIdFromKey } from "../daemon/hostRef";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { createInterval } from "../platform/clock";

export interface HeartbeatTarget {
  threadId: string;
  scheduleId: string;
  title: string;
}

export type OpenHeartbeat = (
  target: HeartbeatTarget,
  origin: HTMLElement | null,
  byKeyboard: boolean,
) => void;

type Snapshot = NonNullable<Awaited<ReturnType<SchedulesClient["scheduleInspect"]>>["schedule"]>;
type Write = "run" | "stop";
type State =
  | { kind: "loading" }
  | { kind: "ready"; snapshot: Snapshot }
  | { kind: "writing"; snapshot: Snapshot; action: Write }
  | { kind: "error"; snapshot: Snapshot | null; message: string }
  | { kind: "removed"; snapshot: Snapshot | null };

export interface HeartbeatSource {
  getClientForHost: (hostId: string | null) => {
    schedules: Pick<SchedulesClient, "scheduleInspect" | "scheduleRunOnce" | "scheduleDelete">;
    readFile: RenDaemonClient["readFile"];
  } | null;
  bgItems: Accessor<readonly ThreadBackgroundWorkItem[]>;
}

export function createHeartbeatDialog(
  target: HeartbeatTarget,
  options: HeartbeatSource & { open: Accessor<boolean>; onClose: () => void },
) {
  const id = target.scheduleId;
  const hostId = hostIdFromKey(target.threadId);
  const client = createMemo(() => options.getClientForHost(hostId));
  let latest: State = { kind: "loading" };
  const [state, publish] = createSignal<State>(latest);
  const setState = (next: State) => {
    latest = next;
    publish(next);
  };
  const readSnapshot = (value: State) => (value.kind === "loading" ? null : value.snapshot);
  const [nowMs, setNowMs] = createSignal(Date.now());
  const snapshot = createMemo(() => readSnapshot(state()));
  const pending = createMemo(() => {
    const current = state();
    return current.kind === "writing" ? current.action : null;
  });
  const removed = () => state().kind === "removed";
  const finished = () => snapshot()?.status === "completed";
  const running = createMemo(
    () => snapshot()?.runs.some((run) => run.status === "running") ?? false,
  );
  const active = (value: State) =>
    options.open() && value.kind !== "removed" && readSnapshot(value)?.status !== "completed";
  let request = 0;
  let inspecting = false;
  onCleanup(() => request++);

  const fail = (err: unknown) => {
    const missing = err instanceof Error && /^Schedule not found(?:$|:)/.test(err.message);
    setState(
      missing
        ? { kind: "removed", snapshot: readSnapshot(latest) }
        : { kind: "error", snapshot: readSnapshot(latest), message: errorText(err) },
    );
  };

  const accept = (schedule: Snapshot | null) => {
    if (
      schedule?.target.type !== "agent" ||
      schedule.target.agentId !== rawIdFromKey(target.threadId)
    ) {
      setState({ kind: "removed", snapshot: readSnapshot(latest) });
      return;
    }
    setState({ kind: "ready", snapshot: schedule });
  };

  const inspect = async () => {
    if (!active(latest) || latest.kind === "writing") return;
    const current = ++request;
    const api = client()?.schedules;
    if (!api) {
      fail(new Error(t("errors.common.hostOffline")));
      return;
    }
    inspecting = true;
    if (!readSnapshot(latest)) setState({ kind: "loading" });
    try {
      const { schedule, error } = await api.scheduleInspect({ id });
      if (current !== request || !options.open()) return;
      if (error) throw new Error(error);
      accept(schedule);
    } catch (err) {
      if (current === request && options.open()) fail(err);
    } finally {
      if (current === request) inspecting = false;
    }
  };

  createEffect(
    () => [client(), options.bgItems()] as const,
    () => void untrack(inspect),
  );
  createInterval(
    () => {
      const now = Date.now();
      setNowMs(now);
      const next = snapshot()?.nextRunAt;
      if (
        !inspecting &&
        state().kind === "ready" &&
        (running() || (next && Date.parse(next) <= now))
      )
        void inspect();
    },
    3000,
    { when: () => active(state()) },
  );

  const write = async (action: Write) => {
    const api = client()?.schedules;
    const previous = readSnapshot(latest);
    if (
      !active(latest) ||
      !api ||
      !previous ||
      latest.kind === "writing" ||
      (action === "run" && running())
    )
      return;
    const current = ++request;
    inspecting = false;
    setState({ kind: "writing", action, snapshot: previous });
    try {
      if (action === "stop") {
        const { error } = await api.scheduleDelete({ id });
        if (error) throw new Error(error);
        if (current === request && options.open()) options.onClose();
      } else {
        const { error, schedule } = await api.scheduleRunOnce({ id });
        if (error) throw new Error(error);
        if (current !== request || !options.open()) return;
        if (schedule) accept(schedule);
        else setState({ kind: "ready", snapshot: previous });
        await inspect();
      }
    } catch (err) {
      if (current === request && options.open()) fail(err);
    }
  };

  const error = createMemo(() => {
    const current = state();
    return current.kind === "error" ? current.message : null;
  });
  return {
    client,
    hostId,
    snapshot,
    error,
    pending,
    removed,
    finished,
    running,
    nowMs,
    inspect,
    write,
  };
}
