import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { prefersReducedMotion } from "../motion/gestures";
import type { WaapiSpringHandle } from "../motion/spring";
import { addFlightPart, retargetFlight } from "../platform/keyboardFlight";
import { onVisualViewportResize } from "../platform/viewport";
import {
  glideDistance,
  glidesToDock,
  glideToDock,
  type ComposerStageAnchor,
} from "./composerStage";

interface ComposerDockOptions {
  centerAnchor: Accessor<ComposerStageAnchor | null | undefined>;
  centerLift: Accessor<number | undefined>;
  sessionKey: Accessor<string | null>;
  measureHeight: (el: HTMLElement, blockSize?: number) => number;
  onHeightChange: (height: number) => void;
  onSettle: () => void;
}

export function createComposerDock(options: ComposerDockOptions) {
  const [outerEl, setOuterEl] = createSignal<HTMLDivElement | null>(null);
  const [columnEl, setColumnEl] = createSignal<HTMLDivElement | null>(null);
  const [columnWidth, setColumnWidth] = createSignal<number | null>(null);

  createEffect(() => {
    const el = outerEl();
    if (!el) return;
    let resizeFrame = 0;
    const cancelResize = () => {
      if (!resizeFrame) return;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = 0;
    };
    const ro = new ResizeObserver((entries) => {
      options.onHeightChange(options.measureHeight(el, entries[0]?.borderBoxSize?.[0]?.blockSize));
    });
    ro.observe(el, { box: "border-box" });
    const sync = () => {
      cancelResize();
      options.onHeightChange(options.measureHeight(el));
      options.onSettle();
    };
    const scheduleSync = () => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        sync();
      });
    };
    const offViewport = onVisualViewportResize(scheduleSync);
    const offFlight = addFlightPart({
      el: () => el,
      y: () => columnEl()?.getBoundingClientRect().top ?? null,
      sync,
      settle: sync,
    });
    window.addEventListener("resize", scheduleSync);
    sync();
    onCleanup(() => {
      cancelResize();
      ro.disconnect();
      offViewport();
      offFlight();
      window.removeEventListener("resize", scheduleSync);
    });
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

  createEffect(() => {
    const lift = centerLift();
    if (lift > 0) lastLift = lift;
  });

  createEffect(
    on(isLifted, (next, previous) => {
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
    }),
  );
  onCleanup(endGlide);

  const flushHeight = () => {
    const el = outerEl();
    if (!el || !el.isConnected) return;
    options.onHeightChange(options.measureHeight(el));
    options.onSettle();
  };

  createEffect(
    on(
      options.sessionKey,
      () => {
        const expected = options.sessionKey();
        queueMicrotask(() => {
          if (untrack(options.sessionKey) !== expected) return;
          flushHeight();
        });
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    const el = columnEl();
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setColumnWidth(entries[0]?.contentBoxSize?.[0]?.inlineSize ?? el.clientWidth);
    });
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  });

  const armLaunchGlide = () => {
    launchArmed = true;
    const rect = untrack(columnEl)?.getBoundingClientRect();
    launchTop = rect && rect.height > 0 ? rect.top : null;
  };

  return {
    setOuterEl,
    setColumnEl,
    columnWidth,
    anchoredTop,
    isLifted,
    gliding,
    columnTransform,
    armLaunchGlide,
    flushHeight,
  };
}
