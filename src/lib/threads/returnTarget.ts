import { createEffect, createMemo, createSignal } from "solid-js";

export interface ReturnTarget {
  id: string;
  title: string;
}

interface ReturnOrigin {
  threadId: string;
  originId: string;
}

export interface ParentNode {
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
  return parent ? { id: parent.thread.id, title: title(parent) } : null;
}

interface ReturnTargetInput {
  stageThreadId: string | null;
  origin: ReturnOrigin | null;
  parent: ReturnTarget | null;
  describe: (threadId: string) => ReturnTarget | null;
}

export function resolveReturnTarget(input: ReturnTargetInput): ReturnTarget | null {
  if (!input.stageThreadId) return null;
  const origin = input.origin?.threadId === input.stageThreadId ? input.origin.originId : null;
  return (origin ? input.describe(origin) : null) ?? input.parent;
}

interface ReturnTargetOptions {
  stageThreadId: () => string | null;
  parent: () => ReturnTarget | null;
  describe: (threadId: string) => ReturnTarget | null;
}

export function createReturnTarget(options: ReturnTargetOptions) {
  const [origin, setOrigin] = createSignal<ReturnOrigin | null>(null);

  createEffect(() => {
    const current = origin();
    if (current && options.stageThreadId() !== current.threadId) setOrigin(null);
  });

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
    null,
    {
      equals: (a, b) =>
        a === b || (a !== null && b !== null && a.id === b.id && a.title === b.title),
    },
  );

  return { target, record };
}
