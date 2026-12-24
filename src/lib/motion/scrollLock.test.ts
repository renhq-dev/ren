import { afterEach, describe, expect, it, vi } from "vitest";
import { bindWheelOwnerLock, WHEEL_LOCK_DECAY_MS } from "./scrollLock";

class MockEl extends EventTarget {
  parentElement: MockEl | null = null;
  isConnected = true;
  scrollTop = 0;
  scrollHeight = 1000;
  clientHeight = 400;
  overflowY = "auto";
  matchSet = new Set<string>();

  append(...children: MockEl[]) {
    for (const c of children) c.parentElement = this;
    return this;
  }

  matches(selector: string) {
    return selector
      .split(",")
      .map((s) => s.trim())
      .some((s) => this.matchSet.has(s));
  }
}

function wheelEvent(target: MockEl, deltaY: number, extras: Partial<WheelEvent> = {}) {
  const ev = new Event("wheel", { bubbles: true, cancelable: true }) as unknown as WheelEvent & {
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    ctrlKey: boolean;
  };
  Object.defineProperties(ev, {
    target: { value: target },
    deltaX: { value: extras.deltaX ?? 0 },
    deltaY: { value: deltaY },
    deltaMode: { value: extras.deltaMode ?? 0 },
    ctrlKey: { value: extras.ctrlKey ?? false },
  });
  return ev;
}

describe("bindWheelOwnerLock", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps scrolling the outer timeline while coasting over a nested scroller and yields after decay", () => {
    vi.stubGlobal("HTMLElement", MockEl);
    vi.stubGlobal("getComputedStyle", (el: MockEl) => ({ overflowY: el.overflowY }));

    const outer = new MockEl();
    outer.scrollHeight = 2000;
    outer.clientHeight = 500;
    const inner = new MockEl();
    inner.scrollHeight = 600;
    inner.clientHeight = 200;
    const leaf = new MockEl();
    leaf.scrollHeight = 100;
    leaf.clientHeight = 100;
    leaf.overflowY = "visible";
    outer.append(inner.append(leaf));

    let clock = 1000;
    const forwarded: number[] = [];
    const dispose = bindWheelOwnerLock(outer as unknown as HTMLElement, {
      now: () => clock,
      onOuterWheel: (dy) => forwarded.push(dy),
    });

    const first = wheelEvent(outer, 60);
    outer.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(false);

    clock += 40;
    const coastOverInner = wheelEvent(leaf, 80);
    outer.dispatchEvent(coastOverInner);
    expect(coastOverInner.defaultPrevented).toBe(true);
    expect(outer.scrollTop).toBe(80);
    expect(forwarded).toEqual([80]);

    clock += WHEEL_LOCK_DECAY_MS + 20;
    const deliberateInner = wheelEvent(leaf, 50);
    outer.dispatchEvent(deliberateInner);
    expect(deliberateInner.defaultPrevented).toBe(false);
    expect(outer.scrollTop).toBe(80);

    clock += 30;
    const pinch = wheelEvent(leaf, 50, { ctrlKey: true });
    outer.dispatchEvent(pinch);
    expect(pinch.defaultPrevented).toBe(false);

    dispose();
  });
});
