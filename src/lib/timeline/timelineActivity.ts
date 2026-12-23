import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { hasWaitingWork, type WaitingActivity } from "../threads/activeWork";
import { prefersReducedMotion } from "../motion/gestures";
import { REPLY_HANDOFF_MS, REPLY_SETTLE_MS } from "./statusRow";
import { isTurnActive } from "../threads/threadActions";
import type { TimelineItem } from "./timeline";
import {
  createStatusHold,
  deriveWorkingStatus,
  isStreamingAssistantProse,
  trailingAssistantProse,
  type TimelineBlock,
} from "./turns";

interface TimelineActivityOptions {
  isActiveView: () => boolean;
  renderedThreadId: () => string | null;
  clockResets: () => number;
  creating: () => boolean;
  handoffPending?: () => boolean;
  creatingError: () => string | null | undefined;
  creatingStatus: () => string | null | undefined;
  threadStatus: () => RenAgent["status"] | null | undefined;
  turnStartedAt: () => string | null | undefined;
  promptStatus: () => string | null | undefined;
  waitingActivity: () => WaitingActivity | null | undefined;
  streamBusy: () => boolean;
  streamingItemKey: () => string | null;
  liveTurnStartMs: () => number | null;
  turnCompletions?: () => number;
  isStarting: (threadId: string) => boolean;
  displayedItems: () => readonly TimelineItem[];
  blocks: () => readonly TimelineBlock[];
  columnVisible: () => boolean;
  threadNames?: () => ReadonlyMap<string, string>;
}

const SERVER_CLOCK_SKEW_MS = 15_000;

function lastUserTimestamp(list: readonly TimelineItem[]): number | null {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].type !== "user_message") continue;
    const parsed = list[i].timestamp ? Date.parse(list[i].timestamp!) : Number.NaN;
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
  fallbackMs: number | null;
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
  return liveTs ?? input.fallbackMs;
}

export function createTimelineActivity(options: TimelineActivityOptions) {
  const { isActiveView } = options;
  const [fallbackStartMs, setFallbackStartMs] = createSignal<number | null>(null);
  const [startupOrigin, setStartupOrigin] = createSignal<StartupOrigin | null>(null);
  const [staleServerStartedAt, setStaleServerStartedAt] = createSignal<string | null>(null);
  let prevServerStartedAt: string | null = untrack(options.turnStartedAt) ?? null;
  let prevTurnCompletions = untrack(() => options.turnCompletions?.() ?? 0);

  const isOptimisticStarting = () => {
    const id = options.renderedThreadId();
    return Boolean(isActiveView() && id && options.isStarting(id));
  };

  const isWorking = () =>
    Boolean(options.creating() && !options.creatingError()) ||
    Boolean(options.handoffPending?.()) ||
    isTurnActive(options.threadStatus()) ||
    options.streamBusy() ||
    isOptimisticStarting();

  const held = <T>(read: () => T, initial: T) =>
    createMemo<T>((prev) => (isActiveView() ? read() : prev), initial);
  const working = held(isWorking, false);
  const streamingKey = held(options.streamingItemKey, null);
  const waiting = held(() => options.waitingActivity() ?? null, null);

  createEffect(on(options.clockResets, () => setFallbackStartMs(null), { defer: true }));

  createEffect(() => {
    if (!isWorking()) {
      setFallbackStartMs(null);
      return;
    }
    if (!isActiveView() || fallbackStartMs() !== null) return;
    setFallbackStartMs(lastUserTimestamp(options.displayedItems()) ?? Date.now());
  });

  createEffect(on(options.renderedThreadId, () => setStartupOrigin(null), { defer: true }));
  createEffect(
    on(
      [options.renderedThreadId, options.clockResets],
      () => {
        prevServerStartedAt = untrack(options.turnStartedAt) ?? null;
        prevTurnCompletions = untrack(() => options.turnCompletions?.() ?? 0);
        setStaleServerStartedAt(null);
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    const server = options.turnStartedAt() ?? null;
    const completions = options.turnCompletions?.() ?? 0;
    const serverChanged = server !== prevServerStartedAt;
    const turnCompleted = completions !== prevTurnCompletions;
    prevServerStartedAt = server;
    prevTurnCompletions = completions;
    if (serverChanged) setStaleServerStartedAt(null);
    else if (turnCompleted && server !== null) setStaleServerStartedAt(server);
  });
  createEffect(() => {
    if (!isActiveView()) return;
    const creating = Boolean(options.creating() && !options.creatingError());
    const status = options.threadStatus();
    const sendMs = creating ? lastUserTimestamp(options.displayedItems()) : null;
    const turnMs = options.liveTurnStartMs();
    const turnEnd = options.turnCompletions?.() ?? 0;
    setStartupOrigin((prev) =>
      nextStartupOrigin(prev, { creating, status, sendMs, nowMs: Date.now(), turnMs, turnEnd }),
    );
  });

  const turnStartMs = held(
    () =>
      resolveTurnStartMs({
        startupOriginMs: startupOrigin()?.ms ?? null,
        serverStartedAt: options.turnStartedAt(),
        ignoreServerStartedAt: staleServerStartedAt(),
        liveTs: options.liveTurnStartMs(),
        fallbackMs: fallbackStartMs(),
      }),
    null,
  );

  const streamingReply = createMemo<string | null>(() => {
    const list = options.displayedItems();
    if (!isStreamingAssistantProse(list, options.streamingItemKey())) return null;
    const tail = list[list.length - 1];
    return `${tail.key}:${tail.text?.length ?? 0}`;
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

  const promptStatus = held<string | null>(
    () => (isWorking() && !options.creatingStatus() ? (options.promptStatus() ?? null) : null),
    null,
  );

  const streamingProse = held<boolean>(
    () => isWorking() && !options.creatingStatus() && replyStreaming(),
    false,
  );

  const replyWaiting = held<boolean>(
    () =>
      isWorking() &&
      !options.creatingStatus() &&
      trailingAssistantProse(options.displayedItems()) !== null &&
      !replyStreaming(),
    false,
  );

  const workingStatus = held<string | null>(() => {
    if (!isWorking()) return null;
    const creatingStatus = options.creatingStatus();
    if (creatingStatus) return creatingStatus;
    if (replyStreaming()) return null;
    if (options.handoffPending?.() && options.threadStatus() !== "running") return "Starting…";
    return deriveWorkingStatus(options.displayedItems(), {
      threadStatus: options.threadStatus(),
      threadNames: options.threadNames?.(),
    });
  }, null);

  const [heldWorkingStatus, setHeldWorkingStatus] = createSignal<string | null>(null);
  const statusHold = createStatusHold(setHeldWorkingStatus);
  let prevHoldThreadId: string | null = null;
  createEffect(() => {
    const id = options.renderedThreadId();
    if (id !== prevHoldThreadId) {
      prevHoldThreadId = id;
      statusHold.reset();
    }
    statusHold.update(workingStatus());
  });
  onCleanup(() => statusHold.reset());

  const statusLabel = () => promptStatus() ?? heldWorkingStatus() ?? workingStatus();

  const lastBlockIsSteps = () => {
    const list = options.blocks();
    return list.length > 0 && list[list.length - 1].kind === "steps";
  };

  const rowBeforeProse = createMemo<boolean>(
    (prev) =>
      streamingProse()
        ? prev
        : options.columnVisible() && (working() ? !lastBlockIsSteps() : Boolean(waiting())),
    false,
  );
  let handedKey: string | null = null;
  const handoffHold = createMemo<{ id: string | null; streaming: boolean; hold: string | null }>(
    (prev) => {
      const streaming = streamingProse();
      const id = options.renderedThreadId();
      if (!streaming) return { id, streaming, hold: null };
      if (prev.streaming && prev.id === id) return prev;
      const list = untrack(options.displayedItems);
      const key = list[list.length - 1]?.key ?? null;
      const seen = key === handedKey;
      handedKey = key;
      const rising = prev.id === id && !prev.streaming;
      const hold =
        rising && !seen && untrack(rowBeforeProse) && !prefersReducedMotion()
          ? `${id}:${key}`
          : null;
      return { id, streaming, hold };
    },
    { id: null, streaming: false, hold: null },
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
  const lastStatusLabel = createMemo<string | null>((prev) => statusLabel() ?? prev, null);

  const showWorking = () =>
    options.columnVisible() &&
    (working()
      ? !lastBlockIsSteps() && (Boolean(promptStatus()) || !streamingProse() || replyHandoff())
      : Boolean(waiting()));

  const tailWaiting = () => {
    const current = waiting();
    if (!working()) return current;
    return replyWaiting() && !promptStatus() && hasWaitingWork(current) ? current : null;
  };

  const rowLabel = () =>
    (working()
      ? (tailWaiting()?.label ?? statusLabel() ?? (replyHandoff() ? lastStatusLabel() : null))
      : waiting()?.label) ?? "Working…";

  const statusStartMs = () => (working() ? turnStartMs() : (waiting()?.startedAtMs ?? null));

  return {
    working,
    waiting,
    streamingKey,
    turnStartMs,
    promptStatus,
    statusLabel,
    statusStartMs,
    lastBlockIsSteps,
    replyHandoff,
    showWorking,
    rowLabel,
    tailWaiting,
  };
}
