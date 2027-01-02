import { createEffect, getOwner, onCleanup } from "solid-js";
import {
  ANY_HOVER_QUERY,
  REDUCED_MOTION_QUERY,
  REDUCED_TRANSPARENCY_QUERY,
  subscribeMediaQuery,
  supportsMatchMedia,
} from "../platform/media";

export const SHEEN_PROXIMITY_PX = 140;
const SHEEN_RAIL_RADIUS_PX = 175;
export const SHEEN_SCROLL_COOLDOWN_MS = 150;

export const SHEEN_QUERIES = {
  hover: ANY_HOVER_QUERY,
  reducedMotion: REDUCED_MOTION_QUERY,
  reducedTransparency: REDUCED_TRANSPARENCY_QUERY,
} as const;

type SheenStyle = {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): string;
};

export interface SheenTarget {
  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  style: SheenStyle;
  readonly firstElementChild?: Element | { readonly style: SheenStyle } | null;
}

type SheenRoot = {
  readonly dataset: Record<string, string | undefined>;
};

export type SheenHost = Pick<
  Window,
  | "addEventListener"
  | "removeEventListener"
  | "matchMedia"
  | "requestAnimationFrame"
  | "cancelAnimationFrame"
> &
  Partial<Pick<Window, "setTimeout" | "clearTimeout">> & {
    readonly document?: { readonly documentElement?: SheenRoot | null } | undefined;
  };

type RailAxis = "vertical" | "horizontal";

interface SheenOptions {
  perimeter?: boolean;
  rail?: boolean | RailAxis;
  spot?: boolean;
}

interface Lit {
  perimeter: boolean;
  rail: false | RailAxis;
  spot: boolean;
  spotEl: HTMLSpanElement | null;
  active: boolean;
  touched: boolean;
  x: number;
  y: number;
  alpha: string;
  scale: string;
}

function isDomNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "nodeType" in value;
}

function ensureSpotStyle(el: SheenTarget, lit: Lit): SheenStyle | null {
  if (lit.spotEl) return lit.spotEl.style;
  if (typeof HTMLElement !== "undefined" && el instanceof HTMLElement) {
    const spotEl = el.ownerDocument.createElement("span");
    spotEl.setAttribute("data-sheen-spot", "");
    spotEl.setAttribute("aria-hidden", "true");
    el.append(spotEl);
    lit.spotEl = spotEl;
    return spotEl.style;
  }
  return beamStyle(el);
}

function applySpotWrite(el: SheenTarget, lit: Lit, x: number, y: number, near: boolean): void {
  if (!near) {
    lit.active = false;
    (lit.spotEl?.style ?? beamStyle(el))?.setProperty("opacity", "0");
    return;
  }
  const spotStyle = ensureSpotStyle(el, lit);
  if (spotStyle) {
    if (x !== lit.x || y !== lit.y || !lit.active) {
      spotStyle.setProperty("transform", `translate3d(${x}px, ${y}px, 0)`);
    }
    if (!lit.active) spotStyle.setProperty("opacity", "1");
  }
  lit.active = true;
  lit.touched = true;
  lit.x = x;
  lit.y = y;
}

function beamStyle(el: SheenTarget): SheenStyle | null {
  const child = el.firstElementChild;
  return child && "style" in child ? child.style : null;
}

interface GlassSheen {
  register(el: SheenTarget, options?: SheenOptions): () => void;
  readonly size: number;
  readonly listening: boolean;
}

export function createGlassSheen(host: SheenHost): GlassSheen {
  const registered = new Map<SheenTarget, Lit>();
  let unsubs: (() => void)[] = [];
  let rootObserver: MutationObserver | null = null;
  let mediaMatches = { hover: false, reducedMotion: false, reducedTransparency: false };
  let listening = false;
  let frame = 0;
  let pointer: { x: number; y: number } | null = null;
  let scrolling = false;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;

  const setTimer = (run: () => void, ms: number) =>
    host.setTimeout ? host.setTimeout(run, ms) : globalThis.setTimeout(run, ms);
  const clearTimer = (id: ReturnType<typeof setTimeout> | undefined) => {
    if (id === undefined) return;
    if (host.clearTimeout) host.clearTimeout(id);
    else globalThis.clearTimeout(id);
  };
  const clearScrollCooldown = () => {
    clearTimer(scrollTimer);
    scrollTimer = undefined;
    scrolling = false;
  };

  const rootElement = () => host.document?.documentElement ?? null;

  const isMacNonVibrant = () => {
    const root = rootElement();
    return root?.dataset.shell === "macos" && root.dataset.vibrancy !== "true";
  };

  const allowed = () =>
    mediaMatches.hover &&
    !mediaMatches.reducedMotion &&
    !mediaMatches.reducedTransparency &&
    !isMacNonVibrant();

  const schedule = () => {
    if (!frame) frame = host.requestAnimationFrame(flush);
  };

  const onScroll = () => {
    scrolling = true;
    if (frame) {
      host.cancelAnimationFrame(frame);
      frame = 0;
    }
    clearTimer(scrollTimer);
    scrollTimer = setTimer(() => {
      scrollTimer = undefined;
      scrolling = false;
    }, SHEEN_SCROLL_COOLDOWN_MS);
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    if (e.buttons) {
      if (frame) {
        host.cancelAnimationFrame(frame);
        frame = 0;
      }
      return;
    }
    pointer = { x: e.clientX, y: e.clientY };
    if (scrolling) return;
    schedule();
  };

  const onOut = (e: PointerEvent) => {
    if (e.relatedTarget) return;
    pointer = null;
    if (scrolling) return;
    schedule();
  };

  const onBlur = () => {
    pointer = null;
    if (scrolling) return;
    schedule();
  };

  function flush() {
    frame = 0;
    if (scrolling) return;
    const at = pointer;
    const writes: [SheenTarget, Lit, number, number, boolean, string, string][] = [];
    for (const [el, lit] of registered) {
      if (!at) {
        if (lit.active) writes.push([el, lit, lit.x, lit.y, false, lit.alpha, lit.scale]);
        continue;
      }
      const rect = el.getBoundingClientRect();
      const dx = Math.max(rect.left - at.x, 0, at.x - rect.right);
      const dy = Math.max(rect.top - at.y, 0, at.y - rect.bottom);
      const reach =
        lit.perimeter && dx === 0 && dy === 0
          ? Math.min(at.x - rect.left, rect.right - at.x, at.y - rect.top, rect.bottom - at.y)
          : Math.hypot(dx, dy);
      const near = rect.width > 0 && rect.height > 0 && reach <= SHEEN_PROXIMITY_PX;
      if (lit.rail) {
        if (near) {
          const t = Math.max(0, 1 - reach / SHEEN_PROXIMITY_PX);
          const alpha = (t * t).toFixed(3);
          const perp = lit.rail === "horizontal" ? dy : dx;
          const scale = Math.sqrt(Math.max(0.25, 1 - (perp / SHEEN_RAIL_RADIUS_PX) ** 2)).toFixed(
            3,
          );
          const nextX = lit.rail === "horizontal" ? Math.round(at.x - rect.left) : 0;
          const nextY = lit.rail === "vertical" ? Math.round(at.y - rect.top) : 0;
          writes.push([el, lit, nextX, nextY, true, alpha, scale]);
        } else if (lit.active) {
          writes.push([el, lit, lit.x, lit.y, false, lit.alpha, lit.scale]);
        }
        continue;
      }
      if (near)
        writes.push([
          el,
          lit,
          Math.round(at.x - rect.left),
          Math.round(at.y - rect.top),
          true,
          "",
          "",
        ]);
      else if (lit.active) writes.push([el, lit, lit.x, lit.y, false, "", ""]);
    }
    for (const [el, lit, x, y, near, alpha, scale] of writes) {
      if (lit.rail) {
        if (!near) {
          lit.active = false;
          el.style.setProperty("opacity", "0");
          continue;
        }
        const beam = beamStyle(el);
        if (beam) {
          const moved = lit.rail === "horizontal" ? x !== lit.x : y !== lit.y;
          if (moved || scale !== lit.scale || !lit.active) {
            const tx = lit.rail === "horizontal" ? String(x) + "px" : "0";
            const ty = lit.rail === "vertical" ? String(y) + "px" : "0";
            const scaleFn = lit.rail === "horizontal" ? "scaleX" : "scaleY";
            beam.setProperty("transform", `translate3d(${tx}, ${ty}, 0) ${scaleFn}(${scale})`);
          }
          if (alpha !== lit.alpha || !lit.active) {
            beam.setProperty("opacity", alpha);
          }
        }
        if (!lit.active) el.style.setProperty("opacity", "1");
        lit.active = true;
        lit.touched = true;
        lit.x = x;
        lit.y = y;
        lit.alpha = alpha;
        lit.scale = scale;
        continue;
      }
      if (lit.spot) {
        applySpotWrite(el, lit, x, y, near);
        continue;
      }
      if (!near) {
        lit.active = false;
        el.style.setProperty("--go", "0");
        continue;
      }
      if (x !== lit.x || !lit.active) el.style.setProperty("--gx", `${x}px`);
      if (y !== lit.y || !lit.active) el.style.setProperty("--gy", `${y}px`);
      if (!lit.active) el.style.setProperty("--go", "1");
      lit.active = true;
      lit.touched = true;
      lit.x = x;
      lit.y = y;
    }
  }

  const clear = (el: SheenTarget, lit: Lit) => {
    if (lit.spotEl) {
      lit.spotEl.remove();
      lit.spotEl = null;
    }
    if (!lit.touched) return;
    lit.active = false;
    lit.touched = false;
    if (lit.spot) {
      const spot = beamStyle(el);
      spot?.removeProperty("transform");
      spot?.removeProperty("opacity");
      return;
    }
    if (lit.rail) {
      el.style.removeProperty("opacity");
      const beam = beamStyle(el);
      beam?.removeProperty("transform");
      beam?.removeProperty("opacity");
      return;
    }
    el.style.removeProperty("--go");
    el.style.removeProperty("--gx");
    el.style.removeProperty("--gy");
  };

  const sync = () => {
    const wanted = registered.size > 0 && allowed();
    if (wanted === listening) return;
    listening = wanted;
    if (wanted) {
      for (const [el, lit] of registered) {
        if (lit.spot) ensureSpotStyle(el, lit);
      }
      host.addEventListener("pointermove", onMove, { passive: true });
      host.addEventListener("pointerout", onOut, { passive: true });
      host.addEventListener("blur", onBlur);
      host.addEventListener("scroll", onScroll, { passive: true, capture: true });
      return;
    }
    host.removeEventListener("pointermove", onMove);
    host.removeEventListener("pointerout", onOut);
    host.removeEventListener("blur", onBlur);
    host.removeEventListener("scroll", onScroll, true);
    clearScrollCooldown();
    if (frame) host.cancelAnimationFrame(frame);
    frame = 0;
    pointer = null;
    for (const [el, lit] of registered) clear(el, lit);
  };

  const watchMedia = (on: boolean) => {
    if (on) {
      let initialized = false;
      const keys = ["hover", "reducedMotion", "reducedTransparency"] as const;
      unsubs = keys.map((key) =>
        subscribeMediaQuery(
          SHEEN_QUERIES[key],
          (matches) => {
            mediaMatches[key] = matches;
            if (initialized) sync();
          },
          { host, immediate: true },
        ),
      );
      const root = rootElement();
      if (typeof MutationObserver === "function" && isDomNode(root)) {
        rootObserver = new MutationObserver(() => sync());
        rootObserver.observe(root, {
          attributes: true,
          attributeFilter: ["data-shell", "data-vibrancy"],
        });
      }
      initialized = true;
      return;
    }
    rootObserver?.disconnect();
    rootObserver = null;
    for (const unsub of unsubs) unsub();
    unsubs = [];
    mediaMatches = { hover: false, reducedMotion: false, reducedTransparency: false };
  };

  return {
    register(el, options = {}) {
      if (registered.has(el)) return () => {};
      const rail = options.rail === true ? "vertical" : (options.rail ?? false);
      const spot = !rail && Boolean(options.spot);
      const lit: Lit = {
        perimeter: options.perimeter ?? false,
        rail,
        spot,
        spotEl: null,
        active: false,
        touched: false,
        x: 0,
        y: 0,
        alpha: "",
        scale: "",
      };
      registered.set(el, lit);
      if (registered.size === 1) watchMedia(true);
      sync();
      if (listening && spot) ensureSpotStyle(el, lit);
      if (listening && pointer) schedule();
      return () => {
        const lit = registered.get(el);
        if (!lit) return;
        clear(el, lit);
        registered.delete(el);
        sync();
        if (registered.size === 0) watchMedia(false);
      };
    },
    get size() {
      return registered.size;
    },
    get listening() {
      return listening;
    },
  };
}

let shared: GlassSheen | undefined;

export function glassSheen(el: HTMLElement, options?: SheenOptions): () => void {
  if (!supportsMatchMedia()) return () => {};
  shared ??= createGlassSheen(window);
  return shared.register(el, options);
}

export function glassSheenRef(
  options?: SheenOptions & { enabled?: () => boolean },
): (el: HTMLElement) => void {
  const enabled = options?.enabled;
  if (enabled) {
    let surface: HTMLElement | undefined;
    createEffect(enabled, (active) =>
      active && surface ? glassSheen(surface, options) : undefined,
    );
    return (el) => {
      surface = el;
    };
  }
  let release: (() => void) | null = null;
  if (getOwner()) {
    onCleanup(() => {
      release?.();
      release = null;
    });
  }
  return (el) => {
    release?.();
    release = glassSheen(el, options);
  };
}
