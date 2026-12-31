import { createEffect, createMemo, createSignal } from "solid-js";

export type ReturnTargetSource = "origin" | "parent";

export interface ReturnTarget extends DescribedReturnTarget {
  source: ReturnTargetSource;
}

interface DescribedReturnTarget {
  id: string;
  title: string;
}

interface ReturnOrigin {
  threadId: string;
  originId: string;
}

interface ParentNode {
  parentId: string | null;
  thread: { id: string };
}

export function parentReturnTarget<N extends ParentNode>(
  nodes: ReadonlyMap<string, N>,
  threadId: string | null,
  title: (node: N) => string,
): ReturnTarget | null {
  const parentId = threadId ? nodes.get(threadId)?.parentId : null;
  const parent = parentId ? nodes.get(parentId) : undefined;
  return parent ? { id: parent.thread.id, title: title(parent), source: "parent" } : null;
}

export function resolveStageBackTarget(input: {
  returnTarget: ReturnTarget | null;
  isSubagent: boolean;
  rightSidebarSlot: boolean;
}): ReturnTarget | null {
  const { returnTarget } = input;
  if (!returnTarget) return null;
  if (input.isSubagent && input.rightSidebarSlot && returnTarget.source === "parent") return null;
  return returnTarget;
}

interface ReturnTargetInput {
  stageThreadId: string | null;
  origin: ReturnOrigin | null;
  parent: ReturnTarget | null;
  describe: (threadId: string) => DescribedReturnTarget | null;
}

export function resolveReturnTarget(input: ReturnTargetInput): ReturnTarget | null {
  if (!input.stageThreadId) return null;
  const origin = input.origin?.threadId === input.stageThreadId ? input.origin.originId : null;
  const described = origin ? input.describe(origin) : null;
  if (described) return { ...described, source: "origin" };
  return input.parent;
}

interface ReturnTargetOptions {
  stageThreadId: () => string | null;
  parent: () => ReturnTarget | null;
  describe: (threadId: string) => DescribedReturnTarget | null;
}

export function createReturnTarget(options: ReturnTargetOptions) {
  const [origin, setOrigin] = createSignal<ReturnOrigin | null>(null);

  createEffect(
    () => {
      const current = origin();
      return current && options.stageThreadId() !== current.threadId;
    },
    (clear) => {
      if (clear) setOrigin(null);
    },
  );

  const record = (originId: string | null, threadId: string) => {
    if (originId === threadId) return;
    setOrigin(originId ? { threadId, originId } : null);
  };

  const target = createMemo(
    () =>
      resolveReturnTarget({
        stageThreadId: options.stageThreadId(),
        origin: origin(),
        parent: options.parent(),
        describe: options.describe,
      }),
    {
      equals: (a, b) =>
        a === b ||
        (a !== null && b !== null && a.id === b.id && a.title === b.title && a.source === b.source),
    },
  );

  return { target, record };
}
