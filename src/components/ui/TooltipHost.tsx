import { createEffect, createSignal, createUniqueId, onSettled, Show, untrack } from "solid-js";
import { observeSize } from "../../lib/motion/observeSize";
import { Portal } from "@solidjs/web";
import { ownedRef } from "../../lib/ownedRef";
import { clipsAround, createHoverSurface } from "../../lib/interaction/hoverSurface";
import { isImeComposing } from "../../lib/interaction/inputGuards";
import {
  isLinkPreviewTrigger,
  isVisibleWithin,
  type ClipBox,
} from "../../lib/interaction/linkPreview";
import { createEnterPhase, createPresence } from "../../lib/motion/presence";
import {
  createSpringSlot,
  REST_PX,
  SPRING_CONTROL,
  type SpringState,
} from "../../lib/motion/spring";
import { hasAnyHover, hasFinePointer, prefersReducedMotion } from "../../lib/platform/media";
import {
  addDescribedBy,
  claimTooltipEscape,
  createTooltipIntent,
  createTooltipMorph,
  findFocusTooltipTarget,
  findTooltipTarget,
  isModifierKey,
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

const NAVIGATION_KEY = /^(Tab|Arrow|Home|End)/;

const OBSERVED_ATTRS = [
  "data-tooltip",
  "data-tooltip-detail",
  "data-tooltip-tone",
  "data-tooltip-overflow",
  "data-tooltip-overflow-text",
  "data-tooltip-overflow-detail",
  "aria-expanded",
  "aria-haspopup",
];

function focusedTooltipTarget(focused: EventTarget | null): HTMLElement | null {
  if (!(focused instanceof Element) || !focused.matches(":focus-visible")) return null;
  return isLinkPreviewTrigger(focused) ? null : findFocusTooltipTarget(focused);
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
  let anchorPos: TooltipAnchor | null = null;
  let currentPos: { left: number; top: number } | null = null;
  const glideMotion = createSpringSlot();
  let handoffState: SpringState | null = null;
  let handoffRaf = 0;
  let navigating = false;
  let positionerEl: HTMLDivElement | undefined;
  let linesEl: HTMLDivElement | undefined;
  let trackRaf = 0;
  const morph = createTooltipMorph();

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
    const rawFromX = live?.value[0] ?? currentPos?.left ?? placement.left;
    const rawFromY = live?.value[1] ?? currentPos?.top ?? placement.top;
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
            pose: ([x = placement.left, y = placement.top]) => ({
              transform: `translate3d(${Math.round(x * 100) / 100}px, ${Math.round(y * 100) / 100}px, 0)`,
            }),
          },
        ],
        preset: SPRING_CONTROL,
        reducedMotion: prefersReducedMotion,
      });
    }
    if (typeof linesEl.animate === "function") {
      morph.play({
        lines: linesEl,
        textChanged:
          glide.content?.text !== content.text || glide.content.detail !== content.detail,
      });
    }
  };

  const bubbleBox = (): ClipBox | null => {
    const el = untrack(panel);
    if (!el?.isConnected) return null;
    return el.getBoundingClientRect();
  };

  const surface = createHoverSurface({
    intent: () => intent,
    bubbleBox,
    ignorePointer: (e) => e.pointerType === "touch",
    findTarget: (node) => findTooltipTarget(node),
    findOutTarget: (node) =>
      node instanceof Element ? node.closest<HTMLElement>("[data-tooltip]") : null,
    findFocusTarget: (node) => focusedTooltipTarget(node),
    onPointerOverPrecheck: (e, point, shown, isPointInActiveSurface) => {
      if (!isLinkPreviewTrigger(e.target)) return false;
      if (shown && isPointInActiveSurface(shown, point)) intent.hold(shown);
      else if (shown) intent.leave(shown);
      return true;
    },
    leavePendingOnMiss: true,
    onFocusOut: (e) => {
      const current = intent.target();
      if (current && (!(e.relatedTarget instanceof Node) || !current.contains(e.relatedTarget))) {
        intent.dismiss();
      }
    },
    onPointerDown: () => {
      navigating = false;
    },
    onKeyDown: (e) => {
      if (isModifierKey(e.key) || isImeComposing(e)) return;
      navigating = NAVIGATION_KEY.test(e.key);
      if (intent.dismiss() && e.key === "Escape") claimTooltipEscape(e);
    },
  });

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

  const startTracking = (target: HTMLElement) => {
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
      target.closest<HTMLElement>("[role='dialog'], main, aside, header, footer") ?? document.body;
    const isOwnNode = (node: Node) =>
      positionerEl !== undefined && (node === positionerEl || positionerEl.contains(node));
    const isOwnTooltipMutation = (record: MutationRecord): boolean => {
      if (!positionerEl) return false;
      if (positionerEl.contains(record.target)) return true;
      const added = Array.from(record.addedNodes);
      const removed = Array.from(record.removedNodes);
      return (
        (added.length > 0 || removed.length > 0) &&
        added.every(isOwnNode) &&
        removed.every(isOwnNode)
      );
    };
    const domObserver = new MutationObserver((records) => {
      if (!target.isConnected) {
        intent.dismiss();
        return;
      }
      if (records.every(isOwnTooltipMutation)) return;
      schedule();
    });
    domObserver.observe(scope, { childList: true, subtree: true });

    const stopResize = observeSize([target], schedule, { immediate: false });
    surface.startPointerTracking();

    stopTracking = () => {
      attrObserver.disconnect();
      domObserver.disconnect();
      stopResize();
      surface.stopPointerTracking();
      cancelAnimationFrame(trackRaf);
      trackRaf = 0;
      stopTracking = () => {};
    };
  };

  const close = (immediate: boolean) => {
    stopTracking();
    clearDescribedBy();
    clearHandoff();
    surface.clearLastPointer();
    const frozen = glideMotion.stop();
    if (!immediate && frozen) {
      const fx = frozen.value[0];
      const fy = frozen.value[1];
      if (fx !== undefined && fy !== undefined) {
        const x = Math.round(fx * 100) / 100;
        const y = Math.round(fy * 100) / 100;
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
    }
    morph.cancel();
    setInstant(immediate);
    setInstantExit(immediate);
    setActive(null);
  };

  const intent = createTooltipIntent<HTMLElement>({
    open: (target, immediate) => {
      if (surface.isScrolling()) return false;
      if (!navigating && !hasAnyHover()) return false;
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
        finePointer: hasFinePointer(),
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
    stillHovered: (target) => {
      const point = surface.lastPointer();
      return point !== null && surface.isPointInActiveSurface(target, point);
    },
    isPointInBubble: surface.isPointInActiveSurface,
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (id) => window.clearTimeout(id),
    now: () => performance.now(),
    allowWarm: (target) =>
      target.dataset.tooltipOverflow !== "true" && target.dataset.tooltipNoWarm !== "true",
  });

  createEffect(
    () => [active(), panel()] as const,
    ([current, el]) => {
      if (!current || !el) return;
      applyPlacement(el, current.target, current.content, current.glide);
    },
  );

  createEffect(presence.mounted, (mounted) => {
    if (!mounted) setCached(null);
  });

  onSettled(() => {
    const unmountSurface = surface.mount();
    return () => {
      unmountSurface();
      clearHandoff();
      glideMotion.stop();
      stopTracking();
      clearDescribedBy();
    };
  });

  const shownContent = () => active()?.content ?? cached();

  return (
    <Portal>
      <Show when={presence.mounted() && shownContent()}>
        {(content) => {
          const panelRef = ownedRef<HTMLDivElement>((node) => {
            setPanel(node);
            return () => {
              clearHandoff();
              glideMotion.stop();
              morph.cancel();
              anchorPos = null;
              currentPos = null;
              setPanel(undefined);
            };
          });
          return (
            <div ref={(node) => (positionerEl = node)} class={styles.positioner}>
              <div
                ref={panelRef}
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
          );
        }}
      </Show>
    </Portal>
  );
}
