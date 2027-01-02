import { createEffect, untrack } from "solid-js";
import { t } from "../i18n/runtime";
import type { FitAddon } from "@xterm/addon-fit";
import type { WebglAddon } from "@xterm/addon-webgl";
import type { IDisposable, ITheme, Terminal } from "@xterm/xterm";
import { openExternalUrl } from "../links";
import { createAnimationFrames, createTimeouts } from "../platform/clock";
import { prefersReducedMotion, subscribeMediaQuery, type MediaQueryHost } from "../platform/media";
import { onSurfaceChange } from "../surface";
import { activeTerminalColors } from "./terminalProtocol";

const SCROLLBACK_LINES = 5000;
const TOUCH_SCROLL_SLOP_PX = 6;
const COLOR_SCHEME_REPORTING_MODE = 2031;
const RESIZE_SETTLE_MS = 120;

const BASE_THEME: ITheme = {
  selectionBackground: "rgba(125, 177, 242, 0.32)",
  scrollbarSliderBackground: "rgba(143, 151, 166, 0.24)",
  scrollbarSliderHoverBackground: "rgba(143, 151, 166, 0.4)",
  scrollbarSliderActiveBackground: "rgba(143, 151, 166, 0.5)",
  black: "#2e343f",
  red: "#e48896",
  green: "#65b89e",
  yellow: "#d4ae6a",
  blue: "#7db1f2",
  magenta: "#c3a6e0",
  cyan: "#7cc5cf",
  white: "#c9d0de",
  brightBlack: "#8f97a6",
  brightRed: "#f6bbc3",
  brightGreen: "#89d1ba",
  brightYellow: "#e5c88e",
  brightBlue: "#adc4e3",
  brightMagenta: "#d9c4f0",
  brightCyan: "#a6dde5",
  brightWhite: "#ffffff",
};

function terminalTheme(): ITheme {
  const colors = activeTerminalColors();
  return {
    ...BASE_THEME,
    ...colors,
    cursorAccent: colors.background,
  };
}

export interface TerminalRenderer {
  term: Terminal;
  fit: FitAddon;
  isQueryReply: () => boolean;
  setWebglActive: (active: boolean) => void;
  dispose: () => void;
}

export interface TerminalRendererOptions {
  active?: boolean;
  onMetricsChange?: () => void;
}

export interface WebglAddonHandle {
  onContextLoss: (listener: () => void) => IDisposable;
  dispose: () => void;
}

type WebglControllerState<TAddon extends WebglAddonHandle> =
  | { kind: "idle" }
  | {
      kind: "attached";
      addon: TAddon;
      offContextLoss: IDisposable;
      canvas: HTMLCanvasElement | null;
    }
  | { kind: "fallback" }
  | { kind: "disposed" };

function disposeSafely(disposable: { dispose: () => void }): void {
  try {
    disposable.dispose();
  } catch {
    return;
  }
}

function findWebglCanvas(
  mount: HTMLElement,
  existing: ReadonlySet<HTMLCanvasElement>,
): HTMLCanvasElement | null {
  for (const canvas of mount.querySelectorAll(".xterm-screen > canvas")) {
    if (
      !(canvas instanceof HTMLCanvasElement) ||
      existing.has(canvas) ||
      canvas.classList.contains("xterm-link-layer")
    ) {
      continue;
    }
    return canvas;
  }
  return null;
}

function loseWebglContext(canvas: HTMLCanvasElement): void {
  try {
    canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    return;
  }
}

function releaseWebglCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  loseWebglContext(canvas);
  canvas.width = 0;
  canvas.height = 0;
}

function cleanupFailedCanvases(mount: HTMLElement, existing: ReadonlySet<HTMLCanvasElement>): void {
  for (const el of mount.querySelectorAll(".xterm-screen > canvas")) {
    if (!(el instanceof HTMLCanvasElement) || existing.has(el)) continue;
    if (el.classList.contains("xterm-link-layer")) {
      el.width = 0;
      el.height = 0;
    } else {
      releaseWebglCanvas(el);
    }
    el.remove();
  }
}

export function createWebglController<TAddon extends WebglAddonHandle>(options: {
  mount: HTMLElement;
  createAddon: () => TAddon;
  loadAddon: (addon: TAddon) => void;
  onFallback?: () => void;
}) {
  let state: WebglControllerState<TAddon> = { kind: "idle" };

  const teardown = (attached: Extract<WebglControllerState<TAddon>, { kind: "attached" }>) => {
    disposeSafely(attached.offContextLoss);
    disposeSafely(attached.addon);
    releaseWebglCanvas(attached.canvas);
  };

  const attach = () => {
    const existing = new Set<HTMLCanvasElement>();
    for (const el of options.mount.querySelectorAll(".xterm-screen > canvas")) {
      if (el instanceof HTMLCanvasElement) existing.add(el);
    }
    let addon: TAddon | null = null;
    try {
      addon = options.createAddon();
      options.loadAddon(addon);
    } catch {
      if (addon) disposeSafely(addon);
      cleanupFailedCanvases(options.mount, existing);
      state = { kind: "fallback" };
      return;
    }
    const current = addon;
    const canvas = findWebglCanvas(options.mount, existing);
    const offContextLoss = current.onContextLoss(() => {
      if (state.kind !== "attached" || state.addon !== current) return;
      const attached = state;
      state = { kind: "fallback" };
      teardown(attached);
      options.onFallback?.();
    });
    state = { kind: "attached", addon: current, offContextLoss, canvas };
  };

  return {
    isAttached: () => state.kind === "attached",
    setActive: (active: boolean) => {
      if (active) {
        switch (state.kind) {
          case "attached":
          case "fallback":
          case "disposed":
            return;
          case "idle":
            attach();
            return;
        }
      }
      switch (state.kind) {
        case "idle":
        case "fallback":
        case "disposed":
          return;
        case "attached": {
          const attached = state;
          state = { kind: "idle" };
          teardown(attached);
          return;
        }
      }
    },
    dispose: (disposeTerminal?: () => void) => {
      switch (state.kind) {
        case "idle":
        case "fallback":
          state = { kind: "disposed" };
          disposeTerminal?.();
          return;
        case "disposed":
          return;
        case "attached": {
          const attached = state;
          state = { kind: "disposed" };
          disposeSafely(attached.offContextLoss);
          if (disposeTerminal) disposeTerminal();
          else disposeSafely(attached.addon);
          releaseWebglCanvas(attached.canvas);
          return;
        }
      }
    },
  };
}

export type DevicePixelRatioHost = MediaQueryHost & {
  readonly devicePixelRatio: number;
  addEventListener: (type: "resize", listener: () => void) => void;
  removeEventListener: (type: "resize", listener: () => void) => void;
};

export function observeDevicePixelRatio(
  win: DevicePixelRatioHost | null | undefined,
  onChange: () => void,
): () => void {
  if (!win) return () => {};
  let currentDpr = win.devicePixelRatio;
  let offMedia = () => {};
  let active = true;

  const watch = () => {
    offMedia();
    offMedia = subscribeMediaQuery(`(resolution: ${currentDpr}dppx)`, sync, {
      host: win,
    });
  };

  const sync = () => {
    if (!active) return;
    const next = win.devicePixelRatio;
    if (next === currentDpr) return;
    currentDpr = next;
    watch();
    onChange();
  };

  watch();
  win.addEventListener("resize", sync);
  return () => {
    active = false;
    offMedia();
    win.removeEventListener("resize", sync);
  };
}

const TERMINAL_SHADOW_OVERRIDES = `
:host {
  display: block;
  width: 100%;
  height: 100%;
}
.ren-xterm-mount {
  width: 100%;
  height: 100%;
}
.scrollbar.vertical > .slider {
  clip-path: inset(2px 4px round 3px);
}
.xterm-helper-textarea {
  font-size: var(--text-input);
  letter-spacing: var(--text-input-tracking);
}
.ren-xterm-hint {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
`;

const shadowStyleSheets = new WeakMap<Document, Map<string, CSSStyleSheet>>();

function applyShadowStyles(root: ShadowRoot, doc: Document, cssText: string): void {
  let byCss = shadowStyleSheets.get(doc);
  if (!byCss) {
    byCss = new Map();
    shadowStyleSheets.set(doc, byCss);
  }
  let sheet = byCss.get(cssText);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    byCss.set(cssText, sheet);
  }
  root.adoptedStyleSheets = [sheet];
}

export function createTerminalShadow(
  host: HTMLElement,
  cssText: string,
): { root: ShadowRoot; mount: HTMLDivElement } {
  const doc = host.ownerDocument;
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  root.replaceChildren();
  applyShadowStyles(root, doc, `${cssText}\n${TERMINAL_SHADOW_OVERRIDES}`);
  const mount = doc.createElement("div");
  mount.className = "ren-xterm-mount";
  root.append(mount);
  return { root, mount };
}

export async function loadTerminalRenderer() {
  const [{ Terminal }, { FitAddon }, { WebLinksAddon }, { WebglAddon }, xtermCss] =
    await Promise.all([
      import("@xterm/xterm"),
      import("@xterm/addon-fit"),
      import("@xterm/addon-web-links"),
      import("@xterm/addon-webgl"),
      import("@xterm/xterm/css/xterm.css?inline"),
    ]);

  return (host: HTMLElement, options?: TerminalRendererOptions): TerminalRenderer => {
    const { fontFamily, fontSize } = getComputedStyle(host);
    const { mount } = createTerminalShadow(host, xtermCss.default);
    const openLink = (_event: MouseEvent, url: string) => {
      openExternalUrl(url);
    };
    const term = new Terminal({
      fontFamily,
      fontSize: parseFloat(fontSize),
      theme: terminalTheme(),
      scrollback: SCROLLBACK_LINES,
      cursorBlink: !prefersReducedMotion(),
      linkHandler: { activate: openLink },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon(openLink));
    const isQueryReply = watchQueryReplies(term);
    term.open(mount);
    let lastActiveMode: "webgl" | "dom" = "dom";
    const webgl = createWebglController<WebglAddon>({
      mount,
      createAddon: () => new WebglAddon(),
      loadAddon: (addon) => term.loadAddon(addon),
      onFallback: () => {
        if (lastActiveMode === "dom") return;
        lastActiveMode = "dom";
        options?.onMetricsChange?.();
      },
    });
    if (options?.active ?? true) {
      webgl.setActive(true);
      if (webgl.isAttached()) lastActiveMode = "webgl";
    }
    if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit();
    const setWebglActive = (nextActive: boolean) => {
      webgl.setActive(nextActive);
      if (!nextActive) return;
      const nextMode = webgl.isAttached() ? "webgl" : "dom";
      if (nextMode !== lastActiveMode) {
        lastActiveMode = nextMode;
        options?.onMetricsChange?.();
      }
    };
    const offSurface = onSurfaceChange(() => {
      term.options.theme = terminalTheme();
    });
    return {
      term,
      fit,
      isQueryReply,
      setWebglActive,
      dispose: () => {
        offSurface();
        webgl.dispose(() => term.dispose());
        mount.remove();
      },
    };
  };
}

export function watchQueryReplies({ parser }: Terminal): () => boolean {
  let replying = false;
  const answer = () => {
    replying = true;
    queueMicrotask(() => {
      replying = false;
    });
    return false;
  };
  for (const id of [
    { final: "c" },
    { prefix: ">", final: "c" },
    { final: "n" },
    { prefix: "?", final: "n" },
    { intermediates: "$", final: "p" },
  ]) {
    parser.registerCsiHandler(id, answer);
  }
  parser.registerCsiHandler(
    { prefix: "?", intermediates: "$", final: "p" },
    (params) => params[0] === COLOR_SCHEME_REPORTING_MODE || answer(),
  );
  parser.registerDcsHandler({ intermediates: "$", final: "q" }, answer);
  for (const code of [10, 11, 12]) {
    parser.registerOscHandler(code, (data) => data.trim() === "?" && answer());
  }
  return () => replying;
}

function scrollLines(term: Terminal, lines: number, at: Touch): void {
  if (term.buffer.active.type === "normal" && term.modes.mouseTrackingMode === "none") {
    term.scrollLines(lines);
    return;
  }
  term.element?.dispatchEvent(
    new WheelEvent("wheel", {
      deltaY: lines,
      deltaMode: WheelEvent.DOM_DELTA_LINE,
      clientX: at.clientX,
      clientY: at.clientY,
      bubbles: true,
      cancelable: true,
    }),
  );
}

export function bindTouchScroll(term: Terminal, host: HTMLElement): () => void {
  let lastY: number | null = null;
  let scrolling = false;
  let hostHeight = 0;

  const onStart = (e: TouchEvent) => {
    lastY = e.touches.length === 1 ? (e.touches[0]?.clientY ?? null) : null;
    scrolling = false;
    hostHeight = lastY !== null ? host.clientHeight : 0;
  };
  const onMove = (e: TouchEvent) => {
    if (lastY === null) return;
    const touch = e.touches[0];
    if (!touch) return;
    const distance = lastY - touch.clientY;
    if (!scrolling && Math.abs(distance) < TOUCH_SCROLL_SLOP_PX) return;
    const height = hostHeight;
    const rows = term.rows;
    if (height <= 0 || rows <= 0 || !Number.isFinite(height) || !Number.isFinite(rows)) return;
    scrolling = true;
    e.preventDefault();
    const rowHeight = height / rows;
    const lines = Math.trunc(distance / rowHeight);
    if (lines === 0) return;
    lastY -= lines * rowHeight;
    scrollLines(term, lines, touch);
  };

  host.addEventListener("touchstart", onStart, { passive: true });
  host.addEventListener("touchmove", onMove, { passive: false });
  return () => {
    host.removeEventListener("touchstart", onStart);
    host.removeEventListener("touchmove", onMove);
  };
}

export function bindTerminalOptions(input: {
  renderer: () => TerminalRenderer | undefined;
  hintEl: () => HTMLElement | undefined;
  label: () => string;
  escapeCloses: () => boolean;
  acceptsStreamData: () => boolean;
  active?: () => boolean;
}) {
  const { renderer, hintEl, escapeCloses, acceptsStreamData, active } = input;
  createEffect(
    () => ({
      textarea: renderer()?.term.textarea,
      hintNode: hintEl(),
      label: input.label(),
      hint: escapeCloses()
        ? t("terminals.canvas.hintEscapeCloses")
        : t("terminals.canvas.hintDefault"),
    }),
    ({ textarea, hintNode, label, hint }) => {
      if (!textarea) return;
      textarea.setAttribute("aria-label", label);
      if (hintNode) hintNode.textContent = hint;
    },
  );

  createEffect(
    () => ({ term: renderer()?.term, disabled: !acceptsStreamData() }),
    ({ term, disabled }) => {
      if (term) term.options.disableStdin = disabled;
    },
  );

  createEffect(
    () => ({ term: renderer()?.term, blink: (active?.() ?? true) && !prefersReducedMotion() }),
    ({ term, blink }) => {
      if (term) term.options.cursorBlink = blink;
    },
  );

  createEffect(
    () => ({ current: renderer(), isActive: active?.() ?? true }),
    ({ current, isActive }) => {
      current?.setWebglActive(isActive);
    },
  );
}

export function createTerminalFitController(options: {
  getHost: () => HTMLElement | undefined;
  getRenderer: () => TerminalRenderer | undefined;
  isActive: () => boolean;
  isRailGliding: () => boolean;
  onLayout: (size: { rows: number; cols: number }, layoutOptions?: { claim?: boolean }) => void;
}) {
  const fitFrames = createAnimationFrames();
  const fitTimer = createTimeouts();
  let lastWidth = 0;
  let lastHeight = 0;
  let metricsDirty = false;
  let needsFitOnReveal = false;
  let fitPending = false;
  let immediateFitQueued = false;
  let pendingClaim = false;

  const runFit = () => {
    const claim = pendingClaim;
    pendingClaim = false;
    fitPending = false;
    immediateFitQueued = false;
    const created = untrack(options.getRenderer);
    const host = options.getHost();
    if (!created || !host || !untrack(options.isActive)) return;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (width === 0 || height === 0) return;
    if (!metricsDirty && width === lastWidth && height === lastHeight) {
      if (claim) {
        options.onLayout({ rows: created.term.rows, cols: created.term.cols }, { claim: true });
      }
      return;
    }
    metricsDirty = false;
    lastWidth = width;
    lastHeight = height;
    created.fit.fit();
    options.onLayout(
      { rows: created.term.rows, cols: created.term.cols },
      claim ? { claim: true } : undefined,
    );
  };

  const scheduleImmediate = () => {
    fitTimer.cancel();
    fitPending = true;
    immediateFitQueued = true;
    fitFrames.replace(() => {
      immediateFitQueued = false;
      if (untrack(options.isRailGliding) || !untrack(options.isActive)) return;
      runFit();
    });
  };

  return {
    seed: (host: HTMLElement) => {
      lastWidth = host.clientWidth;
      lastHeight = host.clientHeight;
    },
    onResize: () => {
      if (!untrack(options.isActive)) {
        needsFitOnReveal = true;
        fitPending = false;
        immediateFitQueued = false;
        fitTimer.cancel();
        fitFrames.cancel();
        return;
      }
      if (untrack(options.isRailGliding)) {
        fitPending = false;
        immediateFitQueued = false;
        fitTimer.cancel();
        fitFrames.cancel();
        return;
      }
      if (immediateFitQueued) return;
      const host = options.getHost();
      if (!host) return;
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (width === 0 || height === 0) return;
      if (width === lastWidth && height === lastHeight) return;
      if (lastWidth === 0 || lastHeight === 0) {
        scheduleImmediate();
        return;
      }
      fitFrames.cancel();
      fitPending = true;
      fitTimer.replace(() => {
        if (untrack(options.isRailGliding) || !untrack(options.isActive)) return;
        scheduleImmediate();
      }, RESIZE_SETTLE_MS);
    },
    onMetricsChange: () => {
      metricsDirty = true;
      if (!untrack(options.isActive)) {
        needsFitOnReveal = true;
        fitPending = false;
        immediateFitQueued = false;
        fitTimer.cancel();
        fitFrames.cancel();
        return;
      }
      if (untrack(options.isRailGliding)) {
        fitPending = false;
        immediateFitQueued = false;
        fitTimer.cancel();
        fitFrames.cancel();
        return;
      }
      scheduleImmediate();
    },
    onGlideSettle: () => {
      if (untrack(options.isActive)) scheduleImmediate();
      else needsFitOnReveal = true;
    },
    onReveal: (revealOptions?: { reclaim?: boolean }): boolean => {
      const reclaim = Boolean(revealOptions?.reclaim);
      if (needsFitOnReveal || metricsDirty || lastWidth === 0 || lastHeight === 0) {
        needsFitOnReveal = false;
        if (reclaim) pendingClaim = true;
        if (!untrack(options.isRailGliding)) scheduleImmediate();
        return true;
      }
      if (pendingClaim && !untrack(options.isRailGliding)) {
        scheduleImmediate();
        return true;
      }
      return false;
    },
    syncBeforeClaim: (): boolean => {
      const created = untrack(options.getRenderer);
      const host = options.getHost();
      if (!created || !host || !untrack(options.isActive) || untrack(options.isRailGliding)) {
        return false;
      }
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (width === 0 || height === 0) return false;
      if (!metricsDirty && width === lastWidth && height === lastHeight) return false;
      fitTimer.cancel();
      fitFrames.cancel();
      fitPending = false;
      immediateFitQueued = false;
      pendingClaim = false;
      metricsDirty = false;
      lastWidth = width;
      lastHeight = height;
      created.fit.fit();
      options.onLayout({ rows: created.term.rows, cols: created.term.cols }, { claim: true });
      return true;
    },
    onHide: () => {
      fitTimer.cancel();
      fitFrames.cancel();
      immediateFitQueued = false;
      if (fitPending) {
        fitPending = false;
        needsFitOnReveal = true;
      }
    },
    cancel: () => {
      fitTimer.cancel();
      fitFrames.cancel();
      fitPending = false;
      immediateFitQueued = false;
      pendingClaim = false;
    },
  };
}
