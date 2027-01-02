import { asRecord } from "@ren/protocol/ren/records";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import {
  FULLSCREEN_DISPLAY_QUERY,
  isPhoneViewport,
  isStandaloneApp,
  PHONE_MEDIA_QUERY,
  subscribeMediaQuery,
} from "../platform/media";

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
  boundary?: boolean;
}

const DRAFT_HISTORY_STATE = { renView: "draft" };
const MAX_HISTORY_ENTRIES = 100;
const FALLBACK_BROWSER_HISTORY_SLOTS = 50;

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
  return {
    session: raw.session,
    entryId: raw.entryId,
    slot: raw.slot,
    ...(raw.boundary === true ? { boundary: true } : {}),
  };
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
  return (
    a.session === b.session &&
    a.entryId === b.entryId &&
    a.slot === b.slot &&
    Boolean(a.boundary) === Boolean(b.boundary)
  );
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

function findLastSlotIndex(list: readonly HistoryEntry[], slot: number): number {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.slot === slot) return i;
  }
  return -1;
}

export function createThreadRouter(options: ThreadRouterOptions) {
  const sessionId = createSessionId();
  const [entries, setEntries] = createSignal<readonly HistoryEntry[]>([]);
  const [index, setIndex] = createSignal(-1);
  let latestEntries: readonly HistoryEntry[] = [];
  let latestIndex = -1;
  let nextEntryId = 0;
  let browserSlot = 0;
  let hasBrowserHistory = false;
  let staleNativeForwardSlot: number | null = null;
  let pendingSlots: number[] = [];

  const commitEntries = (next: readonly HistoryEntry[]) => {
    latestEntries = next;
    setEntries(next);
  };

  const commitIndex = (next: number) => {
    latestIndex = next;
    setIndex(next);
  };

  const createEntry = (threadId: string | null, slot: number): HistoryEntry => ({
    id: ++nextEntryId,
    threadId,
    slot,
  });

  const metaFor = (entry: HistoryEntry): RenHistoryState | null =>
    hasBrowserHistory ? { session: sessionId, entryId: entry.id, slot: entry.slot } : null;

  const readCurrent = () => readThreadRoute(window.location.search, window.history.state);
  const usesBrowserPush = () =>
    typeof window.history.pushState === "function" && !isPhoneViewport() && !isStandaloneApp();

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

  const establishDesktopBoundary = (): readonly HistoryEntry[] => {
    if (hasBrowserHistory || !usesBrowserPush()) return latestEntries;
    const list = latestEntries;
    const cur = latestIndex;
    const current = cur >= 0 ? list[cur] : undefined;
    if (!current) return list;
    const existingMeta = readRenHistoryState(window.history.state);
    hasBrowserHistory = true;
    if (existingMeta && !existingMeta.boundary) {
      const slotShift = existingMeta.slot - current.slot;
      const shifted =
        slotShift === 0 ? list : list.map((entry) => ({ ...entry, slot: entry.slot + slotShift }));
      browserSlot = existingMeta.slot;
      commitEntries(shifted);
      const updatedCurrent = shifted[cur];
      if (updatedCurrent) syncBrowser(updatedCurrent.threadId, "replace", metaFor(updatedCurrent));
      return shifted;
    }
    const boundarySlot = existingMeta?.boundary ? existingMeta.slot : 0;
    const startSlot = boundarySlot + 1;
    const slotShift = startSlot - current.slot;
    const shifted =
      slotShift === 0 ? list : list.map((entry) => ({ ...entry, slot: entry.slot + slotShift }));
    browserSlot = startSlot;
    commitEntries(shifted);
    const updatedCurrent = shifted[cur];
    if (!updatedCurrent) return shifted;
    const url = buildThreadUrl(window.location, updatedCurrent.threadId);
    window.history.replaceState(
      buildBrowserState(updatedCurrent.threadId, {
        session: sessionId,
        entryId: 0,
        slot: boundarySlot,
        boundary: true,
      }),
      "",
      url,
    );
    window.history.pushState(
      buildBrowserState(updatedCurrent.threadId, metaFor(updatedCurrent)),
      "",
      url,
    );
    return shifted;
  };

  createEffect(initial, (target) => {
    if (!target) return;
    untrack(() => {
      pendingSlots = [];
      staleNativeForwardSlot = null;
      const existingMeta = readRenHistoryState(window.history.state);
      if (existingMeta && !existingMeta.boundary) {
        hasBrowserHistory = true;
        const entry0 = createEntry(target.id, existingMeta.slot);
        browserSlot = existingMeta.slot;
        commitEntries([entry0]);
        commitIndex(0);
        applyView(target.id, target.route.threadId !== null);
        syncBrowser(target.id, "replace", metaFor(entry0));
        return;
      }
      if (usesBrowserPush()) {
        hasBrowserHistory = true;
        const boundarySlot = existingMeta?.boundary ? existingMeta.slot : 0;
        const startSlot = boundarySlot + 1;
        const entry0 = createEntry(target.id, startSlot);
        browserSlot = startSlot;
        commitEntries([entry0]);
        commitIndex(0);
        applyView(target.id, target.route.threadId !== null);
        const url = buildThreadUrl(window.location, target.id);
        window.history.replaceState(
          buildBrowserState(target.id, {
            session: sessionId,
            entryId: 0,
            slot: boundarySlot,
            boundary: true,
          }),
          "",
          url,
        );
        window.history.pushState(buildBrowserState(target.id, metaFor(entry0)), "", url);
        return;
      }
      hasBrowserHistory = false;
      browserSlot = 0;
      commitEntries([createEntry(target.id, 0)]);
      commitIndex(0);
      applyView(target.id, target.route.threadId !== null);
      syncBrowser(target.id, "replace");
    });
  });

  createEffect(
    () => (settled() && options.ready() ? options.currentThreadId() : undefined),
    (id) => {
      if (id === undefined) return;
      untrack(() => {
        const list = latestEntries;
        const cur = latestIndex;
        const entry = cur >= 0 ? list[cur] : undefined;
        if (!entry) {
          syncBrowser(id, "replace");
          return;
        }
        if (entry.threadId !== id) {
          const next = list.slice();
          const updated = { ...entry, threadId: id };
          next[cur] = updated;
          commitEntries(next);
          if (pendingSlots.length === 0) syncBrowser(id, "replace", metaFor(updated));
          return;
        }
        if (pendingSlots.length === 0) syncBrowser(id, "replace", metaFor(entry));
      });
    },
  );

  const findTargetIndex = (
    direction: -1 | 1,
    list: readonly HistoryEntry[],
    cur: number,
  ): number => {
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
      const list = entries();
      const i = findTargetIndex(-1, list, index());
      const entry = i >= 0 ? list[i] : undefined;
      return entry ? toDestination(entry.threadId) : null;
    },
    { equals: sameDestination },
  );

  const forwardTarget = createMemo<HistoryDestination | null>(
    () => {
      const list = entries();
      const i = findTargetIndex(1, list, index());
      const entry = i >= 0 ? list[i] : undefined;
      return entry ? toDestination(entry.threadId) : null;
    },
    { equals: sameDestination },
  );

  const canGoBack = createMemo(() => backTarget() !== null);
  const canGoForward = createMemo(() => forwardTarget() !== null);

  const step = (direction: -1 | 1): boolean => {
    const list = latestEntries;
    const targetIdx = untrack(() => findTargetIndex(direction, list, latestIndex));
    if (targetIdx < 0) return false;
    const target = list[targetIdx];
    if (!target) return false;
    const delta = target.slot - browserSlot;
    commitIndex(targetIdx);
    browserSlot = target.slot;
    applyView(target.threadId, false);
    if (delta !== 0 && typeof window.history.go === "function") {
      pendingSlots.push(target.slot);
      window.history.go(delta);
    } else if (pendingSlots.length === 0) {
      syncBrowser(target.threadId, "replace", metaFor(target));
      if (staleNativeForwardSlot !== null && browserSlot >= staleNativeForwardSlot) {
        flushStaleNativeForward();
      }
    }
    return true;
  };

  const foldEvictedSlots = (
    list: readonly HistoryEntry[],
    nextSlot: number,
  ): readonly HistoryEntry[] => {
    const historyLength = window.history.length;
    const retainedSlots =
      typeof historyLength === "number" && historyLength > 0
        ? historyLength
        : FALLBACK_BROWSER_HISTORY_SLOTS;
    const minSlot = nextSlot - (retainedSlots - 1);
    if (!list.some((entry) => entry.slot < minSlot)) return list;
    return list.map((entry) => (entry.slot < minSlot ? { ...entry, slot: minSlot } : entry));
  };

  const flushStaleNativeForward = (allowForwardRebase = true): readonly HistoryEntry[] => {
    if (staleNativeForwardSlot === null || !hasBrowserHistory || !usesBrowserPush()) {
      return latestEntries;
    }
    const list = latestEntries;
    const cur = latestIndex;
    const current = cur >= 0 ? list[cur] : undefined;
    if (!current || browserSlot < staleNativeForwardSlot || pendingSlots.length > 0) return list;
    const prev = cur > 0 ? list[cur - 1] : undefined;
    if (prev?.slot === browserSlot) {
      const nextSlot = browserSlot + 1;
      const shifted = list.map((entry, idx) => (idx >= cur ? { ...entry, slot: nextSlot } : entry));
      const updatedCurrent = shifted[cur];
      if (!updatedCurrent) return list;
      const prevUrl = buildThreadUrl(window.location, prev.threadId);
      window.history.replaceState(buildBrowserState(prev.threadId, metaFor(prev)), "", prevUrl);
      browserSlot = nextSlot;
      const currentUrl = buildThreadUrl(window.location, updatedCurrent.threadId);
      window.history.pushState(
        buildBrowserState(updatedCurrent.threadId, metaFor(updatedCurrent)),
        "",
        currentUrl,
      );
      const rebased = foldEvictedSlots(shifted, nextSlot);
      staleNativeForwardSlot = null;
      commitEntries(rebased);
      return rebased;
    }
    if (!allowForwardRebase) return list;
    const next = list[cur + 1];
    if (next?.slot === browserSlot) {
      const baseSlot = browserSlot;
      const nextSlot = baseSlot + 1;
      const shifted = list.map((entry, idx) => (idx > cur ? { ...entry, slot: nextSlot } : entry));
      const updatedNext = shifted[cur + 1];
      if (!updatedNext) return list;
      const currentUrl = buildThreadUrl(window.location, current.threadId);
      window.history.replaceState(
        buildBrowserState(current.threadId, metaFor(current)),
        "",
        currentUrl,
      );
      const nextUrl = buildThreadUrl(window.location, updatedNext.threadId);
      window.history.pushState(
        buildBrowserState(updatedNext.threadId, metaFor(updatedNext)),
        "",
        nextUrl,
      );
      const rebased = foldEvictedSlots(shifted, nextSlot);
      staleNativeForwardSlot = null;
      commitEntries(rebased);
      if (typeof window.history.go === "function") {
        pendingSlots.push(baseSlot);
        window.history.go(-1);
      } else {
        browserSlot = nextSlot;
      }
      return rebased;
    }
    return list;
  };

  const push = (threadId: string | null) => {
    pendingSlots = [];
    let list = latestEntries;
    const cur = latestIndex;
    const canPush = usesBrowserPush();
    if (cur < 0 || cur >= list.length) {
      syncBrowser(threadId, canPush ? "push" : "replace");
      return;
    }
    const current = list[cur];
    if (current?.threadId === threadId) {
      if (canPush && hasBrowserHistory && staleNativeForwardSlot !== null) {
        list = flushStaleNativeForward();
      }
      const updatedCurrent = list[cur];
      if (updatedCurrent) syncBrowser(threadId, "replace", metaFor(updatedCurrent));
      return;
    }
    if (canPush) {
      if (!hasBrowserHistory) list = establishDesktopBoundary();
      else if (staleNativeForwardSlot !== null) list = flushStaleNativeForward(false);
    }
    const discardedNativeForward =
      hasBrowserHistory && list.slice(cur + 1).some((entry) => entry.slot > browserSlot);
    const base = list.slice(0, cur + 1);
    const nextSlot = canPush ? browserSlot + 1 : browserSlot;
    const trimmed =
      base.length >= MAX_HISTORY_ENTRIES ? base.slice(base.length - MAX_HISTORY_ENTRIES + 1) : base;
    const nextIndex = trimmed.length;
    const nextEntry = createEntry(threadId, nextSlot);
    browserSlot = nextSlot;
    syncBrowser(threadId, canPush ? "push" : "replace", metaFor(nextEntry));
    if (canPush) {
      staleNativeForwardSlot = null;
    } else if (discardedNativeForward) {
      staleNativeForwardSlot =
        staleNativeForwardSlot === null
          ? browserSlot
          : Math.min(staleNativeForwardSlot, browserSlot);
    }
    const rebased = canPush ? foldEvictedSlots(trimmed, nextSlot) : trimmed;
    commitEntries([...rebased, nextEntry]);
    commitIndex(nextIndex);
  };

  const applyMatchedEntry = (
    list: readonly HistoryEntry[],
    matchedIdx: number,
    resolvedId: string | null,
    clearSelection: boolean,
  ) => {
    const matched = list[matchedIdx];
    if (!matched) return;
    const updated =
      matched.threadId !== resolvedId || matched.slot !== browserSlot
        ? { ...matched, threadId: resolvedId, slot: browserSlot }
        : matched;
    if (updated !== matched) {
      const next = list.slice();
      next[matchedIdx] = updated;
      commitEntries(next);
    }
    commitIndex(matchedIdx);
    applyView(resolvedId, clearSelection);
    syncBrowser(resolvedId, "replace", metaFor(updated));
  };

  const insertEntryForSlot = (
    list: readonly HistoryEntry[],
    targetSlot: number,
    resolvedId: string | null,
    clearSelection: boolean,
  ) => {
    const inserted = createEntry(resolvedId, targetSlot);
    const insertIdx = list.findIndex((entry) => entry.slot > targetSlot);
    const next = list.slice();
    const finalIdx = insertIdx >= 0 ? insertIdx : next.length;
    next.splice(finalIdx, 0, inserted);
    const trimmed =
      next.length > MAX_HISTORY_ENTRIES
        ? finalIdx === 0
          ? next.slice(0, MAX_HISTORY_ENTRIES)
          : next.slice(next.length - MAX_HISTORY_ENTRIES)
        : next;
    const nextIdx = trimmed.findIndex((entry) => entry.id === inserted.id);
    commitEntries(trimmed);
    commitIndex(nextIdx >= 0 ? nextIdx : 0);
    applyView(resolvedId, clearSelection);
    syncBrowser(resolvedId, "replace", metaFor(inserted));
  };

  const reconcilePendingPop = (meta: RenHistoryState | null): boolean => {
    if (meta?.boundary) {
      pendingSlots = [];
      return false;
    }
    const expectedSlot = pendingSlots[0];
    if (meta?.session === sessionId && meta.slot === expectedSlot) {
      pendingSlots.shift();
      if (pendingSlots.length > 0) return true;
      const current = latestEntries[latestIndex];
      if (!current) return true;
      const targetMeta = metaFor(current);
      const url = buildThreadUrl(window.location, current.threadId);
      const urlChanged =
        url !== `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (urlChanged || !sameRenHistory(meta, targetMeta)) {
        syncBrowser(current.threadId, "replace", targetMeta);
      }
      if (staleNativeForwardSlot !== null && browserSlot >= staleNativeForwardSlot) {
        flushStaleNativeForward();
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

    const list = latestEntries;
    const cur = latestIndex;

    if (meta?.boundary) {
      const current = cur >= 0 ? list[cur] : list[0];
      if (current && typeof window.history.go === "function") {
        const bounceDelta = Math.max(1, current.slot - meta.slot);
        browserSlot = current.slot;
        pendingSlots.push(current.slot);
        window.history.go(bounceDelta);
      }
      return;
    }

    const route = readCurrent();
    const resolvedId = resolveRoute(route);
    const clearSelection = route.threadId !== null;

    if (meta?.session === sessionId) {
      const byId = list.findIndex((entry) => entry.id === meta.entryId);
      const matchedIdx = byId >= 0 ? byId : findLastSlotIndex(list, meta.slot);
      if (matchedIdx >= 0) {
        browserSlot = meta.slot;
        applyMatchedEntry(list, matchedIdx, resolvedId, clearSelection);
        if (staleNativeForwardSlot !== null && browserSlot >= staleNativeForwardSlot) {
          flushStaleNativeForward();
        }
        return;
      }
      if (staleNativeForwardSlot !== null && meta.slot > staleNativeForwardSlot) {
        const current = cur >= 0 ? list[cur] : list[0];
        if (current && typeof window.history.go === "function") {
          const bounceDelta = current.slot - meta.slot;
          if (bounceDelta !== 0) {
            browserSlot = current.slot;
            pendingSlots.push(current.slot);
            window.history.go(bounceDelta);
            return;
          }
        }
      }
    }

    if (meta && !meta.boundary) {
      hasBrowserHistory = true;
      browserSlot = meta.slot;
      const existingIdx = findLastSlotIndex(list, meta.slot);
      if (existingIdx >= 0) {
        applyMatchedEntry(list, existingIdx, resolvedId, clearSelection);
        return;
      }
      insertEntryForSlot(list, meta.slot, resolvedId, clearSelection);
      return;
    }

    const prevSlot = (list[0]?.slot ?? browserSlot) - 1;
    browserSlot = prevSlot;
    insertEntryForSlot(list, prevSlot, resolvedId, clearSelection);
  };

  const syncDesktopHistory = () => {
    if (!hasBrowserHistory) {
      establishDesktopBoundary();
      return;
    }
    flushStaleNativeForward();
  };

  const stopPhoneMedia = subscribeMediaQuery(PHONE_MEDIA_QUERY, (mobile) => {
    if (!mobile) syncDesktopHistory();
  });
  const stopFullscreenMedia = subscribeMediaQuery(FULLSCREEN_DISPLAY_QUERY, (fullscreen) => {
    if (!fullscreen) syncDesktopHistory();
  });
  window.addEventListener("popstate", onPopState);
  onCleanup(() => {
    stopPhoneMedia();
    stopFullscreenMedia();
    window.removeEventListener("popstate", onPopState);
  });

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
