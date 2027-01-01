import { createMemo, untrack } from "solid-js";
import { errorText } from "../errorText";
import type { TimelineItem } from "./timeline";
import type { TimelineBuffer } from "./timelineBuffer";
import { fetchTimelineMessagePage, sameTimelineCursor } from "./timelinePaging";
import {
  pruneRetiredTimelineItems,
  reconcileTimelineItems,
  stripReplacedTimelineKeys,
} from "./timelineReconcile";
import { findLocationItem, type SearchLocation } from "./timelineSearch";
import { peelBufferedOlder } from "./timelineState";

const SEARCH_MAX_LOADS = 12;

export type TimelinePagination = ReturnType<typeof createTimelinePagination>;

export function createTimelinePagination(
  buffer: TimelineBuffer,
  commitPendingLive: () => void,
  refreshTail: () => void,
) {
  const {
    options,
    history,
    olderPage,
    setOlderPage,
    items,
    measure,
    preserveReadingPosition,
    commitItems,
    savePage,
  } = buffer;
  const { view } = options;
  const hasOlder = createMemo(() => olderPage().kind !== "exhausted");
  const loadingOlder = createMemo(() => olderPage().kind === "loading");
  const olderError = createMemo(() => {
    const currentPage = olderPage();
    return currentPage.kind === "error" ? currentPage.message : null;
  });

  let olderTask: Promise<void> | null = null;

  const hasAnyOlder = () => history.bufferedOlder.length > 0 || history.hasNetworkOlder;

  const syncOlderAvailability = (cursorChanged = false) => {
    const available = hasAnyOlder();
    setOlderPage((prev) => {
      if (!available) return { kind: "exhausted" };
      if (prev.kind === "exhausted" || (cursorChanged && prev.kind === "error")) {
        return { kind: "idle" };
      }
      return prev;
    });
  };

  const clearOlderState = (kind: "loading" | "error") => {
    const available = hasAnyOlder();
    setOlderPage((prev) =>
      prev.kind !== kind ? prev : available ? { kind: "idle" } : { kind: "exhausted" },
    );
  };

  const fetchOlder = async (untilSeq?: number, isWanted: () => boolean = () => true) => {
    const session = buffer.current;
    if (!session || olderPage().kind === "loading") return;
    if (history.bufferedOlder.length === 0 && (!options.client() || !history.olderCursor)) return;
    const { threadId } = session;
    if (olderPage().kind === "error")
      preserveReadingPosition(() => setOlderPage({ kind: "loading" }));
    else setOlderPage({ kind: "loading" });
    history.pagedOlder = true;
    const wanted = () => isWanted() && session.isCurrent();
    const prepend = async (
      chunk: TimelineItem[],
      isCurrent: () => boolean,
      updateSource: (next: TimelineItem[]) => void,
    ) => {
      try {
        await measure(chunk, threadId);
      } catch (err) {
        if (isCurrent())
          preserveReadingPosition(() => setOlderPage({ kind: "error", message: errorText(err) }));
        return false;
      }
      if (!isCurrent()) return false;
      view.holdOffset(() =>
        commitItems(session, (prev) => {
          const safeChunk = stripReplacedTimelineKeys(
            pruneRetiredTimelineItems(chunk, history.pendingRetirements),
            prev,
          );
          const next = reconcileTimelineItems(prev, [...safeChunk, ...prev]);
          history.expandedOlder = true;
          updateSource(next);
          syncOlderAvailability();
          return next;
        }),
      );
      return true;
    };

    try {
      if (history.bufferedOlder.length > 0) {
        const beforeBuffer = history.bufferedOlder;
        const { remaining, chunk, reachedUntil } = peelBufferedOlder(beforeBuffer, untilSeq);
        const inserted = await prepend(
          chunk,
          () => wanted() && history.bufferedOlder === beforeBuffer,
          () => {
            history.bufferedOlder = remaining;
          },
        );
        if (!inserted || reachedUntil) return;
      }

      const client = options.client();
      const cursor = history.olderCursor;
      if (!client || !cursor || !wanted()) return;
      const handle = client.threads.ref(threadId);
      const isCurrent = () => wanted() && sameTimelineCursor(history.olderCursor, cursor);
      try {
        const page = await fetchTimelineMessagePage((opts) => handle.timeline.refetch(opts), {
          direction: "before",
          cursor,
          untilSeq,
          shouldContinue: isCurrent,
        });
        if (!page || !isCurrent()) return;
        const advanceCursor = () => {
          history.olderCursor = page.startCursor;
          history.hasNetworkOlder = Boolean(page.hasOlder && history.olderCursor);
        };
        if (page.items.length > 0) {
          const { chunk, remaining } = peelBufferedOlder(page.items, untilSeq);
          await prepend(chunk, isCurrent, (next) => {
            advanceCursor();
            history.bufferedOlder = stripReplacedTimelineKeys(
              pruneRetiredTimelineItems(remaining, history.pendingRetirements),
              next,
            );
          });
        } else if (page.reset) {
          refreshTail();
        } else {
          preserveReadingPosition(() => {
            advanceCursor();
            syncOlderAvailability();
            savePage(session, untrack(items));
          });
        }
      } catch (err) {
        if (isCurrent())
          preserveReadingPosition(() => setOlderPage({ kind: "error", message: errorText(err) }));
      }
    } finally {
      if (session.isCurrent()) {
        clearOlderState("loading");
      }
    }
  };

  const loadOlder = (untilSeq?: number, isWanted?: () => boolean): Promise<void> => {
    if (olderTask) return olderTask;
    const task = fetchOlder(untilSeq, isWanted).finally(() => {
      if (olderTask === task) olderTask = null;
    });
    olderTask = task;
    return task;
  };

  const ensureLoaded = (
    location: SearchLocation,
    epoch: string,
    isCurrent: () => boolean,
  ): boolean | Promise<boolean> => {
    commitPendingLive();
    const isLoaded = () => findLocationItem(items(), epoch, location) !== undefined;
    if (isLoaded()) return true;
    return (async () => {
      for (let i = 0; i < SEARCH_MAX_LOADS; i++) {
        await olderTask;
        if (!isCurrent()) return false;
        if (isLoaded()) return true;
        const prevBuffered = history.bufferedOlder;
        const cursor = history.olderCursor;
        const inBuffered = findLocationItem(prevBuffered, epoch, location) !== undefined;
        const canNetworkReach = cursor?.epoch === epoch && cursor.seq >= location.seq;
        if (!inBuffered && !canNetworkReach) return false;
        await loadOlder(location.seq, isCurrent);
        if (!isCurrent()) return false;
        if (isLoaded()) return true;
        if (
          untrack(olderPage).kind === "error" ||
          (history.bufferedOlder === prevBuffered &&
            sameTimelineCursor(history.olderCursor, cursor))
        ) {
          return false;
        }
      }
      return isLoaded();
    })();
  };

  const openPage = (rendered: boolean) => {
    olderTask = null;
    if (rendered) clearOlderState("loading");
    clearOlderState("error");
  };
  return {
    hasOlder,
    loadingOlder,
    olderError,
    loadOlder,
    ensureLoaded,
    openPage,
    syncOlderAvailability,
    clearOlderState,
  };
}
