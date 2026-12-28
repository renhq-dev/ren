import { batch, createSignal, onCleanup, onMount, untrack } from "solid-js";
import {
  arrivalMotion,
  createLiveCommit,
  findArrivals,
  planLiveLanding,
  type ArrivalMotion,
} from "../../lib/timeline/arrivals";
import { prefersReducedMotion } from "../../lib/platform/media";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import { createPresence, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { isScrollKeyBlocked } from "../../lib/interaction/overlay";
import { bindBottomAnchor, type BottomAnchor } from "../../lib/motion/scrollAnchor";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { bindTimelineViewportEffects } from "../../lib/timeline/timelineEffects";
import type { TimelineBlock } from "../../lib/timeline/turns";
import type { TimelineSession, TimelineSessionView } from "../../lib/timeline/timelineSession";
import { addFlightPart, flightGraceMs } from "../../lib/platform/keyboardFlight";
import { createThreadArrival, resolveArrivalStartOpacity } from "../../lib/timeline/threadArrival";
import { VISUAL_LOAD_EVENT } from "../../lib/visuals/visualArrival";
import { preloadTimelineVisuals } from "./MessageSegmentView";
import { forwardWheelToScroller } from "../../lib/platform/wheelPassthrough";

interface TimelineViewportOptions {
  scrollEl: () => HTMLDivElement;
  columnEl: () => HTMLDivElement;
  ready: () => boolean;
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
  onAtBottomChange: (atBottom: boolean) => void;
}

export function createTimelineViewport(options: TimelineViewportOptions) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  const [atLatest, setAtLatest] = createSignal(true);
  const [showJumpBtn, setShowJumpBtn] = createSignal(false);
  let anchor!: BottomAnchor;
  let revealFrame = 0;
  const threadArrival = createThreadArrival();
  let bound: TimelineViewportBinding | undefined;
  const liveArrivals = new Map<string, ArrivalMotion>();
  const liveCommit = createLiveCommit();

  onMount(() => {
    anchor = bindBottomAnchor({
      scrollEl: options.scrollEl(),
      contentEl: options.columnEl(),
      isEnabled: options.ready,
      isKeyBlocked: isScrollKeyBlocked,
      onChange: (stuck, _distance, pill) => {
        batch(() => {
          setStickToBottom(stuck);
          setAtLatest(anchor.atLatest());
          setShowJumpBtn(pill);
        });
      },
    });
    if (options.embedded) return;
    onCleanup(
      addFlightPart({
        order: 1,
        maxOffset: () => (anchor.isStuck() ? 0 : Infinity),
        el: options.columnEl,
        travel: (distance) => {
          const scroll = options.scrollEl();
          if (distance < 0) {
            const max = scroll.scrollHeight - scroll.clientHeight;
            const top = anchor.isStuck() ? max : scroll.scrollTop;
            return Math.min(0, Math.max(0, max + distance) - top);
          }
          if (!anchor.isStuck()) return 0;
          if (scroll.scrollHeight > scroll.clientHeight) return distance;
          const bottom = scroll.lastElementChild?.getBoundingClientRect().bottom;
          const slack = bottom === undefined ? 0 : scroll.getBoundingClientRect().bottom - bottom;
          return Math.max(0, distance - slack);
        },
        y: () =>
          options.columnEl().getBoundingClientRect().top +
          options.scrollEl().scrollTop -
          anchor.predictTop(),
        settle: () => anchor.settle(),
        begin: (ms) => anchor.grace(flightGraceMs(ms)),
      }),
    );
  });

  const sessionView: TimelineSessionView = {
    measure: (items, threadId) => preloadTimelineVisuals(items, threadId),
    requestFrame: (run) => requestAnimationFrame(run),
    cancelFrame: (id) => cancelAnimationFrame(id),
    reveal: (isCurrent, shown, arrive, fromOpacity = 0) => {
      threadArrival.cancel();
      const arriveNow = () => {
        if (!arrive) return;
        const el = options.columnEl();
        const computed =
          fromOpacity > 0 && typeof getComputedStyle === "function"
            ? Number.parseFloat(getComputedStyle(el).opacity)
            : null;
        threadArrival.play(
          el,
          prefersReducedMotion(),
          resolveArrivalStartOpacity(fromOpacity, computed),
        );
      };
      const visible = untrack(options.ready);
      if (visible) arriveNow();
      anchor.grace(450);
      cancelAnimationFrame(revealFrame);
      revealFrame = requestAnimationFrame(() => {
        if (!isCurrent()) return;
        anchor.grace(450);
        if (stickToBottom()) anchor.write();
        shown();
        if (!visible) arriveNow();
        revealFrame = requestAnimationFrame(() => {
          if (!isCurrent()) return;
          if (stickToBottom()) {
            anchor.grace(350);
            anchor.write();
          }
        });
      });
    },
    grace: (ms) => anchor.grace(ms),
    stick: () => anchor.stick(),
    write: () => anchor.write(),
    beforeWrite: () => options.beforeWrite?.(),
    sync: () => anchor.sync(),
    follow: () => anchor.follow(),
    isStuck: () => anchor.isStuck(),
    holdOffset: (update) => anchor.holdOffset(update),
    holdReadingAnchor: (update) => anchor.holdReadingAnchor(update),
    landLive: (threadId, items, snapshot) => {
      const binding = bound;
      if (!binding) return () => anchor.follow();
      if (!snapshot) {
        liveCommit.begin();
        queueMicrotask(liveCommit.end);
      }
      const arrivals = findArrivals(untrack(binding.displayedItems), items);
      const suppressedKeys = new Set<string>();
      const landing = planLiveLanding(
        arrivals,
        { atLatest: anchor.atLatest(), stuck: untrack(stickToBottom) },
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
      return () => {
        liveCommit.end();
        liveArrivals.clear();
        const smooth = !prefersReducedMotion();
        if (landing.kind === "scroll") {
          anchor.grace(450);
          anchor.glide(smooth);
        } else if (landing.kind === "glide") {
          anchor.arrive(smooth);
        } else {
          anchor.follow();
        }
      };
    },
    reset: () => {
      anchor.reset();
      cancelAnimationFrame(revealFrame);
      threadArrival.cancel();
    },
  };

  const bind = (session: TimelineSession, binding: TimelineViewportBinding) => {
    bound = binding;
    onMount(() => {
      const scrollEl = options.scrollEl();
      const onMediaLoad = (e: Event) => {
        const target = e.target as HTMLElement | null;
        if ((e.type === VISUAL_LOAD_EVENT || target?.tagName === "IMG") && session.ready()) {
          anchor.grace();
          anchor.follow();
        }
      };
      scrollEl.addEventListener("load", onMediaLoad, true);
      scrollEl.addEventListener(VISUAL_LOAD_EVENT, onMediaLoad);

      onCleanup(() => {
        threadArrival.cancel();
        session.dispose();
        scrollEl.removeEventListener("load", onMediaLoad, true);
        scrollEl.removeEventListener(VISUAL_LOAD_EVENT, onMediaLoad);
        anchor.dispose();
      });
    });

    bindTimelineViewportEffects({
      session,
      anchor: {
        grace: (ms) => anchor.grace(ms),
        arrive: (smooth) => anchor.arrive(smooth),
        sync: () => anchor.sync(),
        glide: (smooth) => anchor.glide(smooth),
      },
      threadArrival,
      atLatest,
      threadId: binding.threadId,
      creating: binding.creating,
      optimistic: binding.optimistic,
      bottomInset: binding.bottomInset,
      promptOpen: binding.promptOpen,
      searchOpen: binding.searchOpen,
      onAtBottomChange: binding.onAtBottomChange,
    });
  };

  const jumpPresence = createPresence(showJumpBtn, PRESENCE_EXIT_MS);

  const forwardWheel = (e: WheelEvent) => {
    if (!options.ready()) return;
    const scrollEl = options.scrollEl();
    if (!scrollEl.isConnected) return;
    forwardWheelToScroller(e, {
      scrollEl,
      onWheel: anchor.wheel,
    });
  };

  return {
    sessionView,
    bind,
    stickToBottom,
    jumpPresence,
    forwardWheel,
    holdOffset: (update: () => void) => anchor.holdOffset(update),
    holdToggle: (update: () => void, opts: { isLast: boolean }) => anchor.holdToggle(update, opts),
    revealTop: (resolveTop: () => number | null, smooth: boolean) =>
      anchor.reveal(resolveTop, smooth),
    cancelReveal: () => anchor.cancelReveal(),
    glide: (smooth: boolean) => anchor.glide(smooth),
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
