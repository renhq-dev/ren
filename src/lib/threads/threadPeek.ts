import { batch, createMemo, createSignal, onCleanup } from "solid-js";
import type { RenAgent } from "@ren/client";
import {
  hostDisabledBaseHarnesses,
  type RegisteredAlternateAccount,
} from "../harnesses/accountRegistry";
import type { PeekPresence } from "./autoRead";
import { afterFirstPaint, type DialogExitVariant } from "../interaction/dialog";
import {
  formatTargetDisplayText,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import { resolveThreadRef, type ThreadLinkIntent } from "./threadLinks";

export function resolvePeekTarget(input: {
  harnessId: string;
  modelId?: string | null;
  isPrimary: boolean;
  catalog: readonly HarnessCatalogEntry[];
  alternateAccounts: readonly RegisteredAlternateAccount[];
}): { modelLabel: string | null; accountTag: string | null } {
  const display = resolveTargetDisplay({
    harnessId: input.harnessId,
    modelId: input.modelId,
    catalog: input.catalog,
    alternateAccounts: input.alternateAccounts,
    disabledBaseHarnesses: input.isPrimary
      ? undefined
      : hostDisabledBaseHarnesses(input.catalog, input.alternateAccounts),
  });
  return {
    modelLabel: formatTargetDisplayText({ ...display, accountTag: null }) || null,
    accountTag: display.accountTag,
  };
}

export const MAX_PEEK_DEPTH = 12;

export function pushPeek(stack: readonly string[], threadId: string): readonly string[] {
  if (stack.at(-1) === threadId) return stack;
  const next = [...stack, threadId];
  return next.length > MAX_PEEK_DEPTH ? next.slice(-MAX_PEEK_DEPTH) : next;
}

type ThreadLinkRoute =
  | { kind: "open"; threadId: string }
  | { kind: "peek"; threadId: string }
  | { kind: "close" }
  | { kind: "none" };

interface ThreadLinkRouteInput {
  ref: string;
  intent: ThreadLinkIntent;
  threads: readonly { id: string }[];
  isSelectable: (threadId: string) => boolean;
  stageThreadId: string | null;
  peeking: boolean;
}

export function routeThreadLink(input: ThreadLinkRouteInput): ThreadLinkRoute {
  const threadId = resolveThreadRef(input.ref, input.threads) ?? input.ref;
  if (input.intent === "open" && input.isSelectable(threadId)) return { kind: "open", threadId };
  if (threadId === input.stageThreadId) return input.peeking ? { kind: "close" } : { kind: "none" };
  return { kind: "peek", threadId };
}

export function createThreadLookup(fetchThread: (threadId: string) => Promise<RenAgent | null>) {
  const [entries, setEntries] = createSignal<ReadonlyMap<string, RenAgent | null>>(new Map());
  const inflight = new Set<string>();
  let generation = 0;

  const request = (threadId: string) => {
    if (entries().has(threadId) || inflight.has(threadId)) return;
    const current = generation;
    inflight.add(threadId);
    void fetchThread(threadId)
      .catch(() => null)
      .then((thread) => {
        if (current !== generation) return;
        inflight.delete(threadId);
        setEntries((prev) => new Map(prev).set(threadId, thread));
      });
  };

  const reset = () => {
    generation++;
    inflight.clear();
    setEntries(new Map());
  };

  return { get: (threadId: string) => entries().get(threadId), request, reset };
}

export type ThreadLookup = ReturnType<typeof createThreadLookup>;

export function createThreadPeek() {
  const [stack, setStack] = createSignal<readonly string[]>([]);
  const [atBottom, setAtBottom] = createSignal(false);
  const [readyThreadId, setReadyThreadId] = createSignal<string | null>(null);
  const [panel, setPanel] = createSignal<HTMLElement>();
  const [promoting, setPromoting] = createSignal(false);
  const [exitVariant, setExitVariant] = createSignal<DialogExitVariant>("dismiss");
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  let openerEl: HTMLElement | null = null;
  const threadId = createMemo(() => stack().at(-1) ?? null);
  const previousThreadId = createMemo(() => stack().at(-2) ?? null);
  const depth = () => stack().length;
  const restoreFocus = () => exitVariant() !== "promote";

  let generation = 0;
  let cancelFrame: (() => void) | null = null;

  const cancelPromote = () => {
    generation++;
    cancelFrame?.();
    cancelFrame = null;
    setPromoting(false);
  };

  onCleanup(cancelPromote);

  const peek = (id: string, byKeyboard = false, returnFocusEl: HTMLElement | null = null) => {
    batch(() => {
      cancelPromote();
      setExitVariant("dismiss");
      if (stack().length === 0) {
        setOpenedByKeyboard(byKeyboard);
        openerEl = returnFocusEl;
      }
      setStack((prev) => (prev.length > 0 ? pushPeek(prev, id) : [id]));
    });
  };
  const back = () => {
    batch(() => {
      cancelPromote();
      setExitVariant("dismiss");
      setStack((prev) => prev.slice(0, -1));
    });
  };
  const close = (variant: DialogExitVariant = "dismiss") => {
    batch(() => {
      cancelPromote();
      setExitVariant(variant);
      setStack([]);
    });
  };
  const promote = (commit: () => void, land?: () => void): boolean => {
    if (stack().length === 0) {
      batch(() => {
        cancelPromote();
        setExitVariant("dismiss");
        commit();
      });
      land?.();
      return true;
    }
    if (promoting()) return false;
    const token = ++generation;
    try {
      batch(() => {
        setPromoting(true);
        commit();
      });
    } catch (err) {
      if (token === generation) setPromoting(false);
      throw err;
    }
    if (token !== generation || stack().length === 0) return true;
    cancelFrame = afterFirstPaint(() => {
      cancelFrame = null;
      if (token !== generation) return;
      close("promote");
      land?.();
    });
    return true;
  };

  const presence = (topModalPanel: () => HTMLElement | undefined): PeekPresence | null => {
    const id = threadId();
    if (!id) return null;
    const el = panel();
    return {
      threadId: id,
      atBottom: atBottom() && readyThreadId() === id,
      topmost: Boolean(el) && topModalPanel() === el,
    };
  };

  return {
    threadId,
    previousThreadId,
    depth,
    promoting,
    exitVariant,
    openedByKeyboard,
    returnFocusEl: () => openerEl,
    restoreFocus,
    peek,
    back,
    close,
    promote,
    presence,
    setAtBottom,
    setReadyThreadId,
    setPanel,
  };
}

export type ThreadPeek = ReturnType<typeof createThreadPeek>;
