import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindSurface, setSurface } from "../surface";
import { addFlightPart, readTranslateY } from "./keyboardFlight";
import {
  bindThemeColor,
  blendPhoneThemeColor,
  registerSheetThemeColor,
  resolveThemeColor,
} from "./themeColor";
import {
  bindVisualViewport,
  computeVisualViewportState,
  getSafeTopInset,
  getVisualViewportBounds,
  isTouchKeyboardOpen,
  onVisualViewportResize,
  readNativeKeyboard,
  touchKeyboardOpen,
} from "./viewport";
import { must } from "../../test/assert";

const fsMod = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ fsMod)) as {
  readFileSync: (url: URL, encoding: string) => string;
};
const shellKeyboardScript = readFileSync(
  new URL("../../../src-tauri/src/keyboard.js", import.meta.url),
  "utf8",
);
const runShellKeyboard = (inset: number, duration = 383, spring?: unknown) =>
  (
    new Function(`return (${shellKeyboardScript})`)() as (
      inset: number,
      duration: number,
      ease: string,
      spring?: unknown,
    ) => void
  )(inset, duration, "ease", spring);

function createViewportHarness(initial?: {
  innerHeight?: number;
  innerWidth?: number;
  vvHeight?: number;
  vvWidth?: number;
  vvOffsetTop?: number;
  vvOffsetLeft?: number;
  vvScale?: number;
  scrollY?: number;
  touch?: boolean;
}) {
  const vv = new EventTarget();
  const state = {
    innerHeight: initial?.innerHeight ?? 793,
    innerWidth: initial?.innerWidth ?? 393,
    vvHeight: initial?.vvHeight ?? 793,
    vvWidth: initial?.vvWidth ?? 393,
    vvOffsetTop: initial?.vvOffsetTop ?? 0,
    vvOffsetLeft: initial?.vvOffsetLeft ?? 0,
    vvScale: initial?.vvScale ?? 1,
    scrollY: initial?.scrollY ?? 0,
    activeElement: null as Element | null,
  };
  Object.defineProperties(vv, {
    height: { get: () => state.vvHeight },
    offsetTop: { get: () => state.vvOffsetTop },
    offsetLeft: { get: () => state.vvOffsetLeft },
    width: { get: () => state.vvWidth },
    scale: { get: () => state.vvScale },
  });
  const props = new Map<string, string>();
  const bodyProps = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const rootProps = new Map<string, string>();
  const rootDataset: Record<string, string> = {};
  const makeStyle = (m: Map<string, string>) => ({
    setProperty: (k: string, v: string) => m.set(k, v),
    removeProperty: (k: string) => m.delete(k),
    getPropertyValue: (k: string) => m.get(k) ?? "",
  });
  const appRoot = { style: makeStyle(rootProps), dataset: rootDataset };
  const docTarget = new EventTarget();
  const winTarget = new EventTarget();
  const scrollTo = vi.fn((_x: number, y: number) => {
    state.scrollY = y;
    if (y === 0 && !state.activeElement && state.vvHeight >= state.innerHeight)
      state.vvOffsetTop = 0;
  });
  vi.stubGlobal("document", {
    get activeElement() {
      return state.activeElement;
    },
    documentElement: { style: makeStyle(props), dataset },
    body: { style: makeStyle(bodyProps) },
    getElementById: (id: string) => (id === "root" ? appRoot : null),
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
  });
  vi.stubGlobal("window", {
    get innerHeight() {
      return state.innerHeight;
    },
    get innerWidth() {
      return state.innerWidth;
    },
    get scrollY() {
      return state.scrollY;
    },
    visualViewport: vv,
    scrollTo,
    matchMedia: (query: string) => ({
      matches: query === "(pointer: coarse)" ? (initial?.touch ?? true) : true,
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
  });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    globalThis.setTimeout(() => cb(0), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => globalThis.clearTimeout(id));
  return {
    vv,
    state,
    props,
    bodyProps,
    dataset,
    rootProps,
    rootDataset,
    docTarget,
    winTarget,
    scrollTo,
  };
}

describe("computeVisualViewportState", () => {
  it.each([
    [
      { innerHeight: 793, vvHeight: 793, vvOffsetTop: 0, vvScale: 1 },
      {
        height: null,
        offsetTop: 0,
        keyboardOpen: false,
        fullKeyboardOpen: false,
        heightShrunk: false,
      },
    ],
    [
      { innerHeight: 793, vvHeight: 791.4, vvOffsetTop: 0, vvScale: 1 },
      {
        height: null,
        offsetTop: 0,
        keyboardOpen: false,
        fullKeyboardOpen: false,
        heightShrunk: false,
      },
    ],
    [
      { innerHeight: 793, vvHeight: 413, vvOffsetTop: 120, vvScale: 1 },
      {
        height: 413,
        offsetTop: 120,
        keyboardOpen: true,
        fullKeyboardOpen: true,
        heightShrunk: true,
      },
    ],
    [
      { innerHeight: 1024, vvHeight: 969, vvOffsetTop: 0, vvScale: 1 },
      {
        height: 969,
        offsetTop: 0,
        keyboardOpen: true,
        fullKeyboardOpen: false,
        heightShrunk: true,
      },
    ],
    [
      { innerHeight: 793, vvHeight: 413, vvOffsetTop: -18, vvScale: 1 },
      { height: 413, offsetTop: 0, keyboardOpen: true, fullKeyboardOpen: true, heightShrunk: true },
    ],
    [
      { innerHeight: 793, vvHeight: 413, vvOffsetTop: 425, vvScale: 1 },
      {
        height: 413,
        offsetTop: 380,
        keyboardOpen: true,
        fullKeyboardOpen: true,
        heightShrunk: true,
      },
    ],
    [
      { innerHeight: 793, vvHeight: 400, vvOffsetTop: 120, vvScale: 1.5 },
      {
        height: null,
        offsetTop: 0,
        keyboardOpen: false,
        fullKeyboardOpen: false,
        heightShrunk: false,
      },
    ],
    [
      { innerHeight: 793, vvHeight: 0, vvOffsetTop: 0, vvScale: 1 },
      {
        height: null,
        offsetTop: 0,
        keyboardOpen: false,
        fullKeyboardOpen: false,
        heightShrunk: false,
      },
    ],
    [
      {
        innerHeight: 492,
        vvHeight: 492,
        vvOffsetTop: 0,
        vvScale: 1,
        baselineHeight: 852,
        hasEditableFocus: true,
        isTouchViewport: true,
      },
      {
        height: null,
        offsetTop: 0,
        keyboardOpen: true,
        fullKeyboardOpen: true,
        heightShrunk: true,
      },
    ],
    [
      {
        innerHeight: 969,
        vvHeight: 969,
        vvOffsetTop: 0,
        vvScale: 1,
        baselineHeight: 1024,
        hasEditableFocus: true,
        isTouchViewport: true,
      },
      {
        height: null,
        offsetTop: 0,
        keyboardOpen: true,
        fullKeyboardOpen: false,
        heightShrunk: true,
      },
    ],
    [
      { innerHeight: 413, vvHeight: 413, vvOffsetTop: 120, vvScale: 1 },
      {
        height: 413,
        offsetTop: 120,
        keyboardOpen: false,
        fullKeyboardOpen: false,
        heightShrunk: false,
      },
    ],
    [
      {
        innerHeight: 500,
        vvHeight: 500,
        vvOffsetTop: 0,
        vvScale: 1,
        baselineHeight: 900,
        hasEditableFocus: true,
        isTouchViewport: false,
      },
      {
        height: null,
        offsetTop: 0,
        keyboardOpen: false,
        fullKeyboardOpen: false,
        heightShrunk: false,
      },
    ],
  ])("computes %j -> %j", (input, expected) => {
    expect(computeVisualViewportState(input)).toEqual(expected);
  });
});

describe("bindVisualViewport & keyboard.js", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const nativeKeyboard = (target: EventTarget, detail: unknown) =>
    target.dispatchEvent(new CustomEvent("ren-native-keyboard", { detail }));

  it("distinguishes shortcut bar from full touch keyboard, ignores fine pointers, and cleans up on unbind", () => {
    const h = createViewportHarness({
      innerHeight: 1024,
      innerWidth: 1366,
      vvHeight: 1024,
      vvWidth: 1366,
      touch: true,
    });
    const unbind = bindVisualViewport();
    h.state.activeElement = {
      tagName: "TEXTAREA",
      readOnly: false,
      disabled: false,
    } as unknown as Element;
    h.state.vvHeight = 955;
    h.vv.dispatchEvent(new Event("resize"));
    flush();
    expect([h.dataset.keyboardOpen, isTouchKeyboardOpen(), touchKeyboardOpen()]).toEqual([
      "true",
      false,
      false,
    ]);
    h.state.vvHeight = 600;
    h.vv.dispatchEvent(new Event("resize"));
    flush();
    expect([isTouchKeyboardOpen(), touchKeyboardOpen()]).toEqual([true, true]);
    unbind();
    flush();
    expect(touchKeyboardOpen()).toBe(false);

    const desktop = createViewportHarness({ touch: false });
    const unbindDesk = bindVisualViewport();
    desktop.state.vvHeight = 413;
    desktop.vv.dispatchEvent(new Event("resize"));
    flush();
    expect([isTouchKeyboardOpen(), touchKeyboardOpen()]).toEqual([false, false]);
    unbindDesk();
  });

  it("skips scroll reset on pinch-zoom and resets stuck offsetTop when keyboard closes", () => {
    const h = createViewportHarness();
    const unbind = bindVisualViewport();
    h.state.vvHeight = 413;
    h.state.vvOffsetTop = 380;
    h.vv.dispatchEvent(new Event("resize"));
    expect([
      h.bodyProps.get("--vv-height"),
      h.bodyProps.get("--vv-top"),
      h.props.has("--vv-height"),
      h.props.has("--vv-top"),
      h.scrollTo.mock.calls.length,
    ]).toEqual(["413px", "380px", false, false, 0]);

    h.state.vvScale = 1.5;
    h.vv.dispatchEvent(new Event("resize"));
    expect([
      h.bodyProps.has("--vv-height"),
      h.dataset.keyboardOpen,
      h.scrollTo.mock.calls.length,
    ]).toEqual([false, undefined, 0]);

    h.state.vvScale = 1;
    h.state.vvHeight = 793;
    h.state.vvOffsetTop = 40;
    h.vv.dispatchEvent(new Event("resize"));
    expect(h.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);
    expect([h.bodyProps.has("--vv-height"), h.bodyProps.has("--vv-top")]).toEqual([false, false]);
    unbind();
  });

  it("tracks resizes-content keyboard across rotation, delayed offsetTop settle, and transient divergence", () => {
    vi.useFakeTimers();
    const h = createViewportHarness({
      innerWidth: 393,
      vvWidth: 393,
      innerHeight: 852,
      vvHeight: 852,
      touch: true,
    });
    const unbind = bindVisualViewport();
    h.state.activeElement = {
      tagName: "TEXTAREA",
      readOnly: false,
      disabled: false,
    } as unknown as Element;
    h.state.innerHeight = 600;
    h.state.vvHeight = 492;
    h.vv.dispatchEvent(new Event("resize"));
    expect([h.bodyProps.get("--vv-height"), h.dataset.keyboardOpen]).toEqual(["492px", "true"]);

    h.state.innerHeight = 492;
    h.state.vvHeight = 492;
    h.vv.dispatchEvent(new Event("resize"));
    expect([
      h.bodyProps.has("--vv-height"),
      h.dataset.keyboardOpen,
      getVisualViewportBounds().height,
    ]).toEqual([false, "true", 492]);

    h.state.innerWidth = 852;
    h.state.vvWidth = 852;
    h.state.innerHeight = 200;
    h.state.vvHeight = 200;
    h.vv.dispatchEvent(new Event("resize"));
    expect([h.dataset.keyboardOpen, getVisualViewportBounds().height]).toEqual(["true", 200]);

    h.state.vvOffsetTop = 180;
    h.state.scrollY = 24;
    vi.advanceTimersByTime(120);
    expect([h.scrollTo.mock.calls.length > 0, h.bodyProps.get("--vv-top")]).toEqual([
      true,
      "180px",
    ]);

    h.state.activeElement = null;
    h.state.vvOffsetTop = 0;
    h.state.innerHeight = 852;
    h.state.vvHeight = 852;
    h.docTarget.dispatchEvent(new Event("focusout"));
    vi.advanceTimersByTime(16);
    expect([h.dataset.keyboardOpen, isTouchKeyboardOpen()]).toEqual([undefined, false]);
    unbind();
  });

  it("writes web --vv-height and --vv-top onto document.body when available instead of :root", () => {
    const h = createViewportHarness({
      innerWidth: 390,
      vvWidth: 390,
      innerHeight: 844,
      vvHeight: 844,
      touch: true,
    });
    const unbind = bindVisualViewport();
    h.state.vvHeight = 508;
    h.state.vvOffsetTop = 12;
    h.vv.dispatchEvent(new Event("resize"));
    expect([
      h.props.has("--vv-height"),
      h.props.has("--vv-top"),
      h.bodyProps.get("--vv-height"),
      h.bodyProps.get("--vv-top"),
      h.dataset.keyboardOpen,
    ]).toEqual([false, false, "508px", "12px", "true"]);
    unbind();
    expect([h.bodyProps.has("--vv-height"), h.bodyProps.has("--vv-top")]).toEqual([false, false]);
  });

  it("coordinates native keyboard event, pre-bound shell state, malformed payloads, and shell keyboard.js", () => {
    vi.useFakeTimers();
    const h = createViewportHarness({
      innerHeight: 874,
      innerWidth: 402,
      vvHeight: 874,
      vvWidth: 402,
    });
    runShellKeyboard(328);
    expect([
      h.dataset.nativeKeyboard,
      h.bodyProps.get("--kb-inset"),
      h.props.has("--kb-inset"),
      h.props.has("--vv-height"),
    ]).toEqual(["true", "328px", false, false]);

    const unbind = bindVisualViewport();
    expect([
      h.props.has("--vv-height"),
      h.dataset.keyboardOpen,
      h.rootProps.get("--vv-height"),
    ]).toEqual([false, "true", "max(120px, calc(100dvh - 328px))"]);

    const heights: number[] = [];
    const snapshots: unknown[] = [];
    const stop = onVisualViewportResize(() => {
      flush();
      heights.push(getVisualViewportBounds().height);
      snapshots.push([
        h.bodyProps.get("--kb-inset"),
        h.props.has("--kb-inset"),
        h.dataset.keyboardOpen,
        touchKeyboardOpen(),
      ]);
    });
    runShellKeyboard(680);
    expect(heights).toEqual([194]);
    runShellKeyboard(0);
    expect([h.dataset.keyboardOpen, h.rootProps.get("--vv-height"), heights]).toEqual([
      undefined,
      "100dvh",
      [194, 874],
    ]);
    expect(snapshots).toEqual([
      ["680px", false, "true", true],
      ["0px", false, undefined, false],
    ]);
    stop();

    nativeKeyboard(h.winTarget, { inset: "328px" });
    expect(h.dataset.keyboardOpen).toBeUndefined();
    unbind();
    expect([h.dataset.keyboardOpen, h.rootProps.has("--vv-height")]).toEqual([undefined, false]);
  });

  it("falls back to documentElement for early pre-body keyboard.js injection and older shells, migrating --kb-inset onto body once ready", () => {
    const h = createViewportHarness({
      innerHeight: 844,
      innerWidth: 390,
      vvHeight: 844,
      vvWidth: 390,
    });
    const savedBody = document.body;
    Object.defineProperty(document, "body", { configurable: true, value: null });
    runShellKeyboard(336);
    expect([
      h.dataset.nativeKeyboard,
      h.props.get("--kb-inset"),
      h.bodyProps.has("--kb-inset"),
    ]).toEqual(["true", "336px", false]);

    Object.defineProperty(document, "body", { configurable: true, value: savedBody });
    const unbind = bindVisualViewport();
    expect([
      h.dataset.keyboardOpen,
      h.rootProps.get("--vv-height"),
      getVisualViewportBounds().height,
    ]).toEqual(["true", "max(120px, calc(100dvh - 336px))", 508]);

    runShellKeyboard(0, 0);
    expect([
      h.props.has("--kb-inset"),
      h.bodyProps.get("--kb-inset"),
      h.dataset.keyboardOpen,
      h.rootProps.get("--vv-height"),
    ]).toEqual([false, "0px", undefined, "100dvh"]);
    unbind();
  });

  it("immediately follows the keyboard when typing dismisses the recent paste row", () => {
    const h = createViewportHarness({ innerHeight: 844, vvHeight: 844 });
    h.state.activeElement = {
      matches: (selector: string) => selector === "[data-composer-input]",
    } as unknown as Element;
    const unbind = bindVisualViewport();
    runShellKeyboard(328);
    expect(getVisualViewportBounds().height).toBe(516);
    runShellKeyboard(301, 0);
    expect(getVisualViewportBounds().height).toBe(543);
    expect(h.rootProps.get("--vv-height")).toBe("max(120px, calc(100dvh - 301px))");
    unbind();
  });

  it("resets drifted visualViewport offsets on the native-keyboard path outside pinch zoom and bounds stuck retries", () => {
    vi.useFakeTimers();
    const h = createViewportHarness({
      innerHeight: 844,
      innerWidth: 390,
      vvHeight: 844,
      vvWidth: 390,
    });
    let clearOnScrollTo = true;
    let echoScrollOnReset = false;
    h.scrollTo.mockImplementation((_x: number, y: number) => {
      h.state.scrollY = y;
      if (y === 0 && clearOnScrollTo) {
        h.state.vvOffsetTop = 0;
        h.state.vvOffsetLeft = 0;
      }
      if (echoScrollOnReset) h.vv.dispatchEvent(new Event("scroll"));
    });

    runShellKeyboard(301, 0);
    const unbind = bindVisualViewport();
    expect(h.scrollTo).not.toHaveBeenCalled();

    h.state.vvOffsetTop = 0.5;
    h.vv.dispatchEvent(new Event("scroll"));
    expect(h.scrollTo).not.toHaveBeenCalled();

    h.state.vvOffsetTop = 44;
    h.vv.dispatchEvent(new Event("scroll"));
    expect(h.scrollTo).toHaveBeenCalledTimes(1);
    expect(h.scrollTo).toHaveBeenLastCalledWith(0, 0);
    expect(h.state.vvOffsetTop).toBe(0);

    h.state.vvOffsetLeft = 18;
    h.vv.dispatchEvent(new Event("scroll"));
    expect(h.scrollTo).toHaveBeenCalledTimes(2);
    expect(h.state.vvOffsetLeft).toBe(0);

    h.state.vvScale = 1.4;
    h.state.vvOffsetTop = 60;
    h.vv.dispatchEvent(new Event("scroll"));
    expect(h.scrollTo).toHaveBeenCalledTimes(2);

    h.state.vvScale = 1;
    h.vv.dispatchEvent(new Event("resize"));
    expect(h.scrollTo).toHaveBeenCalledTimes(3);
    expect(h.state.vvOffsetTop).toBe(0);

    h.scrollTo.mockClear();
    clearOnScrollTo = false;
    echoScrollOnReset = true;
    h.state.vvOffsetTop = 44;
    h.vv.dispatchEvent(new Event("scroll"));
    expect(h.scrollTo).toHaveBeenCalledTimes(1);

    h.vv.dispatchEvent(new Event("scroll"));
    expect(h.scrollTo).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(h.scrollTo).toHaveBeenCalledTimes(4);

    vi.advanceTimersByTime(1000);
    h.vv.dispatchEvent(new Event("scroll"));
    expect(h.scrollTo).toHaveBeenCalledTimes(4);

    clearOnScrollTo = true;
    echoScrollOnReset = false;
    h.docTarget.dispatchEvent(new Event("focusout"));
    vi.advanceTimersByTime(16);
    expect(h.scrollTo).toHaveBeenCalledTimes(5);
    expect(h.state.vvOffsetTop).toBe(0);

    h.scrollTo.mockClear();
    clearOnScrollTo = false;
    h.state.vvOffsetTop = 36;
    runShellKeyboard(0, 0);
    expect(h.scrollTo).toHaveBeenCalledTimes(1);
    clearOnScrollTo = true;
    vi.advanceTimersByTime(120);
    expect(h.scrollTo).toHaveBeenCalledTimes(2);
    expect(h.state.vvOffsetTop).toBe(0);

    unbind();
  });

  it("samples shell springs above the safe area, expands root during live drag, and flushes composer caret outside IME", () => {
    const h = createViewportHarness({ innerHeight: 874, vvHeight: 874 });
    Object.assign(window, {
      matchMedia: (query: string) => ({ matches: !query.includes("reduced-motion") }),
    });
    class FakeTextArea {
      readOnly = false;
      disabled = false;
      scrollTop = 24;
      selectionStart = 3;
      selectionEnd = 3;
      selectionDirection: "forward" | "backward" | "none" = "none";
      matches = (sel: string) => sel === "[data-composer-input]";
      setSelectionRange = vi.fn(() => {
        this.scrollTop = 0;
      });
    }
    vi.stubGlobal("HTMLTextAreaElement", FakeTextArea);
    const textarea = new FakeTextArea();
    h.state.activeElement = textarea as unknown as Element;

    const unbind = bindVisualViewport();
    const animate = vi.fn(
      (_frames: { translate: string }[], _timing: KeyframeAnimationOptions) => ({
        finished: new Promise<void>(() => {}),
        cancel: vi.fn(),
      }),
    );
    const el = { isConnected: true, style: { translate: "" }, animate } as unknown as HTMLElement;
    const insetFromRoot = () =>
      h.rootProps.get("--root-height") === "100dvh"
        ? 0
        : Number(/- (\d+)px/.exec(h.rootProps.get("--vv-height") ?? "")?.[1] ?? 0);
    const remove = addFlightPart({
      el: () => el,
      y: () => 874 - insetFromRoot(),
      dockDrop: (from, to) => (to > from ? 34 : -34),
    });
    const spring = { mass: 1, stiffness: 400, damping: 40, settlingDuration: 0.4 };
    runShellKeyboard(328, 383, spring);
    expect(textarea.setSelectionRange).not.toHaveBeenCalled();
    const [frames, timing] = must(animate.mock.calls[0]);
    expect(timing.easing).toBe("linear");
    expect(frames).toHaveLength(49);
    expect(readTranslateY(must(frames[1]).translate)).toBe(0);
    expect(readTranslateY(must(frames[6]).translate)).toBeCloseTo(34 - 328 * (1 - 2 / Math.E));

    runShellKeyboard(301, 0, spring);
    h.docTarget.dispatchEvent(new Event("compositionstart"));
    nativeKeyboard(h.winTarget, { liveInset: 200 });
    expect(h.rootProps.get("--root-height")).toBe("100dvh");
    expect(h.rootProps.get("--vv-height")).toBe("max(120px, calc(100dvh - 301px))");
    expect(el.style.translate).toBe("0 -200px");
    expect(getVisualViewportBounds().height).toBe(573);
    expect(textarea.setSelectionRange).not.toHaveBeenCalled();

    nativeKeyboard(h.winTarget, { liveInset: 301 });
    expect(h.rootProps.has("--root-height")).toBe(false);
    h.docTarget.dispatchEvent(new Event("compositionend"));
    nativeKeyboard(h.winTarget, { liveInset: 200 });
    expect(textarea.setSelectionRange).toHaveBeenCalledWith(3, 3, "none");
    expect(textarea.scrollTop).toBe(24);

    runShellKeyboard(0, 0);
    expect(h.rootProps.has("--root-height")).toBe(false);
    expect(el.style.translate).toBe("");
    expect(getVisualViewportBounds().height).toBe(874);
    expect(
      readNativeKeyboard({ inset: 328, spring: { ...spring, mass: 0 } })?.spring,
    ).toBeUndefined();
    remove();
    unbind();
  });

  it("accepts a matching native inset after interactive movement and clears flying state", async () => {
    const h = createViewportHarness();
    Object.assign(window, {
      matchMedia: (query: string) => ({ matches: !query.includes("reduced-motion") }),
    });
    const unbind = bindVisualViewport();
    let animatedOffset = 0;
    const animate = vi.fn((frames: { translate: string }[]) => {
      animatedOffset = readTranslateY(must(frames.at(-1)).translate);
      return {
        finished: Promise.resolve(),
        cancel: vi.fn(() => {
          animatedOffset = 0;
        }),
      };
    });
    const el = { isConnected: true, style: { translate: "" }, animate } as unknown as HTMLElement;
    const insetFromRoot = () =>
      h.rootProps.get("--root-height") === "100dvh"
        ? 0
        : Number(/- (\d+)px/.exec(h.rootProps.get("--vv-height") ?? "")?.[1] ?? 0);
    const remove = addFlightPart({
      el: () => el,
      y: () => 793 - insetFromRoot() + (readTranslateY(el.style.translate) || animatedOffset),
    });
    runShellKeyboard(328, 0);
    nativeKeyboard(h.winTarget, { liveInset: 100 });
    expect(h.rootDataset.keyboardFlying).toBe("true");
    expect(h.rootProps.get("--root-height")).toBe("100dvh");
    runShellKeyboard(328, 383);
    expect(animate).toHaveBeenCalledOnce();
    expect(must(animate.mock.calls[0])[0]).toEqual([
      { translate: "0 -100px" },
      { translate: "0 -328px" },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    expect(el.style.translate).toBe("");
    expect(h.rootProps.has("--root-height")).toBe(false);
    expect(h.rootDataset.keyboardFlying).toBeUndefined();
    expect(h.rootDataset.keyboardOpen).toBe("true");
    remove();
    unbind();
  });

  it("marks the root while the composer flies, and clears it on landing and on unbind", async () => {
    vi.useFakeTimers();
    const h = createViewportHarness({
      innerHeight: 874,
      innerWidth: 402,
      vvHeight: 874,
      vvWidth: 402,
    });
    const reduced = { matches: false };
    Object.assign(window, {
      matchMedia: (query: string) =>
        query.includes("reduced-motion") ? reduced : { matches: true },
    });
    let offset = 0;
    vi.stubGlobal("getComputedStyle", () => ({ translate: `0px ${offset}px` }));
    let finish = () => {};
    const easings: string[] = [];
    const el = {
      style: {},
      animate: (frames: { translate: string }[], timing: KeyframeAnimationOptions) => {
        easings.push(String(timing.easing));
        let reject = () => {};
        const finished = new Promise<void>((done, fail) => {
          finish = () => {
            offset = readTranslateY(must(frames[1]).translate);
            done();
          };
          reject = fail;
        });
        return {
          finished,
          cancel: () => {
            offset = 0;
            reject();
          },
        };
      },
    } as unknown as HTMLElement;
    const inset = () => Number(/- (\d+)px/.exec(h.rootProps.get("--vv-height") ?? "")?.[1] ?? 0);
    const removePart = addFlightPart({ el: () => el, y: () => 800 - inset() + offset });
    const unbind = bindVisualViewport();

    const resized = vi.fn();
    const stop = onVisualViewportResize(resized);
    h.props.set("--kb-ease", "linear");
    runShellKeyboard(328);
    expect(easings).toEqual(["ease"]);
    expect(h.rootProps.get("--vv-height")).toBe("100dvh");
    expect(resized).not.toHaveBeenCalled();
    expect([h.rootDataset.keyboardFlying, h.rootDataset.keyboardOpen]).toEqual(["true", undefined]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect([h.rootDataset.keyboardFlying, h.rootDataset.keyboardOpen]).toEqual([undefined, "true"]);

    expect(resized).toHaveBeenCalledTimes(1);
    resized.mockClear();
    h.props.set("--kb-inset", "0px");
    const hide = () => nativeKeyboard(h.winTarget, { inset: 0, duration: 383 });
    hide();
    hide();
    expect(easings).toEqual(["ease", "linear"]);
    expect(resized).not.toHaveBeenCalled();
    expect(h.rootDataset.keyboardFlying).toBe("true");
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(resized).toHaveBeenCalledTimes(1);
    stop();
    runShellKeyboard(328);
    expect(h.rootDataset.keyboardFlying).toBe("true");
    unbind();
    runShellKeyboard(0);
    expect("keyboardFlying" in h.rootDataset).toBe(false);

    reduced.matches = true;
    const unbindReduced = bindVisualViewport();
    runShellKeyboard(328);
    expect([h.rootDataset.keyboardFlying, h.rootDataset.keyboardOpen]).toEqual([undefined, "true"]);
    unbindReduced();
    removePart();
  });

  it("validates readNativeKeyboard, probes safe-top once, and syncs theme-color meta", () => {
    expect(readNativeKeyboard({ inset: 328, duration: 383 })).toEqual({
      inset: 328,
      duration: 383,
    });
    expect(readNativeKeyboard({ inset: -4 })).toEqual({ inset: 0, duration: 0 });
    for (const bad of [null, undefined, 328, {}, { inset: "328px" }, { inset: Infinity }]) {
      expect(readNativeKeyboard(bad)).toBeNull();
    }

    const attached: { style: Record<string, string> }[] = [];
    let safeTop = "52px";
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      createElement: () => ({ style: {} }),
      documentElement: {
        appendChild: (el: { style: Record<string, string> }) => attached.push(el),
      },
    });
    vi.stubGlobal("getComputedStyle", () => ({ top: safeTop }));
    expect(getSafeTopInset()).toBe(52);
    safeTop = "80.6px";
    expect([getSafeTopInset(), attached.length]).toEqual([81, 1]);

    const attrs = new Map([["content", "#0e1116"]]);
    const target = new EventTarget();
    const mq = {
      matches: false,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    const dispose = bindThemeColor(
      {
        querySelector: (s: string) =>
          s === 'meta[name="theme-color"]'
            ? ({ setAttribute: (k: string, v: string) => attrs.set(k, v) } as unknown as Element)
            : null,
      },
      { matchMedia: () => mq },
    );
    mq.matches = true;
    target.dispatchEvent(new Event("change"));
    expect(attrs.get("content")).toBe("#161a20");

    expect([
      blendPhoneThemeColor(0),
      blendPhoneThemeColor(0.5),
      blendPhoneThemeColor(1),
      resolveThemeColor(false, 1),
    ]).toEqual(["#161a20", "#111418", "#0b0d10", "#0e1116"]);

    vi.useFakeTimers();
    const sheetA = registerSheetThemeColor();
    const sheetB = registerSheetThemeColor();
    sheetA.setProgress(1);
    expect(attrs.get("content")).toBe("#0b0d10");
    sheetA.setProgress(0.8);
    vi.advanceTimersByTime(48);
    sheetA.setProgress(0.5);
    expect(attrs.get("content")).toBe("#0b0d10");
    vi.advanceTimersByTime(32);
    expect(attrs.get("content")).toBe("#111418");
    sheetB.setProgress(1);
    expect(attrs.get("content")).toBe("#0b0d10");
    sheetB.dispose();
    expect(attrs.get("content")).toBe("#111418");
    sheetA.setProgress(0.3);
    sheetA.setProgress(0);
    expect(attrs.get("content")).toBe("#161a20");

    sheetA.setProgress(0.2);
    sheetA.setProgress(1);
    expect(attrs.get("content")).toBe("#0b0d10");
    expect(vi.getTimerCount()).toBe(0);
    mq.matches = false;
    target.dispatchEvent(new Event("change"));
    expect(attrs.get("content")).toBe("#0e1116");
    sheetA.dispose();

    dispose();
    mq.matches = true;
    target.dispatchEvent(new Event("change"));
    expect(attrs.get("content")).toBe("#0e1116");
  });

  it("holds theme-color at #000000 under AMOLED across desktop, phone, and phone sheets and reverts on switch back to slate", () => {
    expect([
      resolveThemeColor(false, 0, "amoled"),
      resolveThemeColor(true, 0, "amoled"),
      resolveThemeColor(true, 0.5, "amoled"),
      resolveThemeColor(true, 1, "amoled"),
    ]).toEqual(["#000000", "#000000", "#000000", "#000000"]);

    const attrs = new Map([["content", "#0e1116"]]);
    const dataset: Record<string, string | undefined> = {};
    const target = new EventTarget();
    const mq = {
      matches: false,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    const doc = {
      documentElement: { dataset },
      querySelector: (s: string) =>
        s === 'meta[name="theme-color"]'
          ? ({ setAttribute: (k: string, v: string) => attrs.set(k, v) } as unknown as Element)
          : null,
    };
    const unbindSurface = bindSurface(doc, { location: { search: "" } }, null);
    const unbindTheme = bindThemeColor(doc, { matchMedia: () => mq });

    expect(attrs.get("content")).toBe("#0e1116");
    setSurface("amoled", null);
    flush();
    expect(attrs.get("content")).toBe("#000000");

    mq.matches = true;
    target.dispatchEvent(new Event("change"));
    expect(attrs.get("content")).toBe("#000000");

    const sheet = registerSheetThemeColor();
    sheet.setProgress(1);
    expect(attrs.get("content")).toBe("#000000");

    setSurface("slate", null);
    flush();
    expect(attrs.get("content")).toBe("#0b0d10");

    sheet.dispose();
    expect(attrs.get("content")).toBe("#161a20");

    mq.matches = false;
    target.dispatchEvent(new Event("change"));
    expect(attrs.get("content")).toBe("#0e1116");

    unbindTheme();
    unbindSurface();
  });
});
