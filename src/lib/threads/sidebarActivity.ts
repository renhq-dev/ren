import { createMemo, type Accessor } from "solid-js";
import { hostIdFromKey } from "../daemon/hostRef";
import { i18n } from "../i18n/runtime";
import { createFrozenSection, createOpenSnapshot, joinResetKey } from "../interaction/stableOrder";
import { createDelayedPending, SLOW_LOADING_DELAY_MS } from "../pending";
import { isPrWatchWork, withoutPrWatchWork } from "../prWatch/prWatchDetails";
import type { PrWatchStore } from "../prWatch/prWatchStore";
import type { SidebarNode } from "../sidebar/sidebar";
import { isSwarmItem, isWorkflowItem } from "./activeWork";
import { refreshPinnedSubagentEntries } from "./subagentTree";
import type { ThreadActivityStore } from "./threadActivity";

export function createSidebarActivity(options: {
  threadId: Accessor<string | null>;
  activity: Accessor<Pick<ThreadActivityStore, "subagentTree" | "bgItems" | "bgKnown">>;
  hasBackgroundWork: Accessor<boolean>;
  runsPending: (hostId: string | null) => boolean;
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
  const initialActivity = createMemo(() => {
    const id = threadId();
    if (!id) return () => true;
    const host = hostIdFromKey(id);
    const pending = createMemo(
      () =>
        options.runsPending(host) ||
        (options.hasBackgroundWork() && !activity().bgKnown()) ||
        (!prLoaded() && activity().bgItems().some(isPrWatchWork)),
    );
    const stalled = createDelayedPending(pending, SLOW_LOADING_DELAY_MS);
    return createMemo<boolean>((shown) => shown || !pending() || stalled());
  });
  const prs = createFrozenSection(
    createMemo(() => {
      const id = threadId();
      return id ? (prWatch()?.watchedPrs(id, i18n()) ?? []) : [];
    }),
    (row) => row.key,
    popoverFrozen,
    () => joinResetKey(resetKey(), prLoaded()),
  );
  const background = createFrozenSection(
    () => {
      if (!threadId()) return [];
      const items = withoutPrWatchWork(activity().bgItems(), prs.live()).filter(
        (item) => !isWorkflowItem(item) && !isSwarmItem(item),
      );
      return prLoaded() ? items : items.filter((item) => !isPrWatchWork(item));
    },
    (item) => item.id,
    popoverFrozen,
    () => joinResetKey(resetKey(), activity().bgKnown()),
  );
  return {
    siblings,
    ready: () => initialActivity()(),
    hasSubagentTree,
    activeTreeEntries,
    completedEntries: completed.items,
    prs,
    background,
  };
}
