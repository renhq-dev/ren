import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  wheelPassthroughRef,
  forwardWheelToScroller,
  isWheelTargetBlocked,
  normalizeWheelDeltaY,
  WHEEL_LINE_PX,
} from "./wheelPassthrough";
import { must } from "../../test/assert";

interface FakeNode {
  attrs: Record<string, string>;
  parentElement: FakeNode | null;
  parentNode: FakeNode | null;
  scrollHeight: number;
  clientHeight: number;
  overflowY: string;
  matches: (s: string) => boolean;
}
const makeEl = (
  opts: {
    attrs?: Record<string, string>;
    parent?: FakeNode | null;
    scrollHeight?: number;
    clientHeight?: number;
    overflowY?: string;
    svgParentOnly?: boolean;
  } = {},
): FakeNode => {
  const attrs = opts.attrs ?? {};
  const parent = opts.parent ?? null;
  return {
    attrs,
    parentElement: opts.svgParentOnly ? null : parent,
    parentNode: parent,
    scrollHeight: opts.scrollHeight ?? 40,
    clientHeight: opts.clientHeight ?? 40,
    overflowY: opts.overflowY ?? "visible",
    matches: (sel) =>
      sel.split(",").some((p) => {
        const t = p.trim();
        const eq = /^\[([^=\]]+)="([^"]+)"\]$/.exec(t);
        if (eq) return attrs[must(eq[1])] === eq[2];
        const b = /^\[([^=\]]+)\]$/.exec(t);
        return b ? Object.prototype.hasOwnProperty.call(attrs, must(b[1])) : false;
      }),
  };
};
const wheel = (
  o: Partial<{
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    ctrlKey: boolean;
    defaultPrevented: boolean;
    target: unknown;
    currentTarget: unknown;
  }> = {},
) => ({
  deltaX: 0,
  deltaY: 60,
  deltaMode: 0,
  ctrlKey: false,
  defaultPrevented: false,
  target: null as EventTarget | null,
  currentTarget: null as EventTarget | null,
  preventDefault: vi.fn(),
  ...o,
});

describe("wheelPassthrough", () => {
  beforeEach(() =>
    vi.stubGlobal("getComputedStyle", (el: FakeNode) => ({ overflowY: el.overflowY })),
  );
  afterEach(() => vi.unstubAllGlobals());

  it("normalizes pixel/line/page deltas and ignores prevented, pinch, zero, NaN, and horizontal events", () => {
    expect([
      normalizeWheelDeltaY(wheel({ deltaY: 48 }), 600),
      normalizeWheelDeltaY(wheel({ deltaY: -3, deltaMode: 1 }), 600),
      normalizeWheelDeltaY(wheel({ deltaY: 1, deltaMode: 2 }), 600),
      normalizeWheelDeltaY(wheel({ deltaY: 1, deltaMode: 2 }), 0),
    ]).toEqual([48, -3 * WHEEL_LINE_PX, 600, null]);
    for (const bad of [
      { defaultPrevented: true },
      { ctrlKey: true },
      { deltaY: 0 },
      { deltaY: Number.NaN },
      { deltaX: 50, deltaY: 20 },
      { deltaMode: 99 },
    ]) {
      expect(normalizeWheelDeltaY(wheel(bad), 600)).toBeNull();
    }
  });

  it("blocks overlays and scrollable descendants within boundary, stopping at enclosing dialogs", () => {
    const boundary = makeEl();
    expect(
      isWheelTargetBlocked(
        makeEl({ parent: boundary, svgParentOnly: true }) as unknown as Element,
        boundary as unknown as Element,
      ),
    ).toBe(false);
    for (const attrs of [
      { role: "dialog" },
      { role: "menu" },
      { role: "listbox" },
      { "data-dialog-host": "" },
      { "data-popover": "" },
    ] as Record<string, string>[]) {
      expect(
        isWheelTargetBlocked(
          makeEl({ parent: makeEl({ attrs, parent: boundary }) }) as unknown as Element,
          boundary as unknown as Element,
        ),
      ).toBe(true);
    }
    const peekDialog = makeEl({
      attrs: { role: "dialog" },
      parent: makeEl({ attrs: { "data-dialog-host": "" } }),
    });
    const btn = makeEl({ parent: peekDialog });
    expect(
      isWheelTargetBlocked(
        makeEl({ parent: btn, svgParentOnly: true }) as unknown as Element,
        btn as unknown as Element,
      ),
    ).toBe(false);
    expect(
      isWheelTargetBlocked(
        makeEl({
          parent: makeEl({
            parent: boundary,
            overflowY: "auto",
            scrollHeight: 400,
            clientHeight: 160,
          }),
        }) as unknown as Element,
        boundary as unknown as Element,
      ),
    ).toBe(true);
    expect(
      isWheelTargetBlocked(
        makeEl({
          parent: boundary,
          overflowY: "hidden",
          scrollHeight: 240,
          clientHeight: 80,
        }) as unknown as Element,
        boundary as unknown as Element,
      ),
    ).toBe(false);
  });

  it("forwards deltas to scrollable targets, skips blocked/non-scrollable, and toggles non-passive listener reactively", () => {
    const boundary = makeEl();
    const scrollEl = { scrollTop: 300, scrollHeight: 1500, clientHeight: 500 };
    const onWheel = vi.fn();
    const ev = wheel({ deltaY: -80, target: boundary, currentTarget: boundary });
    expect(forwardWheelToScroller(ev as unknown as WheelEvent, { scrollEl, onWheel })).toBe(true);
    expect([
      ev.preventDefault.mock.calls.length,
      onWheel.mock.calls[0]?.[0],
      scrollEl.scrollTop,
    ]).toEqual([1, -80, 220]);

    const nonScroll = wheel({ target: boundary, currentTarget: boundary });
    expect(
      forwardWheelToScroller(nonScroll as unknown as WheelEvent, {
        scrollEl: { scrollTop: 0, scrollHeight: 500, clientHeight: 500 },
        onWheel,
      }),
    ).toBe(false);
    expect(nonScroll.preventDefault).not.toHaveBeenCalled();

    const add = vi.fn();
    const remove = vi.fn();
    const handler = vi.fn();
    const [enabled, setEnabled] = createSignal(false);
    const dispose = createRoot((d) => {
      const attach = wheelPassthroughRef(() => (enabled() ? handler : null));
      attach({ addEventListener: add, removeEventListener: remove });
      return d;
    });
    flush();
    expect(add).not.toHaveBeenCalled();
    setEnabled(true);
    flush();
    expect(add).toHaveBeenLastCalledWith("wheel", handler, { passive: false });
    dispose();
    expect(remove).toHaveBeenLastCalledWith("wheel", handler);
  });
});
