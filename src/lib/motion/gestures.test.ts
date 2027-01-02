import "../../test/resizeObserver";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable, type FakeAnimation } from "../../test/waapi";
import {
  classifyAxisDrag,
  invertRubberband,
  parseTranslate,
  releaseCompletes,
  rubberband,
  rubberbandSlope,
  SCROLL_TOP_COOLDOWN_MS,
  visibleExtent,
} from "./gestureMath";
import { bindAxisDrag } from "./axisDrag";
import {
  bindBottomSheetDrag,
  bindFloatingNoticeDrag,
  bindMobileDrawerDrag,
  DRAWER_OVERSHOOT_LIMIT_PX,
  NOTICE_OVERSHOOT_LIMIT_PX,
  SHEET_OVERSHOOT_LIMIT_PX,
} from "./gestures";

class PhasedTarget extends EventTarget {
  readonly captured = new EventTarget();
  readonly addedListeners: Array<{ type: string; options?: AddEventListenerOptions | undefined }> =
    [];
  override addEventListener(
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions,
  ) {
    this.addedListeners.push({ type, options });
    if (options?.capture) this.captured.addEventListener(type, listener, options);
    else super.addEventListener(type, listener, options);
  }
}
class FakeElement extends PhasedTarget {
  static activeAnimations = new Set<FakeAnimation>();
  readonly anim = new FakeAnimatable();
  parentElement: FakeElement | null = null;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  computed: Record<string, string> = {};
  offsetHeight = 400;
  offsetWidth = 300;
  clientWidth = 300;
  scrollWidth = 300;
  clientHeight = 400;
  scrollHeight = 400;
  scrollTop = 0;
  scrollLeft = 0;
  captureFails = false;
  capturedPointer: number | null = null;
  tagName = "DIV";
  rect = { left: 0, right: 0, top: 0, bottom: 0 };
  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const a = this.anim.animate(keyframes, options);
    FakeElement.activeAnimations.add(a);
    const oc = a.cancel.bind(a);
    a.cancel = () => (FakeElement.activeAnimations.delete(a), oc());
    const of = a.finish.bind(a);
    a.finish = () => (FakeElement.activeAnimations.delete(a), of());
    return a;
  }
  getAttribute(n: string) {
    return n in this.attributes ? this.attributes[n] : null;
  }
  setAttribute(n: string, v: string) {
    this.attributes[n] = v;
  }
  removeAttribute(n: string) {
    delete this.attributes[n];
  }
  append(...children: FakeElement[]) {
    for (const c of children) c.parentElement = this;
    return this;
  }
  contains(o: FakeElement | null) {
    for (let c = o; c; c = c.parentElement) if (c === this) return true;
    return false;
  }
  closest(selector?: string): FakeElement | null {
    if (!selector) return null;
    const matches = (el: FakeElement) => {
      if (selector === "[data-gesture-ignore]") return "gestureIgnore" in el.dataset;
      if (selector.includes("textarea") && el.tagName === "TEXTAREA") return true;
      if (selector.includes("input") && el.tagName === "INPUT") return true;
      return false;
    };
    if (matches(this)) return this;
    for (let c = this.parentElement; c; c = c.parentElement) {
      if (matches(c)) return c;
    }
    return null;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  setPointerCapture(id: number) {
    if (this.captureFails) throw new Error("NotFoundError");
    this.capturedPointer = id;
  }
  releasePointerCapture(id: number) {
    if (this.capturedPointer === id) this.capturedPointer = null;
  }
}
describe("gestures", () => {
  let win: PhasedTarget;
  let doc: PhasedTarget & { hidden: boolean };
  let unbind = () => {};
  let reduced = false;
  let selected = "";
  beforeEach(() => {
    vi.useFakeTimers();
    reduced = false;
    selected = "";
    FakeElement.activeAnimations.clear();
    win = Object.assign(new PhasedTarget(), {
      innerWidth: 390,
      getComputedStyle: (el: FakeElement) => ({
        transform: "none",
        opacity: "1",
        overflowX: "visible",
        overflowY: "visible",
        touchAction: "auto",
        ...el.computed,
      }),
      getSelection: () =>
        selected
          ? { isCollapsed: false, toString: () => selected, removeAllRanges: () => {} }
          : null,
      matchMedia: () => ({ matches: reduced }),
    });
    doc = Object.assign(new PhasedTarget(), { hidden: false });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
      setTimeout(() => cb(performance.now()), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  });
  afterEach(() => {
    unbind();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("computes rubberband, dismiss thresholds, axis classification, and transforms", () => {
    expect([
      rubberband(0, 120),
      Math.abs(rubberband(-100_000, SHEET_OVERSHOOT_LIMIT_PX)) < SHEET_OVERSHOOT_LIMIT_PX,
      rubberband(100_000, DRAWER_OVERSHOOT_LIMIT_PX) < DRAWER_OVERSHOOT_LIMIT_PX,
    ]).toEqual([0, true, true]);
    expect(invertRubberband(rubberband(140, 220), 220)).toBeCloseTo(140, 5);
    expect(invertRubberband(rubberband(-95, 220), 220)).toBeCloseTo(-95, 5);
    expect(rubberbandSlope(0, 220)).toBeCloseTo(0.55, 6);
    expect(rubberbandSlope(220, 220)).toBeLessThan(0.55);
    expect([visibleExtent(420, 100, 300), visibleExtent(90, 130, 360)]).toEqual([320, 1]);
    expect([
      releaseCompletes(160, 400, 0),
      releaseCompletes(14, 400, 3000),
      releaseCompletes(180, 400, -120),
      releaseCompletes(180, 400, -340),
      releaseCompletes(180, 400, -360),
      releaseCompletes(96, 320, 0, 0.3),
      releaseCompletes(95, 320, 0, 0.3),
    ]).toEqual([true, false, true, true, false, true, false]);
    expect([
      classifyAxisDrag(9, 0, 1.2),
      classifyAxisDrag(10, 0, 1.2),
      classifyAxisDrag(-10, 0, 1.2),
      classifyAxisDrag(12, -10, 1.2),
    ]).toEqual(["pending", "commit", "abort", "commit"]);
    expect(parseTranslate("matrix(1, 0, 0, 1, -140, 24.5)")).toEqual({ x: -140, y: 24.5 });
  });

  const fire = (
    target: FakeElement | null,
    type: string,
    x = 0,
    y = 0,
    pointer: { pointerId?: number; isPrimary?: boolean; pointerType?: string } = {},
  ) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), {
      pointerId: pointer.pointerId ?? 1,
      isPrimary: pointer.isPrimary ?? true,
      pointerType: pointer.pointerType ?? "touch",
      button: 0,
      clientX: x,
      clientY: y,
    });
    let stopped = false;
    ev.stopPropagation = () => (stopped = true);
    Object.defineProperty(ev, "target", { value: target ?? win });
    const route: PhasedTarget[] = [];
    for (let c = target; c; c = c.parentElement) route.push(c);
    route.push(win);
    for (const phase of [route.map((el) => el.captured).reverse(), route])
      for (const el of phase) if (!stopped) el.dispatchEvent(ev);
    return ev;
  };
  const asEl = (el: FakeElement) => el as unknown as HTMLElement;

  it("suppresses trailing click after sheet drag, enforces guarded/handle-only dismissal, and cleans up on cancel/blur/hidden/unbind", () => {
    let dirty = true;
    let allowed = true;
    const sheet = new FakeElement();
    const header = new FakeElement();
    const btn = new FakeElement();
    sheet.append(new FakeElement(), header, btn);
    const onDismiss = vi.fn();
    const requestDismiss = vi.fn(() => !dirty);
    unbind = bindBottomSheetDrag({
      sheetEl: asEl(sheet),
      scrimEl: asEl(new FakeElement()),
      onDismiss,
      canDismiss: () => allowed,
      requestDismiss,
      dragHandle: () => asEl(header),
    }).dispose;
    fire(btn, "pointerdown", 100, 100);
    fire(btn, "pointermove", 100, 250);
    fire(btn, "pointermove", 100, 400);
    fire(btn, "pointerup", 100, 400);
    expect(onDismiss).not.toHaveBeenCalled();

    fire(header, "pointerdown", 100, 100);
    fire(header, "pointermove", 100, 250);
    fire(header, "pointermove", 100, 400);
    fire(header, "pointerup", 100, 400);
    expect([
      requestDismiss.mock.calls.length,
      onDismiss.mock.calls.length,
      fire(header, "click").defaultPrevented,
    ]).toEqual([1, 0, true]);
    expect(fire(header, "click").defaultPrevented).toBe(false);

    dirty = false;
    allowed = true;
    fire(header, "pointerdown", 100, 100, { pointerId: 5 });
    fire(header, "pointermove", 100, 300, { pointerId: 5 });
    win.dispatchEvent(new Event("blur"));
    expect(sheet.dataset.swiping).toBeUndefined();
    fire(header, "pointerdown", 100, 100, { pointerId: 6 });
    fire(header, "pointermove", 100, 250, { pointerId: 6 });
    fire(header, "pointermove", 100, 400, { pointerId: 6 });
    fire(header, "pointerup", 100, 400, { pointerId: 6 });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("never starts a bottom-sheet dismiss when dragging downward from a gesture-ignored handle or locked sheet", () => {
    const sheet = new FakeElement();
    const handle = new FakeElement();
    handle.dataset.gestureIgnore = "true";
    const gripIcon = new FakeElement();
    handle.append(gripIcon);
    const body = new FakeElement();
    sheet.append(handle, body);
    const onDismiss = vi.fn();
    unbind = bindBottomSheetDrag({
      sheetEl: asEl(sheet),
      scrimEl: asEl(new FakeElement()),
      onDismiss,
    }).dispose;

    fire(gripIcon, "pointerdown", 30, 100, { pointerId: 1 });
    fire(gripIcon, "pointermove", 30, 260, { pointerId: 1 });
    fire(gripIcon, "pointermove", 30, 420, { pointerId: 1 });
    fire(gripIcon, "pointerup", 30, 420, { pointerId: 1 });
    expect(sheet.dataset.swiping).toBeUndefined();
    expect(onDismiss).not.toHaveBeenCalled();

    fire(body, "pointerdown", 100, 100, { pointerId: 2 });
    sheet.dataset.gestureLock = "true";
    fire(body, "pointermove", 100, 320, { pointerId: 2 });
    fire(body, "pointerup", 100, 320, { pointerId: 2 });
    expect(sheet.dataset.swiping).toBeUndefined();
    expect(onDismiss).not.toHaveBeenCalled();

    delete sheet.dataset.gestureLock;
    fire(body, "pointerdown", 100, 100, { pointerId: 3 });
    fire(body, "pointermove", 100, 260, { pointerId: 3 });
    fire(body, "pointermove", 100, 420, { pointerId: 3 });
    fire(body, "pointerup", 100, 420, { pointerId: 3 });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("guards mobile drawer swipes against horizontal scrollers, mouse pointers, selection, and mode exit", () => {
    let drawerMode = true;
    const shell = new FakeElement();
    const aside = new FakeElement();
    const main = new FakeElement();
    const row = Object.assign(new FakeElement(), {
      scrollWidth: 428,
      scrollLeft: 20,
      computed: { overflowX: "auto", touchAction: "auto" },
    });
    const chip = new FakeElement();
    shell.append(aside, main.append(row.append(chip)));
    const calls: string[] = [];
    unbind = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => undefined,
      isDrawer: () => drawerMode,
      isEnabled: () => true,
      isOpen: () => false,
      onOpen: () => calls.push("open"),
      onOpenCommit: () => calls.push("commit"),
      onClose: () => calls.push("close"),
    }).dispose;
    fire(chip, "pointerdown", 60, 400);
    fire(chip, "pointermove", 200, 400);
    fire(chip, "pointerup", 200, 400);
    row.scrollLeft = 0;
    fire(chip, "pointerdown", 60, 400, { pointerType: "mouse" });
    fire(chip, "pointermove", 200, 400, { pointerType: "mouse" });
    fire(chip, "pointerup", 200, 400, { pointerType: "mouse" });
    selected = "copied";
    fire(chip, "pointerdown", 60, 400);
    fire(chip, "pointermove", 200, 400);
    fire(chip, "pointerup", 200, 400);
    selected = "";
    expect(calls).toEqual([]);

    fire(chip, "pointerdown", 60, 400);
    fire(chip, "pointermove", 220, 400);
    fire(chip, "pointerup", 220, 400);
    expect(calls).toEqual(["open"]);
    calls.length = 0;

    unbind();
    const asideRow = Object.assign(new FakeElement(), {
      scrollWidth: 428,
      scrollLeft: 0,
      computed: { overflowX: "auto", touchAction: "auto" },
    });
    const asideChip = new FakeElement();
    aside.append(asideRow.append(asideChip));
    const binding = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => undefined,
      isDrawer: () => drawerMode,
      isEnabled: () => true,
      isOpen: () => true,
      onOpen: () => calls.push("open"),
      onOpenCommit: () => calls.push("commit"),
      onClose: () => calls.push("close"),
    });
    unbind = binding.dispose;

    fire(asideChip, "pointerdown", 250, 400);
    fire(asideChip, "pointermove", 80, 400);
    fire(asideChip, "pointerup", 80, 400);
    expect(calls).toEqual([]);

    asideRow.scrollLeft = 128;
    fire(asideChip, "pointerdown", 250, 400);
    fire(asideChip, "pointermove", 80, 400);
    fire(asideChip, "pointerup", 80, 400);
    expect(calls).toEqual(["close"]);

    fire(aside, "pointerdown", 250, 400);
    fire(aside, "pointermove", 200, 400);
    expect(aside.dataset.swiping).toBe("true");
    drawerMode = false;
    binding.syncOpen(true);
    expect([aside.dataset.swiping, aside.style.transform]).toEqual([undefined, ""]);
  });

  const mountDrawer = () => {
    const shell = new FakeElement();
    const aside = Object.assign(new FakeElement(), { isConnected: true });
    const main = new FakeElement();
    shell.append(aside, main);
    let open = false;
    const binding = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      asideEl: asEl(aside),
      mainEl: asEl(main),
      getScrimEl: () => undefined,
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => open,
      onOpen: () => {
        open = true;
      },
      onClose: () => {
        open = false;
      },
      onOpenCommit: vi.fn(),
    });
    unbind = binding.dispose;
    const toggle = () => {
      open = !open;
      binding.syncOpen(open);
      return aside.anim.last()!;
    };
    return { aside, main, toggle };
  };

  it.each(["dispose", "cancel"])("lands a connected drawer on %s", (action) => {
    const { aside, toggle } = mountDrawer();
    const animation = toggle();
    expect(aside.dataset.gliding).toBe("true");
    if (action === "dispose") unbind();
    else animation.cancel();
    expect(FakeElement.activeAnimations.size).toBe(0);
    expect(aside.dataset.gliding).toBeUndefined();
    expect(aside.style.transition).toBe("");
  });

  it("reuses drawer geometry across glides and resting swipes until the drawer or window resizes", () => {
    let resize!: () => void;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          resize = cb;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { aside, main, toggle } = mountDrawer();
    const width = vi.fn(() => 350);
    Object.defineProperty(aside, "offsetWidth", { get: width });
    aside.computed.paddingLeft = "40px";
    const style = vi.spyOn(window, "getComputedStyle");
    const glide = (index: number, extent: number) => {
      const motion = toggle();
      expect(motion.keyframes.at(index)?.transform).toContain(`-${extent}.0px`);
      motion.finish();
    };
    glide(0, 310);
    glide(-1, 310);
    glide(0, 310);
    expect(width).toHaveBeenCalledTimes(1);
    expect(style).toHaveBeenCalledTimes(1);

    expect(observe).toHaveBeenCalledWith(aside, { box: "border-box" });
    width.mockReturnValue(320);
    resize();
    glide(-1, 280);
    aside.computed.paddingLeft = "20px";
    win.dispatchEvent(new Event("resize"));
    glide(0, 300);
    glide(-1, 300);
    fire(main, "pointerdown", 20);
    fire(main, "pointermove", 80);
    vi.advanceTimersByTime(16);
    expect(aside.style.transform).toContain("-250.0px");
    expect(width).toHaveBeenCalledTimes(3);
    expect(style).toHaveBeenCalledTimes(3);

    unbind();
    expect(disconnect).toHaveBeenCalledOnce();
    const listener = add.mock.calls.find(([type]) => type === "resize")?.[1];
    expect(remove).toHaveBeenCalledWith("resize", listener);
  });

  it("populates drawer width passively from ResizeObserver borderBoxSize without reading offsetWidth on first tap", () => {
    let resize!: (entries: ResizeObserverEntry[]) => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (entries: ResizeObserverEntry[]) => void) {
          resize = cb;
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    const { aside, toggle } = mountDrawer();
    const offsetWidth = vi.fn(() => 420);
    Object.defineProperty(aside, "offsetWidth", { get: offsetWidth });
    aside.computed.paddingLeft = "100px";

    resize([
      { borderBoxSize: [{ inlineSize: 420, blockSize: 844 }] } as unknown as ResizeObserverEntry,
    ]);
    const opening = toggle();
    expect(opening.keyframes[0]?.transform).toContain("-320.0px");
    expect(offsetWidth).not.toHaveBeenCalled();
    opening.finish();
  });

  it("retries a hidden drawer measurement and catches the visible transform before cancellation", () => {
    const { aside, toggle } = mountDrawer();
    aside.offsetWidth = 0;
    const opening = toggle();
    expect(opening.keyframes[0]?.transform).toContain("-319.8px");
    opening.finish();
    aside.offsetWidth = 290;
    const closing = toggle();
    expect(closing.keyframes.at(-1)?.transform).toContain("-290.0px");
    closing.seek(80);
    aside.rect = { left: -127, right: 163, top: 0, bottom: 844 };
    const transform = vi.fn(() => (closing.cancelled ? "none" : "matrix(1, 0, 0, 1, -127, 0)"));
    Object.defineProperty(aside.computed, "transform", { get: transform, enumerable: true });
    fire(aside, "pointerdown", 60, 100);
    expect(transform).toHaveBeenCalledOnce();
    expect(aside.style.transform).toContain("-127.0px");
    fire(aside, "pointermove", 90, 100);
    vi.advanceTimersByTime(16);
    expect(aside.style.transform).toContain("-97.0px");
  });

  it("preserves visible overshoot when a closing swipe catches the opening spring", () => {
    const { aside, main } = mountDrawer();
    fire(main, "pointerdown", 0);
    fire(main, "pointermove", 370);
    fire(main, "pointerup", 370);
    expect(aside.dataset.gliding).toBe("true");
    aside.computed.transform = "matrix(1, 0, 0, 1, 18, 0)";
    fire(aside, "pointerdown", 150);
    fire(aside, "pointermove", 140);
    vi.advanceTimersByTime(16);
    expect(aside.style.transform).toBe("translate3d(18.0px, 0, 0)");
  });

  it("opens the mobile drawer on quick post-hold flicks, natural thumb arcs, moderate holds, and closing-glide re-opens", () => {
    const shell = new FakeElement();
    const aside = Object.assign(new FakeElement(), {
      isConnected: true,
      computed: { transform: "matrix(1, 0, 0, 1, -300, 0)" },
      rect: { left: 0, right: 300, top: 0, bottom: 844 },
    });
    const scrim = new FakeElement();
    const main = new FakeElement();
    const content = new FakeElement();
    shell.append(scrim, aside, main.append(content));
    let open = false;
    const setOpen = (next: boolean) => {
      open = next;
      aside.computed.transform = next ? "matrix(1, 0, 0, 1, 0, 0)" : "matrix(1, 0, 0, 1, -300, 0)";
    };
    const onOpen = vi.fn(() => setOpen(true));
    const onClose = vi.fn(() => setOpen(false));
    unbind = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => asEl(scrim),
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => open,
      onOpen,
      onOpenCommit: () => {},
      onClose,
    }).dispose;

    fire(content, "pointerdown", 40, 300, { pointerId: 1 });
    vi.advanceTimersByTime(200);
    fire(content, "pointermove", 100, 300, { pointerId: 1 });
    fire(content, "pointerup", 100, 300, { pointerId: 1 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    for (const [idx, holdMs] of [0, 200].entries()) {
      setOpen(false);
      onOpen.mockClear();
      const id = 20 + idx;
      fire(content, "pointerdown", 60, 300, { pointerId: id });
      vi.advanceTimersByTime(holdMs + 16);
      fire(content, "pointermove", 105, 300, { pointerId: id });
      vi.advanceTimersByTime(16);
      fire(content, "pointermove", 107, 300, { pointerId: id });
      vi.advanceTimersByTime(6);
      fire(content, "pointerup", 107, 300, { pointerId: id });
      expect(onOpen).toHaveBeenCalledTimes(1);
      aside.anim.last()?.finish();
    }

    setOpen(false);
    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 2 });
    vi.advanceTimersByTime(200);
    fire(content, "pointermove", 100, 300, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 88, 300, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 75, 300, { pointerId: 2 });
    vi.advanceTimersByTime(6);
    fire(content, "pointerup", 75, 300, { pointerId: 2 });
    expect(onOpen).not.toHaveBeenCalled();
    aside.anim.last()?.finish();

    fire(content, "pointerdown", 40, 300, { pointerId: 3 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 200, 416, { pointerId: 3 });
    fire(content, "pointerup", 200, 416, { pointerId: 3 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    setOpen(false);
    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 4 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 200, 460, { pointerId: 4 });
    fire(content, "pointerup", 200, 460, { pointerId: 4 });
    expect([aside.dataset.swiping, onOpen.mock.calls.length]).toEqual([undefined, 0]);

    fire(content, "pointerdown", 40, 300, { pointerId: 5 });
    vi.advanceTimersByTime(500);
    fire(content, "pointermove", 220, 300, { pointerId: 5 });
    fire(content, "pointerup", 220, 300, { pointerId: 5 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    setOpen(false);
    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 6 });
    vi.advanceTimersByTime(660);
    fire(content, "pointermove", 220, 300, { pointerId: 6 });
    fire(content, "pointerup", 220, 300, { pointerId: 6 });
    expect([aside.dataset.swiping, onOpen.mock.calls.length]).toEqual([undefined, 0]);

    fire(content, "pointerdown", 40, 300, { pointerId: 7 });
    vi.advanceTimersByTime(100);
    selected = "highlighted";
    doc.dispatchEvent(new Event("selectionchange"));
    fire(content, "pointermove", 220, 300, { pointerId: 7 });
    fire(content, "pointerup", 220, 300, { pointerId: 7 });
    selected = "";
    expect([aside.dataset.swiping, onOpen.mock.calls.length]).toEqual([undefined, 0]);

    setOpen(true);
    fire(aside, "pointerdown", 240, 300, { pointerId: 8 });
    vi.advanceTimersByTime(16);
    fire(aside, "pointermove", 60, 300, { pointerId: 8 });
    fire(aside, "pointerup", 60, 300, { pointerId: 8 });
    expect([open, aside.dataset.gliding]).toEqual([false, "true"]);
    aside.anim.last()?.seek(180);
    aside.rect = { left: -220, right: 80, top: 0, bottom: 844 };

    fire(content, "pointerdown", 180, 300, { pointerId: 9 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 320, 300, { pointerId: 9 });
    fire(content, "pointerup", 320, 300, { pointerId: 9 });
    expect([onOpen.mock.calls.length, open]).toEqual([1, true]);
  });

  it("guards static host touchmove across vertical and horizontal scrollers while ignoring jitter, non-drawer targets, multi-touch, and locks", () => {
    const shell = new FakeElement();
    const aside = Object.assign(new FakeElement(), {
      isConnected: true,
      computed: { transform: "matrix(1, 0, 0, 1, -300, 0)" },
    });
    const main = new FakeElement();
    const scroller = Object.assign(new FakeElement(), {
      clientHeight: 500,
      scrollHeight: 1600,
      computed: { overflowY: "auto", touchAction: "pan-y" },
    });
    const prose = new FakeElement();
    const textarea = Object.assign(new FakeElement(), { tagName: "TEXTAREA" });
    const table = Object.assign(new FakeElement(), {
      scrollWidth: 680,
      clientWidth: 350,
      scrollLeft: 0,
      computed: { overflowX: "auto", touchAction: "auto" },
    });
    const cell = new FakeElement();
    shell.append(aside, main.append(scroller.append(prose, textarea, table.append(cell))));
    const onOpen = vi.fn();
    const onOpenCommit = vi.fn();
    unbind = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => undefined,
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => false,
      onOpen,
      onOpenCommit,
      onClose: () => {},
    }).dispose;

    expect(
      shell.addedListeners.some(
        (entry) => entry.type === "touchmove" && entry.options?.passive === false,
      ),
    ).toBe(true);
    expect(win.addedListeners.some((entry) => entry.type === "touchmove")).toBe(false);

    const fireTouchMove = (
      target: FakeElement,
      touches: Array<{ clientX: number; clientY: number }>,
    ) => {
      const ev = Object.assign(new Event("touchmove", { cancelable: true }), { touches });
      Object.defineProperty(ev, "target", { value: target });
      for (let cur: FakeElement | null = target; cur; cur = cur.parentElement)
        cur.dispatchEvent(ev);
      win.dispatchEvent(ev);
      return ev;
    };

    fire(prose, "pointerdown", 60, 200, { pointerId: 1 });
    expect(fireTouchMove(prose, [{ clientX: 64, clientY: 200 }]).defaultPrevented).toBe(false);
    expect(fireTouchMove(prose, [{ clientX: 66, clientY: 204 }]).defaultPrevented).toBe(true);
    expect(
      fireTouchMove(prose, [
        { clientX: 80, clientY: 200 },
        { clientX: 140, clientY: 220 },
      ]).defaultPrevented,
    ).toBe(false);
    vi.advanceTimersByTime(16);
    fire(prose, "pointermove", 90, 220, { pointerId: 1 });
    expect(aside.dataset.swiping).toBe("true");
    expect(fireTouchMove(prose, [{ clientX: 88, clientY: 320 }]).defaultPrevented).toBe(true);
    expect(
      fireTouchMove(prose, [
        { clientX: 90, clientY: 240 },
        { clientX: 140, clientY: 260 },
      ]).defaultPrevented,
    ).toBe(false);
    fire(prose, "pointercancel", 0, 0, { pointerId: 1 });
    vi.advanceTimersByTime(64);
    expect([onOpen.mock.calls.length, onOpenCommit.mock.calls.length]).toEqual([0, 0]);
    expect(aside.anim.last()?.keyframes[0]?.transform).toBe("translate3d(-280.0px, 0, 0)");
    expect(fireTouchMove(prose, [{ clientX: 120, clientY: 200 }]).defaultPrevented).toBe(false);
    aside.anim.last()?.finish();

    fire(prose, "pointerdown", 60, 200, { pointerId: 2 });
    expect(fireTouchMove(prose, [{ clientX: 64, clientY: 214 }]).defaultPrevented).toBe(false);
    fire(prose, "pointermove", 64, 220, { pointerId: 2 });
    expect(fireTouchMove(prose, [{ clientX: 120, clientY: 220 }]).defaultPrevented).toBe(false);
    fire(prose, "pointerup", 120, 220, { pointerId: 2 });

    fire(cell, "pointerdown", 60, 200, { pointerId: 3 });
    expect(fireTouchMove(cell, [{ clientX: 68, clientY: 200 }]).defaultPrevented).toBe(true);
    expect(fireTouchMove(cell, [{ clientX: 52, clientY: 200 }]).defaultPrevented).toBe(false);
    fire(cell, "pointerup", 52, 200, { pointerId: 3 });

    table.scrollLeft = 40;
    fire(cell, "pointerdown", 60, 200, { pointerId: 4 });
    expect(fireTouchMove(cell, [{ clientX: 75, clientY: 200 }]).defaultPrevented).toBe(false);
    fire(cell, "pointerup", 75, 200, { pointerId: 4 });

    fire(textarea, "pointerdown", 60, 200, { pointerId: 5 });
    expect(fireTouchMove(textarea, [{ clientX: 90, clientY: 200 }]).defaultPrevented).toBe(false);
    fire(textarea, "pointerup", 90, 200, { pointerId: 5 });

    unbind();
    const row = new FakeElement();
    aside.append(row);
    unbind = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => undefined,
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => true,
      onOpen,
      onOpenCommit,
      onClose: () => {},
    }).dispose;
    fire(row, "pointerdown", 240, 200, { pointerId: 6 });
    aside.dataset.gestureLock = "true";
    expect(fireTouchMove(row, [{ clientX: 220, clientY: 200 }]).defaultPrevented).toBe(false);
    fire(row, "pointerup", 220, 200, { pointerId: 6 });
    delete aside.dataset.gestureLock;
    unbind();

    const sheet = new FakeElement();
    const onSheetDismiss = vi.fn();
    unbind = bindBottomSheetDrag({
      sheetEl: asEl(sheet),
      scrimEl: asEl(new FakeElement()),
      onDismiss: onSheetDismiss,
    }).dispose;
    fire(sheet, "pointerdown", 100, 100, { pointerId: 3 });
    vi.advanceTimersByTime(200);
    fire(sheet, "pointermove", 100, 160, { pointerId: 3 });
    vi.advanceTimersByTime(16);
    fire(sheet, "pointermove", 100, 148, { pointerId: 3 });
    vi.advanceTimersByTime(16);
    fire(sheet, "pointermove", 100, 135, { pointerId: 3 });
    vi.advanceTimersByTime(6);
    fire(sheet, "pointerup", 100, 135, { pointerId: 3 });
    expect(onSheetDismiss).not.toHaveBeenCalled();
    unbind();

    const notice = Object.assign(new FakeElement(), { offsetHeight: 40 });
    const onNoticeDismiss = vi.fn();
    unbind = bindFloatingNoticeDrag({
      noticeEl: asEl(notice),
      onDismiss: onNoticeDismiss,
    });
    fire(notice, "pointerdown", 100, 200, { pointerId: 4 });
    vi.advanceTimersByTime(200);
    fire(notice, "pointermove", 100, 140, { pointerId: 4 });
    vi.advanceTimersByTime(16);
    fire(notice, "pointermove", 100, 152, { pointerId: 4 });
    vi.advanceTimersByTime(16);
    fire(notice, "pointermove", 100, 165, { pointerId: 4 });
    vi.advanceTimersByTime(6);
    fire(notice, "pointerup", 100, 165, { pointerId: 4 });
    expect(onNoticeDismiss).not.toHaveBeenCalled();
  });

  it("ignores liftoff micro-jitter, incorporates pointerup coordinates across frame gaps, opens on steady ~110px pulls, and cancels deliberate reverse flicks", () => {
    const shell = new FakeElement();
    const aside = Object.assign(new FakeElement(), {
      isConnected: true,
      offsetWidth: 320,
      computed: { transform: "matrix(1, 0, 0, 1, -320, 0)" },
    });
    const main = new FakeElement();
    const content = new FakeElement();
    shell.append(aside, main.append(content));
    const onOpen = vi.fn();
    unbind = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => undefined,
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => false,
      onOpen,
      onOpenCommit: () => {},
      onClose: () => {},
    }).dispose;

    fire(content, "pointerdown", 40, 300, { pointerId: 1 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 95, 300, { pointerId: 1 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 130, 300, { pointerId: 1 });
    vi.advanceTimersByTime(8);
    fire(content, "pointermove", 128, 300, { pointerId: 1 });
    fire(content, "pointerup", 128, 300, { pointerId: 1 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 52, 300, { pointerId: 2 });
    vi.advanceTimersByTime(64);
    fire(content, "pointermove", 58, 300, { pointerId: 2 });
    vi.advanceTimersByTime(40);
    fire(content, "pointermove", 135, 300, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 127, 300, { pointerId: 2 });
    fire(content, "pointerup", 127, 300, { pointerId: 2 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 3 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 120, 300, { pointerId: 3 });
    vi.advanceTimersByTime(100);
    fire(content, "pointermove", 220, 300, { pointerId: 3 });
    vi.advanceTimersByTime(120);
    fire(content, "pointermove", 310, 300, { pointerId: 3 });
    vi.advanceTimersByTime(5);
    fire(content, "pointerup", 308, 300, { pointerId: 3 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 4 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 310, 300, { pointerId: 4 });
    vi.advanceTimersByTime(220);
    fire(content, "pointermove", 310, 300, { pointerId: 4 });
    vi.advanceTimersByTime(5);
    fire(content, "pointerup", 308, 300, { pointerId: 4 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 5 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 142, 300, { pointerId: 5 });
    vi.advanceTimersByTime(140);
    fire(content, "pointerup", 148, 300, { pointerId: 5 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 6 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 70, 300, { pointerId: 6 });
    vi.advanceTimersByTime(50);
    fire(content, "pointermove", 100, 300, { pointerId: 6 });
    vi.advanceTimersByTime(87);
    fire(content, "pointermove", 140, 300, { pointerId: 6 });
    vi.advanceTimersByTime(5);
    fire(content, "pointerup", 140, 300, { pointerId: 6 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 7 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 150, 300, { pointerId: 7 });
    vi.advanceTimersByTime(140);
    fire(content, "pointerup", 150, 300, { pointerId: 7 });
    expect(onOpen).toHaveBeenCalledTimes(1);
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 8 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 110, 300, { pointerId: 8 });
    vi.advanceTimersByTime(140);
    fire(content, "pointerup", 110, 300, { pointerId: 8 });
    expect(onOpen).not.toHaveBeenCalled();
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 9 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 220, 300, { pointerId: 9 });
    vi.advanceTimersByTime(120);
    fire(content, "pointermove", 240, 300, { pointerId: 9 });
    vi.advanceTimersByTime(32);
    fire(content, "pointermove", 210, 300, { pointerId: 9 });
    vi.advanceTimersByTime(16);
    fire(content, "pointerup", 190, 300, { pointerId: 9 });
    expect(onOpen).not.toHaveBeenCalled();
    aside.anim.last()?.finish();

    onOpen.mockClear();
    fire(content, "pointerdown", 40, 300, { pointerId: 10 });
    vi.advanceTimersByTime(16);
    fire(content, "pointermove", 120, 300, { pointerId: 10 });
    vi.advanceTimersByTime(100);
    fire(content, "pointermove", 220, 300, { pointerId: 10 });
    vi.advanceTimersByTime(120);
    fire(content, "pointermove", 310, 300, { pointerId: 10 });
    vi.advanceTimersByTime(8);
    fire(content, "pointermove", 290, 300, { pointerId: 10 });
    vi.advanceTimersByTime(5);
    fire(content, "pointerup", 290, 300, { pointerId: 10 });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("yields to an active sidebar thread drag both on begin and after touch long-press lift", () => {
    const shell = new FakeElement();
    const aside = new FakeElement();
    const main = new FakeElement();
    const row = new FakeElement();
    shell.append(aside.append(row), main);
    const calls: string[] = [];
    unbind = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => undefined,
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => true,
      onOpen: () => calls.push("open"),
      onOpenCommit: () => calls.push("commit"),
      onClose: () => calls.push("close"),
    }).dispose;

    aside.dataset.gestureLock = "true";
    fire(row, "pointerdown", 240, 200, { pointerType: "touch" });
    fire(row, "pointermove", 120, 200, { pointerType: "touch" });
    fire(row, "pointerup", 120, 200, { pointerType: "touch" });
    expect([aside.dataset.swiping, calls]).toEqual([undefined, []]);

    delete aside.dataset.gestureLock;
    fire(row, "pointerdown", 240, 200, { pointerType: "touch" });
    aside.dataset.gestureLock = "true";
    fire(row, "pointermove", 120, 200, { pointerType: "touch" });
    fire(row, "pointerup", 120, 200, { pointerType: "touch" });
    expect([aside.dataset.swiping, calls]).toEqual([undefined, []]);

    delete aside.dataset.gestureLock;
    fire(row, "pointerdown", 240, 200, { pointerType: "touch" });
    fire(row, "pointermove", 100, 200, { pointerType: "touch" });
    expect(aside.dataset.swiping).toBe("true");
  });

  it("enforces a 100ms scroll-to-top cooldown before a child scroller hands off into sheet dismiss", () => {
    const sheet = new FakeElement();
    const header = new FakeElement();
    const scroller = Object.assign(new FakeElement(), {
      clientHeight: 300,
      scrollHeight: 900,
      scrollTop: 120,
      computed: { overflowY: "auto" },
    });
    const content = new FakeElement();
    sheet.append(header, scroller.append(content));
    const onDismiss = vi.fn();
    unbind = bindBottomSheetDrag({
      sheetEl: asEl(sheet),
      scrimEl: asEl(new FakeElement()),
      onDismiss,
    }).dispose;

    scroller.scrollTop = 0;
    fire(scroller, "scroll");

    vi.advanceTimersByTime(SCROLL_TOP_COOLDOWN_MS - 20);
    fire(content, "pointerdown", 100, 100, { pointerId: 1 });
    fire(content, "pointermove", 100, 260, { pointerId: 1 });
    fire(content, "pointermove", 100, 420, { pointerId: 1 });
    fire(content, "pointerup", 100, 420, { pointerId: 1 });
    expect(sheet.dataset.swiping).toBeUndefined();
    expect(onDismiss).not.toHaveBeenCalled();

    fire(header, "pointerdown", 100, 20, { pointerId: 2 });
    fire(header, "pointermove", 100, 220, { pointerId: 2 });
    expect(sheet.dataset.swiping).toBe("true");
    fire(header, "pointercancel", 100, 220, { pointerId: 2 });
    delete sheet.dataset.swiping;

    vi.advanceTimersByTime(25);
    fire(content, "pointerdown", 100, 100, { pointerId: 3 });
    fire(content, "pointermove", 100, 260, { pointerId: 3 });
    fire(content, "pointermove", 100, 420, { pointerId: 3 });
    fire(content, "pointerup", 100, 420, { pointerId: 3 });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("uses the resized sheet extent on close without forcing another layout", () => {
    let resize!: (height: number) => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (entries: { contentRect: { height: number } }[]) => void) {
          resize = (height) => cb([{ contentRect: { height } }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    const sheet = Object.assign(new FakeElement(), { isConnected: true });
    sheet.dataset.state = "open";
    const binding = bindBottomSheetDrag({ sheetEl: asEl(sheet), onDismiss: vi.fn() });
    unbind = binding.dispose;
    const measure = vi.spyOn(window, "getComputedStyle");
    resize(0);
    expect(measure).not.toHaveBeenCalled();
    resize(sheet.offsetHeight);
    sheet.offsetHeight = 530;
    resize(sheet.offsetHeight);
    measure.mockClear();
    const rect = vi.spyOn(sheet, "getBoundingClientRect");
    sheet.dataset.state = "closed";
    binding.syncOpen(false);
    const motion = sheet.anim.last()!;
    expect(motion.keyframes.at(-1)?.transform).toContain("530.0px");
    motion.finish();
    expect(measure).not.toHaveBeenCalled();
    expect(rect).not.toHaveBeenCalled();
  });

  it("preserves a late scrim across a sheet catch, cancellation and immediate re-grab", () => {
    const sheet = Object.assign(new FakeElement(), { isConnected: true });
    sheet.dataset.state = "open";
    const scrim = new FakeElement();
    scrim.style.opacity = "0.35";
    let mounted = false;
    const requestDismiss = vi.fn(() => false);
    const onDismiss = vi.fn();
    const binding = bindBottomSheetDrag({
      sheetEl: asEl(sheet),
      getScrimEl: () => (mounted ? asEl(scrim) : undefined),
      canReopen: () => false,
      requestDismiss,
      onDismiss,
    });
    unbind = binding.dispose;
    sheet.dataset.state = "closed";
    binding.syncOpen(false);
    sheet.anim.last()?.seek(80);
    mounted = true;
    fire(sheet, "pointerdown", 100, 200);
    expect(Number(scrim.style.opacity)).toBeCloseTo(0.35);
    fire(sheet, "pointercancel", 100, 200);
    expect(Number(scrim.anim.live("opacity"))).toBeCloseTo(0.35);
    fire(sheet, "pointerdown", 100, 200, { pointerId: 2 });
    expect(Number(scrim.style.opacity)).toBeCloseTo(0.35);
    fire(sheet, "pointerup", 100, 200, { pointerId: 2 });
    expect(requestDismiss).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("reports bottom-sheet scrim progress while dragging and on cancel or dismiss", () => {
    const sheet = new FakeElement();
    const scrim = new FakeElement();
    const progress: number[] = [];
    const onDismiss = vi.fn();
    unbind = bindBottomSheetDrag({
      sheetEl: asEl(sheet),
      scrimEl: asEl(scrim),
      onDismiss,
      onScrimProgress: (p) => progress.push(Math.round(p * 100) / 100),
    }).dispose;

    fire(sheet, "pointerdown", 100, 100, { pointerId: 1 });
    fire(sheet, "pointermove", 100, 160, { pointerId: 1 });
    vi.advanceTimersByTime(16);
    fire(sheet, "pointerup", 100, 160, { pointerId: 1 });
    expect(progress.some((p) => p > 0 && p < 1)).toBe(true);
    expect(progress.at(-1)).toBe(1);
    expect(onDismiss).not.toHaveBeenCalled();

    fire(sheet, "pointerdown", 100, 100, { pointerId: 2 });
    fire(sheet, "pointermove", 100, 320, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    fire(sheet, "pointerup", 100, 320, { pointerId: 2 });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(progress.at(-1)).toBe(0);
  });

  it("dismisses FloatingNotice on upward flick, rubber-bands downward drag, and ignores horizontal swipes", () => {
    const notice = Object.assign(new FakeElement(), { offsetHeight: 40 });
    const onDismiss = vi.fn();
    unbind = bindFloatingNoticeDrag({
      noticeEl: asEl(notice),
      onDismiss,
    });

    fire(notice, "pointerdown", 100, 100, { pointerId: 1 });
    fire(notice, "pointermove", 180, 102, { pointerId: 1 });
    fire(notice, "pointerup", 180, 102, { pointerId: 1 });
    expect(notice.dataset.swiping).toBeUndefined();
    expect(onDismiss).not.toHaveBeenCalled();

    fire(notice, "pointerdown", 100, 100, { pointerId: 2 });
    fire(notice, "pointermove", 100, 180, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    const downMatch = /translate3d\(0, ([\d.-]+)px, 0\)/.exec(notice.style.transform ?? "");
    const downOffset = Number(downMatch?.[1] ?? 0);
    expect(downOffset).toBeGreaterThan(0);
    expect(downOffset).toBeLessThan(NOTICE_OVERSHOOT_LIMIT_PX);
    fire(notice, "pointerup", 100, 180, { pointerId: 2 });
    expect(onDismiss).not.toHaveBeenCalled();

    fire(notice, "pointerdown", 100, 100, { pointerId: 3 });
    fire(notice, "pointermove", 100, 30, { pointerId: 3 });
    vi.advanceTimersByTime(16);
    fire(notice, "pointerup", 100, 30, { pointerId: 3 });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("clears holding state and pointer capture when bindAxisDrag stop() or dispose() is called mid-drag", () => {
    for (const action of ["stop", "dispose"] as const) {
      const axisHost = new FakeElement();
      const axisPanel = new FakeElement();
      axisHost.append(axisPanel);
      const axisCtrl = bindAxisDrag({
        hostEl: asEl(axisHost),
        panelEl: asEl(axisPanel),
        getScrimEl: () => undefined,
        begin: () => ({
          axis: "x",
          direction: 1,
          lockRatio: 1.2,
          scrollBoundary: asEl(axisHost),
          start: () => -300,
          applied: (p) => p,
          scrimAt: () => 1,
          render: () => {},
          completeAt: () => 0,
          cancelAt: () => -300,
          shouldComplete: () => false,
          onComplete: () => {},
        }),
      });
      fire(axisHost, "pointerdown", 40, 200, { pointerId: 7 });
      fire(axisHost, "pointermove", 120, 200, { pointerId: 7 });
      expect(axisCtrl.isHolding()).toBe(true);
      expect(axisHost.capturedPointer).toBe(7);
      if (action === "stop") axisCtrl.stop();
      else axisCtrl.dispose();
      expect(axisCtrl.isHolding()).toBe(false);
      expect(axisHost.capturedPointer).toBeNull();
      axisCtrl.dispose();
    }
  });

  it("does not capture mobile drawer drags or suppress clicks on fast rightward thumb flicks inside data-gesture-ignore", () => {
    const shell = new FakeElement();
    const aside = Object.assign(new FakeElement(), {
      isConnected: true,
      computed: { transform: "matrix(1, 0, 0, 1, -300, 0)" },
    });
    const main = new FakeElement();
    const ignoredCard = new FakeElement();
    ignoredCard.dataset.gestureIgnore = "true";
    const sendButton = new FakeElement();
    const canvasButton = new FakeElement();
    ignoredCard.append(sendButton);
    shell.append(aside, main.append(canvasButton, ignoredCard));

    const onOpen = vi.fn();
    const onOpenCommit = vi.fn();
    unbind = bindMobileDrawerDrag({
      shellEl: asEl(shell),
      mainEl: asEl(main),
      asideEl: asEl(aside),
      getScrimEl: () => undefined,
      isDrawer: () => true,
      isEnabled: () => true,
      isOpen: () => false,
      onOpen,
      onOpenCommit,
      onClose: () => {},
    }).dispose;

    fire(sendButton, "pointerdown", 340, 480, { pointerId: 1 });
    vi.advanceTimersByTime(16);
    fire(sendButton, "pointermove", 356, 480, { pointerId: 1 });
    vi.advanceTimersByTime(16);
    fire(sendButton, "pointerup", 356, 480, { pointerId: 1 });
    expect([
      shell.capturedPointer,
      aside.dataset.swiping,
      onOpen.mock.calls.length,
      onOpenCommit.mock.calls.length,
      fire(sendButton, "click").defaultPrevented,
    ]).toEqual([null, undefined, 0, 0, false]);

    fire(canvasButton, "pointerdown", 340, 220, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    fire(canvasButton, "pointermove", 356, 220, { pointerId: 2 });
    vi.advanceTimersByTime(16);
    fire(canvasButton, "pointerup", 356, 220, { pointerId: 2 });
    expect(fire(canvasButton, "click").defaultPrevented).toBe(true);
  });

  it("reads ResizeObserver borderBoxSize passively for sheet, notice, and drawer without forcing layout reads", () => {
    type BoxEntry = { borderBoxSize: { inlineSize: number; blockSize: number }[] };
    const callbacks = new Map<FakeElement, (entries: BoxEntry[]) => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private cb: (entries: BoxEntry[]) => void;
        constructor(cb: (entries: BoxEntry[]) => void) {
          this.cb = cb;
        }
        observe(target: FakeElement) {
          callbacks.set(target, this.cb);
        }
        disconnect() {}
      },
    );

    const sheet = Object.assign(new FakeElement(), { isConnected: true });
    sheet.dataset.state = "open";
    const sheetOffset = vi.fn(() => 999);
    Object.defineProperty(sheet, "offsetHeight", { get: sheetOffset });
    const sheetBinding = bindBottomSheetDrag({ sheetEl: asEl(sheet), onDismiss: vi.fn() });

    const notice = Object.assign(new FakeElement(), { isConnected: true });
    const noticeOffset = vi.fn(() => 999);
    Object.defineProperty(notice, "offsetHeight", { get: noticeOffset });
    const stopNotice = bindFloatingNoticeDrag({ noticeEl: asEl(notice), onDismiss: vi.fn() });

    const { aside, toggle } = mountDrawer();
    const drawerOffset = vi.fn(() => 999);
    Object.defineProperty(aside, "offsetWidth", { get: drawerOffset });
    aside.computed.paddingLeft = "40px";
    const style = vi.spyOn(window, "getComputedStyle");

    try {
      const boxEntry = (inlineSize: number, blockSize: number): BoxEntry[] => [
        { borderBoxSize: [{ inlineSize, blockSize }] },
      ];

      callbacks.get(sheet)?.(boxEntry(390, 480));
      sheet.dataset.state = "closed";
      sheetBinding.syncOpen(false);
      expect(sheet.anim.last()?.keyframes.at(-1)?.transform).toContain("480.0px");
      expect(sheetOffset).not.toHaveBeenCalled();

      callbacks.get(notice)?.(boxEntry(320, 64));
      fire(notice, "pointerdown", 100, 100, { pointerId: 1 });
      fire(notice, "pointermove", 100, 30, { pointerId: 1 });
      vi.advanceTimersByTime(16);
      fire(notice, "pointerup", 100, 30, { pointerId: 1 });
      expect(noticeOffset).not.toHaveBeenCalled();

      callbacks.get(aside)?.(boxEntry(360, 844));
      const open1 = toggle();
      expect(open1.keyframes[0]?.transform).toContain("-320.0px");
      open1.finish();
      const styleCalls = style.mock.calls.length;
      callbacks.get(aside)?.(boxEntry(340, 844));
      const close1 = toggle();
      expect(close1.keyframes.at(-1)?.transform).toContain("-300.0px");
      close1.finish();
      expect(style.mock.calls.length).toBe(styleCalls);
      expect(drawerOffset).not.toHaveBeenCalled();
    } finally {
      sheetBinding.dispose();
      stopNotice();
    }
  });
});
