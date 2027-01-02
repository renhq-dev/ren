import { asRecord } from "@ren/protocol/ren/records";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { isPhoneViewport, isStandaloneApp } from "../platform/media";

interface UrlParts {
  pathname: string;
  search: string;
  hash: string;
}

type HistoryMode = "push" | "replace";

export type HistoryDestination = { kind: "thread"; threadId: string } | { kind: "draft" };

interface HistoryEntry {
  id: number;
  threadId: string | null;
  slot: number;
}

interface RenHistoryState {
  session: string;
  entryId: number;
  slot: number;
}

const DRAFT_HISTORY_STATE = { renView: "draft" };
const MAX_HISTORY_ENTRIES = 100;

let nextRouterSession = 0;

function createSessionId(): string {
  nextRouterSession += 1;
  return `${Date.now().toString(36)}-${nextRouterSession}`;
}

export function parseThreadIdFromSearch(search: string): string | null {
  return new URLSearchParams(search).get("thread")?.trim() || null;
}

export function buildThreadUrl(location: UrlParts, threadId: string | null): string {
  const params = new URLSearchParams(location.search);
  if (threadId) params.set("thread", threadId);
  else params.delete("thread");
  const query = params.toString();
  return `${location.pathname}${query ? `?${query}` : ""}${location.hash}`;
}

function isDraftHistoryState(state: unknown): boolean {
  return asRecord(state)?.renView === DRAFT_HISTORY_STATE.renView;
}

function readRenHistoryState(state: unknown): RenHistoryState | null {
  const raw = asRecord(asRecord(state)?.renHistory);
  if (!raw) return null;
  if (
    typeof raw.session !== "string" ||
    typeof raw.entryId !== "number" ||
    typeof raw.slot !== "number"
  ) {
    return null;
  }
  return { session: raw.session, entryId: raw.entryId, slot: raw.slot };
}

function buildBrowserState(
  threadId: string | null,
  meta: RenHistoryState | null,
): Record<string, unknown> | null {
  if (!meta) return threadId ? null : DRAFT_HISTORY_STATE;
  return threadId ? { renHistory: meta } : { ...DRAFT_HISTORY_STATE, renHistory: meta };
}

function sameRenHistory(a: RenHistoryState | null, b: RenHistoryState | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.session === b.session && a.entryId === b.entryId && a.slot === b.slot;
}

export function planHistorySync(
  location: UrlParts,
  currentState: unknown,
  threadId: string | null,
  mode: HistoryMode,
): { mode: HistoryMode; url: string; state: typeof DRAFT_HISTORY_STATE | null } | null {
  const url = buildThreadUrl(location, threadId);
  const state = threadId ? null : DRAFT_HISTORY_STATE;
  if (url !== `${location.pathname}${location.search}${location.hash}`) return { mode, url, state };
  if (isDraftHistoryState(currentState) === (state !== null)) return null;
  return { mode: "replace", url, state };
}

interface ThreadRoute {
  threadId: string | null;
  isDraft: boolean;
}

export function readThreadRoute(search: string, historyState: unknown): ThreadRoute {
  const threadId = parseThreadIdFromSearch(search);
  return { threadId, isDraft: !threadId && isDraftHistoryState(historyState) };
}

interface ThreadRouterOptions {
  ready: () => boolean;
  currentThreadId: () => string | null;
  isSelectable: (threadId: string) => boolean;
  fallbackId: () => string | null;
  showThread: (threadId: string) => void;
  showDraft: (options?: { clearSelection?: boolean }) => void;
}

function toDestination(threadId: string | null): HistoryDestination {
  return threadId !== null ? { kind: "thread", threadId } : { kind: "draft" };
}

function sameDestination(a: HistoryDestination | null, b: HistoryDestination | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === "draft" || (b.kind === "thread" && a.threadId === b.threadId);
}

export function createThreadRouter(options: ThreadRouterOptions) {
  const sessionId = createSessionId();
  const [entries, setEntries] = createSignal<readonly HistoryEntry[]>([]);
  const [index, setIndex] = createSignal(-1);
  let nextEntryId = 0;
  let browserSlot = 0;
  let pendingSlots: number[] = [];

  const createEntry = (threadId: string | null, slot: number): HistoryEntry => ({
    id: ++nextEntryId,
    threadId,
    slot,
  });

  const metaFor = (entry: HistoryEntry): RenHistoryState | null =>
    entry.slot > 0 && usesBrowserPush()
      ? { session: sessionId, entryId: entry.id, slot: entry.slot }
      : null;

  const readCurrent = () => readThreadRoute(window.location.search, window.history.state);
  const usesBrowserPush = () => !isPhoneViewport() && !isStandaloneApp();

  const syncBrowser = (
    threadId: string | null,
    mode: HistoryMode,
    meta: RenHistoryState | null = null,
  ) => {
    const plan = planHistorySync(window.location, window.history.state, threadId, mode);
    const currentMeta = readRenHistoryState(window.history.state);
    if (plan) {
      const state = buildBrowserState(threadId, meta);
      if (plan.mode === "push") window.history.pushState(state, "", plan.url);
      else window.history.replaceState(state, "", plan.url);
      return;
    }
    if (meta && !sameRenHistory(currentMeta, meta)) {
      const url = buildThreadUrl(window.location, threadId);
      window.history.replaceState(buildBrowserState(threadId, meta), "", url);
    }
  };

  const resolveRoute = ({ threadId, isDraft }: ThreadRoute) =>
    threadId !== null
      ? options.isSelectable(threadId)
        ? threadId
        : null
      : isDraft
        ? null
        : options.fallbackId();

  const applyView = (id: string | null, clearSelection: boolean) => {
    if (id) options.showThread(id);
    else options.showDraft({ clearSelection });
  };

  const initial = createMemo<{ route: ThreadRoute; id: string | null } | null>((prev) => {
    if (prev || !options.ready()) return prev ?? null;
    const route = readCurrent();
    return { route, id: resolveRoute(route) };
  });

  const settled = createMemo<boolean>(
    (done = false) => done || initial()?.id === options.currentThreadId(),
  );

  createEffect(initial, (target) => {
    if (!target) return;
    untrack(() => {
      browserSlot = 0;
      pendingSlots = [];
      setEntries([createEntry(target.id, 0)]);
      setIndex(0);
      applyView(target.id, target.route.threadId !== null);
      syncBrowser(target.id, "replace");
    });
  });

  createEffect(
    () => (settled() && options.ready() ? options.currentThreadId() : undefined),
    (id) => {
      if (id === undefined) return;
      untrack(() => {
        const list = entries();
        const cur = index();
        const entry = cur >= 0 ? list[cur] : undefined;
        if (!entry) {
          syncBrowser(id, "replace");
          return;
        }
        if (entry.threadId !== id) {
          const next = list.slice();
          const updated = { ...entry, threadId: id };
          next[cur] = updated;
          setEntries(next);
          if (pendingSlots.length === 0) syncBrowser(id, "replace", metaFor(updated));
          return;
        }
        if (pendingSlots.length === 0) syncBrowser(id, "replace", metaFor(entry));
      });
    },
  );

  const findTargetIndex = (direction: -1 | 1): number => {
    const list = entries();
    const cur = index();
    if (cur < 0 || cur >= list.length) return -1;
    const currentId = options.currentThreadId();
    for (let i = cur + direction; i >= 0 && i < list.length; i += direction) {
      const candidate = list[i];
      if (!candidate) continue;
      if (candidate.threadId === currentId) continue;
      if (candidate.threadId === null || options.isSelectable(candidate.threadId)) return i;
    }
    return -1;
  };

  const backTarget = createMemo<HistoryDestination | null>(
    () => {
      const i = findTargetIndex(-1);
      const entry = i >= 0 ? entries()[i] : undefined;
      return entry ? toDestination(entry.threadId) : null;
    },
    { equals: sameDestination },
  );

  const forwardTarget = createMemo<HistoryDestination | null>(
    () => {
      const i = findTargetIndex(1);
      const entry = i >= 0 ? entries()[i] : undefined;
      return entry ? toDestination(entry.threadId) : null;
    },
    { equals: sameDestination },
  );

  const canGoBack = createMemo(() => backTarget() !== null);
  const canGoForward = createMemo(() => forwardTarget() !== null);

  const step = (direction: -1 | 1): boolean => {
    const targetIdx = untrack(() => findTargetIndex(direction));
    if (targetIdx < 0) return false;
    const list = untrack(entries);
    const target = list[targetIdx];
    if (!target) return false;
    const delta = target.slot - browserSlot;
    setIndex(targetIdx);
    browserSlot = target.slot;
    applyView(target.threadId, false);
    if (delta !== 0 && typeof window.history.go === "function") {
      pendingSlots.push(target.slot);
      window.history.go(delta);
    } else {
      syncBrowser(target.threadId, "replace", metaFor(target));
    }
    return true;
  };

  const push = (threadId: string | null) => {
    pendingSlots = [];
    const list = untrack(entries);
    const cur = untrack(index);
    const canPush = usesBrowserPush();
    if (cur < 0 || cur >= list.length) {
      syncBrowser(threadId, canPush ? "push" : "replace");
      return;
    }
    const current = list[cur];
    if (current?.threadId === threadId) {
      syncBrowser(threadId, "replace", metaFor(current));
      return;
    }
    const base = list.slice(0, cur + 1);
    const nextSlot = canPush ? browserSlot + 1 : browserSlot;
    const trimmed =
      base.length >= MAX_HISTORY_ENTRIES ? base.slice(base.length - MAX_HISTORY_ENTRIES + 1) : base;
    const nextIndex = trimmed.length;
    const nextEntry = createEntry(threadId, nextSlot);
    setEntries([...trimmed, nextEntry]);
    setIndex(nextIndex);
    browserSlot = nextSlot;
    const meta = canPush ? { session: sessionId, entryId: nextEntry.id, slot: nextSlot } : null;
    syncBrowser(threadId, canPush ? "push" : "replace", meta);
  };

  const reconcilePendingPop = (meta: RenHistoryState | null): boolean => {
    const expectedSlot = pendingSlots[0];
    if (meta?.session === sessionId && meta.slot === expectedSlot) {
      pendingSlots.shift();
      if (pendingSlots.length > 0) return true;
      const current = entries()[index()];
      if (!current) return true;
      const url = buildThreadUrl(window.location, current.threadId);
      if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        syncBrowser(current.threadId, "replace", metaFor(current));
      }
      return true;
    }
    if (!meta && expectedSlot === 0) {
      pendingSlots.shift();
      if (pendingSlots.length === 0) {
        const current = entries()[index()];
        if (current) syncBrowser(current.threadId, "replace");
      }
      return true;
    }
    pendingSlots = [];
    return false;
  };

  const onPopState = () => {
    if (!initial()) return;
    const meta = readRenHistoryState(window.history.state);
    if (pendingSlots.length > 0 && reconcilePendingPop(meta)) return;

    const route = readCurrent();
    const resolvedId = resolveRoute(route);
    const list = untrack(entries);

    if (meta?.session === sessionId) {
      browserSlot = meta.slot;
      const matchedIdx = list.findIndex((entry) => entry.id === meta.entryId);
      const matched = matchedIdx >= 0 ? list[matchedIdx] : undefined;
      if (matched) {
        const updated =
          matched.threadId !== resolvedId ? { ...matched, threadId: resolvedId } : matched;
        if (updated !== matched) {
          const next = list.slice();
          next[matchedIdx] = updated;
          setEntries(next);
        }
        setIndex(matchedIdx);
        applyView(resolvedId, route.threadId !== null);
        syncBrowser(resolvedId, "replace", metaFor(updated));
        return;
      }
    }

    const first = list[0];
    if (
      first?.slot === 0 &&
      browserSlot > 0 &&
      (route.threadId === first.threadId || (route.threadId === null && first.threadId === null))
    ) {
      browserSlot = 0;
      if (first.threadId !== resolvedId) {
        const next = list.slice();
        next[0] = { ...first, threadId: resolvedId };
        setEntries(next);
      }
      setIndex(0);
      applyView(resolvedId, route.threadId !== null);
      syncBrowser(resolvedId, "replace");
      return;
    }

    const prevSlot = (list[0]?.slot ?? browserSlot) - 1;
    browserSlot = prevSlot;
    setEntries([createEntry(resolvedId, prevSlot), ...list].slice(0, MAX_HISTORY_ENTRIES));
    setIndex(0);
    applyView(resolvedId, route.threadId !== null);
    syncBrowser(resolvedId, "replace");
  };

  window.addEventListener("popstate", onPopState);
  onCleanup(() => window.removeEventListener("popstate", onPopState));

  return {
    settled,
    push,
    backTarget,
    forwardTarget,
    canGoBack,
    canGoForward,
    goBack: () => step(-1),
    goForward: () => step(1),
  };
}
