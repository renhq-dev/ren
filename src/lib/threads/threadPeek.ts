import type { StoreAccessors } from "../storeAccessors";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { createByteLru } from "../byteLru";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState } from "../daemon/daemon";
import { t } from "../i18n/runtime";
import { hostIdFromKey } from "../daemon/hostRef";
import type { ThreadStatusKind } from "../daemon/threads";
import {
  hostDisabledBaseHarnesses,
  type RegisteredAlternateAccount,
} from "../harnesses/accountRegistry";
import type { PeekPresence } from "./autoRead";
import type { DialogExitVariant } from "../interaction/dialog";
import { afterFirstPaint } from "../motion/presence";
import {
  formatTargetDisplayText,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
} from "../harnesses/models";
import type { SubagentTreeTarget } from "./subagentTree";
import type { ThreadLinkIntent } from "./threadLinks";

export interface ThreadPeekSummary {
  statusKind: ThreadStatusKind;
  context: string | null;
  modelLabel: string | null;
  accountTag?: string | null;
}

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

export type PeekEntry = SubagentTreeTarget;

export function peekEntryKey(entry: PeekEntry): string {
  return entry.kind === "thread"
    ? `thread:${entry.threadId}`
    : `harness:${entry.parentThreadId}:${entry.subagentId}`;
}

export function pushPeekEntry(stack: readonly PeekEntry[], entry: PeekEntry): readonly PeekEntry[] {
  const top = stack.at(-1);
  if (top && peekEntryKey(top) === peekEntryKey(entry)) return stack;
  const next = [...stack, entry];
  return next.length > MAX_PEEK_DEPTH ? next.slice(-MAX_PEEK_DEPTH) : next;
}

type ThreadLinkRoute =
  | { kind: "open"; threadId: string }
  | { kind: "peek"; threadId: string }
  | { kind: "close" }
  | { kind: "none" };

interface ThreadLinkRouteInput {
  threadId: string;
  intent: ThreadLinkIntent;
  isSelectable: (threadId: string) => boolean;
  stageThreadId: string | null;
  peeking: boolean;
}

export function routeThreadLink(input: ThreadLinkRouteInput): ThreadLinkRoute {
  const { threadId } = input;
  if (input.intent === "open" && input.isSelectable(threadId)) return { kind: "open", threadId };
  if (threadId === input.stageThreadId) return input.peeking ? { kind: "close" } : { kind: "none" };
  return { kind: "peek", threadId };
}

export function createThreadLookup(
  fetchThread: (threadId: string) => Promise<RenAgent | null>,
  available: (threadId: string) => boolean = () => true,
) {
  const entries = createByteLru<RenAgent | null>({ maxEntries: 128 });
  const [revision, changed] = createSignal(undefined, { equals: false });
  const inflight = new Set<string>();
  let generation = 0;

  const request = (threadId: string, refresh = false) => {
    if ((!refresh && entries.has(threadId)) || inflight.has(threadId) || !available(threadId))
      return;
    const current = generation;
    inflight.add(threadId);
    void fetchThread(threadId)
      .catch(() => (available(threadId) ? null : undefined))
      .then((thread) => {
        if (current !== generation) return;
        inflight.delete(threadId);
        if (thread === undefined) return;
        entries.set(threadId, thread);
        changed();
      });
  };

  const reset = () => {
    generation++;
    inflight.clear();
    entries.clear();
    changed();
  };

  const get = (threadId: string) => {
    revision();
    return entries.get(threadId);
  };

  return { get, request, reset };
}

export type ThreadLookup = StoreAccessors<ReturnType<typeof createThreadLookup>>;

export function previewConnectionNotice(state: DaemonConnState) {
  if (state === "connected") return null;
  return state === "error" ? t("chrome.errors.notConnected") : t("chrome.notice.reconnecting");
}

export function createPeekLookup(options: {
  missingId: Accessor<string | null>;
  open: Accessor<boolean>;
  connected: Accessor<boolean>;
  routed: Accessor<boolean>;
  offline: Accessor<string | null>;
  lookup: Accessor<ThreadLookup>;
}) {
  const awaitingPeer = createMemo(() =>
    Boolean(hostIdFromKey(options.missingId()) && !options.routed()),
  );
  const available = createMemo(() => options.connected() && !options.offline());
  createEffect(
    () => {
      const id = options.open() && options.missingId();
      if (!id || !available() || awaitingPeer()) return null;
      const lookup = options.lookup();
      lookup.get(id);
      return { id, lookup };
    },
    (request) => {
      if (request) untrack(() => request.lookup.request(request.id));
    },
  );
  return createMemo(() => {
    const id = options.missingId();
    return !!id && available() && (awaitingPeer() || options.lookup().get(id) === undefined);
  });
}

export function createThreadPeek() {
  const [stack, setStack] = createSignal<readonly PeekEntry[]>([]);
  const [timeline, setTimeline] = createSignal<{ atBottom: Accessor<boolean> } | null>(null);
  const [readyThreadId, setReadyThreadId] = createSignal<string | null>(null);
  const [panel, setPanel] = createSignal<HTMLElement>();
  const [promoting, setPromoting] = createSignal(false);
  const [exitVariant, setExitVariant] = createSignal<DialogExitVariant>("dismiss");
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  let openerEl: HTMLElement | null = null;
  const entry = createMemo(() => stack().at(-1) ?? null);
  const presentedTargetId = createMemo<string | null>((last = null) => {
    const current = entry();
    if (!current) return panel() ? last : null;
    return current.kind === "thread" ? current.threadId : current.parentThreadId;
  });
  const previousEntry = createMemo(() => stack().at(-2) ?? null);
  const open = () => stack().length > 0;
  const threadId = createMemo(() => {
    const top = entry();
    return top?.kind === "thread" ? top.threadId : null;
  });
  const previousThreadId = createMemo(() => {
    const prev = previousEntry();
    return prev?.kind === "thread" ? prev.threadId : null;
  });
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

  onCleanup(() => cancelFrame?.());

  const pushEntry = (
    nextEntry: PeekEntry,
    byKeyboard = false,
    returnFocusEl: HTMLElement | null = null,
  ) => {
    cancelPromote();
    setExitVariant("dismiss");
    if (stack().length === 0) {
      setOpenedByKeyboard(byKeyboard);
      openerEl = returnFocusEl;
    }
    setStack((prev) => (prev.length > 0 ? pushPeekEntry(prev, nextEntry) : [nextEntry]));
  };

  const peek = (id: string, byKeyboard = false, returnFocusEl: HTMLElement | null = null) =>
    pushEntry({ kind: "thread", threadId: id }, byKeyboard, returnFocusEl);

  const peekHarness = (
    parentThreadId: string,
    subagentId: string,
    byKeyboard = false,
    returnFocusEl: HTMLElement | null = null,
  ) => pushEntry({ kind: "harness", parentThreadId, subagentId }, byKeyboard, returnFocusEl);

  const stepHarness = (parentThreadId: string, subagentId: string, byKeyboard = false) => {
    const nextEntry: PeekEntry = { kind: "harness", parentThreadId, subagentId };
    cancelPromote();
    setExitVariant("dismiss");
    if (stack().length === 0) {
      setOpenedByKeyboard(byKeyboard);
      openerEl = null;
    }
    setStack((prev) =>
      prev.at(-1)?.kind === "harness" ? [...prev.slice(0, -1), nextEntry] : [nextEntry],
    );
  };

  const back = () => {
    cancelPromote();
    setExitVariant("dismiss");
    setStack((prev) => prev.slice(0, -1));
  };
  const close = (variant: DialogExitVariant = "dismiss") => {
    cancelPromote();
    setExitVariant(variant);
    setStack([]);
  };
  const promote = (commit: () => void, land?: () => void): boolean => {
    if (stack().length === 0) {
      cancelPromote();
      setExitVariant("dismiss");
      commit();
      land?.();
      return true;
    }
    if (cancelFrame) return false;
    const token = ++generation;
    try {
      setPromoting(true);
      commit();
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
      atBottom: readyThreadId() === id && Boolean(timeline()?.atBottom()),
      topmost: Boolean(el) && topModalPanel() === el,
    };
  };

  return {
    open,
    entry,
    presentedTargetId,
    previousEntry,
    threadId,
    previousThreadId,
    depth,
    promoting,
    exitVariant,
    openedByKeyboard,
    returnFocusEl: () => openerEl,
    restoreFocus,
    peek,
    peekHarness,
    stepHarness,
    back,
    close,
    promote,
    presence,
    panel,
    setTimeline,
    setReadyThreadId,
    setPanel,
  };
}

export type ThreadPeek = StoreAccessors<ReturnType<typeof createThreadPeek>>;
