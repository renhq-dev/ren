import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { readCachedTimeline, type CachedTimeline } from "./timelineCache";

export const STAGE_SETTLE_MS = 150;
export const DRAFT_STAGE_SETTLE_MS = 500;

type Stage =
  | { kind: "none" | "draft"; threadId: null }
  | { kind: "pending" | "thread"; threadId: string };

interface CachedStage {
  threadId: string;
  page: CachedTimeline;
}

export interface StageGate {
  cached?: Accessor<CachedStage | null>;
  hasBooted: Accessor<boolean>;
  holding: Accessor<boolean>;
  canCommit: Accessor<boolean>;
  whenOpen: (run: () => void) => void;
  commit: (threadId: string) => void;
}

interface StageState {
  target: Stage;
  presented: Stage;
  mode: "switch" | "return" | null;
  cached?: CachedStage;
}

interface StageSwitchOptions {
  newThreadOpen: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  isPending: (threadId: string) => boolean;
  sentThreadId: Accessor<string | null>;
  hasBooted: Accessor<boolean>;
  reachable: Accessor<boolean>;
  settled: Accessor<boolean>;
  draftReady?: Accessor<boolean>;
  turnActive?: Accessor<boolean>;
  isCachedReady?: (threadId: string, page: CachedTimeline) => boolean;
}

export type StageSwitch = ReturnType<typeof createStageSwitch>;

const EMPTY_STAGE: Stage = { kind: "none", threadId: null };

export const OPEN_STAGE_GATE: StageGate = {
  hasBooted: () => true,
  holding: () => false,
  canCommit: () => true,
  whenOpen: (run) => run(),
  commit: () => {},
};

export function createStageSwitch(options: StageSwitchOptions) {
  const target = createMemo<Stage>(
    () => {
      if (options.newThreadOpen()) return { kind: "draft", threadId: null };
      const threadId = options.selectedId();
      if (!threadId) return EMPTY_STAGE;
      return { kind: options.isPending(threadId) ? "pending" : "thread", threadId };
    },
    { equals: (a, b) => a.kind === b.kind && a.threadId === b.threadId },
  );

  const [committed, setCommitted] = createSignal<StageState | null>(null);
  const [timedOut, setTimedOut] = createSignal<StageState | null>(null);
  const draftSettled = createMemo(() => options.draftReady?.() ?? true);

  const switchesAtOnce = (next: Stage, { target: from, presented }: StageState) =>
    (next.kind !== "thread" && (next.kind !== "draft" || draftSettled())) ||
    presented.kind === "none" ||
    !options.hasBooted() ||
    (next.kind === "thread" && !options.reachable()) ||
    (presented.kind === "pending" &&
      (options.sentThreadId() === next.threadId ||
        (from.threadId === presented.threadId && !options.isPending(presented.threadId))));

  const state = createMemo<StageState>(
    (prev = { target: EMPTY_STAGE, presented: EMPTY_STAGE, mode: null }) => {
      const next = target();
      const { presented } = prev;
      const done = committed();
      const expired = timedOut();
      if (next.threadId !== null && next.threadId === presented.threadId) {
        if (prev.target === next) return prev;
        const returned =
          prev.mode !== null && next.kind === "thread" && presented.kind === "thread";
        return { target: next, presented: next, mode: returned ? "return" : null };
      }
      if (prev.target === next && prev.mode === null) return prev;
      if (
        done === prev ||
        (prev.mode === "switch" &&
          prev.target.kind === "draft" &&
          next.kind === "draft" &&
          (draftSettled() || expired === prev)) ||
        switchesAtOnce(next, prev)
      ) {
        return { target: next, presented: next, mode: null };
      }
      if (prev.target !== next && next.threadId && options.turnActive) {
        const page = readCachedTimeline(next.threadId);
        if (
          page?.items.length &&
          !page.stale &&
          !options.turnActive() &&
          options.settled() &&
          (!options.isCachedReady || options.isCachedReady(next.threadId, page))
        ) {
          return {
            target: next,
            presented: next,
            mode: null,
            cached: { threadId: next.threadId, page },
          };
        }
      }
      return prev.target === next ? prev : { target: next, presented, mode: "switch" };
    },
  );

  const presented = createMemo(() => state().presented);
  const holding = createMemo(() => state().mode === "switch");
  const released = createMemo<StageState | null>((prev) => {
    const current = state();
    if (current.mode === null || prev === current) return current;
    if (current.target.kind === "draft") return draftSettled() ? current : null;
    return options.settled() ? current : null;
  });
  const open = createMemo(() => released() === state() || timedOut() === state());
  const held = createMemo(() => holding() || (state().mode === "return" && !open()));
  const canCommit = createMemo(() => !holding() || open());

  let waiting: { target: Stage; run: () => void }[] = [];

  createEffect(
    () => (released() ? null : state()),
    (waitingFor) => {
      if (!waitingFor) return undefined;
      const delay = waitingFor.target.kind === "draft" ? DRAFT_STAGE_SETTLE_MS : STAGE_SETTLE_MS;
      const timer = setTimeout(() => setTimedOut(waitingFor), delay);
      return () => clearTimeout(timer);
    },
  );

  createEffect(
    () => ({ current: state().target, ready: canCommit() }),
    ({ current, ready }) => {
      const due = ready ? waiting : [];
      waiting = ready ? [] : waiting.filter((entry) => entry.target === current);
      for (const entry of due) if (entry.target === current) entry.run();
    },
  );

  let afterwards: (() => void)[] = [];
  createEffect(holding, (switching) => {
    if (switching || afterwards.length === 0) return undefined;
    let canceled = false;
    queueMicrotask(() => {
      if (canceled) return;
      const due = afterwards;
      afterwards = [];
      due.forEach(afterSwitch);
    });
    return () => {
      canceled = true;
    };
  });
  const afterSwitch = (run: () => void) => {
    if (untrack(holding)) afterwards.push(run);
    else run();
  };

  const createHeld = <T>(read: Accessor<Exclude<T, undefined>>) =>
    createMemo((prev: T | undefined) => (held() && prev !== undefined ? prev : read()));

  const createRetained = <T>(read: Accessor<T | null>): Accessor<T | null> =>
    createMemo<T | null>((prev = null) => read() ?? (holding() ? prev : null));

  const cached = createMemo(() => state().cached ?? null);
  const gate: StageGate = {
    cached,
    hasBooted: options.hasBooted,
    holding,
    canCommit,
    whenOpen: (run) => {
      if (untrack(canCommit)) run();
      else waiting.push({ target: untrack(target), run });
    },
    commit: (threadId) => {
      const current = untrack(state);
      if (current.mode === "switch" && current.target.threadId === threadId) setCommitted(current);
    },
  };

  return {
    target,
    presented,
    holding,
    held,
    createHeld,
    createRetained,
    afterSwitch,
    gate,
  };
}
