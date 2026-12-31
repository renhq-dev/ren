import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { isTurnActive } from "../daemon/threads";
import { prefersReducedMotion } from "../platform/media";
import { REPLY_HANDOFF_MS, REPLY_SETTLE_MS } from "./statusRow";
import type { TimelineItem } from "./timeline";
import { hasWaitingWork, withRunningCommands, type WaitingActivity } from "./waitingActivity";
import type { TimelineTurnFloor, TurnBoundary } from "./turns";
import {
  currentTurnTodos,
  deriveWorkingStatus,
  formatWorkingStatus,
  hasLoadingCompactionInTurn,
  isStreamingAssistantProse,
  runningTurnCommands,
  sameNullableWorkingStatus,
  type WorkingStatus,
} from "./turnStatus";

interface TimelineActivityOptions {
  isActiveView: () => boolean;
  renderedThreadId: () => string | null;
  clockResets: () => number;
  creating: () => boolean;
  handoffPending?: () => boolean;
  creatingError: () => string | null | undefined;
  creatingStatus: () => WorkingStatus | null | undefined;
  threadStatus: () => RenAgent["status"] | null | undefined;
  turnStartedAt: () => string | null | undefined;
  promptStatus: () => string | null | undefined;
  waitingActivity: () => WaitingActivity | null | undefined;
  streamBusy: () => boolean;
  streamingItemKey: () => string | null;
  liveTurnStartMs: () => number | null;
  turnFloor?: () => TimelineTurnFloor | null;
  turnCompletions?: () => number;
  isStarting: (threadId: string) => boolean;
  displayedItems: () => readonly TimelineItem[];
  columnVisible: () => boolean;
}

const SERVER_CLOCK_SKEW_MS = 15_000;

function lastUserTimestamp(list: readonly TimelineItem[]): number | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (item?.type !== "user_message") continue;
    const parsed = item.timestamp ? Date.parse(item.timestamp) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

interface StartupOrigin {
  ms: number;
  ran: boolean;
  turn: number | null;
  turnEnd: number;
}

function adoptTurn(origin: StartupOrigin, turnMs: number | null): StartupOrigin {
  return origin.turn === null && turnMs !== null ? { ...origin, turn: turnMs } : origin;
}

export function nextStartupOrigin(
  prev: StartupOrigin | null,
  input: {
    creating: boolean;
    status: RenAgent["status"] | null | undefined;
    sendMs: number | null;
    nowMs: number;
    turnMs: number | null;
    turnEnd?: number;
  },
): StartupOrigin | null {
  const turnEnd = input.turnEnd ?? 0;
  if (input.creating) {
    return adoptTurn(
      prev ?? { ms: input.sendMs ?? input.nowMs, ran: false, turn: null, turnEnd },
      input.turnMs,
    );
  }
  if (!prev) return null;
  if (turnEnd !== prev.turnEnd) return null;
  if (prev.turn !== null && input.turnMs !== null && input.turnMs !== prev.turn) return null;
  const next = adoptTurn(prev, input.turnMs);
  if (input.status === "running") return next.ran ? next : { ...next, ran: true };
  if (input.status === "initializing" || input.status === null || input.status === undefined)
    return next;
  if (input.status === "idle" && !next.ran) return next;
  return null;
}

export function resolveTurnStartMs(input: {
  startupOriginMs: number | null;
  serverStartedAt: string | null | undefined;
  ignoreServerStartedAt?: string | null;
  liveTs: number | null;
}): number | null {
  if (input.startupOriginMs !== null) return input.startupOriginMs;
  const effectiveServer =
    input.serverStartedAt && input.serverStartedAt === input.ignoreServerStartedAt
      ? null
      : input.serverStartedAt;
  const serverTs = effectiveServer ? Date.parse(effectiveServer) : Number.NaN;
  const { liveTs } = input;
  if (Number.isFinite(serverTs)) {
    if (liveTs !== null && serverTs < liveTs - SERVER_CLOCK_SKEW_MS) return liveTs;
    return serverTs;
  }
  return liveTs ?? null;
}

export function createTimelineActivity(options: TimelineActivityOptions) {
  const { isActiveView } = options;

  const isOptimisticStarting = () => {
    const id = options.renderedThreadId();
    return Boolean(isActiveView() && id && options.isStarting(id));
  };

  const isWorking = () =>
    (options.creating() && !options.creatingError()) ||
    Boolean(options.handoffPending?.()) ||
    isTurnActive(options.threadStatus()) ||
    options.streamBusy() ||
    isOptimisticStarting();

  const createHeldMemo = <T>(
    read: () => T,
    initial: T,
    equals?: false | ((prev: T, next: T) => boolean),
  ) =>
    createMemo<T>(
      (prev) => (isActiveView() ? read() : prev),
      initial,
      equals === undefined ? undefined : { equals },
    );
  const working = createHeldMemo(isWorking, false);
  const streamingKey = createHeldMemo(options.streamingItemKey, null);
  const waiting = createHeldMemo(() => options.waitingActivity() ?? null, null);

  const staleServerState = createMemo<{
    threadId: string | null;
    clockResets: number;
    server: string | null;
    completions: number;
    stale: string | null;
  } | null>((prev) => {
    const threadId = options.renderedThreadId();
    const clockResets = options.clockResets();
    const server = options.turnStartedAt() ?? null;
    const completions = options.turnCompletions?.() ?? 0;
    if (!prev || prev.threadId !== threadId || prev.clockResets !== clockResets) {
      return { threadId, clockResets, server, completions, stale: null };
    }
    const stale =
      server !== prev.server
        ? null
        : completions !== prev.completions && server !== null
          ? server
          : prev.stale;
    if (prev.server === server && prev.completions === completions && prev.stale === stale) {
      return prev;
    }
    return { threadId, clockResets, server, completions, stale };
  }, null);
  const staleServerStartedAt = createMemo(() => staleServerState()?.stale ?? null);

  const startupOriginState = createMemo<{
    threadId: string | null;
    origin: StartupOrigin | null;
  }>(
    (prev) => {
      const threadId = options.renderedThreadId();
      const base = prev.threadId === threadId ? prev.origin : null;
      if (!isActiveView()) {
        return prev.threadId === threadId && prev.origin === base
          ? prev
          : { threadId, origin: base };
      }
      const creating = options.creating() && !options.creatingError();
      const status = options.threadStatus();
      const sendMs = creating ? lastUserTimestamp(options.displayedItems()) : null;
      const turnMs = options.liveTurnStartMs();
      const turnEnd = options.turnCompletions?.() ?? 0;
      const origin = nextStartupOrigin(base, {
        creating,
        status,
        sendMs,
        nowMs: Date.now(),
        turnMs,
        turnEnd,
      });
      return prev.threadId === threadId && prev.origin === origin ? prev : { threadId, origin };
    },
    { threadId: untrack(options.renderedThreadId), origin: null },
  );
  const startupOrigin = createMemo(() => startupOriginState().origin);

  const serverTurnStartMs = () => {
    const raw = options.turnStartedAt();
    if (!raw || raw === staleServerStartedAt()) return null;
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const turnBoundary = createHeldMemo<TurnBoundary>(
    () => ({
      floor: options.turnFloor?.() ?? null,
      startedAtMs: serverTurnStartMs(),
    }),
    {},
    (a, b) => a.floor === b.floor && a.startedAtMs === b.startedAtMs,
  );

  const turnStartMs = createHeldMemo(
    () =>
      resolveTurnStartMs({
        startupOriginMs: startupOrigin()?.ms ?? null,
        serverStartedAt: options.turnStartedAt(),
        ignoreServerStartedAt: staleServerStartedAt(),
        liveTs: options.liveTurnStartMs(),
      }),
    null,
  );

  const streamingReply = createMemo<string | null>(() => {
    const list = options.displayedItems();
    if (!isStreamingAssistantProse(list, options.streamingItemKey(), turnBoundary())) return null;
    const tail = list[list.length - 1];
    return tail ? `${tail.key}:${tail.text?.length ?? 0}` : null;
  });
  const [settledReply, setSettledReply] = createSignal<string | null>(null);
  createEffect(() => {
    const reply = streamingReply();
    if (reply === null) return;
    const timer = setTimeout(() => setSettledReply(reply), REPLY_SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  });
  const replyStreaming = () => {
    const reply = streamingReply();
    return reply !== null && reply !== settledReply();
  };

  const promptStatus = createHeldMemo<string | null>(
    () => (isWorking() && !options.creatingStatus() ? (options.promptStatus() ?? null) : null),
    null,
  );

  const todos = createHeldMemo(
    () => (isWorking() ? currentTurnTodos(options.displayedItems(), turnBoundary()) : null),
    null,
  );

  const streamingProse = createHeldMemo<boolean>(
    () => isWorking() && !options.creatingStatus() && !todos() && replyStreaming(),
    false,
  );

  const runningCommands = createHeldMemo(
    () => (isWorking() ? runningTurnCommands(options.displayedItems(), turnBoundary()) : []),
    [],
  );

  const compacting = createHeldMemo(
    () => isWorking() && hasLoadingCompactionInTurn(options.displayedItems(), turnBoundary()),
    false,
  );

  const creatingStatusHeld = createHeldMemo<WorkingStatus | null>(
    () => options.creatingStatus() ?? null,
    null,
    sameNullableWorkingStatus,
  );

  const workingStatus = createHeldMemo<WorkingStatus | null>(
    () => {
      if (!isWorking()) return null;
      const creatingStatus = options.creatingStatus();
      if (creatingStatus) return creatingStatus;
      if (streamingProse()) return null;
      if (options.handoffPending?.() && options.threadStatus() !== "running") {
        return { kind: "starting" };
      }
      return deriveWorkingStatus(options.displayedItems(), {
        threadStatus: options.threadStatus(),
        boundary: turnBoundary(),
      });
    },
    null,
    sameNullableWorkingStatus,
  );

  const statusLabel = () => {
    const prompt = promptStatus();
    if (prompt) return prompt;
    const current = workingStatus();
    return current ? formatWorkingStatus(current) : null;
  };

  const rowBeforeProse = createMemo<boolean>(
    (prev) =>
      streamingProse() ? prev : options.columnVisible() && (working() || Boolean(waiting())),
    false,
  );
  const handoffHold = createMemo<{
    id: string | null;
    streaming: boolean;
    hold: string | null;
    handedKey: string | null;
  }>(
    (prev) => {
      const streaming = streamingProse();
      const id = options.renderedThreadId();
      if (!streaming) {
        return !prev.streaming && prev.id === id && prev.hold === null
          ? prev
          : { id, streaming, hold: null, handedKey: prev.handedKey };
      }
      if (prev.streaming && prev.id === id) return prev;
      const list = untrack(options.displayedItems);
      const key = list[list.length - 1]?.key ?? null;
      const seen = key === prev.handedKey;
      const rising = prev.id === id && !prev.streaming;
      const hold =
        rising && !seen && untrack(rowBeforeProse) && !prefersReducedMotion()
          ? `${id}:${key}`
          : null;
      return { id, streaming, hold, handedKey: key };
    },
    { id: null, streaming: false, hold: null, handedKey: null },
  );
  const [releasedHold, setReleasedHold] = createSignal<string | null>(null);
  createEffect(
    on(
      () => handoffHold().hold,
      (hold) => {
        if (!hold) return;
        const timer = setTimeout(() => setReleasedHold(hold), REPLY_HANDOFF_MS);
        onCleanup(() => clearTimeout(timer));
      },
    ),
  );
  const replyHandoff = () => {
    const hold = handoffHold().hold;
    return hold !== null && hold !== releasedHold();
  };

  const showWorking = () =>
    options.columnVisible() &&
    (working()
      ? Boolean(promptStatus()) || !streamingProse() || replyHandoff()
      : Boolean(waiting()));

  const tailWaiting = createMemo(() => {
    const current = waiting();
    if (!working()) return current;
    if (promptStatus() || streamingProse() || creatingStatusHeld() || compacting()) return null;
    if (!hasWaitingWork(current)) return null;
    return withRunningCommands(current, runningCommands());
  });

  const lastStatusLabel = createMemo<string | null>(
    (prev) => tailWaiting()?.label ?? statusLabel() ?? prev,
    null,
  );

  const rowLabel = () =>
    (working()
      ? (promptStatus() ??
        tailWaiting()?.label ??
        statusLabel() ??
        (replyHandoff() ? lastStatusLabel() : null))
      : waiting()?.label) ?? formatWorkingStatus({ kind: "working" });

  const statusStartMs = () => (working() ? turnStartMs() : (waiting()?.startedAtMs ?? null));

  return {
    working,
    waiting,
    streamingKey,
    turnStartMs,
    promptStatus,
    statusLabel,
    statusStartMs,
    replyHandoff,
    showWorking,
    rowLabel,
    tailWaiting,
    todos,
  };
}
