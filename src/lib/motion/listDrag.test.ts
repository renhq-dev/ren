import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVerticalSlotTarget,
  createListDragController,
  type ListDragSnapshot,
} from "./listDrag";
import {
  AUTO_SCROLL_EDGE_PX,
  computeAutoScrollVelocity,
  createPointerDragEngine,
  escapeAttrValue,
  MOUSE_DRAG_THRESHOLD_PX,
} from "./pointerDrag";
import { FakeAnimatable } from "../../test/waapi";
import { must } from "../../test/assert";

function decodeCssDoubleQuotedAttr(
  selector: string,
): { ok: true; decoded: string } | { ok: false; reason: string } {
  const prefix = '[data-key="';
  const suffix = '"]';
  if (!selector.startsWith(prefix) || !selector.endsWith(suffix)) {
    return { ok: false, reason: "selector wrapper mismatch" };
  }
  const inner = selector.slice(prefix.length, -suffix.length);
  let decoded = "";
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i]!;
    const code = inner.charCodeAt(i);
    if (ch === '"') return { ok: false, reason: `unescaped quote at ${i}` };
    if (code === 0x0a || code === 0x0d || code === 0x0c) {
      return { ok: false, reason: `unescaped newline 0x${code.toString(16)} at ${i}` };
    }
    if (code === 0x00) return { ok: false, reason: `raw NUL at ${i}` };
    if (ch === "\\") {
      if (i + 1 >= inner.length) return { ok: false, reason: "dangling backslash" };
      const next = inner[i + 1]!;
      if (/^[0-9a-fA-F]$/.test(next)) {
        let hex = "";
        let j = i + 1;
        while (j < inner.length && hex.length < 6 && /^[0-9a-fA-F]$/.test(inner[j]!)) {
          hex += inner[j]!;
          j++;
        }
        if (j < inner.length) {
          const ws = inner.charCodeAt(j);
          if (ws === 0x20 || ws === 0x09 || ws === 0x0a || ws === 0x0d || ws === 0x0c) j++;
        }
        const cp = Number.parseInt(hex, 16);
        decoded += cp === 0 || cp > 0x10ffff ? "\ufffd" : String.fromCodePoint(cp);
        i = j;
      } else {
        decoded += next;
        i += 2;
      }
    } else {
      decoded += ch;
      i++;
    }
  }
  return { ok: true, decoded };
}

class NodeStub extends EventTarget {
  parentElement: NodeStub | null = null;
  children: NodeStub[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  tagName = "DIV";
  isConnected = true;
  scrollTop = 0;
  scrollHeight = 400;
  clientHeight = 400;
  rect = { left: 0, right: 320, top: 0, bottom: 400, width: 320, height: 400 };
  capturedPointer: number | null = null;

  constructor(tag = "DIV") {
    super();
    this.tagName = tag;
  }

  append(...nodes: NodeStub[]): this {
    for (const n of nodes) {
      n.parentElement = this;
      this.children.push(n);
    }
    return this;
  }

  contains(other: NodeStub | null): boolean {
    for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
    return false;
  }

  matches(selector: string): boolean {
    for (const part of selector.split(",").map((s) => s.trim())) {
      if (part === "[data-reorder-handle]" && "reorderHandle" in this.dataset) return true;
      if (part === "[data-reorder-item]" && "reorderItem" in this.dataset) return true;
      if (part === '[role="dialog"]' && this.attributes.role === "dialog") return true;
      const itemMatch = part.match(/^\[data-reorder-item="(.+)"\]$/);
      if (itemMatch && this.dataset.reorderItem === itemMatch[1]) return true;
    }
    return false;
  }

  closest(selector: string): NodeStub | null {
    if (this.matches(selector)) return this;
    for (let cur = this.parentElement; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }

  querySelectorAll(selector: string): NodeStub[] {
    const found: NodeStub[] = [];
    const visit = (node: NodeStub) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector: string): NodeStub | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  setPointerCapture(id: number) {
    this.capturedPointer = id;
  }

  releasePointerCapture(id: number) {
    if (this.capturedPointer === id) this.capturedPointer = null;
  }
}

describe("listDrag pure geometry", () => {
  it("computes auto-scroll velocity inside edge bands and stops at scroll bounds", () => {
    const scrollRect = { left: 0, right: 320, top: 40, bottom: 340, height: 300 };
    expect(computeAutoScrollVelocity(100, 180, scrollRect, 100, 900, 300)).toBe(0);
    expect(
      computeAutoScrollVelocity(100, 40 + AUTO_SCROLL_EDGE_PX - 1, scrollRect, 0, 900, 300),
    ).toBe(0);
    expect(computeAutoScrollVelocity(100, 48, scrollRect, 120, 900, 300)).toBeLessThan(0);
    expect(computeAutoScrollVelocity(100, 332, scrollRect, 120, 900, 300)).toBeGreaterThan(0);
    expect(computeAutoScrollVelocity(100, 332, scrollRect, 600, 900, 300)).toBe(0);
    expect(computeAutoScrollVelocity(420, 48, scrollRect, 120, 900, 300)).toBe(0);
    expect(computeAutoScrollVelocity(Number.NaN, 48, scrollRect, 120, 900, 300)).toBe(0);
    expect(computeAutoScrollVelocity(100, 48, { ...scrollRect, height: 0 }, 120, 900, 300)).toBe(0);
  });

  it("escapes CSS attribute selector special characters without allowing selector breakout", () => {
    expect(escapeAttrValue('a\nb\rc\fd\0e"f\\g')).toBe('a\\a b\\d c\\c d\\0 e\\"f\\\\g');
    const hostileValues = [
      '"',
      "\\",
      '\\"',
      "\n",
      "\r",
      "\f",
      "\r\n",
      "\0",
      "\t\x01\x1f\x7f",
      'foo"], [data-evil="1',
      "a\\\nb",
      "🚀 日本語",
      'a\nb\rc\fd\0e"f\\g',
    ];
    for (const raw of hostileValues) {
      const escaped = escapeAttrValue(raw);
      const parsed = decodeCssDoubleQuotedAttr(`[data-key="${escaped}"]`);
      expect(parsed, JSON.stringify(raw)).toEqual({
        ok: true,
        decoded: raw.replace(/\0/g, "\ufffd"),
      });
    }
  });

  it("computes vertical drop slots, suppresses no-op same slots, and supports custom indicator origins", () => {
    const container = { left: 10, right: 310, top: 100 };
    const items = [
      { top: 100, bottom: 150, height: 50 },
      { top: 158, bottom: 258, height: 100 },
      { top: 266, bottom: 316, height: 50 },
    ];
    expect(computeVerticalSlotTarget(100, 110, container, items, 0)).toBeNull();
    expect(computeVerticalSlotTarget(100, 145, container, items, 0)).toBeNull();
    expect(computeVerticalSlotTarget(100, 230, container, items, 0)).toEqual({
      insertIndex: 2,
      targetIndex: 1,
      indicatorY: 162,
    });
    expect(
      computeVerticalSlotTarget(100, 310, container, items, 0, { indicatorOriginY: 60 }),
    ).toEqual({
      insertIndex: 3,
      targetIndex: 2,
      indicatorY: 257,
    });
    expect(computeVerticalSlotTarget(100, 110, container, items, 2)).toEqual({
      insertIndex: 0,
      targetIndex: 0,
      indicatorY: -1,
    });
    expect(computeVerticalSlotTarget(420, 110, container, items, 2)).toBeNull();
    expect(computeVerticalSlotTarget(100, 40, container, items, 2)).toBeNull();
    expect(computeVerticalSlotTarget(100, 110, container, [must(items[0])], 0)).toBeNull();
  });
});

describe("createListDragController", () => {
  let win: EventTarget;
  let doc: EventTarget & { hidden: boolean };
  let frames: FrameRequestCallback[];
  let invokeMock: ReturnType<typeof vi.fn>;
  let removeAllRanges: ReturnType<typeof vi.fn>;
  let reducedMotion: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    reducedMotion = true;
    win = new EventTarget();
    doc = Object.assign(new EventTarget(), { hidden: false });
    invokeMock = vi.fn().mockResolvedValue(undefined);
    removeAllRanges = vi.fn();
    vi.stubGlobal("Element", NodeStub);
    vi.stubGlobal("window", {
      addEventListener: win.addEventListener.bind(win),
      removeEventListener: win.removeEventListener.bind(win),
      dispatchEvent: win.dispatchEvent.bind(win),
      matchMedia: () => ({ matches: reducedMotion }),
      getSelection: () => ({ removeAllRanges }),
      __REN_SHELL__: { platform: "ios", home: "https://ren.local", commands: ["haptic_tap"] },
      __TAURI_INTERNALS__: { invoke: invokeMock },
    });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      if (id > 0 && id <= frames.length) frames[id - 1] = () => {};
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const flushFrames = () => {
    const queued = frames.splice(0);
    for (const cb of queued) cb(performance.now());
  };

  const dispatchPointer = (
    target: EventTarget,
    type: string,
    x: number,
    y: number,
    extra: Record<string, unknown> = {},
  ) => {
    const ev = Object.assign(new Event(type, { cancelable: true }), {
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      altKey: false,
      ...extra,
    });
    Object.defineProperty(ev, "target", { value: extra.eventTarget ?? target });
    target.dispatchEvent(ev);
    return ev;
  };

  function setupHarness(opts?: { reduced?: boolean; customGhost?: boolean }) {
    reducedMotion = opts?.reduced ?? true;
    const dialog = new NodeStub("DIV");
    dialog.attributes.role = "dialog";
    const scrollEl = new NodeStub("DIV");
    scrollEl.rect = { left: 0, right: 320, top: 0, bottom: 300, width: 320, height: 300 };
    scrollEl.scrollHeight = 800;
    scrollEl.clientHeight = 300;
    const listEl = new NodeStub("DIV");
    listEl.rect = { left: 10, right: 310, top: 20, bottom: 260, width: 300, height: 240 };

    const makeItem = (id: string, top: number, height: number) => {
      const item = new NodeStub("DIV");
      item.dataset = { reorderItem: id };
      item.rect = { left: 10, right: 310, top, bottom: top + height, width: 300, height };
      const handle = new NodeStub("SPAN");
      handle.dataset = { reorderHandle: "true" };
      const body = new NodeStub("BUTTON");
      item.append(handle, body);
      return { item, handle, body };
    };

    const a = makeItem("a", 20, 60);
    const b = makeItem("b", 88, 80);
    const c = makeItem("c", 176, 60);
    listEl.append(a.item, b.item, c.item);
    scrollEl.append(listEl);
    dialog.append(scrollEl);

    let ids = ["a", "b", "c"];
    const snapshots: ListDragSnapshot[] = [];
    const drops: [string, number][] = [];
    const animatedTo: [number, number][] = [];
    let finishAnim: (() => void) | null = null;
    const ghostEl = Object.assign(new NodeStub("DIV"), {
      animate(keyframes: Keyframe[]) {
        const last = String(keyframes.at(-1)?.transform ?? "");
        const m = last.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
        if (m) animatedTo.push([Number(m[1]), Number(m[2])]);
        const anim = {
          currentTime: 0,
          onfinish: null as (() => void) | null,
          cancel() {},
        };
        finishAnim = () => anim.onfinish?.();
        return anim;
      },
    });

    const controller = createListDragController({
      listEl: listEl as unknown as HTMLElement,
      getScrollEl: () => scrollEl as unknown as HTMLElement,
      canStart: () => true,
      getItemIds: () => ids,
      measureGhost: opts?.customGhost
        ? (el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, width: r.width, height: 44 };
          }
        : undefined,
      onStateChange: (snap) => {
        snapshots.push(snap);
        if (snap.phase === "dragging") {
          controller.setGhostEl(ghostEl as unknown as HTMLElement);
        }
      },
      onDrop: (id, toIndex) => {
        drops.push([id, toIndex]);
        const next = [...ids];
        const from = next.indexOf(id);
        next.splice(toIndex, 0, ...next.splice(from, 1));
        ids = next;
      },
    });

    return {
      dialog,
      scrollEl,
      listEl,
      a,
      b,
      c,
      ghostEl,
      snapshots,
      drops,
      animatedTo,
      finishAnim: () => finishAnim?.(),
      controller,
    };
  }

  it("starts touch handle drags immediately past threshold without long-press and ignores non-handle drags", () => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 100, 40, {
      eventTarget: h.a.body,
      pointerType: "touch",
    });
    dispatchPointer(win, "pointermove", 100, 220, { pointerType: "touch" });
    expect(h.snapshots).toEqual([]);

    dispatchPointer(h.listEl, "pointerdown", 24, 40, {
      eventTarget: h.a.handle,
      pointerType: "touch",
    });
    dispatchPointer(win, "pointermove", 24, 40 + MOUSE_DRAG_THRESHOLD_PX - 1, {
      pointerType: "touch",
    });
    expect(h.snapshots).toEqual([]);

    dispatchPointer(win, "pointermove", 24, 40 + MOUSE_DRAG_THRESHOLD_PX, {
      pointerType: "touch",
    });
    expect(h.listEl.dataset.dragging).toBe("true");
    expect(h.dialog.dataset.gestureLock).toBe("true");
    expect(invokeMock).toHaveBeenCalledWith("haptic_tap", { style: "selection" });
    const touchMove = new Event("touchmove", { cancelable: true });
    win.dispatchEvent(touchMove);
    expect(touchMove.defaultPrevented).toBe(true);

    dispatchPointer(win, "pointermove", 24, 220, { pointerType: "touch" });
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({
      phase: "dragging",
      id: "a",
      target: { insertIndex: 3, targetIndex: 2 },
    });

    dispatchPointer(win, "pointerup", 24, 220, { pointerType: "touch" });
    expect(h.drops).toEqual([["a", 2]]);
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    expect(h.dialog.dataset.gestureLock).toBeUndefined();
    h.controller.dispose();
  });

  it("cancels on Escape without mutating, stops propagation, and suppresses delayed click until release", () => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 24, 40, { eventTarget: h.a.handle });
    dispatchPointer(win, "pointermove", 24, 220);
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "dragging", target: { targetIndex: 2 } });

    const esc = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    const stopSpy = vi.spyOn(esc, "stopPropagation");
    win.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(h.drops).toEqual([]);
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });

    dispatchPointer(win, "pointerup", 24, 220);
    const click = new Event("click", { cancelable: true });
    win.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    h.controller.dispose();
  });

  it("hands a cancelled touch drag to the mouse while the ghost is settling", () => {
    const h = setupHarness({ reduced: false });
    const touch = { pointerType: "touch", pointerId: 2 };
    dispatchPointer(h.listEl, "pointerdown", 24, 40, { eventTarget: h.a.handle, ...touch });
    dispatchPointer(win, "pointermove", 24, 220, touch);
    dispatchPointer(win, "pointercancel", 24, 220, touch);
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "settling", id: "a" });
    expect(win.dispatchEvent(new Event("touchmove", { cancelable: true }))).toBe(true);

    dispatchPointer(h.listEl, "pointerdown", 24, 100, { eventTarget: h.b.handle });
    dispatchPointer(win, "pointermove", 24, 40);
    dispatchPointer(win, "pointerup", 24, 220, touch);
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "dragging", id: "b" });
    dispatchPointer(win, "pointerup", 24, 220);
    expect(h.drops).toEqual([["b", 2]]);
    h.controller.dispose();
  });

  it("cancels cleanly when pointer is released outside the container bounds", () => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 24, 40, { eventTarget: h.a.handle });
    dispatchPointer(win, "pointermove", 24, 140);
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "dragging", target: { targetIndex: 1 } });

    dispatchPointer(win, "pointermove", 500, 140);
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "dragging", target: null });

    dispatchPointer(win, "pointerup", 500, 140);
    expect(h.drops).toEqual([]);
    expect(h.listEl.capturedPointer).toBeNull();
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    h.controller.dispose();
  });

  it("settles via WAAPI spring with custom ghost measurement when motion is enabled and immediately under reduced motion", () => {
    const h = setupHarness({ reduced: false, customGhost: true });
    dispatchPointer(h.listEl, "pointerdown", 24, 40, { eventTarget: h.a.handle });
    dispatchPointer(win, "pointermove", 24, 220);
    flushFrames();
    expect(h.snapshots.at(-1)).toMatchObject({
      phase: "dragging",
      rect: { width: 300, height: 44 },
    });

    h.a.item.rect = { left: 10, right: 310, top: 176, bottom: 236, width: 300, height: 60 };
    dispatchPointer(win, "pointerup", 24, 220);
    expect(h.snapshots.at(-1)).toMatchObject({ phase: "settling", id: "a", target: null });
    expect(h.animatedTo).toEqual([[10, 176]]);
    h.finishAnim();
    expect(h.snapshots.at(-1)).toEqual({ phase: "idle" });
    h.controller.dispose();
  });

  it("auto-scrolls near the scrollport edge and stops scheduling frames away from the edge", () => {
    const h = setupHarness();
    dispatchPointer(h.listEl, "pointerdown", 24, 40, { eventTarget: h.a.handle });
    dispatchPointer(win, "pointermove", 24, 290);
    flushFrames();
    expect(h.scrollEl.scrollTop).toBeGreaterThan(0);

    dispatchPointer(win, "pointermove", 24, 150);
    flushFrames();
    expect(frames).toHaveLength(0);
    dispatchPointer(win, "pointerup", 24, 150);
    h.controller.dispose();
  });

  it("handles re-entrant dispose() inside onDrop without leaking drag state or settle animations", () => {
    reducedMotion = false;
    const listEl = new NodeStub("DIV");
    const sourceEl = new NodeStub("DIV");
    listEl.append(sourceEl);
    const ghostAnim = new FakeAnimatable();
    const ghostEl = Object.assign(new NodeStub("DIV"), {
      animate: (keyframes: Keyframe[], options: KeyframeAnimationOptions) =>
        ghostAnim.animate(keyframes, options),
    });
    const phases: string[] = [];
    let engineRef: ReturnType<typeof createPointerDragEngine<string, string>> | null = null;
    const engine = createPointerDragEngine<string, string>({
      listEl: listEl as unknown as HTMLElement,
      canStart: () => true,
      resolveDraggable: () => ({ item: "a", sourceEl: sourceEl as unknown as HTMLElement }),
      resolveSettleRect: () => ({ left: 0, top: 0, width: 100, height: 40 }),
      hitTest: () => "slot-1",
      sameTarget: (a, b) => a === b,
      targetHapticKey: (t) => t,
      onStateChange: (snap) => {
        phases.push(snap.phase);
        if (snap.phase === "dragging") engineRef?.setGhostEl(ghostEl as unknown as HTMLElement);
      },
      onDrop: () => {
        engineRef?.dispose();
      },
    });
    engineRef = engine;

    dispatchPointer(listEl, "pointerdown", 10, 10, { eventTarget: sourceEl });
    dispatchPointer(win, "pointermove", 10, 10 + MOUSE_DRAG_THRESHOLD_PX + 2);
    dispatchPointer(win, "pointerup", 10, 40);

    expect(phases.at(-1)).toBe("idle");
    expect(ghostAnim.running.size).toBe(0);
    expect(listEl.capturedPointer).toBeNull();
  });
});
