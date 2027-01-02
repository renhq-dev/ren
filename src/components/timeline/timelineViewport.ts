import { onFlush, onSettled, untrack } from "solid-js";
import {
  arrivalMotion,
  createLiveCommit,
  findArrivals,
  planLiveLanding,
  type ArrivalMotion,
} from "../../lib/timeline/arrivals";
import { prefersReducedMotion } from "../../lib/platform/media";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import { isScrollKeyBlocked } from "../../lib/interaction/overlay";
import {
  areTimelineRowsWarm,
  preloadTimelineRows,
  type TimelinePluginGate,
} from "../../lib/shell/timelinePreload";
import type { RemoteVisualReadFile } from "../../lib/visuals/visualDocs";
import type { TimelineItem } from "../../lib/timeline/timeline";
import {
  createTimelineAnchor,
  bindTimelineViewportEffects,
} from "../../lib/timeline/timelineEffects";
import type { TimelineBlock } from "../../lib/timeline/turns";
import type { TimelineSession, TimelineSessionView } from "../../lib/timeline/timelineSession";
import { addFlightPart, flightGraceMs } from "../../lib/platform/keyboardFlight";
import { createThreadArrival } from "../../lib/timeline/threadArrival";
import { VISUAL_LOAD_EVENT } from "../../lib/visuals/visualArrival";
import { forwardWheelToScroller } from "../../lib/platform/wheelPassthrough";

interface TimelineViewportOptions {
  scrollEl: () => HTMLDivElement | undefined;
  columnEl: () => HTMLDivElement | undefined;
  readFileFor: (threadId: string) => RemoteVisualReadFile | null;
  plugins?: TimelinePluginGate;
  beforeWrite?: () => void;
  embedded?: boolean;
}

interface TimelineViewportBinding {
  threadId: () => string | null;
  creating: () => boolean;
  optimistic: () => OptimisticStore | undefined;
  displayedItems: () => readonly TimelineItem[];
  bottomInset: () => number;
  promptOpen: () => boolean;
  searchOpen: () => boolean;
  replyKey: () => string | null;
  ready: () => boolean;
}

export function createTimelineViewport(options: TimelineViewportOptions) {
  let bound: TimelineViewportBinding | undefined;
  const replyKey = () => bound?.replyKey() ?? null;
  const ready = () => bound?.ready() ?? false;
  const {
    stickToBottom,
    atLatest,
    jumpTarget,
    replyTop,
    replyLayoutTop,
    refreshReplyTarget,
    reset,
    anchor,
  } = createTimelineAnchor({
    scrollEl: options.scrollEl,
    columnEl: options.columnEl,
    replyKey,
    ready,
    isKeyBlocked: isScrollKeyBlocked,
  });
  let revealFrame = 0;
  let revealSeq = 0;
  const threadArrival = createThreadArrival();
  const liveArrivals = new Map<string, ArrivalMotion>();
  const liveCommit = createLiveCommit();

  onSettled(() => {
    if (options.embedded) return undefined;
    return addFlightPart({
      order: 1,
      maxOffset: () => ((anchor()?.isStuck() ?? true) ? 0 : Infinity),
      el: () => options.columnEl() ?? null,
      travel: (distance) => {
        const scroll = options.scrollEl();
        if (!scroll) return 0;
        const stuck = anchor()?.isStuck() ?? true;
        if (distance < 0) {
          const max = scroll.scrollHeight - scroll.clientHeight;
          const top = stuck ? max : scroll.scrollTop;
          return Math.min(0, Math.max(0, max + distance) - top);
        }
        if (!stuck) return 0;
        if (scroll.scrollHeight > scroll.clientHeight) return distance;
        const bottom = scroll.lastElementChild?.getBoundingClientRect().bottom;
        const slack = bottom === undefined ? 0 : scroll.getBoundingClientRect().bottom - bottom;
        return Math.max(0, distance - slack);
      },
      y: () => {
        const scroll = options.scrollEl();
        const column = options.columnEl();
        if (!scroll || !column) return null;
        return (
          column.getBoundingClientRect().top +
          scroll.scrollTop -
          (anchor()?.predictTop() ?? scroll.scrollTop)
        );
      },
      settle: () => anchor()?.settle(),
      begin: (ms) => anchor()?.grace(flightGraceMs(ms)),
      onInteractiveDrag: (obscured) => anchor()?.shiftTop(0, obscured),
      onInteractiveCollapse: (shift) => anchor()?.shiftTop(shift, null),
    });
  });

  const sessionView: TimelineSessionView = {
    isWarm: (items, threadId) => areTimelineRowsWarm(items, threadId, options.plugins),
    measure: (items, threadId) =>
      preloadTimelineRows(items, threadId, options.readFileFor(threadId), options.plugins),
    requestFrame: (run) => requestAnimationFrame(run),
    cancelFrame: (id) => cancelAnimationFrame(id),
    reveal: (isCurrent, shown, arrive) => {
      const token = ++revealSeq;
      threadArrival.cancel();
      const arriveNow = () => {
        const column = options.columnEl();
        if (!arrive || !column) return;
        threadArrival.play(column, prefersReducedMotion());
      };
      let arrived = false;
      const playIfVisible = () => {
        if (arrived || token !== revealSeq || !isCurrent() || !untrack(ready)) return;
        arrived = true;
        arriveNow();
      };
      onFlush(playIfVisible);
      anchor()?.settleContent(450);
      cancelAnimationFrame(revealFrame);
      revealFrame = requestAnimationFrame(() => {
        if (token !== revealSeq || !isCurrent()) return;
        if (stickToBottom()) {
          anchor()?.grace(450);
          anchor()?.write();
        }
        shown();
        if (!arrived) {
          arrived = true;
          arriveNow();
        }
        revealFrame = requestAnimationFrame(() => {
          if (token !== revealSeq || !isCurrent()) return;
          if (stickToBottom()) {
            anchor()?.grace(350);
            anchor()?.write();
          }
        });
      });
    },
    grace: (ms) => anchor()?.grace(ms),
    stick: (snap) => anchor()?.stick(snap),
    write: () => anchor()?.write(),
    beforeWrite: () => options.beforeWrite?.(),
    sync: () => anchor()?.sync(),
    isStuck: () => anchor()?.isStuck() ?? true,
    holdOffset: (update) => {
      const current = anchor();
      if (current) current.holdOffset(update);
      else update();
    },
    holdReadingAnchor: (update, holdOptions) => {
      const current = anchor();
      if (current) current.holdReadingAnchor(update, holdOptions);
      else update();
    },
    landLive: (threadId, items, snapshot) => {
      const binding = bound;
      if (!binding) return () => anchor()?.write();
      if (!snapshot) {
        liveCommit.begin();
      }
      const arrivals = findArrivals(untrack(binding.displayedItems), items);
      const suppressedKeys = new Set<string>();
      const landing = planLiveLanding(
        arrivals,
        { atLatest: anchor()?.atLatest() ?? true, stuck: untrack(stickToBottom) },
        (sent) => {
          const match = binding.optimistic()?.matchPromotedLanding(threadId, sent);
          if (!match) return null;
          for (const key of match.replacedKeys) suppressedKeys.add(key);
          return match;
        },
      );
      for (const item of arrivals) {
        if (suppressedKeys.has(item.key)) continue;
        const motion = arrivalMotion(item);
        if (motion) liveArrivals.set(item.key, motion);
      }
      return () =>
        onFlush(() => {
          liveCommit.end();
          liveArrivals.clear();
          const smooth = !prefersReducedMotion();
          if (landing.kind === "scroll") {
            anchor()?.glide(smooth);
          } else if (landing.kind === "glide") {
            anchor()?.arrive(smooth);
          } else if (snapshot) {
            anchor()?.write();
          }
        });
    },
    reset: () => {
      revealSeq++;
      reset();
      cancelAnimationFrame(revealFrame);
      threadArrival.cancel();
    },
  };

  const bind = (session: TimelineSession, binding: TimelineViewportBinding) => {
    bound = binding;
    onSettled(() => {
      const scrollEl = options.scrollEl();
      if (!scrollEl) return undefined;
      const events = ["load", "error", "loadedmetadata", VISUAL_LOAD_EVENT];
      const onMediaLoad = (e: Event) => {
        if (!session.ready() || !anchor()?.isStuck()) return;
        if (
          e.type === VISUAL_LOAD_EVENT ||
          (e.type === "loadedmetadata"
            ? e.target instanceof HTMLVideoElement
            : e.target instanceof HTMLImageElement)
        ) {
          anchor()?.settleContent(300);
          anchor()?.write();
        }
      };
      for (const type of events) scrollEl.addEventListener(type, onMediaLoad, true);

      return () => {
        revealSeq++;
        cancelAnimationFrame(revealFrame);
        threadArrival.cancel();
        for (const type of events) scrollEl.removeEventListener(type, onMediaLoad, true);
      };
    });

    return bindTimelineViewportEffects({
      session,
      anchor: {
        grace: (ms) => anchor()?.grace(ms),
        arrive: (smooth) => anchor()?.arrive(smooth),
        sync: () => anchor()?.sync(),
        glide: (smooth) => anchor()?.glide(smooth),
      },
      threadArrival,
      atLatest,
      threadId: binding.threadId,
      creating: binding.creating,
      optimistic: binding.optimistic,
      bottomInset: binding.bottomInset,
      promptOpen: binding.promptOpen,
      searchOpen: binding.searchOpen,
    });
  };

  const forwardWheel = (e: WheelEvent) => {
    if (!ready()) return;
    const scrollEl = options.scrollEl();
    if (!scrollEl?.isConnected) return;
    const current = anchor();
    if (!current) return;
    forwardWheelToScroller(e, {
      scrollEl,
      onWheel: current.wheel,
    });
  };

  return {
    sessionView,
    bind,
    stickToBottom,
    jumpTarget,
    replyTop,
    replyLayoutTop,
    refreshReplyTarget,
    forwardWheel,
    holdOffset: (update: () => void, holdOptions?: { flush?: boolean }) => {
      const current = anchor();
      if (current) current.holdOffset(update, holdOptions);
      else update();
    },
    holdToggle: (update: () => void, opts: { isLast: boolean }) => {
      const current = anchor();
      if (current) current.holdToggle(update, opts);
      else update();
    },
    revealTop: (resolveTop: () => number | null, smooth: boolean) =>
      anchor()?.reveal(resolveTop, smooth),
    cancelReveal: () => anchor()?.cancelReveal(),
    glide: (smooth: boolean) => anchor()?.glide(smooth),
    arrivalFor: (block: TimelineBlock): ArrivalMotion | null => {
      if (block.kind === "item") {
        const live = liveArrivals.get(block.item.key);
        if (live) return live;
        if (
          block.item.type === "user_message" &&
          bound?.optimistic()?.takeFreshSend(block.item.key)
        )
          return "lift";
      }
      return liveCommit.motionFor(block);
    },
  };
}
