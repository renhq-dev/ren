import { createMemo, type Accessor } from "solid-js";
import { hostIdFromKey } from "../daemon/hostRef";
import { i18n } from "../i18n/runtime";
import { createFrozenSection, createOpenSnapshot, joinResetKey } from "../interaction/stableOrder";
import { createDelayedPending, SLOW_LOADING_DELAY_MS } from "../pending";
import { isPrWatchWork, withoutPrWatchWork } from "../prWatch/prWatchDetails";
import type { PrWatchStore } from "../prWatch/prWatchStore";
import type { SidebarNode } from "../sidebar/sidebar";
import { swarmWorkRunId, workflowWorkRunId } from "./activeWork";
import { refreshPinnedSubagentEntries } from "./subagentTree";
import type { ThreadActivityStore } from "./threadActivity";

export interface SidebarRunCoverage {
  pending: (hostId?: string | null) => boolean;
  knownIds: () => ReadonlySet<string>;
}

export function createSidebarActivity(options: {
  threadId: Accessor<string | null>;
  activity: Accessor<Pick<ThreadActivityStore, "subagentTree" | "bgItems" | "bgKnown">>;
  hasBackgroundWork: Accessor<boolean>;
  workflows?: Accessor<SidebarRunCoverage | null> | undefined;
  swarms?: Accessor<SidebarRunCoverage | null> | undefined;
  siblings: Accessor<readonly SidebarNode[]>;
  prWatch: Accessor<PrWatchStore | null>;
  popoverFrozen: Accessor<boolean>;
  stabilizeDynamic: Accessor<boolean>;
  resetKey: Accessor<string>;
}) {
  const { threadId, activity, prWatch, popoverFrozen, stabilizeDynamic, resetKey } = options;
  const siblings = createFrozenSection(
    options.siblings,
    (n) => n.thread.id,
    stabilizeDynamic,
    resetKey,
  );
  const tree = createMemo(() => (threadId() ? activity().subagentTree?.() : null));
  const hasSubagentTree = createOpenSnapshot(
    () => Boolean(tree()?.hasTree),
    stabilizeDynamic,
    resetKey,
  );
  const active = createFrozenSection(
    () => tree()?.activeEntries ?? [],
    (entry) => entry.key,
    stabilizeDynamic,
    resetKey,
  );
  const activeTreeEntries = createMemo(() => {
    const pinned = active.items();
    const current = tree();
    if (!stabilizeDynamic() || !current) return pinned;
    return refreshPinnedSubagentEntries(pinned, current.completedEntries);
  });
  const completed = createFrozenSection(
    () => tree()?.completedEntries ?? [],
    (entry) => entry.key,
    stabilizeDynamic,
    resetKey,
  );

  const prLoaded = createMemo(() => {
    const id = threadId();
    return Boolean(id && prWatch()?.hostState(hostIdFromKey(id)));
  });
  const runsPending = (host: string | null) => {
    const wf = options.workflows?.() ?? null;
    const sw = options.swarms?.() ?? null;
    if (wf?.pending(host) || sw?.pending(host)) return true;
    const items = activity().bgItems();
    if (
      wf?.pending() &&
      items.some((item) => {
        const runId = workflowWorkRunId(item);
        return runId !== null && !wf.knownIds().has(runId);
      })
    )
      return true;
    if (
      sw?.pending() &&
      items.some((item) => {
        const runId = swarmWorkRunId(item);
        return runId !== null && !sw.knownIds().has(runId);
      })
    )
      return true;
    return false;
  };
  const initialActivity = createMemo(() => {
    const id = threadId();
    if (!id) return () => true;
    const host = hostIdFromKey(id);
    const pending = createMemo(
      () =>
        runsPending(host) ||
        (options.hasBackgroundWork() && !activity().bgKnown()) ||
        (!prLoaded() && activity().bgItems().some(isPrWatchWork)),
    );
    const stalled = createDelayedPending(pending, SLOW_LOADING_DELAY_MS);
    return createMemo<boolean>((shown) => shown || !pending() || stalled());
  });
  const ready = () => initialActivity()();
  const prs = createFrozenSection(
    createMemo(() => {
      const id = threadId();
      return id ? (prWatch()?.watchedPrs(id, i18n()) ?? []) : [];
    }),
    (row) => row.key,
    popoverFrozen,
    () => joinResetKey(resetKey(), prLoaded()),
  );
  const isReplacedMonitor = (item: { id: string }) => {
    const wfRunId = workflowWorkRunId(item);
    if (wfRunId !== null) {
      const wf = options.workflows?.() ?? null;
      return !wf || !ready() || wf.knownIds().has(wfRunId);
    }
    const swRunId = swarmWorkRunId(item);
    if (swRunId !== null) {
      const sw = options.swarms?.() ?? null;
      return !sw || !ready() || sw.knownIds().has(swRunId);
    }
    return false;
  };
  const backgroundFrozen = createFrozenSection(
    () => {
      if (!threadId()) return [];
      const items = withoutPrWatchWork(activity().bgItems(), prs.live());
      return prLoaded() ? items : items.filter((item) => !isPrWatchWork(item));
    },
    (item) => item.id,
    popoverFrozen,
    () => joinResetKey(resetKey(), activity().bgKnown(), ready()),
  );
  const backgroundItems = createMemo(() =>
    backgroundFrozen.items().filter((item) => !isReplacedMonitor(item)),
  );
  const backgroundSettledKeys = createMemo(() => {
    const settled = backgroundFrozen.settledKeys();
    if (!settled.size) return settled;
    const visibleIds = new Set(backgroundItems().map((item) => item.id));
    const filtered = new Set<string>();
    for (const key of settled) {
      if (visibleIds.has(key)) filtered.add(key);
    }
    return filtered;
  });
  const background = {
    live: () => backgroundFrozen.live().filter((item) => !isReplacedMonitor(item)),
    items: backgroundItems,
    isSettled: (key: string) => backgroundSettledKeys().has(key),
    settledKeys: backgroundSettledKeys,
  };
  return {
    siblings,
    ready,
    hasSubagentTree,
    activeTreeEntries,
    completedEntries: completed.items,
    prs,
    background,
  };
}
