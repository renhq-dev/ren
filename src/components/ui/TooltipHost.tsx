import {
  createEffect,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { Portal } from "solid-js/web";
import { createEnterPhase } from "../../lib/interaction/dialog";
import { isImeComposing } from "../../lib/interaction/ime";
import {
  isPointInBox,
  isPointInHoverBridge,
  isVisibleWithin,
  SHARED_HOVER_CHANNEL,
  type ClipBox,
  type PointerPoint,
} from "../../lib/interaction/linkPreview";
import { createPresence } from "../../lib/motion/presence";
import {
  createSpringSlot,
  REST_PX,
  SPRING_CONTROL,
  type SpringState,
} from "../../lib/motion/spring";
import { prefersReducedMotion } from "../../lib/platform/media";
import { THREAD_LINK_CLASS } from "../../lib/threads/threadLinks";
import {
  addDescribedBy,
  claimTooltipEscape,
  createTooltipIntent,
  createTooltipMorph,
  findFocusTooltipTarget,
  findTooltipTarget,
  isModifierKey,
  onTooltipDismiss,
  placeTooltip,
  resolveTooltipContent,
  shouldGlideTooltip,
  TOOLTIP_EXIT_MS,
  TOOLTIP_INSET,
  type TooltipAnchor,
  type TooltipContent,
} from "../../lib/interaction/tooltip";
import styles from "./TooltipHost.module.css";

interface GlideStart {
  content: TooltipContent | null;
  state: SpringState | null;
}

interface ActiveTooltip {
  target: HTMLElement;
  content: TooltipContent;
  glide: GlideStart | null;
}

const LINK_PREVIEW_SELECTOR = "a[href], button[data-file-path], button[data-thread-id]";
const LINK_PREVIEW_SCOPE = `[data-selectable='true'], .${THREAD_LINK_CLASS}`;
const NAVIGATION_KEY = /^(Tab|Arrow|Home|End)/;
const SCROLL_COOLDOWN_MS = 250;

const OBSERVED_ATTRS = [
  "data-tooltip",
  "data-tooltip-detail",
  "data-tooltip-tone",
  "data-tooltip-overflow",
  "data-tooltip-overflow-text",
  "data-tooltip-overflow-detail",
  "aria-expanded",
];

function isLinkPreviewTrigger(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  const link = node.closest<HTMLElement>(LINK_PREVIEW_SELECTOR);
  if (!link || link.hasAttribute("data-tooltip")) return false;
  return Boolean(link.closest(LINK_PREVIEW_SCOPE));
}

function focusedTooltipTarget(focused: EventTarget | null): HTMLElement | null {
  if (!(focused instanceof Element) || !focused.matches(":focus-visible")) return null;
  return isLinkPreviewTrigger(focused) ? null : findFocusTooltipTarget(focused);
}

function clipsAround(target: HTMLElement): ClipBox[] {
  const clips: ClipBox[] = [
    { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
  ];
  for (
    let node = target.parentElement;
    node && node !== document.documentElement;
    node = node.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX !== "visible" || overflowY !== "visible")
      clips.push(node.getBoundingClientRect());
  }
  return clips;
}

export function TooltipHost() {
  const tooltipId = createUniqueId();
  const [active, setActive] = createSignal<ActiveTooltip | null>(null);
  const [cached, setCached] = createSignal<TooltipContent | null>(null);
  const [instant, setInstant] = createSignal(false);
  const [instantExit, setInstantExit] = createSignal(false);
  const [panel, setPanel] = createSignal<HTMLDivElement>();

  const presence = createPresence(
    () => active() !== null,
    () => (instantExit() ? 0 : TOOLTIP_EXIT_MS),
  );
  const entered = createEnterPhase({
    mounted: presence.mounted,
    visible: presence.visible,
    immediate: () => instant(),
  });

  let restoreDescribedBy: (() => void) | null = null;
  let stopTracking = () => {};
  let startTracking = (_target: HTMLElement) => {};
  let anchorPos: TooltipAnchor | null = null;
  let currentPos: { left: number; top: number } | null = null;
  let lastPointer: PointerPoint | null = null;
  const glideMotion = createSpringSlot();
  let handoffState: SpringState | null = null;
  let handoffRaf = 0;
  let scrolling = false;
  let navigating = false;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let positionerEl: HTMLDivElement | undefined;
  let linesEl: HTMLDivElement | undefined;
  const morph = createTooltipMorph();

  const clearScrollCooldown = () => {
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    scrolling = false;
  };

  const markScrolling = () => {
    scrolling = true;
    clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      scrollTimer = undefined;
      scrolling = false;
    }, SCROLL_COOLDOWN_MS);
  };

  const clearHandoff = () => {
    if (handoffRaf) {
      cancelAnimationFrame(handoffRaf);
      handoffRaf = 0;
    }
    handoffState = null;
  };

  const clearDescribedBy = () => {
    restoreDescribedBy?.();
    restoreDescribedBy = null;
  };

  const applyPlacement = (
    el: HTMLDivElement,
    target: HTMLElement,
    content: TooltipContent,
    glide: GlideStart | null,
  ) => {
    if (!positionerEl || !linesEl) return;
    morph.cancel();
    const rect = target.getBoundingClientRect();
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const placement = placeTooltip(rect, size, viewport);
    const live = glide?.state ?? (glide && currentPos ? glideMotion.current()?.state() : null);
    const rawFromX = live ? live.value[0] : (currentPos?.left ?? placement.left);
    const rawFromY = live ? live.value[1] : (currentPos?.top ?? placement.top);
    const maxLeft = Math.max(TOOLTIP_INSET, viewport.width - size.width - TOOLTIP_INSET);
    const maxTop = Math.max(TOOLTIP_INSET, viewport.height - size.height - TOOLTIP_INSET);
    const fromX = Math.max(TOOLTIP_INSET, Math.min(rawFromX, maxLeft));
    const fromY = Math.max(TOOLTIP_INSET, Math.min(rawFromY, maxTop));
    let vx = live?.velocity[0] ?? 0;
    let vy = live?.velocity[1] ?? 0;
    if ((fromX <= TOOLTIP_INSET && vx < 0) || (fromX >= maxLeft && vx > 0)) vx = 0;
    if ((fromY <= TOOLTIP_INSET && vy < 0) || (fromY >= maxTop && vy > 0)) vy = 0;
    glideMotion.stop();
    positionerEl.toggleAttribute("data-glide", glide !== null);
    positionerEl.style.transform = `translate3d(${placement.left}px, ${placement.top}px, 0)`;
    el.style.transformOrigin = `${placement.originX}px ${placement.originY}px`;
    el.dataset.side = placement.side;
    anchorPos = rect;
    currentPos = { left: placement.left, top: placement.top };
    if (!glide) return;
    if (
      typeof positionerEl.animate === "function" &&
      (fromX !== placement.left || fromY !== placement.top || vx !== 0 || vy !== 0)
    ) {
      glideMotion.play({
        channels: [
          { from: fromX, to: placement.left, velocity: vx, rest: REST_PX },
          { from: fromY, to: placement.top, velocity: vy, rest: REST_PX },
        ],
        layers: [
          {
            el: positionerEl,
            pose: ([x, y]) => ({
              transform: `translate3d(${Math.round(x * 100) / 100}px, ${Math.round(y * 100) / 100}px, 0)`,
            }),
          },
        ],
        preset: SPRING_CONTROL,
        reducedMotion: prefersReducedMotion,
      });
    }
    morph.play({
      lines: linesEl,
      textChanged: glide.content?.text !== content.text || glide.content.detail !== content.detail,
    });
  };

  const bubbleBox = (): ClipBox | null => {
    const el = untrack(panel);
    if (!el?.isConnected) return null;
    return el.getBoundingClientRect();
  };

  const isPointOverBubble = (point: PointerPoint): boolean => {
    const box = bubbleBox();
    return box !== null && isPointInBox(point, box, 1);
  };

  const isPointInActiveSurface = (target: HTMLElement, point: PointerPoint): boolean => {
    const box = bubbleBox();
    if (!box) return false;
    return isPointInHoverBridge(point, target.getBoundingClientRect(), box);
  };

  const close = (immediate: boolean) => {
    stopTracking();
    clearDescribedBy();
    clearHandoff();
    lastPointer = null;
    const frozen = glideMotion.stop();
    if (!immediate && frozen) {
      const x = Math.round(frozen.value[0] * 100) / 100;
      const y = Math.round(frozen.value[1] * 100) / 100;
      if (positionerEl) {
        positionerEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      }
      currentPos = { left: x, top: y };
      handoffState = frozen;
      handoffRaf = requestAnimationFrame(() => {
        handoffRaf = 0;
        handoffState = null;
      });
    }
    morph.cancel();
    setInstant(immediate);
    setInstantExit(immediate);
    setActive(null);
  };

  const intent = createTooltipIntent<HTMLElement>({
    open: (target, immediate) => {
      if (scrolling) return false;
      if (!navigating && !window.matchMedia("(any-hover: hover)").matches) return false;
      if (!target.isConnected) return false;
      const content = resolveTooltipContent(target);
      if (!content) return false;

      const savedState = handoffState;
      clearHandoff();
      clearDescribedBy();
      restoreDescribedBy = addDescribedBy(target, tooltipId);
      const el = untrack(panel);
      const glides = shouldGlideTooltip(anchorPos, target.getBoundingClientRect(), {
        warm: immediate,
        finePointer: window.matchMedia("(any-pointer: fine)").matches,
        reducedMotion: prefersReducedMotion(),
      });
      const glide = el && glides ? { content: untrack(cached), state: savedState } : null;
      setInstant(immediate && !glide);
      setInstantExit(false);
      setCached(content);
      setActive({ target, content, glide });
      startTracking(target);
      return true;
    },
    close,
    stillFocused: (target) => focusedTooltipTarget(document.activeElement) === target,
    stillHovered: (target) => lastPointer !== null && isPointInActiveSurface(target, lastPointer),
    isPointInBubble: isPointInActiveSurface,
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (id) => window.clearTimeout(id),
    now: () => performance.now(),
    allowWarm: (target) => target.getAttribute("data-tooltip-overflow") !== "true",
  });

  createEffect(() => {
    const current = active();
    const el = panel();
    if (!current || !el) return;
    applyPlacement(el, current.target, current.content, current.glide);
  });

  createEffect(() => {
    if (!presence.mounted()) setCached(null);
  });

  onMount(() => {
    const listeners = new AbortController();
    const passive = { passive: true, signal: listeners.signal };
    const capture = { ...passive, capture: true };
    let deferredTarget: HTMLElement | null = null;
    let stopDeferredWatch = () => {};
    const clearDeferred = () => {
      deferredTarget = null;
      stopDeferredWatch();
    };
    const watchDeferred = (target: HTMLElement) => {
      clearDeferred();
      deferredTarget = target;
      const onDeferredMove = (e: PointerEvent) => {
        if (e.pointerType === "touch") return;
        const current = deferredTarget;
        if (!current || !current.isConnected || scrolling) {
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
        intent.hover(current, e.clientY);
      };
      document.addEventListener("pointermove", onDeferredMove, { passive: true });
      stopDeferredWatch = () => {
        document.removeEventListener("pointermove", onDeferredMove);
        stopDeferredWatch = () => {};
      };
    };
    const dismiss = () => {
      clearDeferred();
      void intent.dismiss();
    };
    let trackRaf = 0;

    const refreshTarget = (target: HTMLElement) => {
      if (!target.isConnected) {
        intent.dismiss();
        return;
      }
      const next = resolveTooltipContent(target);
      if (!next) {
        intent.dismiss();
        return;
      }
      const current = untrack(active);
      if (!current || current.target !== target) return;
      if (
        current.content.text !== next.text ||
        current.content.detail !== next.detail ||
        current.content.tone !== next.tone ||
        current.content.overflowOnly !== next.overflowOnly
      ) {
        setCached(next);
        setActive({ target, content: next, glide: null });
        return;
      }
      const rect = target.getBoundingClientRect();
      if (!isVisibleWithin(rect, clipsAround(target))) {
        intent.dismiss();
        return;
      }
      const el = untrack(panel);
      if (
        el &&
        anchorPos &&
        (Math.abs(rect.top - anchorPos.top) > 0.5 ||
          Math.abs(rect.left - anchorPos.left) > 0.5 ||
          Math.abs(rect.width - anchorPos.width) > 0.5 ||
          Math.abs(rect.height - anchorPos.height) > 0.5)
      ) {
        setInstant(true);
        applyPlacement(el, target, next, null);
      }
    };

    startTracking = (target: HTMLElement) => {
      stopTracking();
      const schedule = () => {
        if (!trackRaf) {
          trackRaf = requestAnimationFrame(() => {
            trackRaf = 0;
            refreshTarget(target);
          });
        }
      };
      const attrObserver = new MutationObserver(() => refreshTarget(target));
      attrObserver.observe(target, { attributes: true, attributeFilter: OBSERVED_ATTRS });

      const scope =
        target.closest<HTMLElement>("[role='dialog'], main, aside, header, footer") ??
        document.body;
      const domObserver = new MutationObserver(() => {
        if (!target.isConnected) {
          intent.dismiss();
          return;
        }
        schedule();
      });
      domObserver.observe(scope, { childList: true, subtree: true });

      const resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(target);

      const onPointerMove = (e: PointerEvent) => {
        if (e.pointerType === "touch") return;
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        const shown = intent.shown();
        if (!shown) return;
        if (
          (e.target instanceof Node && shown.contains(e.target)) ||
          isPointInActiveSurface(shown, point)
        ) {
          intent.hold(shown);
        } else {
          const under = findTooltipTarget(e.target);
          if (under && under !== shown) intent.hover(under, e.clientY);
          else intent.leave(shown);
        }
      };

      const onDocumentLeave = () => {
        lastPointer = null;
        const shown = intent.shown();
        if (shown) intent.leave(shown);
      };

      document.addEventListener("pointermove", onPointerMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onDocumentLeave, {
        passive: true,
      });

      stopTracking = () => {
        attrObserver.disconnect();
        domObserver.disconnect();
        resizeObserver.disconnect();
        document.removeEventListener("pointermove", onPointerMove);
        document.documentElement.removeEventListener("pointerleave", onDocumentLeave);
        cancelAnimationFrame(trackRaf);
        trackRaf = 0;
        stopTracking = () => {};
      };
    };

    const leave = (target: HTMLElement | null, to: EventTarget | null) => {
      if (!target || (to instanceof Node && target.contains(to))) return;
      intent.leave(target);
    };

    document.addEventListener(
      "pointerover",
      (e) => {
        if (e.pointerType === "touch" || scrolling) return;
        const point = { x: e.clientX, y: e.clientY };
        lastPointer = point;
        const shown = intent.shown();
        if (isLinkPreviewTrigger(e.target)) {
          clearDeferred();
          if (shown && isPointInActiveSurface(shown, point)) {
            intent.hold(shown);
            return;
          }
          if (shown) intent.leave(shown);
          return;
        }
        const target = findTooltipTarget(e.target);
        if (target) {
          if (shown && target !== shown && isPointOverBubble(point)) {
            intent.hold(shown);
            return;
          }
          if (!shown && SHARED_HOVER_CHANNEL.isPointInActiveBubble(point)) {
            watchDeferred(target);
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
        } else {
          const pending = intent.target();
          if (pending) intent.leave(pending);
        }
      },
      passive,
    );

    document.addEventListener(
      "pointerout",
      (e) => {
        if (e.pointerType === "touch") return;
        const from =
          e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tooltip]") : null;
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
        if (intent.shown() === from && isPointInActiveSurface(from, point)) {
          intent.hold(from);
          return;
        }
        leave(from, e.relatedTarget);
      },
      passive,
    );

    document.addEventListener(
      "focusin",
      (e) => {
        const target = focusedTooltipTarget(e.target);
        if (target) intent.focus(target);
      },
      passive,
    );

    document.addEventListener(
      "focusout",
      (e) => {
        const current = intent.target();
        if (current && (!(e.relatedTarget instanceof Node) || !current.contains(e.relatedTarget))) {
          intent.dismiss();
        }
      },
      passive,
    );

    document.addEventListener(
      "pointerdown",
      () => {
        navigating = false;
        intent.dismiss();
      },
      capture,
    );
    document.addEventListener("click", dismiss, capture);
    document.addEventListener(
      "keydown",
      (e) => {
        if (isModifierKey(e.key) || isImeComposing(e)) return;
        navigating = NAVIGATION_KEY.test(e.key);
        if (intent.dismiss() && e.key === "Escape") claimTooltipEscape(e);
      },
      { capture: true, signal: listeners.signal },
    );
    window.addEventListener(
      "scroll",
      (e) => {
        markScrolling();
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
        intent.dismiss();
      },
      capture,
    );
    window.addEventListener("resize", dismiss, passive);
    window.addEventListener("blur", dismiss, passive);
    const stopDismissListener = onTooltipDismiss(dismiss);

    onCleanup(() => {
      stopDismissListener();
      listeners.abort();
      clearDeferred();
      clearScrollCooldown();
      intent.dismiss();
      clearHandoff();
      glideMotion.stop();
      stopTracking();
      clearDescribedBy();
      startTracking = () => {};
    });
  });

  const shownContent = () => active()?.content ?? cached();

  return (
    <Portal>
      <Show when={presence.mounted() && shownContent()}>
        {(content) => (
          <div ref={(node) => (positionerEl = node)} class={styles.positioner}>
            <div
              ref={(node) => {
                setPanel(node);
                onCleanup(() => {
                  clearHandoff();
                  glideMotion.stop();
                  morph.cancel();
                  anchorPos = null;
                  currentPos = null;
                  setPanel(undefined);
                });
              }}
              id={tooltipId}
              role="tooltip"
              class={styles.tooltip}
              data-state={entered() ? "open" : "closed"}
              data-tone={content().tone ?? undefined}
              data-instant={instant() ? "" : undefined}
            >
              <span class={styles.glass} aria-hidden="true" />
              <div class={styles.content}>
                <div ref={(node) => (linesEl = node)} class={styles.lines}>
                  <span class={styles.primary}>{content().text}</span>
                  <Show when={content().detail}>
                    {(detail) => <span class={styles.detail}>{detail()}</span>}
                  </Show>
                </div>
              </div>
            </div>
          </div>
        )}
      </Show>
    </Portal>
  );
}
