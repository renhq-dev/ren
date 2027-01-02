import { ANY_HOVER_QUERY, subscribeMediaQuery } from "../platform/media";
import {
  isPointInBox,
  isPointInHoverBridge,
  SHARED_HOVER_CHANNEL,
  type ClipBox,
  type PointerPoint,
  type PreviewIntent,
} from "./linkPreview";
import { onTooltipDismiss } from "./tooltip";

const SCROLL_COOLDOWN_MS = 250;

export function clipsAround(target: HTMLElement): ClipBox[] {
  const clips: ClipBox[] = [
    { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
  ];
  for (
    let node = target.parentElement;
    node && node !== document.documentElement;
    node = node.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX !== "visible" || overflowY !== "visible") {
      clips.push(node.getBoundingClientRect());
    }
  }
  return clips;
}

interface HoverSurfaceOptions {
  root?: (() => HTMLElement | undefined) | undefined;
  intent: () => PreviewIntent<HTMLElement>;
  bubbleBox: () => ClipBox | null;
  anchorBox?: ((target: HTMLElement) => ClipBox) | undefined;
  ignorePointer: (e: PointerEvent) => boolean;
  findTarget: (node: EventTarget | null, root?: HTMLElement) => HTMLElement | null;
  findOutTarget: (node: EventTarget | null, root?: HTMLElement) => HTMLElement | null;
  findFocusTarget: (node: EventTarget | null, root?: HTMLElement) => HTMLElement | null;
  onPointerOverPrecheck?:
    | ((
        e: PointerEvent,
        point: PointerPoint,
        shown: HTMLElement | null,
        isPointInActiveSurface: (target: HTMLElement, point: PointerPoint) => boolean,
      ) => boolean)
    | undefined;
  leavePendingOnMiss?: boolean | undefined;
  onFocusOut: (e: FocusEvent, root?: HTMLElement) => void;
  onPointerDown?: (() => void) | undefined;
  onKeyDown: (e: KeyboardEvent) => void;
}

export function createHoverSurface(options: HoverSurfaceOptions) {
  let lastPointer: PointerPoint | null = null;
  let scrolling = false;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let deferredTarget: HTMLElement | null = null;
  let stopDeferredWatch = () => {};
  let stopActivePointer = () => {};
  let hoverListeners: AbortController | undefined;
  let mountedRoot: HTMLElement | undefined;
  let boxCacheFrame = 0;
  let bubbleBoxCached = false;
  let cachedBubbleBox: ClipBox | null = null;
  let cachedAnchorTarget: HTMLElement | null = null;
  let cachedAnchorBox: ClipBox | null = null;

  const invalidateBoxCache = () => {
    if (boxCacheFrame) {
      cancelAnimationFrame(boxCacheFrame);
      boxCacheFrame = 0;
    }
    bubbleBoxCached = false;
    cachedBubbleBox = null;
    cachedAnchorTarget = null;
    cachedAnchorBox = null;
  };

  const scheduleBoxCacheInvalidation = () => {
    if (boxCacheFrame) return;
    boxCacheFrame = requestAnimationFrame(() => {
      boxCacheFrame = 0;
      bubbleBoxCached = false;
      cachedBubbleBox = null;
      cachedAnchorTarget = null;
      cachedAnchorBox = null;
    });
  };

  const clearScrollCooldown = () => {
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    scrolling = false;
  };

  const markScrolling = () => {
    invalidateBoxCache();
    scrolling = true;
    clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      scrollTimer = undefined;
      scrolling = false;
    }, SCROLL_COOLDOWN_MS);
  };

  const readBubbleBox = (): ClipBox | null => {
    if (bubbleBoxCached) return cachedBubbleBox;
    cachedBubbleBox = options.bubbleBox();
    bubbleBoxCached = true;
    scheduleBoxCacheInvalidation();
    return cachedBubbleBox;
  };

  const readAnchorBox = (target: HTMLElement): ClipBox => {
    if (cachedAnchorTarget === target && cachedAnchorBox) return cachedAnchorBox;
    cachedAnchorTarget = target;
    cachedAnchorBox = options.anchorBox
      ? options.anchorBox(target)
      : target.getBoundingClientRect();
    scheduleBoxCacheInvalidation();
    return cachedAnchorBox;
  };

  const isPointOverBubble = (point: PointerPoint): boolean => {
    const box = readBubbleBox();
    return box !== null && isPointInBox(point, box, 1);
  };

  const isPointInActiveSurface = (target: HTMLElement, point: PointerPoint): boolean => {
    const box = readBubbleBox();
    if (!box) return false;
    return isPointInHoverBridge(point, readAnchorBox(target), box);
  };

  const clearDeferred = () => {
    deferredTarget = null;
    stopDeferredWatch();
  };

  const watchDeferred = (target: HTMLElement, root?: HTMLElement) => {
    clearDeferred();
    deferredTarget = target;
    const onDeferredMove = (e: PointerEvent) => {
      if (options.ignorePointer(e)) return;
      const current = deferredTarget;
      if (!current || !current.isConnected || (root && !root.contains(current)) || scrolling) {
        clearDeferred();
        return;
      }
      if (!(e.target instanceof Node) || !current.contains(e.target)) {
        clearDeferred();
        return;
      }
      const point = { x: e.clientX, y: e.clientY };
      lastPointer = point;
      if (SHARED_HOVER_CHANNEL.isPointInActiveBubble(point)) return;
      clearDeferred();
      options.intent().hover(current, e.clientY);
    };
    document.addEventListener("pointermove", onDeferredMove, { passive: true });
    stopDeferredWatch = () => {
      document.removeEventListener("pointermove", onDeferredMove);
      stopDeferredWatch = () => {};
    };
  };

  const stopPointerTracking = () => {
    invalidateBoxCache();
    stopActivePointer();
  };

  const startPointerTracking = () => {
    invalidateBoxCache();
    stopActivePointer();
    if (!hoverListeners) {
      const active = new AbortController();
      for (let el = document.activeElement?.parentElement; el; el = el.parentElement) {
        el.addEventListener("scroll", dismiss, { passive: true, signal: active.signal });
      }
      stopActivePointer = () => active.abort();
      return;
    }
    const onPointerMove = (e: PointerEvent) => {
      if (options.ignorePointer(e)) return;
      const point = { x: e.clientX, y: e.clientY };
      lastPointer = point;
      const intent = options.intent();
      const shown = intent.shown();
      if (!shown) return;
      if (
        (e.target instanceof Node && shown.contains(e.target)) ||
        isPointInActiveSurface(shown, point)
      ) {
        intent.hold(shown);
      } else {
        const under = options.findTarget(e.target, mountedRoot);
        if (under && under !== shown) intent.hover(under, e.clientY);
        else intent.leave(shown);
      }
    };

    const onDocumentLeave = () => {
      lastPointer = null;
      const intent = options.intent();
      const shown = intent.shown();
      if (shown) intent.leave(shown);
    };

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onDocumentLeave, {
      passive: true,
    });
    stopActivePointer = () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onDocumentLeave);
      stopActivePointer = () => {};
    };
  };

  const dismiss = () => {
    invalidateBoxCache();
    clearDeferred();
    void options.intent().dismiss();
  };

  const onPress = () => {
    options.onPointerDown?.();
    dismiss();
  };

  const listenForHover = (root: HTMLElement | undefined, signal: AbortSignal) => {
    const eventRoot: GlobalEventHandlers = root ?? document;
    const passive = { passive: true, signal };
    const capture = { ...passive, capture: true };
    const leave = (target: HTMLElement | null, to: EventTarget | null) => {
      if (!target || (to instanceof Node && target.contains(to))) return;
      options.intent().leave(target);
    };

    eventRoot.addEventListener(
      "pointerover",
      (e) => {
        if (options.ignorePointer(e) || scrolling) return;
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        const intent = options.intent();
        const shown = intent.shown();
        if (options.onPointerOverPrecheck?.(e, point, shown, isPointInActiveSurface)) {
          clearDeferred();
          return;
        }
        const target = options.findTarget(e.target, root);
        if (target) {
          if (shown && target !== shown && isPointOverBubble(point)) {
            intent.hold(shown);
            return;
          }
          if (!shown && SHARED_HOVER_CHANNEL.isPointInActiveBubble(point)) {
            watchDeferred(target, root);
            return;
          }
          clearDeferred();
          intent.hover(target, e.clientY);
          return;
        }
        clearDeferred();
        if (shown) {
          if (isPointInActiveSurface(shown, point)) intent.hold(shown);
          else intent.leave(shown);
        } else if (options.leavePendingOnMiss) {
          const pending = intent.target();
          if (pending) intent.leave(pending);
        }
      },
      passive,
    );

    eventRoot.addEventListener(
      "pointerout",
      (e) => {
        if (options.ignorePointer(e)) return;
        const from = options.findOutTarget(e.target, root);
        if (!from) return;
        if (
          from === deferredTarget &&
          (!(e.relatedTarget instanceof Node) || !from.contains(e.relatedTarget))
        ) {
          clearDeferred();
        }
        if (e.relatedTarget === null) {
          lastPointer = null;
          leave(from, null);
          return;
        }
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        const intent = options.intent();
        if (intent.shown() === from && isPointInActiveSurface(from, point)) {
          intent.hold(from);
          return;
        }
        leave(from, e.relatedTarget);
      },
      passive,
    );

    eventRoot.addEventListener("pointerdown", onPress, capture);
    window.addEventListener(
      "scroll",
      (e) => {
        markScrolling();
        clearDeferred();
        const intent = options.intent();
        const target = intent.target();
        const scrolled = e.target;
        if (
          target &&
          (scrolled === document || (scrolled instanceof Node && scrolled.contains(target)))
        ) {
          intent.scroll();
        }
      },
      capture,
    );

    window.addEventListener(
      "wheel",
      () => {
        markScrolling();
        dismiss();
      },
      capture,
    );
  };

  const mount = (): (() => void) => {
    const root = options.root?.();
    if (options.root && !root) return () => {};
    mountedRoot = root;
    const eventRoot: GlobalEventHandlers = root ?? document;
    const listeners = new AbortController();
    const passive = { passive: true, signal: listeners.signal };
    const capture = { ...passive, capture: true };

    eventRoot.addEventListener(
      "focusin",
      (ev) => {
        const target = options.findFocusTarget(ev.target, root);
        if (target) options.intent().focus(target);
      },
      passive,
    );

    eventRoot.addEventListener("focusout", (ev) => options.onFocusOut(ev, root), passive);

    eventRoot.addEventListener("click", dismiss, capture);

    document.addEventListener(
      "keydown",
      (event) => {
        options.onKeyDown(event);
        if (!hoverListeners)
          eventRoot.addEventListener("touchstart", onPress, { ...capture, once: true });
      },
      { capture: true, signal: listeners.signal },
    );

    window.addEventListener("resize", dismiss, passive);
    window.addEventListener("blur", dismiss, passive);
    const stopDismissListener = onTooltipDismiss(dismiss);
    const stopHover = subscribeMediaQuery(
      ANY_HOVER_QUERY,
      (matches) => {
        if (matches) {
          eventRoot.removeEventListener("touchstart", onPress, true);
          hoverListeners = new AbortController();
          listenForHover(root, hoverListeners.signal);
          if (options.intent().shown()) startPointerTracking();
        } else if (hoverListeners) {
          hoverListeners.abort();
          hoverListeners = undefined;
          lastPointer = null;
          clearScrollCooldown();
          stopPointerTracking();
          dismiss();
        }
      },
      { immediate: true },
    );

    return () => {
      stopHover();
      hoverListeners?.abort();
      hoverListeners = undefined;
      stopDismissListener();
      listeners.abort();
      clearDeferred();
      clearScrollCooldown();
      stopPointerTracking();
      options.intent().dismiss();
      mountedRoot = undefined;
    };
  };

  return {
    isScrolling: () => scrolling,
    lastPointer: () => lastPointer,
    clearLastPointer: () => {
      lastPointer = null;
    },
    isPointInActiveSurface,
    startPointerTracking,
    stopPointerTracking,
    mount,
  };
}
