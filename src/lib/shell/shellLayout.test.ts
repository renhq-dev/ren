import "../../test/resizeObserver";
import { createRenderEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubFrames } from "../../test/domStubs";
import { FakeAnimatable } from "../../test/waapi";
import { must } from "../../test/assert";

vi.mock("../platform/viewport", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bindVisualViewport: () => () => {},
  onVisualViewportResize: () => () => {},
}));

const { createShellLayout } = await import("./shellLayout");
const { createMobileDrawerController } = await import("./mobileDrawer");
const { bindOverlay } = await import("../interaction/overlay");
const { isPaneGliding, livePaneWidth, PANE_GLIDE_MS, stopChromeGlide, stopPaneGlide } =
  await import("./paneGlide");

let transitions = 0;
let reduced = false;
let dispose: (() => void) | undefined;

const listeners = { addEventListener: () => {}, removeEventListener: () => {} };

beforeEach(() => {
  transitions = 0;
  reduced = false;
  const stored = JSON.stringify({
    leftWidth: 260,
    leftOpen: true,
    detailsOpen: false,
    detailsWidth: 320,
  });
  vi.stubGlobal("window", {
    ...listeners,
    innerWidth: 1000,
    matchMedia: (query: string) => ({ matches: reduced && query.includes("reduce"), ...listeners }),
  });
  vi.stubGlobal("localStorage", { getItem: () => stored, setItem: () => {} });
  vi.stubGlobal("document", {
    ...listeners,
    documentElement: { dataset: {}, style: { setProperty: () => {} } },
    querySelector: () => null,
    startViewTransition: () => {
      transitions++;
      throw new Error("no document transition");
    },
  });
});

afterEach(() => {
  stopPaneGlide();
  stopChromeGlide();
  dispose?.();
  vi.unstubAllGlobals();
});

const mount = () => {
  const layout = createRoot((d) => {
    dispose = d;
    return createShellLayout({
      hasBooted: () => true,
      hasThread: () => true,
      hasDraft: () => false,
      readyThreadId: () => "t1",
    });
  });
  flush();
  return layout;
};

const makePane = () => {
  const anim = new FakeAnimatable();
  const widthWrites: string[] = [];
  let width = "";
  const el = Object.assign(anim, {
    inert: false,
    contains: () => false,
    querySelector: () => null,
    style: {
      get width() {
        return width;
      },
      set width(value: string) {
        width = value;
        widthWrites.push(value);
      },
    },
  });
  return { el, widthWrites };
};

function mountWithPanes() {
  const layout = mount();
  const aside = makePane();
  const right = makePane();
  const mainInner = makePane();
  const mainCard = new FakeAnimatable();
  const mainRightEdge = new FakeAnimatable();
  const leftDivider = new FakeAnimatable();
  const rightDivider = new FakeAnimatable();
  layout.refs.aside(aside.el as unknown as HTMLElement);
  layout.refs.rightAside(right.el as unknown as HTMLElement);
  layout.refs.mainLeftEdge(mainCard as unknown as HTMLElement);
  layout.refs.mainRightEdge(mainRightEdge as unknown as HTMLElement);
  layout.refs.mainInner(mainInner.el as unknown as HTMLElement);
  layout.refs.leftDivider(leftDivider as unknown as HTMLElement);
  layout.refs.rightDivider(rightDivider as unknown as HTMLElement);
  layout.refs.main({ querySelector: () => null } as unknown as HTMLElement);
  return { layout, aside, right, mainCard, mainRightEdge, mainInner, leftDivider, rightDivider };
}

describe("createShellLayout", () => {
  it("cancels a queued folder reveal on teardown", () => {
    const frames = stubFrames();
    const layout = mount();
    layout.revealFolder("work");
    expect(frames.pending()).toBe(1);
    dispose?.();
    expect(frames.pending()).toBe(0);
  });

  it("floors keyboard resizing at the macOS shell minimum only in the macOS shell", () => {
    const shrink = () => {
      const layout = mount();
      for (let i = 0; i < 6; i++) {
        layout.resizeLeftBy(-16);
        flush();
      }
      const result = [layout.leftMin, layout.leftSidebarWidth()];
      dispose?.();
      return result;
    };
    expect(shrink()).toEqual([200, 200]);
    document.documentElement.dataset.shell = "macos";
    expect(shrink()).toEqual([216, 216]);
  });

  it("docks the right sidebar after sidebar closes at 1000px, commits rapid toggles, and returns focus from closing sidebar", () => {
    const focused: string[] = [];
    const toggle = { focus: () => focused.push("toggle") };
    const row = {};
    const layout = mount();
    layout.refs.aside({
      contains: (el: unknown) => el === row,
      querySelector: () => null,
    } as unknown as HTMLElement);
    layout.refs.chrome({
      style: { setProperty: () => {}, removeProperty: () => {} },
      querySelector: () => toggle,
    } as unknown as HTMLDivElement);
    Object.defineProperty(document, "activeElement", { get: () => row, configurable: true });

    expect(layout.rightSidebarDockable()).toBe(false);
    layout.toggleRightSidebar("shortcut");
    flush();
    expect([layout.barPopover(), layout.barPopoverMotion()]).toEqual(["rightSidebar", "none"]);
    layout.toggleRightSidebar("shortcut");
    flush();
    expect([layout.barPopover(), layout.barPopoverMotion()]).toEqual([null, "none"]);
    layout.setBarPopoverOpen("rightSidebar", true);
    flush();
    expect([layout.barPopover(), layout.barPopoverMotion()]).toEqual(["rightSidebar", undefined]);
    layout.setBarPopoverOpen("rightSidebar", false);
    flush();
    layout.toggleLeftSidebar();
    flush();
    expect([layout.leftSidebarOpen(), focused]).toEqual([false, ["toggle"]]);
    layout.toggleRightSidebar();
    flush();
    expect([layout.rightSidebarDocked(), layout.barPopover(), transitions]).toEqual([
      true,
      null,
      0,
    ]);
  });

  it("tracks splitter drag, ignores secondary mouse buttons, suppresses selectstart while dragging, and resets on double-click", () => {
    const setItem = vi.fn<(key: string, value: string) => void>();
    const stored = JSON.stringify({
      leftWidth: 340,
      leftOpen: true,
      detailsOpen: true,
      detailsWidth: 360,
    });
    const docListeners = new Set<(ev: Event) => void>();
    vi.stubGlobal("window", Object.assign(Object.create(window), { innerWidth: 1440 }));
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
    const rootWrites: Array<[string, string]> = [];
    vi.stubGlobal(
      "document",
      Object.assign(Object.create(document), {
        documentElement: {
          dataset: {},
          style: {
            setProperty: (k: string, v: string) => rootWrites.push([k, v]),
          },
        },
        addEventListener: (type: string, fn: (ev: Event) => void, capture?: boolean) => {
          if (type === "selectstart" && capture) docListeners.add(fn);
        },
        removeEventListener: (type: string, fn: (ev: Event) => void, capture?: boolean) => {
          if (type === "selectstart" && capture) docListeners.delete(fn);
        },
      }),
    );
    const layout = mount();
    const frames = stubFrames();
    const aside = makePane();
    const right = makePane();
    const leftToolsVars = new Map<string, string>();
    const leftToolsWrites: Array<[string, string]> = [];
    const rightToolsVars = new Map<string, string>();
    const rightToolsWrites: Array<[string, string]> = [];
    const noticeVars = new Map<string, string>();
    const noticeWrites: Array<[string, string]> = [];
    layout.refs.aside(aside.el as unknown as HTMLElement);
    layout.refs.rightAside(right.el as unknown as HTMLElement);
    layout.refs.leftTools({
      style: {
        setProperty: (k: string, v: string) => {
          leftToolsVars.set(k, v);
          leftToolsWrites.push([k, v]);
        },
      },
    } as unknown as HTMLDivElement);
    layout.refs.rightTools({
      style: {
        setProperty: (k: string, v: string) => {
          rightToolsVars.set(k, v);
          rightToolsWrites.push([k, v]);
        },
      },
    } as unknown as HTMLDivElement);
    layout.refs.globalNotices({
      style: {
        setProperty: (k: string, v: string) => {
          noticeVars.set(k, v);
          noticeWrites.push([k, v]);
        },
      },
    } as unknown as HTMLDivElement);
    expect([
      aside.el.style.width,
      right.el.style.width,
      leftToolsVars.get("--left-w"),
      rightToolsVars.get("--right-w"),
      noticeVars.get("--left-w"),
      noticeVars.get("--right-w"),
    ]).toEqual(["340px", "360px", "340px", "360px", "340px", "360px"]);
    const handlers: Record<string, (e: unknown) => void> = {};
    const target = {
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => true,
      releasePointerCapture: vi.fn(),
      setAttribute: () => {},
      addEventListener: (t: string, fn: (e: unknown) => void) => (handlers[t] = fn),
      removeEventListener: () => {},
    };
    const start = (button: number, x: number) =>
      layout.startPaneResize("left", {
        currentTarget: target,
        pointerId: 1,
        pointerType: "mouse",
        button,
        clientX: x,
        preventDefault: vi.fn(),
      } as unknown as PointerEvent & { currentTarget: HTMLElement });

    start(2, 340);
    flush();
    expect(layout.draggingPane()).toBeNull();
    start(0, 340);
    flush();
    const ev = { preventDefault: vi.fn() };
    for (const fn of docListeners) fn(ev as unknown as Event);
    expect(ev.preventDefault).toHaveBeenCalledTimes(1);
    const move = (clientX: number) => must(handlers.pointermove)({ pointerId: 1, clientX });
    move(350);
    move(360);
    expect(leftToolsVars.get("--left-w")).toBe("340px");
    expect(frames.pending()).toBe(1);
    frames.flush();
    flush();
    expect([
      aside.el.style.width,
      leftToolsVars.get("--left-w"),
      noticeVars.get("--left-w"),
    ]).toEqual(["360px", "360px", "360px"]);
    move(380);
    frames.flush();
    flush();
    aside.widthWrites.length = 0;
    right.widthWrites.length = 0;
    leftToolsWrites.length = 0;
    rightToolsWrites.length = 0;
    noticeWrites.length = 0;
    must(handlers.pointerup)({ pointerId: 1, type: "pointerup" });
    flush();
    expect([
      layout.leftSidebarWidth(),
      aside.el.style.width,
      leftToolsVars.get("--left-w"),
      noticeVars.get("--left-w"),
    ]).toEqual([380, "380px", "380px", "380px"]);
    expect([
      aside.widthWrites,
      right.widthWrites,
      leftToolsWrites,
      rightToolsWrites,
      noticeWrites,
    ]).toEqual([[], [], [], [], []]);

    expect(frames.pending()).toBe(0);

    start(0, 380);
    flush();
    move(350);
    frames.flush();
    flush();
    expect([
      aside.el.style.width,
      leftToolsVars.get("--left-w"),
      noticeVars.get("--left-w"),
    ]).toEqual(["350px", "350px", "350px"]);
    move(330);
    must(handlers.pointercancel)({ pointerId: 1, type: "pointercancel" });
    frames.flush();
    flush();
    expect([
      layout.leftSidebarWidth(),
      aside.el.style.width,
      leftToolsVars.get("--left-w"),
      noticeVars.get("--left-w"),
    ]).toEqual([380, "380px", "380px", "380px"]);

    layout.resetPaneWidth("left", { fromDoubleClick: true });
    flush();
    expect(layout.leftSidebarWidth()).toBe(380);
    layout.resetPaneWidth("left");
    flush();
    expect([
      layout.leftSidebarWidth(),
      aside.el.style.width,
      leftToolsVars.get("--left-w"),
      noticeVars.get("--left-w"),
    ]).toEqual([260, "260px", "260px", "260px"]);
    expect(JSON.parse(setItem.mock.lastCall?.[1] ?? "null")).toMatchObject({
      leftWidth: 260,
      detailsWidth: 360,
    });
    expect(rootWrites.filter(([k]) => k === "--left-w" || k === "--right-w")).toEqual([]);
  });

  it("glides panes and 1px dividers on GPU transforms with zero aside/mainInner width writes and reverses cleanly mid-flight", () => {
    const click = { detail: 1 } as unknown as MouseEvent;
    const { layout, aside, mainCard, mainRightEdge, mainInner, leftDivider } = mountWithPanes();
    const chromeVars = new Map<string, string>();
    layout.refs.shell({
      style: { setProperty: () => {} },
      querySelectorAll: () => [],
    } as unknown as HTMLDivElement);
    layout.refs.chrome({
      style: {
        setProperty: (k: string, v: string) => chromeVars.set(k, v),
        removeProperty: (k: string) => chromeVars.delete(k),
      },
    } as unknown as HTMLDivElement);

    expect(aside.el.style.width).toBe("260px");
    aside.widthWrites.length = 0;

    layout.toggleLeftSidebar(click);
    expect([
      layout.leftSidebarOpen(),
      layout.leftSidebarPresent(),
      layout.leftSidebarGliding(),
      layout.mainGliding(),
      chromeVars.get("--chrome-morph-left"),
    ]).toEqual([false, true, true, true, `${PANE_GLIDE_MS}ms`]);
    expect([aside.widthWrites, mainInner.widthWrites]).toEqual([[], []]);
    expect([
      mainCard.running.size,
      mainRightEdge.running.size,
      mainInner.el.running.size,
      aside.el.running.size,
      leftDivider.running.size,
    ]).toEqual([1, 1, 1, 1, 1]);
    expect(leftDivider.last()!.ends()).toEqual([
      { transform: "translate3d(260px, 0, 0)" },
      { transform: "translate3d(0px, 0, 0)" },
    ]);
    mainCard.last()!.seek(64);
    const mid = livePaneWidth("left", 0);
    expect(mid).toBeLessThan(260);
    expect(aside.el.style.width).toBe("260px");
    aside.widthWrites.length = 0;

    layout.toggleLeftSidebar(click);
    expect(livePaneWidth("left", 0)).toBeCloseTo(mid, 2);
    mainCard.last()!.finish();
    flush();
    expect([
      layout.leftSidebarGliding(),
      isPaneGliding("left"),
      layout.mainGliding(),
      chromeVars.get("--chrome-morph-left"),
    ]).toEqual([false, false, false, "0ms"]);

    layout.toggleLeftSidebar("shortcut");
    flush();
    expect([
      layout.leftSidebarOpen(),
      layout.leftSidebarGliding(),
      isPaneGliding("left"),
      chromeVars.get("--chrome-morph-left"),
    ]).toEqual([false, false, false, "0ms"]);

    layout.toggleLeftSidebar({ detail: 0 } as unknown as MouseEvent);
    flush();
    expect([layout.leftSidebarOpen(), layout.leftSidebarGliding(), isPaneGliding("left")]).toEqual([
      true,
      false,
      false,
    ]);

    reduced = true;
    expect(aside.el.style.width).toBe("260px");
    aside.widthWrites.length = 0;

    layout.toggleLeftSidebar(click);
    flush();
    expect([layout.leftSidebarOpen(), layout.leftSidebarGliding()]).toEqual([false, false]);
    expect(aside.el.inert).toBe(true);
    layout.toggleLeftSidebar("shortcut");
    flush();
    expect([layout.leftSidebarOpen(), aside.el.inert]).toEqual([true, false]);
  });

  it("glides the docked right sidebar and scopes its capped destination width to chromeEl so TopChrome glides without jumping at settlement", () => {
    const stored = JSON.stringify({
      leftWidth: 260,
      leftOpen: false,
      detailsOpen: true,
      detailsWidth: 420,
    });
    vi.stubGlobal("window", Object.assign(Object.create(window), { innerWidth: 1180 }));
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem: () => {} });
    const rootVars = new Map<string, string>();
    const rootWrites: Array<[string, string]> = [];
    vi.stubGlobal(
      "document",
      Object.assign(Object.create(document), {
        documentElement: {
          dataset: {},
          style: {
            setProperty: (k: string, v: string) => {
              rootVars.set(k, v);
              rootWrites.push([k, v]);
            },
          },
        },
      }),
    );
    const { layout, right, mainCard } = mountWithPanes();
    const rightToolsVars = new Map<string, string>();
    const rightToolsWrites: Array<[string, string]> = [];
    const noticeVars = new Map<string, string>();
    const noticeOverlay = Object.assign(new FakeAnimatable(), {
      style: {
        setProperty: (k: string, v: string) => noticeVars.set(k, v),
      },
    });
    const rightTools = Object.assign(new FakeAnimatable(), {
      dataset: { chromeSide: "right" },
      style: {
        setProperty: (k: string, v: string) => {
          rightToolsVars.set(k, v);
          rightToolsWrites.push([k, v]);
        },
      },
      getBoundingClientRect: () => {
        const widthVar = rightToolsVars.get("--right-w") ?? "0px";
        return { left: 1180 - Number.parseFloat(widthVar), top: 8, width: 82 };
      },
    });
    layout.refs.shell({
      style: { setProperty: () => {} },
      querySelectorAll: () => [rightTools],
    } as unknown as HTMLDivElement);
    layout.refs.chrome({
      style: {
        setProperty: () => {},
        removeProperty: () => {},
      },
    } as unknown as HTMLDivElement);
    layout.refs.rightTools(rightTools as unknown as HTMLDivElement);
    layout.refs.globalNotices(noticeOverlay as unknown as HTMLDivElement);

    expect([
      right.el.style.width,
      rightToolsVars.get("--right-w"),
      noticeVars.get("--right-w"),
      rootVars.has("--right-w"),
    ]).toEqual(["420px", "420px", "420px", false]);
    rootWrites.length = 0;
    layout.toggleLeftSidebar({ detail: 1 } as unknown as MouseEvent);
    expect([
      layout.rightSidebarSlot(),
      layout.rightSidebarGliding(),
      layout.rightSidebarResizer(),
    ]).toEqual([true, true, false]);
    expect(right.el.last()!.ends()).toEqual([
      { transform: "translate3d(0px, 0, 0)" },
      { transform: "translate3d(182px, 0, 0)" },
    ]);
    expect(noticeOverlay.last()!.ends()).toEqual([
      {
        left: "calc(var(--safe-inline) + 0px + var(--space-3))",
        right: "calc(var(--safe-inline) + 420px + var(--space-3))",
      },
      {
        left: "calc(var(--safe-inline) + 260px + var(--space-3))",
        right: "calc(var(--safe-inline) + 238px + var(--space-3))",
      },
    ]);
    expect(rootWrites.filter(([k]) => k === "--right-w" || k === "--left-w")).toEqual([]);
    expect(right.el.style.width).toBe("420px");
    expect([rightToolsVars.get("--right-w"), noticeVars.get("--right-w")]).toEqual([
      "238px",
      "238px",
    ]);
    expect(rightTools.last()!.ends()).toEqual([
      { transform: "translate3d(-182px, 0px, 0)" },
      { transform: "translate3d(0px, 0px, 0)" },
    ]);
    expect(mainCard.running.size).toBe(1);

    const parseInset = (expr: string) =>
      Number.parseFloat(expr.match(/\+\s*(-?\d+(?:\.\d+)?)px\s*\+/)?.[1] ?? "NaN");
    mainCard.last()!.seek(60);
    noticeOverlay.last()!.seek(60);
    const midLeft = livePaneWidth("left", 0);
    const midRight = livePaneWidth("right", 0);
    expect(parseInset(noticeOverlay.last()!.sample("left"))).toBeCloseTo(midLeft, 0);
    expect(parseInset(noticeOverlay.last()!.sample("right"))).toBeCloseTo(midRight, 0);

    layout.toggleLeftSidebar({ detail: 1 } as unknown as MouseEvent);
    expect(parseInset(String(noticeOverlay.last()!.ends()[0]?.left ?? ""))).toBeCloseTo(midLeft, 1);
    expect(parseInset(String(noticeOverlay.last()!.ends()[0]?.right ?? ""))).toBeCloseTo(
      midRight,
      1,
    );
    expect(noticeOverlay.last()!.ends()[1]).toEqual({
      left: "calc(var(--safe-inline) + 0px + var(--space-3))",
      right: "calc(var(--safe-inline) + 420px + var(--space-3))",
    });
    mainCard.last()!.seek(60);
    noticeOverlay.last()!.seek(60);
    expect(parseInset(noticeOverlay.last()!.sample("left"))).toBeCloseTo(
      livePaneWidth("left", 0),
      0,
    );
    expect(parseInset(noticeOverlay.last()!.sample("right"))).toBeCloseTo(
      livePaneWidth("right", 0),
      0,
    );

    layout.toggleLeftSidebar({ detail: 1 } as unknown as MouseEvent);
    rightToolsWrites.length = 0;
    mainCard.last()!.finish();
    flush();
    expect([
      layout.rightSidebarGliding(),
      layout.rightSidebarResizer(),
      right.el.style.width,
      rightToolsVars.get("--right-w"),
      noticeVars.get("--right-w"),
      noticeOverlay.running.size,
    ]).toEqual([false, true, "238px", "238px", "238px", 0]);
    expect(rightToolsWrites.filter(([k]) => k === "--right-w")).toEqual([]);
    expect(rootWrites.filter(([k]) => k === "--right-w" || k === "--left-w")).toEqual([]);
  });

  it("keeps stationary pane insets on gliding global notices, attaches notices mounted mid-glide, and restores scoped widths on glide cancel", () => {
    const stored = JSON.stringify({
      leftWidth: 300,
      leftOpen: true,
      detailsOpen: false,
      detailsWidth: 280,
    });
    vi.stubGlobal("window", Object.assign(Object.create(window), { innerWidth: 1440 }));
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem: () => {} });
    const { layout, mainCard } = mountWithPanes();
    layout.refs.shell({
      style: { setProperty: () => {} },
      querySelectorAll: () => [],
    } as unknown as HTMLDivElement);
    layout.refs.chrome({
      style: { setProperty: () => {}, removeProperty: () => {} },
    } as unknown as HTMLDivElement);

    const parseInset = (expr: string) =>
      Number.parseFloat(expr.match(/\+\s*(-?\d+(?:\.\d+)?)px\s*\+/)?.[1] ?? "NaN");

    layout.openRightSidebar({ detail: 1 } as unknown as MouseEvent);
    mainCard.last()!.seek(60);
    const liveRightAtMount = livePaneWidth("right", 0);

    const noticeVars = new Map<string, string>();
    const lateNotice = Object.assign(new FakeAnimatable(), {
      style: {
        setProperty: (k: string, v: string) => noticeVars.set(k, v),
      },
    });
    layout.refs.globalNotices(lateNotice as unknown as HTMLDivElement);
    expect([noticeVars.get("--left-w"), noticeVars.get("--right-w")]).toEqual(["300px", "280px"]);
    expect(lateNotice.running.size).toBe(1);
    expect(parseInset(String(lateNotice.last()!.ends()[0]?.left ?? ""))).toBeCloseTo(300, 1);
    expect(parseInset(String(lateNotice.last()!.ends()[0]?.right ?? ""))).toBeCloseTo(
      liveRightAtMount,
      1,
    );
    expect(lateNotice.last()!.ends()[1]).toEqual({
      left: "calc(var(--safe-inline) + 300px + var(--space-3))",
      right: "calc(var(--safe-inline) + 280px + var(--space-3))",
    });

    layout.toggleRightSidebar("shortcut");
    flush();
    expect([
      layout.rightSidebarGliding(),
      lateNotice.running.size,
      noticeVars.get("--left-w"),
      noticeVars.get("--right-w"),
    ]).toEqual([false, 0, "300px", "280px"]);
  });

  it("syncs scoped widths across right drag, late-mounted global notices, keyboard resize, viewport clamp, and mobile transitions without touching :root", () => {
    const stored = JSON.stringify({
      leftWidth: 280,
      leftOpen: true,
      detailsOpen: true,
      detailsWidth: 340,
    });
    const mqListeners = new Set<() => void>();
    const resizeListeners = new Set<() => void>();
    let mobileMatches = false;
    let innerWidth = 1440;
    const rootWrites: Array<[string, string]> = [];
    vi.stubGlobal("window", {
      get innerWidth() {
        return innerWidth;
      },
      addEventListener: (type: string, fn: () => void) => {
        if (type === "resize") resizeListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === "resize") resizeListeners.delete(fn);
      },
      matchMedia: (query: string) => ({
        get matches() {
          return query.includes("max-width") ? mobileMatches : false;
        },
        addEventListener: (_type: string, fn: () => void) => {
          if (query.includes("max-width")) mqListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: () => void) => {
          if (query.includes("max-width")) mqListeners.delete(fn);
        },
      }),
    });
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem: () => {} });
    vi.stubGlobal(
      "document",
      Object.assign(Object.create(document), {
        documentElement: {
          dataset: {},
          style: {
            setProperty: (k: string, v: string) => rootWrites.push([k, v]),
          },
        },
      }),
    );

    const layout = mount();
    const frames = stubFrames();
    const aside = makePane();
    const right = makePane();
    const leftToolsVars = new Map<string, string>();
    const rightToolsVars = new Map<string, string>();
    const rightToolsWrites: Array<[string, string]> = [];
    layout.refs.aside(aside.el as unknown as HTMLElement);
    layout.refs.rightAside(right.el as unknown as HTMLElement);
    layout.refs.leftTools({
      style: {
        setProperty: (k: string, v: string) => leftToolsVars.set(k, v),
      },
    } as unknown as HTMLDivElement);
    layout.refs.rightTools({
      style: {
        setProperty: (k: string, v: string) => {
          rightToolsVars.set(k, v);
          rightToolsWrites.push([k, v]);
        },
      },
    } as unknown as HTMLDivElement);

    const handlers: Record<string, (e: unknown) => void> = {};
    const target = {
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => true,
      releasePointerCapture: vi.fn(),
      setAttribute: () => {},
      addEventListener: (t: string, fn: (e: unknown) => void) => (handlers[t] = fn),
      removeEventListener: () => {},
    };
    layout.startPaneResize("right", {
      currentTarget: target,
      pointerId: 7,
      pointerType: "mouse",
      button: 0,
      clientX: 1100,
      preventDefault: vi.fn(),
    } as unknown as PointerEvent & { currentTarget: HTMLElement });
    flush();

    must(handlers.pointermove)({ pointerId: 7, clientX: 1060 });
    frames.flush();
    flush();
    expect([right.el.style.width, rightToolsVars.get("--right-w")]).toEqual(["380px", "380px"]);
    expect(layout.stageWidth()).toBe(780);

    const noticeVars = new Map<string, string>();
    const noticeWrites: Array<[string, string]> = [];
    layout.refs.globalNotices({
      style: {
        setProperty: (k: string, v: string) => {
          noticeVars.set(k, v);
          noticeWrites.push([k, v]);
        },
      },
    } as unknown as HTMLDivElement);
    expect([noticeVars.get("--left-w"), noticeVars.get("--right-w")]).toEqual(["280px", "380px"]);

    right.widthWrites.length = 0;
    rightToolsWrites.length = 0;
    noticeWrites.length = 0;
    must(handlers.pointerup)({ pointerId: 7, type: "pointerup" });
    flush();
    expect([
      layout.effectiveRightSidebarWidth(),
      right.el.style.width,
      rightToolsVars.get("--right-w"),
      noticeVars.get("--right-w"),
    ]).toEqual([380, "380px", "380px", "380px"]);
    expect([right.widthWrites, rightToolsWrites, noticeWrites]).toEqual([[], [], []]);

    layout.resizeRightSidebarBy(-20);
    layout.resizeLeftBy(20);
    flush();
    expect([
      aside.el.style.width,
      right.el.style.width,
      leftToolsVars.get("--left-w"),
      rightToolsVars.get("--right-w"),
      noticeVars.get("--left-w"),
      noticeVars.get("--right-w"),
    ]).toEqual(["300px", "360px", "300px", "360px", "300px", "360px"]);

    innerWidth = 1240;
    for (const fn of resizeListeners) fn();
    flush();
    expect([
      layout.effectiveRightSidebarWidth(),
      right.el.style.width,
      rightToolsVars.get("--right-w"),
      noticeVars.get("--right-w"),
    ]).toEqual([258, "258px", "258px", "258px"]);

    mobileMatches = true;
    for (const fn of mqListeners) fn();
    flush();
    expect(aside.el.style.width).toBe("");

    mobileMatches = false;
    for (const fn of mqListeners) fn();
    flush();
    expect(aside.el.style.width).toBe("300px");

    expect(rootWrites.filter(([k]) => k === "--left-w" || k === "--right-w")).toEqual([]);
  });

  it("keeps mobile drawer main lock on aria-hidden + focus guard with on-demand inert for reachesPage, defers aside inert on close, and respects reduced motion", () => {
    vi.useFakeTimers();
    class FakeElement {
      offsetParent: object | null = {};
      tabIndex = 0;
      tagName = "BUTTON";
      isContentEditable = false;
      blur = vi.fn();
      focus = vi.fn();
      matches = () => false;
      hasAttribute = () => false;
      closest = () => null;
    }
    vi.stubGlobal("HTMLElement", FakeElement);
    const frames = stubFrames();
    const docListeners = new Map<string, Set<(e: unknown) => void>>();
    const mqListeners = new Set<() => void>();
    let mobileMatches = true;
    let coarse = false;
    let activeElement: unknown = null;
    vi.stubGlobal("window", {
      ...listeners,
      innerWidth: 390,
      matchMedia: (q: string) => ({
        get matches() {
          if (q.includes("reduce")) return reduced;
          if (q.includes("max-width")) return mobileMatches;
          if (q === "(pointer: coarse)") return coarse;
          return false;
        },
        addEventListener: (_type: string, fn: () => void) => {
          if (q.includes("max-width")) mqListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: () => void) => {
          if (q.includes("max-width")) mqListeners.delete(fn);
        },
      }),
    });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("document", {
      ...listeners,
      documentElement: { dataset: {}, style: { setProperty: () => {} } },
      getElementById: () => null,
      querySelector: () => null,
      get activeElement() {
        return activeElement;
      },
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (e: unknown) => void) => {
        docListeners.get(type)?.delete(fn);
      },
    });
    const emit = (type: string, event: Record<string, unknown>) => {
      for (const fn of Array.from(docListeners.get(type) ?? [])) fn(event);
    };

    const { layout, setReadyThreadId } = createRoot((d) => {
      dispose = d;
      const [readyThreadId, setReadyThreadId] = createSignal<string | undefined>("t1");
      return {
        layout: createShellLayout({
          hasBooted: () => true,
          hasThread: () => true,
          hasDraft: () => false,
          readyThreadId,
        }),
        setReadyThreadId: (v: string | undefined) => {
          setReadyThreadId(v);
          flush();
        },
      };
    });
    flush();
    const mainChild = new FakeElement();
    const asideChild = new FakeElement();
    asideChild.focus.mockImplementation(() => {
      activeElement = asideChild;
    });
    mainChild.blur.mockImplementation(() => {
      if (activeElement === mainChild) activeElement = null;
    });
    const mkEl = (children: FakeElement[]) => {
      const attrs = new Map<string, string>();
      let inert = false;
      const inertWrites: boolean[] = [];
      return {
        get inert() {
          return inert;
        },
        set inert(v: boolean) {
          inert = v;
          inertWrites.push(v);
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        contains: (node: unknown) => children.includes(node as FakeElement),
        querySelector: () => null,
        querySelectorAll: () => children,
        inertWrites,
      };
    };
    const mainEl = mkEl([mainChild]);
    const asideEl = mkEl([asideChild]);
    layout.refs.main(mainEl as unknown as HTMLElement);
    layout.refs.aside(asideEl as unknown as HTMLElement);

    activeElement = mainChild;
    layout.setMobileLeftSidebarOpen(true);
    flush();
    expect(layout.mobileLeftSidebarSettled()).toBe(true);
    expect([
      mainEl.getAttribute("aria-hidden"),
      mainEl.inert,
      mainEl.inertWrites,
      mainChild.blur.mock.calls.length,
    ]).toEqual(["true", false, [], 1]);
    emit("focusin", { target: mainChild });
    expect([mainChild.blur.mock.calls.length, asideChild.focus.mock.calls.length]).toEqual([2, 1]);

    vi.advanceTimersByTime(900);
    flush();
    expect([mainEl.getAttribute("aria-hidden"), mainEl.inert, mainEl.inertWrites]).toEqual([
      "true",
      false,
      [],
    ]);
    emit("focusin", { target: mainChild });
    expect([mainChild.blur.mock.calls.length, asideChild.focus.mock.calls.length]).toEqual([3, 2]);

    const focusComposer = vi.fn();
    layout.runWhenMainInteractive(focusComposer);
    expect(focusComposer).not.toHaveBeenCalled();

    layout.setMobileLeftSidebarOpen(false);
    flush();
    expect(layout.mobileLeftSidebarSettled()).toBe(false);
    expect([
      focusComposer.mock.calls.length,
      mainEl.getAttribute("aria-hidden"),
      mainEl.inertWrites,
      asideEl.getAttribute("aria-hidden"),
      asideEl.inert,
    ]).toEqual([1, null, [], "true", false]);
    vi.advanceTimersByTime(900);
    flush();
    expect(layout.mobileLeftSidebarSettled()).toBe(true);
    expect([asideEl.inert, mainEl.inert, mainEl.inertWrites]).toEqual([true, false, []]);

    layout.setMobileLeftSidebarOpen(true);
    flush();
    expect([asideEl.inert, mainEl.inert]).toEqual([false, false]);
    emit("keydown", {
      key: "a",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 65,
      target: { tagName: "INPUT" },
    });
    expect([mainEl.inert, mainEl.inertWrites]).toEqual([false, []]);
    emit("keydown", {
      key: "a",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 65,
      target: { tagName: "DIV" },
    });
    expect([mainEl.inert, mainEl.inertWrites]).toEqual([true, [true]]);
    layout.setMobileLeftSidebarOpen(false);
    flush();
    expect([mainEl.inert, mainEl.inertWrites, asideEl.inert]).toEqual([
      false,
      [true, false],
      false,
    ]);
    vi.advanceTimersByTime(900);
    flush();
    expect([asideEl.inert, mainEl.inertWrites]).toEqual([true, [true, false]]);

    mainEl.inertWrites.length = 0;
    layout.setMobileLeftSidebarOpen(true);
    flush();
    let disposeModal: (() => void) | undefined;
    createRoot((d) => {
      disposeModal = d;
      bindOverlay({ modal: true, onClose: () => {} });
    });
    emit("keydown", {
      key: "f",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 70,
      target: { tagName: "DIV" },
    });
    disposeModal?.();
    expect([mainEl.inert, mainEl.inertWrites]).toEqual([true, [true]]);
    mobileMatches = false;
    for (const fn of mqListeners) fn();
    flush();
    expect([layout.isMobile(), mainEl.inert, mainEl.inertWrites, asideEl.inert]).toEqual([
      false,
      false,
      [true, false],
      false,
    ]);

    mobileMatches = true;
    reduced = true;
    mainEl.inertWrites.length = 0;
    for (const fn of mqListeners) fn();
    flush();
    expect(asideEl.inert).toBe(true);
    layout.setMobileLeftSidebarOpen(true);
    flush();
    expect([
      mainEl.getAttribute("aria-hidden"),
      mainEl.inert,
      mainEl.inertWrites,
      asideEl.inert,
    ]).toEqual(["true", false, [], false]);
    emit("focusin", { target: mainChild });
    expect(asideChild.focus.mock.calls.length).toBe(3);
    layout.setMobileLeftSidebarOpen(false);
    flush();
    expect([asideEl.inert, mainEl.inert, mainEl.inertWrites]).toEqual([true, false, []]);
    reduced = false;

    layout.toggleLeftSidebar("shortcut");
    flush();
    expect([
      layout.mobileLeftSidebarOpen(),
      layout.mobileLeftSidebarMotion(),
      asideEl.inert,
    ]).toEqual([true, "none", false]);
    layout.toggleLeftSidebar("shortcut");
    flush();
    expect([
      layout.mobileLeftSidebarOpen(),
      layout.mobileLeftSidebarMotion(),
      asideEl.inert,
    ]).toEqual([false, "none", true]);
    layout.toggleLeftSidebar({ detail: 1 } as unknown as MouseEvent);
    flush();
    expect([layout.mobileLeftSidebarOpen(), layout.mobileLeftSidebarMotion()]).toEqual([
      true,
      undefined,
    ]);
    layout.setMobileLeftSidebarOpen(false);
    flush();
    vi.advanceTimersByTime(900);
    flush();

    layout.setMobileLeftSidebarOpen(true);
    flush();
    const first = vi.fn();
    const second = vi.fn();
    layout.deferCloseMobileLeftSidebar(first);
    frames.flush();
    flush();
    expect([layout.mobileLeftSidebarOpen(), first.mock.calls.length]).toEqual([true, 0]);
    layout.deferCloseMobileLeftSidebar(second);
    frames.flush();
    flush();
    expect([
      layout.mobileLeftSidebarOpen(),
      first.mock.calls.length,
      second.mock.calls.length,
    ]).toEqual([true, 0, 0]);
    frames.flush();
    flush();
    expect([
      layout.mobileLeftSidebarOpen(),
      first.mock.calls.length,
      second.mock.calls.length,
    ]).toEqual([false, 0, 1]);

    layout.setBarPopoverOpen("rightSidebar", true);
    flush();
    setReadyThreadId("t2");
    expect(layout.barPopover()).toBe("rightSidebar");
    frames.flush();
    frames.flush();
    flush();
    expect(layout.barPopover()).toBeNull();

    const originEl = new FakeElement();
    activeElement = originEl;
    mobileMatches = false;
    for (const fn of mqListeners) fn();
    flush();
    layout.toggleRightSidebar("shortcut");
    flush();
    expect(layout.barPopover()).toBe("rightSidebar");
    expect(layout.barPopoverByKeyboard()).toBe(true);
    expect(layout.barPopoverReturnFocus()).toBe(originEl);

    mobileMatches = true;
    for (const fn of mqListeners) fn();
    flush();
    const drawerToggle = new FakeElement();
    drawerToggle.focus.mockImplementation(() => {
      activeElement = drawerToggle;
    });
    activeElement = drawerToggle;
    const activeRow = new FakeElement();
    const laterRow = new FakeElement();
    const checkLater = vi.spyOn(laterRow, "matches");
    const candidates = vi.fn(() => [asideChild, laterRow]);
    const activeButton = vi.fn<() => FakeElement | null>(() => activeRow);
    activeRow.focus.mockImplementation(() => {
      activeElement = activeRow;
    });
    Object.assign(asideEl, {
      querySelector: activeButton,
      querySelectorAll: candidates,
      contains: (node: unknown) => node === asideChild || node === activeRow || node === laterRow,
    });
    const tap = { detail: 1, currentTarget: drawerToggle } as unknown as MouseEvent;
    coarse = true;
    Object.assign(mainEl, { querySelector: () => drawerToggle });
    mainChild.tagName = "TEXTAREA";
    activeElement = mainChild;
    layout.toggleLeftSidebar(tap);
    flush();
    frames.flush();
    expect(activeElement).toBeNull();
    layout.setMobileLeftSidebarOpen(false);
    flush();
    frames.flush();
    expect(activeElement).toBeNull();
    expect(drawerToggle.focus).not.toHaveBeenCalled();

    layout.toggleLeftSidebar("shortcut");
    flush();
    frames.flush();
    expect(activeElement).toBe(activeRow);
    mobileMatches = false;
    for (const fn of mqListeners) fn();
    flush();
    activeElement = null;
    mobileMatches = true;
    for (const fn of mqListeners) fn();
    flush();
    layout.setMobileLeftSidebarOpen(true);
    flush();
    frames.flush();
    expect(activeElement).toBeNull();
    layout.setMobileLeftSidebarOpen(false);
    flush();
    frames.flush();
    expect(activeElement).toBeNull();

    laterRow.focus.mockImplementation(() => {
      activeElement = laterRow;
    });
    for (const shiftKey of [false, true]) {
      activeElement = null;
      layout.openLeftSidebar(tap);
      flush();
      frames.flush();
      expect(activeElement).toBeNull();
      const preventDefault = vi.fn();
      emit("keydown", { key: "Tab", shiftKey, preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(activeElement).toBe(shiftKey ? laterRow : asideChild);
      layout.closeMobileLeftSidebar({ restoreFocus: true, byKeyboard: true });
      flush();
      frames.flush();
      expect(activeElement).toBe(drawerToggle);
    }
    candidates.mockClear();
    checkLater.mockClear();
    layout.toggleLeftSidebar("shortcut");
    flush();
    frames.flush();
    expect(activeElement).toBe(activeRow);
    expect(candidates).not.toHaveBeenCalled();
    layout.closeMobileLeftSidebar({ restoreFocus: true, byKeyboard: true });
    flush();
    frames.flush();

    activeButton.mockReturnValue(null);
    drawerToggle.focus.mockClear();
    asideChild.focus.mockClear();
    layout.toggleLeftSidebar("shortcut");
    flush();
    frames.flush();
    expect(asideChild.focus).toHaveBeenCalledTimes(1);
    expect(activeElement).toBe(asideChild);
    expect(checkLater).not.toHaveBeenCalled();
    layout.closeMobileLeftSidebar({ restoreFocus: true, byKeyboard: true });
    flush();
    frames.flush();
    expect(drawerToggle.focus).toHaveBeenCalledTimes(1);
    expect(activeElement).toBe(drawerToggle);

    layout.toggleLeftSidebar("shortcut");
    flush();
    frames.flush();
    const sortBtn = new FakeElement();
    const usageBtn = new FakeElement();
    const popItem = new FakeElement();
    const popPanel = Object.assign(new FakeElement(), {
      contains: (node: unknown) => node === popPanel || node === popItem,
      querySelectorAll: () => [popItem],
    });
    const drawerAside = Object.assign(new FakeElement(), {
      contains: (node: unknown) =>
        node === drawerAside || node === asideChild || node === sortBtn || node === usageBtn,
      querySelectorAll: () => [asideChild, sortBtn, usageBtn],
    });
    layout.refs.aside(drawerAside as unknown as HTMLElement);
    sortBtn.focus.mockImplementation(() => {
      activeElement = sortBtn;
    });
    usageBtn.focus.mockImplementation(() => {
      activeElement = usageBtn;
    });
    asideChild.focus.mockImplementation(() => {
      activeElement = asideChild;
    });
    let popClosed = 0;
    let rmPop = () => {};
    createRoot((disposeOverlay) => {
      bindOverlay({
        modal: false,
        contains: (el) =>
          el === (popPanel as unknown as Element) || el === (popItem as unknown as Element),
        panel: () => popPanel as unknown as HTMLElement,
        opener: () => usageBtn as unknown as HTMLElement,
        onClose: () => {
          popClosed++;
          rmPop();
        },
      });
      rmPop = disposeOverlay;
    });
    activeElement = popItem;
    const tabOut = {
      key: "Tab",
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    emit("keydown", tabOut);
    expect(tabOut.defaultPrevented).toBe(true);
    expect(popClosed).toBe(1);
    expect(activeElement).toBe(asideChild);
    vi.useRealTimers();
  });

  it("hides the docked right sidebar when neither a thread nor draft location is active and restores it without losing the saved preference", () => {
    vi.stubGlobal("window", {
      ...listeners,
      innerWidth: 1440,
      matchMedia: () => ({ matches: false, ...listeners }),
    });
    const stored = JSON.stringify({
      leftWidth: 260,
      leftOpen: true,
      detailsOpen: true,
      detailsWidth: 300,
    });
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem: () => {} });
    const [hasThread, setHasThread] = createSignal(true);
    const [hasDraft, setHasDraft] = createSignal(false);
    const layout = createRoot((d) => {
      dispose = d;
      return createShellLayout({
        hasBooted: () => true,
        hasThread,
        hasDraft,
        readyThreadId: () => (hasThread() ? "t1" : undefined),
      });
    });

    expect(layout.rightSidebarSlot()).toBe(true);
    setHasThread(false);
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarPresent()]).toEqual([false, false]);
    layout.toggleRightSidebar("shortcut");
    flush();
    expect(layout.rightSidebarSlot()).toBe(false);

    setHasDraft(true);
    flush();
    expect(layout.rightSidebarSlot()).toBe(true);
    setHasDraft(false);
    flush();
    expect(layout.rightSidebarSlot()).toBe(false);
    setHasThread(true);
    flush();
    expect(layout.rightSidebarSlot()).toBe(true);
  });

  it("keeps the docked right rail stable on unset desktop drafts, hides it on harnessBlocked without mutating detailsOpen, and gates non-dockable popovers until a location is chosen", () => {
    const saved: Array<{ detailsOpen?: boolean }> = [];
    let stored = JSON.stringify({
      leftWidth: 260,
      leftOpen: true,
      detailsOpen: true,
      detailsWidth: 280,
    });
    const setItem = (_key: string, value: string) => {
      stored = value;
      saved.push(JSON.parse(value) as { detailsOpen?: boolean });
    };
    const resizeListeners = new Set<() => void>();
    let winWidth = 1440;
    vi.stubGlobal("window", {
      ...listeners,
      get innerWidth() {
        return winWidth;
      },
      addEventListener: (type: string, fn: () => void) => {
        if (type === "resize") resizeListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === "resize") resizeListeners.delete(fn);
      },
      matchMedia: () => ({ matches: false, ...listeners }),
    });
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem });

    const [hasThread, setHasThread] = createSignal(true);
    const [hasDraft, setHasDraft] = createSignal(false);
    const [hasEmptyDraft, setHasEmptyDraft] = createSignal(false);
    const layout = createRoot((d) => {
      dispose = d;
      return createShellLayout({
        hasBooted: () => true,
        hasThread,
        hasDraft,
        hasEmptyDraft,
        readyThreadId: () => (hasThread() ? "t1" : undefined),
      });
    });
    flush();

    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([true, true]);

    setHasThread(false);
    setHasEmptyDraft(true);
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([true, true]);
    expect(layout.stageWidth()).toBe(900);

    setHasDraft(true);
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([true, true]);
    setHasDraft(false);
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([true, true]);

    setHasEmptyDraft(false);
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([false, false]);
    expect(layout.stageWidth()).toBe(1180);
    layout.toggleRightSidebar("shortcut");
    flush();
    expect(saved).toEqual([]);

    setHasEmptyDraft(true);
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([true, true]);

    layout.toggleRightSidebar("shortcut");
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([false, true]);
    expect(saved.at(-1)?.detailsOpen).toBe(false);
    layout.toggleRightSidebar("shortcut");
    flush();
    expect([layout.rightSidebarSlot(), layout.rightSidebarAvailable()]).toEqual([true, true]);
    expect(saved.at(-1)?.detailsOpen).toBe(true);

    winWidth = 1000;
    for (const fn of resizeListeners) fn();
    flush();
    expect([
      layout.rightSidebarDockable(),
      layout.rightSidebarSlot(),
      layout.rightSidebarAvailable(),
    ]).toEqual([false, false, false]);
    layout.toggleRightSidebar("shortcut");
    layout.openRightSidebar("shortcut");
    flush();
    expect(layout.barPopover()).toBeNull();
    expect(saved.at(-1)?.detailsOpen).toBe(true);

    setHasDraft(true);
    flush();
    expect(layout.rightSidebarAvailable()).toBe(true);
    layout.toggleRightSidebar("shortcut");
    flush();
    expect(layout.barPopover()).toBe("rightSidebar");

    setHasDraft(false);
    flush();
    expect([layout.barPopover(), layout.rightSidebarAvailable()]).toEqual([null, false]);

    winWidth = 1440;
    for (const fn of resizeListeners) fn();
    flush();
    expect([layout.rightSidebarDockable(), layout.rightSidebarSlot()]).toEqual([true, true]);
  });

  it("glides a newly revealed right sidebar toggle in with the docking rail so it never overlaps Terminals on pointer collapse", () => {
    const stored = JSON.stringify({
      leftWidth: 260,
      leftOpen: true,
      detailsOpen: true,
      detailsWidth: 280,
    });
    vi.stubGlobal("window", {
      ...listeners,
      innerWidth: 1000,
      matchMedia: () => ({ matches: false, ...listeners }),
    });
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem: () => {} });

    const layout = createRoot((d) => {
      dispose = d;
      return createShellLayout({
        hasBooted: () => true,
        hasThread: () => false,
        hasDraft: () => false,
        hasEmptyDraft: () => true,
        readyThreadId: () => undefined,
      });
    });

    const rightTools = Object.assign(new FakeAnimatable(), {
      dataset: { chromeSide: "right" },
      getBoundingClientRect: () => ({
        left: layout.rightSidebarSlot() ? 728 : 954,
        top: 8,
        width: 38,
      }),
    });
    const rightToggle = Object.assign(new FakeAnimatable(), {
      dataset: { chromeSide: "right" },
      getBoundingClientRect: () => ({
        left: 954,
        top: 8,
        width: layout.rightSidebarSlot() ? 38 : 0,
      }),
    });
    const aside = makePane();
    const right = makePane();
    const mainInner = makePane();
    const mainCard = new FakeAnimatable();
    const mainRightEdge = new FakeAnimatable();
    layout.refs.shell({
      style: { setProperty: () => {} },
      querySelectorAll: () => [rightTools, rightToggle],
    } as unknown as HTMLDivElement);
    layout.refs.chrome({
      style: { setProperty: () => {}, removeProperty: () => {} },
    } as unknown as HTMLDivElement);
    layout.refs.aside(aside.el as unknown as HTMLElement);
    layout.refs.rightAside(right.el as unknown as HTMLElement);
    layout.refs.mainLeftEdge(mainCard as unknown as HTMLElement);
    layout.refs.mainRightEdge(mainRightEdge as unknown as HTMLElement);
    layout.refs.mainInner(mainInner.el as unknown as HTMLElement);

    expect([layout.rightSidebarDockable(), layout.rightSidebarSlot()]).toEqual([false, false]);
    layout.toggleLeftSidebar({ detail: 1 } as unknown as MouseEvent);
    expect([layout.rightSidebarDockable(), layout.rightSidebarSlot()]).toEqual([true, true]);
    expect(rightTools.last()!.ends()).toEqual([
      { transform: "translate3d(226px, 0px, 0)" },
      { transform: "translate3d(0px, 0px, 0)" },
    ]);
    expect(rightToggle.last()!.ends()).toEqual([
      { transform: "translate3d(280px, 0px, 0)" },
      { transform: "translate3d(0px, 0px, 0)" },
    ]);

    mainCard.last()!.finish();
    flush();
    layout.toggleLeftSidebar("shortcut");
    flush();
    expect(layout.rightSidebarSlot()).toBe(false);
    rightToggle.running.clear();
    layout.toggleLeftSidebar("shortcut");
    flush();
    expect(layout.rightSidebarSlot()).toBe(true);
    expect(rightToggle.running.size).toBe(0);
  });

  it("skips chrome unit getAnimations scans on non-gliding keyboard toggles and only finishes transitions when a morph was armed", () => {
    const { layout, mainCard } = mountWithPanes();
    const chromeVars = new Map<string, string>();
    const finishTransition = vi.fn();
    const finishNonTransition = vi.fn();
    const leftGetAnimations = vi.fn(() => [
      { transitionProperty: "opacity", finish: finishTransition },
      { finish: finishNonTransition },
    ]);
    const rightGetAnimations = vi.fn(() => []);
    const leftUnit = Object.assign(new FakeAnimatable(), {
      dataset: { chromeSide: "left" },
      getBoundingClientRect: () => ({ left: 8, top: 8, width: 38 }),
      getAnimations: leftGetAnimations,
    });
    const rightUnit = Object.assign(new FakeAnimatable(), {
      dataset: { chromeSide: "right" },
      getBoundingClientRect: () => ({ left: 900, top: 8, width: 38 }),
      getAnimations: rightGetAnimations,
    });
    layout.refs.shell({
      style: { setProperty: () => {} },
      querySelectorAll: (selector: string) => {
        if (selector.includes('"left"')) return [leftUnit];
        if (selector.includes('"right"')) return [rightUnit];
        return [leftUnit, rightUnit];
      },
    } as unknown as HTMLDivElement);
    layout.refs.chrome({
      style: {
        setProperty: (k: string, v: string) => chromeVars.set(k, v),
        removeProperty: (k: string) => chromeVars.delete(k),
      },
    } as unknown as HTMLDivElement);

    layout.toggleLeftSidebar("shortcut");
    flush();
    layout.toggleLeftSidebar("shortcut");
    flush();
    expect(leftGetAnimations).not.toHaveBeenCalled();
    expect(rightGetAnimations).not.toHaveBeenCalled();

    layout.toggleLeftSidebar({ detail: 1 } as unknown as MouseEvent);
    expect(chromeVars.get("--chrome-morph-left")).toBe(`${PANE_GLIDE_MS}ms`);
    expect(mainCard.running.size).toBe(1);

    layout.toggleLeftSidebar("shortcut");
    flush();
    expect(leftGetAnimations).toHaveBeenCalledTimes(1);
    expect(leftGetAnimations).toHaveBeenCalledWith({ subtree: true });
    expect(rightGetAnimations).not.toHaveBeenCalled();
    expect(finishTransition).toHaveBeenCalledTimes(1);
    expect(finishNonTransition).not.toHaveBeenCalled();
    expect(chromeVars.get("--chrome-morph-left")).toBe("0ms");
    expect(layout.leftSidebarGliding()).toBe(false);

    leftGetAnimations.mockClear();
    layout.toggleLeftSidebar("shortcut");
    flush();
    expect(leftGetAnimations).not.toHaveBeenCalled();
  });

  it("ignores a stale popover close and retains keyboard focus details through exit", () => {
    const layout = mount();
    const opener = {} as HTMLElement;
    layout.setBarPopoverOpen("title", true, "none", true, opener);
    layout.setBarPopoverOpen("context", false);
    flush();
    expect(layout.barPopover()).toBe("title");
    layout.setBarPopoverOpen("title", false);
    flush();
    expect(layout.barPopover()).toBeNull();
    expect(layout.barPopoverMotion()).toBe("none");
    expect(layout.barPopoverByKeyboard()).toBe(true);
    expect(layout.barPopoverReturnFocus()).toBe(opener);
  });

  it("sizes and glides a right sidebar mounted inside the open batch", () => {
    const click = { detail: 1 } as unknown as MouseEvent;
    const stored = JSON.stringify({
      leftWidth: 260,
      leftOpen: true,
      detailsOpen: false,
      detailsWidth: 280,
    });
    vi.stubGlobal("window", {
      ...listeners,
      innerWidth: 1440,
      matchMedia: () => ({ matches: false, ...listeners }),
    });
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem: () => {} });
    let mountedRight: ReturnType<typeof makePane> | undefined;
    const layout = createRoot((d) => {
      dispose = d;
      const created = createShellLayout({
        hasBooted: () => true,
        hasThread: () => true,
        hasDraft: () => false,
        readyThreadId: () => "t1",
      });
      createRenderEffect(created.rightSidebarPresent, (present) => {
        if (present) {
          mountedRight = makePane();
          created.refs.rightAside(mountedRight.el as unknown as HTMLElement);
        } else {
          mountedRight = undefined;
        }
      });
      return created;
    });
    const aside = makePane();
    const mainInner = makePane();
    const mainCard = new FakeAnimatable();
    const mainRightEdge = new FakeAnimatable();
    layout.refs.shell({
      style: { setProperty: () => {} },
      querySelectorAll: () => [],
    } as unknown as HTMLDivElement);
    layout.refs.chrome({
      style: { setProperty: () => {}, removeProperty: () => {} },
    } as unknown as HTMLDivElement);
    layout.refs.aside(aside.el as unknown as HTMLElement);
    layout.refs.mainLeftEdge(mainCard as unknown as HTMLElement);
    layout.refs.mainRightEdge(mainRightEdge as unknown as HTMLElement);
    layout.refs.mainInner(mainInner.el as unknown as HTMLElement);

    layout.openRightSidebar(click);
    expect(mountedRight).toBeDefined();
    expect(mountedRight!.el.style.width).toBe("280px");
    expect(mountedRight!.el.running.size).toBe(1);
    expect(mainRightEdge.running.size).toBe(1);
    mountedRight!.widthWrites.length = 0;
    mainCard.last()!.finish();
    expect(mountedRight!.el.style.width).toBe("280px");
    expect(mountedRight!.widthWrites).toEqual([]);
  });

  it("allows closing mobile drawer swipes on aside role=dialog while ignoring nested dialogs and sidebar menus", () => {
    class DragEl extends EventTarget {
      readonly anim = new FakeAnimatable();
      parentElement: DragEl | null = null;
      dataset: Record<string, string> = {};
      style: Record<string, string> = {};
      attributes: Record<string, string> = {};
      inert = false;
      offsetWidth = 300;
      clientWidth = 300;
      scrollWidth = 300;
      clientHeight = 844;
      scrollHeight = 844;
      scrollTop = 0;
      scrollLeft = 0;
      isConnected = true;
      animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
        return this.anim.animate(keyframes, options);
      }
      getAttribute(name: string) {
        return name in this.attributes ? this.attributes[name] : null;
      }
      setAttribute(name: string, value: string) {
        this.attributes[name] = value;
      }
      removeAttribute(name: string) {
        delete this.attributes[name];
      }
      querySelector() {
        return null;
      }
      append(...children: DragEl[]) {
        for (const child of children) child.parentElement = this;
        return this;
      }
      matches(selector: string) {
        return selector.split(",").some((part) => {
          const trimmed = part.trim();
          if (trimmed === '[role="dialog"]') return this.attributes.role === "dialog";
          if (trimmed === "[data-sidebar-menu]") return "sidebarMenu" in this.dataset;
          if (trimmed === "[data-picker-popover]") return "pickerPopover" in this.dataset;
          if (trimmed === "[data-gesture-ignore]") return "gestureIgnore" in this.dataset;
          return false;
        });
      }
      closest(selector: string): DragEl | null {
        if (this.matches(selector)) return this;
        for (let cur = this.parentElement; cur; cur = cur.parentElement) {
          if (cur.matches(selector)) return cur;
        }
        return null;
      }
      contains(other: DragEl | null) {
        for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
        return false;
      }
      getBoundingClientRect() {
        return { left: 0, right: 300, top: 0, bottom: 844 };
      }
      setPointerCapture() {}
      releasePointerCapture() {}
    }

    const win = Object.assign(new EventTarget(), {
      innerWidth: 390,
      getComputedStyle: () => ({
        transform: "none",
        opacity: "1",
        paddingLeft: "0px",
        overflowX: "visible",
        overflowY: "visible",
        touchAction: "auto",
      }),
      getSelection: () => null,
      matchMedia: () => ({ matches: false, ...listeners }),
    });
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      activeElement: null,
      documentElement: { dataset: {}, style: { setProperty: () => {} } },
    });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("HTMLElement", DragEl);
    const frames = stubFrames();

    const shell = new DragEl();
    const aside = new DragEl();
    aside.setAttribute("role", "dialog");
    const main = new DragEl();
    const threadRow = new DragEl();
    const nestedDialog = new DragEl();
    nestedDialog.setAttribute("role", "dialog");
    const nestedDialogBtn = new DragEl();
    nestedDialog.append(nestedDialogBtn);
    const menu = new DragEl();
    menu.dataset.sidebarMenu = "true";
    const menuItem = new DragEl();
    menu.append(menuItem);
    const popover = new DragEl();
    popover.dataset.pickerPopover = "true";
    const popoverItem = new DragEl();
    popover.append(popoverItem);
    aside.append(threadRow, nestedDialog, menu, popover);
    shell.append(aside, main);

    const drawer = createRoot((d) => {
      dispose = d;
      return createMobileDrawerController({
        isMobile: () => true,
        hasBooted: () => true,
        refs: {
          shell: () => shell as unknown as HTMLDivElement,
          aside: () => aside as unknown as HTMLElement,
          main: () => main as unknown as HTMLElement,
          scrim: () => undefined,
          chrome: () => undefined,
        },
      });
    });

    const unbind = drawer.mountDrag();
    const fire = (target: DragEl, type: string, x: number, y: number, pointerId: number) => {
      const ev = Object.assign(new Event(type, { cancelable: true }), {
        pointerId,
        isPrimary: true,
        pointerType: "touch",
        button: 0,
        clientX: x,
        clientY: y,
      });
      Object.defineProperty(ev, "target", { value: target });
      for (let cur: DragEl | null = target; cur; cur = cur.parentElement) cur.dispatchEvent(ev);
      win.dispatchEvent(ev);
    };

    try {
      drawer.setMobileLeftSidebarOpen(true);
      flush();
      for (const [idx, target] of [nestedDialogBtn, menuItem, popoverItem].entries()) {
        fire(target, "pointerdown", 240, 300, idx + 1);
        fire(target, "pointermove", 60, 300, idx + 1);
        fire(target, "pointerup", 60, 300, idx + 1);
        flush();
        expect([drawer.mobileLeftSidebarOpen(), aside.dataset.swiping]).toEqual([true, undefined]);
      }

      fire(threadRow, "pointerdown", 240, 300, 4);
      fire(threadRow, "pointermove", 60, 300, 4);
      fire(threadRow, "pointerup", 60, 300, 4);
      flush();
      frames.flush();
      flush();
      expect(drawer.mobileLeftSidebarOpen()).toBe(false);
    } finally {
      unbind();
      drawer.cleanup();
    }
  });

  it("mounts the non-passive mobile drawer touchmove listener only while isMobile is true and detaches it cleanly on desktop transitions", () => {
    class TrackedEl extends EventTarget {
      readonly anim = new FakeAnimatable();
      readonly activeListeners = new Map<string, Set<AddEventListenerOptions | undefined>>();
      parentElement: TrackedEl | null = null;
      dataset: Record<string, string> = {};
      style: Record<string, string> = {};
      attributes: Record<string, string> = {};
      inert = false;
      offsetWidth = 300;
      clientWidth = 300;
      scrollWidth = 300;
      clientHeight = 844;
      scrollHeight = 844;
      scrollTop = 0;
      scrollLeft = 0;
      isConnected = true;
      override addEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) {
        super.addEventListener(type, listener, options);
        const opt = typeof options === "object" ? options : undefined;
        const set = this.activeListeners.get(type) ?? new Set();
        set.add(opt);
        this.activeListeners.set(type, set);
        opt?.signal?.addEventListener("abort", () => set.delete(opt));
      }
      animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
        return this.anim.animate(keyframes, options);
      }
      getAttribute(name: string) {
        return name in this.attributes ? this.attributes[name] : null;
      }
      setAttribute(name: string, value: string) {
        this.attributes[name] = value;
      }
      removeAttribute(name: string) {
        delete this.attributes[name];
      }
      append(...children: TrackedEl[]) {
        for (const child of children) child.parentElement = this;
        return this;
      }
      closest() {
        return null;
      }
      contains(other: TrackedEl | null) {
        for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
        return false;
      }
      getBoundingClientRect() {
        return { left: 0, right: 300, top: 0, bottom: 844 };
      }
      setPointerCapture() {}
      releasePointerCapture() {}
    }

    const win = Object.assign(new EventTarget(), {
      innerWidth: 1024,
      getComputedStyle: () => ({
        transform: "none",
        opacity: "1",
        paddingLeft: "0px",
        overflowX: "visible",
        overflowY: "visible",
        touchAction: "auto",
      }),
      getSelection: () => null,
      matchMedia: () => ({ matches: false, ...listeners }),
    });
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      activeElement: null,
      documentElement: { dataset: {}, style: { setProperty: () => {} } },
    });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("HTMLElement", TrackedEl);
    stubFrames();

    const shell = new TrackedEl();
    const aside = new TrackedEl();
    const main = new TrackedEl();
    const content = new TrackedEl();
    shell.append(aside, main.append(content));

    const { drawer, setIsMobile } = createRoot((d) => {
      dispose = d;
      const [isMobile, setIsMobile] = createSignal(false);
      return {
        setIsMobile,
        drawer: createMobileDrawerController({
          isMobile,
          hasBooted: () => true,
          refs: {
            shell: () => shell as unknown as HTMLDivElement,
            aside: () => aside as unknown as HTMLElement,
            main: () => main as unknown as HTMLElement,
            scrim: () => undefined,
            chrome: () => undefined,
          },
        }),
      };
    });

    let totalTouchMoveRegistrations = 0;
    const origAdd = shell.addEventListener.bind(shell);
    shell.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "touchmove") totalTouchMoveRegistrations++;
      origAdd(type, listener, options);
    };

    const fire = (target: TrackedEl, type: string, x: number, y: number, pointerId: number) => {
      const ev = Object.assign(new Event(type, { cancelable: true }), {
        pointerId,
        isPrimary: true,
        pointerType: "touch",
        button: 0,
        clientX: x,
        clientY: y,
      });
      Object.defineProperty(ev, "target", { value: target });
      for (let cur: TrackedEl | null = target; cur; cur = cur.parentElement) cur.dispatchEvent(ev);
      win.dispatchEvent(ev);
    };

    const activeTouchMoves = () => shell.activeListeners.get("touchmove")?.size ?? 0;
    const unbind = drawer.mountDrag();
    flush();
    try {
      expect(activeTouchMoves()).toBe(0);

      setIsMobile(true);
      flush();
      expect([activeTouchMoves(), totalTouchMoveRegistrations]).toEqual([1, 1]);
      const touchOpts = Array.from(shell.activeListeners.get("touchmove") ?? [])[0];
      expect(touchOpts?.passive).toBe(false);

      drawer.setMobileLeftSidebarOpen(true);
      flush();
      expect([activeTouchMoves(), totalTouchMoveRegistrations]).toEqual([1, 1]);

      fire(aside, "pointerdown", 240, 300, 1);
      fire(aside, "pointermove", 60, 300, 1);
      fire(aside, "pointerup", 60, 300, 1);
      flush();
      expect([
        drawer.mobileLeftSidebarOpen(),
        aside.dataset.gliding,
        totalTouchMoveRegistrations,
      ]).toEqual([false, "true", 1]);

      fire(aside, "pointerdown", 100, 300, 2);
      expect([aside.dataset.swiping, aside.dataset.gliding]).toEqual(["true", undefined]);
      fire(aside, "pointermove", 260, 300, 2);
      fire(aside, "pointerup", 260, 300, 2);
      flush();
      expect([drawer.mobileLeftSidebarOpen(), totalTouchMoveRegistrations]).toEqual([true, 1]);

      fire(aside, "pointerdown", 240, 300, 3);
      fire(aside, "pointermove", 60, 300, 3);
      fire(aside, "pointerup", 60, 300, 3);
      flush();
      expect([aside.dataset.gliding, aside.anim.running.size]).toEqual(["true", 1]);

      setIsMobile(false);
      flush();
      expect([
        activeTouchMoves(),
        aside.dataset.swiping,
        aside.dataset.gliding,
        aside.style.transform,
        aside.anim.running.size,
      ]).toEqual([0, undefined, undefined, "", 0]);

      setIsMobile(true);
      flush();
      expect([activeTouchMoves(), totalTouchMoveRegistrations]).toEqual([1, 2]);
    } finally {
      unbind();
      drawer.cleanup();
    }
    expect(activeTouchMoves()).toBe(0);
  });
});
