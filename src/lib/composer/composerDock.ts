import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { observeSize } from "../motion/observeSize";
import { prefersReducedMotion } from "../platform/media";
import type { WaapiSpringHandle } from "../motion/spring";
import { addFlightPart, retargetFlight } from "../platform/keyboardFlight";
import { KEYBOARD_OPEN_DELTA_PX, onVisualViewportResize } from "../platform/viewport";
import {
  glideDistance,
  glidesToDock,
  glideToDock,
  type ComposerStageAnchor,
} from "./composerStage";

export function measureDockHeight(
  el: HTMLElement,
  borderBoxBlockSize?: number,
  paddingTop?: number,
): number {
  const total = borderBoxBlockSize ?? el.offsetHeight;
  const padTop = paddingTop ?? (Number.parseFloat(getComputedStyle(el).paddingTop) || 0);
  return Math.max(0, Math.ceil(total - padTop));
}

interface ComposerDockOptions {
  centerAnchor: Accessor<ComposerStageAnchor | null | undefined>;
  centerLift: Accessor<number | undefined>;
  sessionKey: Accessor<string | null>;
  onHeightChange: (height: number) => void;
  onSettle: () => void;
}

export function createComposerDock(options: ComposerDockOptions) {
  const [outerEl, setOuterEl] = createSignal<HTMLDivElement | null>(null);
  const [columnEl, setColumnEl] = createSignal<HTMLDivElement | null>(null);
  const [columnWidth, setColumnWidth] = createSignal<number | null>(null);
  const [heightMeasured, setHeightMeasured] = createSignal(false);

  let cachedPaddingEl: HTMLElement | null = null;
  let cachedPaddingTop: number | undefined;
  let drop = 8;

  const measure = (el: HTMLElement, blockSize?: number, refreshPadding = false) => {
    if (refreshPadding || cachedPaddingEl !== el || cachedPaddingTop === undefined) {
      cachedPaddingEl = el;
      const style = getComputedStyle(el);
      cachedPaddingTop = Number.parseFloat(style.paddingTop) || 0;
      drop = (Number.parseFloat(style.paddingBottom) || 16) - 8;
    }
    return measureDockHeight(el, blockSize, cachedPaddingTop);
  };

  createEffect(outerEl, (el) => {
    if (!el) return undefined;
    let resizeFrame = 0;
    const cancelResize = () => {
      if (!resizeFrame) return;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = 0;
    };
    const sync = () => {
      cancelResize();
      options.onHeightChange(measure(el, undefined, true));
      setHeightMeasured(true);
      options.onSettle();
    };
    const scheduleSync = () => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        sync();
      });
    };
    let stopResize: (() => void) | undefined;
    if (typeof ResizeObserver === "function") {
      stopResize = observeSize(
        [el],
        (entries) => {
          options.onHeightChange(measure(el, entries?.[0]?.borderBoxSize[0]?.blockSize));
          setHeightMeasured(true);
        },
        { box: "border-box", immediate: false },
      );
    } else {
      sync();
    }
    const offViewport = onVisualViewportResize(scheduleSync);
    const offFlight = addFlightPart({
      el: () => el,
      y: () => columnEl()?.getBoundingClientRect().top ?? null,
      begin: cancelResize,
      reflowsOnClose: () => {
        if (el.dataset.promptPending === "true") return true;
        const input = el.querySelector("[data-composer-input]");
        return Boolean(
          (input && input.scrollHeight > input.clientHeight) ||
          el.querySelector("[data-remove-chip]"),
        );
      },
      dockDrop: (from, to) =>
        (to >= KEYBOARD_OPEN_DELTA_PX ? drop : 0) - (from >= KEYBOARD_OPEN_DELTA_PX ? drop : 0),
      settle: sync,
    });
    window.addEventListener("resize", scheduleSync);
    return () => {
      cancelResize();
      stopResize?.();
      offViewport();
      offFlight();
      window.removeEventListener("resize", scheduleSync);
      if (cachedPaddingEl === el) {
        cachedPaddingEl = null;
        cachedPaddingTop = undefined;
      }
    };
  });

  const anchoredTop = createMemo<number | null>(() => {
    const anchor = options.centerAnchor();
    return anchor && anchor.lift > 0 ? Math.round(anchor.top) : null;
  });
  const centerLift = createMemo(() =>
    Math.max(0, Math.round(options.centerAnchor()?.lift ?? options.centerLift() ?? 0)),
  );
  const isLifted = createMemo(() => centerLift() > 0);
  const columnTransform = createMemo(() => {
    const top = anchoredTop();
    if (top !== null) return `translate3d(0, ${top}px, 0)`;
    const lift = centerLift();
    return lift > 0 ? `translate3d(0, ${-lift}px, 0)` : undefined;
  });

  const [gliding, setGliding] = createSignal(false);
  let glide: WaapiSpringHandle | null = null;
  const endGlide = () => {
    glide?.stop();
    glide = null;
    setGliding(false);
  };
  let launchArmed = false;
  let launchTop: number | null = null;
  let lastLift = 0;

  createEffect(centerLift, (lift) => {
    if (lift > 0) lastLift = lift;
  });

  createEffect(isLifted, (next, previous) => {
    const launching = launchArmed;
    const fromTop = launchTop;
    launchArmed = false;
    launchTop = null;
    endGlide();
    const el = untrack(columnEl);
    const wasLifted = Boolean(previous);
    const from = wasLifted ? lastLift : 0;
    const to = next ? untrack(centerLift) : 0;
    const glides = Boolean(el) && glidesToDock(from, to, launching);
    if (next !== wasLifted) retargetFlight(glides);
    if (!el || !glides) return;
    const rect = el.getBoundingClientRect();
    const dockedTop = rect.height > 0 ? rect.top : null;
    const distance = glideDistance(fromTop, dockedTop, from);
    if (distance <= 0) return;
    setGliding(true);
    glide = glideToDock(el, distance, {
      reducedMotion: prefersReducedMotion,
      onRest: () => {
        glide = null;
        setGliding(false);
      },
    });
  });
  onCleanup(() => {
    glide?.stop();
    glide = null;
  });

  const flushHeight = () => {
    const el = outerEl();
    if (!el?.isConnected) return;
    options.onHeightChange(measure(el));
    options.onSettle();
  };

  createEffect(
    options.sessionKey,
    (expected) => {
      queueMicrotask(() => {
        if (untrack(options.sessionKey) !== expected) return;
        flushHeight();
      });
    },
    { defer: true },
  );

  createEffect(columnEl, (el) => {
    if (!el) return undefined;
    if (typeof ResizeObserver !== "function") {
      setColumnWidth(el.clientWidth);
      return undefined;
    }
    return observeSize(
      [el],
      (entries) => {
        setColumnWidth(entries?.[0]?.contentBoxSize[0]?.inlineSize ?? el.clientWidth);
      },
      { immediate: false },
    );
  });

  const armLaunchGlide = () => {
    launchArmed = true;
    const rect = untrack(columnEl)?.getBoundingClientRect();
    launchTop = rect && rect.height > 0 ? rect.top : null;
  };

  const measured = createMemo(() => heightMeasured() && columnWidth() !== null);

  return {
    setOuterEl,
    setColumnEl,
    columnWidth,
    measured,
    anchoredTop,
    isLifted,
    gliding,
    columnTransform,
    armLaunchGlide,
    flushHeight,
  };
}
