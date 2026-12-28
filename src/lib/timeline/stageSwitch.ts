import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

export const STAGE_SETTLE_MS = 150;

export type Stage =
  | { kind: "none" | "draft"; threadId: null }
  | { kind: "pending" | "thread"; threadId: string };

export interface StageGate {
  holding: Accessor<boolean>;
  whenOpen: (run: () => void) => void;
  commit: (threadId: string) => void;
}

interface StageState {
  target: Stage;
  presented: Stage;
  mode: "switch" | "return" | null;
}

interface StageSwitchOptions {
  newThreadOpen: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  isPending: (threadId: string) => boolean;
  sentThreadId: Accessor<string | null>;
  hasBooted: Accessor<boolean>;
  reachable: Accessor<boolean>;
  settled: Accessor<boolean>;
}

export type StageSwitch = ReturnType<typeof createStageSwitch>;

const EMPTY_STAGE: Stage = { kind: "none", threadId: null };

export const OPEN_STAGE_GATE: StageGate = {
  holding: () => false,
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
    EMPTY_STAGE,
    { equals: (a, b) => a.kind === b.kind && a.threadId === b.threadId },
  );

  const [committed, setCommitted] = createSignal<StageState | null>(null);
  const [released, setReleased] = createSignal<StageState | null>(null);

  const switchesAtOnce = (next: Stage, { target: from, presented }: StageState) =>
    next.kind !== "thread" ||
    presented.kind === "none" ||
    !options.hasBooted() ||
    !options.reachable() ||
    (presented.kind === "pending" &&
      (options.sentThreadId() === next.threadId ||
        (from.threadId === presented.threadId && !options.isPending(presented.threadId))));

  const state = createMemo<StageState>(
    (prev) => {
      const next = target();
      const { presented } = prev;
      if (next.threadId !== null && next.threadId === presented.threadId) {
        if (prev.target === next) return prev;
        const returned =
          prev.mode !== null && next.kind === "thread" && presented.kind === "thread";
        return { target: next, presented: next, mode: returned ? "return" : null };
      }
      if (prev.target === next && prev.mode === null) return prev;
      if (committed() === prev || switchesAtOnce(next, prev)) {
        return { target: next, presented: next, mode: null };
      }
      return prev.target === next ? prev : { target: next, presented, mode: "switch" };
    },
    { target: EMPTY_STAGE, presented: EMPTY_STAGE, mode: null },
  );

  const presented = createMemo(() => state().presented);
  const holding = createMemo(() => state().mode === "switch");
  const open = createMemo(
    () => state().mode === null || released() === state() || options.settled(),
  );
  const held = createMemo(() => holding() || (state().mode === "return" && !open()));
  const canCommit = createMemo(() => !holding() || open());

  let waiting: { target: Stage; run: () => void }[] = [];

  createEffect(() => {
    const current = state();
    if (current.mode === null || released() === current) return;
    if (open()) {
      setReleased(current);
      return;
    }
    const timer = setTimeout(() => setReleased(current), STAGE_SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  });

  createEffect(() => {
    const { target: current } = state();
    const due = canCommit() ? waiting : [];
    waiting = canCommit() ? [] : waiting.filter((entry) => entry.target === current);
    untrack(() => {
      for (const entry of due) if (entry.target === current) entry.run();
    });
  });

  let afterwards: (() => void)[] = [];
  createEffect(() => {
    if (holding() || afterwards.length === 0) return;
    let canceled = false;
    onCleanup(() => {
      canceled = true;
    });
    queueMicrotask(() => {
      if (canceled) return;
      const due = afterwards;
      afterwards = [];
      due.forEach(afterSwitch);
    });
  });
  const afterSwitch = (run: () => void) => {
    if (untrack(holding)) afterwards.push(run);
    else run();
  };

  const createHeld = <T>(read: Accessor<T>): Accessor<T> => {
    const shown = createMemo<T | undefined>((prev) => (held() ? prev : read()));
    return shown as Accessor<T>;
  };

  const holdRecord = <
    T extends object,
    const K extends readonly {
      [P in keyof T]: T[P] extends Accessor<unknown> ? P : never;
    }[keyof T][],
  >(
    source: T,
    keys: K,
  ): { [P in K[number]]: T[P] } => {
    const result = {} as Record<PropertyKey, unknown>;
    for (const key of keys) {
      result[key] = createHeld(source[key] as Accessor<unknown>);
    }
    return result as { [P in K[number]]: T[P] };
  };

  const createRetained = <T>(read: Accessor<T | null>): Accessor<T | null> =>
    createMemo<T | null>((prev) => read() ?? (holding() ? prev : null), null);

  const gate: StageGate = {
    holding,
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
    holdRecord,
    createRetained,
    afterSwitch,
    gate,
  };
}
