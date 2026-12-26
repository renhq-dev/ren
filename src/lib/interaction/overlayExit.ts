import { onCleanup } from "solid-js";
import {
  createSpringSlot,
  playOverlaySpring,
  type SpringLayer,
  type SpringPreset,
} from "../motion/spring";
import { prefersReducedMotion } from "../platform/media";
import { containsAcrossShadows } from "./dialog";
import { isImeKeyEvent } from "./inputGuards";

export const WAAPI_SAFETY_EXIT_MS = 1200;

export const canAnimate = (el: HTMLElement | undefined): el is HTMLElement =>
  typeof el?.animate === "function";

export const setGliding = (els: readonly (HTMLElement | undefined)[], gliding: boolean) => {
  for (const el of els) {
    if (!el) continue;
    if (gliding) el.dataset.gliding = "true";
    else delete el.dataset.gliding;
  }
};

export const opacityPose = ([p = 0]: readonly number[]): Keyframe => ({ opacity: p.toFixed(4) });

export function layeredSurfaceLayers(options: {
  panelEl: HTMLElement;
  panelPose?: ((values: readonly number[]) => Keyframe) | undefined;
  opacityEls: readonly (HTMLElement | undefined)[];
  scrimEl?: HTMLElement | undefined;
}): { els: (HTMLElement | undefined)[]; layers: SpringLayer[] } {
  const els: (HTMLElement | undefined)[] = options.scrimEl
    ? [options.scrimEl, options.panelEl]
    : [options.panelEl];
  const layers: SpringLayer[] = options.scrimEl ? [{ el: options.scrimEl, pose: opacityPose }] : [];
  if (options.panelPose) layers.push({ el: options.panelEl, pose: options.panelPose });
  for (const el of options.opacityEls) {
    if (!el) continue;
    els.push(el);
    layers.push({ el, pose: opacityPose });
  }
  layers.push(
    { el: options.panelEl, pseudoElement: "::before", pose: opacityPose },
    { el: options.panelEl, pseudoElement: "::after", pose: opacityPose },
  );
  return { els, layers };
}

interface OverlayMotionSync {
  mounted: boolean;
  open: boolean;
  panelEl: HTMLElement | undefined;
  ready?: boolean | undefined;
  reduced: boolean;
  exiting: boolean;
  hasEntered: boolean;
  instantOpen?: boolean | undefined;
  preset: SpringPreset;
  launch?: boolean | undefined;
  buildLayers: (panelEl: HTMLElement) => {
    els: readonly (HTMLElement | undefined)[];
    layers: readonly SpringLayer[];
  };
  isSessionOpen: () => boolean;
  onExitRest: () => void;
}

interface OverlayMotion {
  sync: (options: OverlayMotionSync) => void;
  stop: () => void;
}

export function createOverlayMotion(): OverlayMotion {
  const slot = createSpringSlot();
  let glidingEls: readonly (HTMLElement | undefined)[] = [];
  let lastTarget: number | null = null;

  const releaseGliding = () => {
    setGliding(glidingEls, false);
    glidingEls = [];
  };

  const stop = () => {
    slot.stop();
    releaseGliding();
    lastTarget = null;
  };

  return {
    stop,
    sync(options) {
      if (!options.mounted || !options.panelEl || options.ready === false) {
        stop();
        return;
      }
      if (options.reduced) {
        stop();
        if (!options.open && !options.isSessionOpen()) options.onExitRest();
        return;
      }
      if (!canAnimate(options.panelEl)) {
        stop();
        return;
      }
      const target = options.open ? 1 : 0;
      const prev = slot.current();
      if (prev?.target()[0] === target || (!prev && lastTarget === target)) return;
      if (!prev && !options.open && (!options.exiting || !options.hasEntered)) {
        if (options.exiting) options.onExitRest();
        return;
      }
      if (options.open && options.instantOpen) {
        stop();
        return;
      }
      lastTarget = target;
      const { els, layers } = options.buildLayers(options.panelEl);
      playOverlaySpring({
        slot,
        open: options.open,
        preset: options.preset,
        launch: options.launch ?? true,
        layers,
        reducedMotion: prefersReducedMotion,
        onStart: () => {
          setGliding(glidingEls, false);
          glidingEls = els;
          setGliding(els, true);
        },
        onRest: () => {
          releaseGliding();
          if (!options.open && !options.isSessionOpen()) options.onExitRest();
        },
      });
    },
  };
}

export function bindExitingFocus(
  exiting: HTMLElement,
  onTab: (e: KeyboardEvent, inExiting: (node: Node | null) => boolean) => void,
): void {
  const inExiting = (node: Node | null) => Boolean(node && containsAcrossShadows(exiting, node));
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Tab" && !e.defaultPrevented && !isImeKeyEvent(e)) onTab(e, inExiting);
  };
  const onFocusIn = (e: FocusEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || !inExiting(target)) return;
    const related = e.relatedTarget as HTMLElement | null;
    target.blur();
    if (related && related.isConnected && !inExiting(related) && !related.closest("[inert]")) {
      related.focus({ preventScroll: true });
    }
  };
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", onFocusIn, true);
  onCleanup(() => {
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocusIn, true);
  });
}
