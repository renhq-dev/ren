import { asRecord } from "@ren/protocol/ren/records";
import { createEffect, createMemo, onCleanup, untrack } from "solid-js";
import { isPhoneViewport, isStandaloneApp } from "../platform/media";

interface UrlParts {
  pathname: string;
  search: string;
  hash: string;
}

type HistoryMode = "push" | "replace";

const DRAFT_HISTORY_STATE = { renView: "draft" };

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

export function createThreadRouter(options: ThreadRouterOptions) {
  const readCurrent = () => readThreadRoute(window.location.search, window.history.state);

  const sync = (threadId: string | null, mode: HistoryMode) => {
    const plan = planHistorySync(window.location, window.history.state, threadId, mode);
    if (plan?.mode === "push") window.history.pushState(plan.state, "", plan.url);
    else if (plan) window.history.replaceState(plan.state, "", plan.url);
  };

  const resolveRoute = ({ threadId, isDraft }: ThreadRoute) =>
    threadId !== null
      ? options.isSelectable(threadId)
        ? threadId
        : null
      : isDraft
        ? null
        : options.fallbackId();
  const apply = (route: ThreadRoute, id = resolveRoute(route)) => {
    if (id) options.showThread(id);
    else options.showDraft({ clearSelection: route.threadId !== null });
    sync(id, "replace");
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
    if (target) untrack(() => apply(target.route, target.id));
  });
  createEffect(
    () => (settled() && options.ready() ? options.currentThreadId() : undefined),
    (id) => {
      if (id !== undefined) sync(id, "replace");
    },
  );

  const onPopState = () => {
    if (initial()) apply(readCurrent());
  };
  window.addEventListener("popstate", onPopState);
  onCleanup(() => window.removeEventListener("popstate", onPopState));

  return {
    settled,
    push: (threadId: string | null) => {
      sync(threadId, isPhoneViewport() || isStandaloneApp() ? "replace" : "push");
    },
  };
}
