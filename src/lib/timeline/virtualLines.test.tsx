import { flush as flushSync, createRenderEffect, createSignal, For } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVirtualLineScroller, LINE_HEIGHT_PX } from "./virtualLines";

interface RowItem {
  id: number;
  label: string;
}

const makeRows = (count: number, prefix = "row"): RowItem[] =>
  Array.from({ length: count }, (_, i) => ({ id: i, label: `${prefix}-${i}` }));

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

function stubFrames() {
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((cb: FrameRequestCallback) => queue.push(cb)),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return {
    flush: () => {
      flushSync();
      while (queue.length > 0) queue.shift()!(0);
    },
  };
}

describe("createVirtualLineScroller scrollFade metrics", () => {
  it("drives scrollFade from virtual metrics without reading scrollHeight/clientHeight on scroll and falls back when non-virtualized", () => {
    const { flush } = stubFrames();
    const [items, setItems] = createSignal<readonly RowItem[]>(makeRows(2800));
    let scrollerEl!: HTMLDivElement;
    const clientHeight = 600;
    let scrollHeightReads = 0;
    let clientHeightReads = 0;

    dispose = render(() => {
      const virtual = createVirtualLineScroller({
        items,
        paddingTop: 8,
        paddingBottom: 12,
      });
      return (
        <div
          ref={(el) => {
            scrollerEl = el;
            Object.defineProperties(el, {
              scrollHeight: {
                get: () => {
                  scrollHeightReads++;
                  return items().length * LINE_HEIGHT_PX + 20;
                },
                configurable: true,
              },
              clientHeight: {
                get: () => {
                  clientHeightReads++;
                  return clientHeight;
                },
                configurable: true,
              },
            });
            virtual.ref(el);
          }}
        >
          <div>
            <For each={virtual.visibleItems()}>{(item) => <div>{item.label}</div>}</For>
          </div>
        </div>
      );
    }, host);

    flush();
    const initialClientReads = clientHeightReads;
    const initialScrollReads = scrollHeightReads;
    const mask = () => scrollerEl.style.getPropertyValue("mask-image");
    expect(scrollerEl.getAttribute("data-scroll-fade")).toBe("y");
    expect(mask()).not.toContain("transparent 0");
    expect(mask()).toContain("transparent 100%");

    scrollerEl.scrollTop = 5000;
    scrollerEl.dispatchEvent(new Event("scroll"));
    flush();
    expect(scrollHeightReads).toBe(initialScrollReads);
    expect(clientHeightReads).toBe(initialClientReads);
    expect(mask()).toContain("transparent 0");
    expect(mask()).toContain("transparent 100%");

    const maxScroll = 2800 * LINE_HEIGHT_PX + 20 - clientHeight;
    scrollerEl.scrollTop = maxScroll;
    scrollerEl.dispatchEvent(new Event("scroll"));
    flush();
    expect(scrollHeightReads).toBe(initialScrollReads);
    expect(clientHeightReads).toBe(initialClientReads);
    expect(mask()).toContain("transparent 0");
    expect(mask()).not.toContain("transparent 100%");

    setItems(makeRows(20));
    flushSync();
    scrollerEl.scrollTop = 0;
    flush();
    expect(scrollHeightReads).toBeGreaterThan(initialScrollReads);
    expect(clientHeightReads).toBeGreaterThan(initialClientReads);
    expect(scrollerEl.getAttribute("data-scroll-fade")).toBeNull();
  });

  it("reads the browser-clamped scrollTop on scrollTo so bottom fade updates after a viewport shrink", () => {
    const { flush } = stubFrames();
    const roCallbacks: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private cb: () => void;
        constructor(cb: () => void) {
          this.cb = cb;
        }
        observe() {
          roCallbacks.push(this.cb);
        }
        disconnect() {}
      },
    );

    const items = makeRows(2800);
    const totalScrollHeight = items.length * LINE_HEIGHT_PX + 20;
    let clientHeight = 600;
    let actualScrollTop = 0;
    let scrollerEl!: HTMLDivElement;
    let virtual!: ReturnType<typeof createVirtualLineScroller<RowItem>>;

    dispose = render(() => {
      virtual = createVirtualLineScroller({
        items: () => items,
        paddingTop: 8,
        paddingBottom: 12,
      });
      return (
        <div
          ref={(el) => {
            scrollerEl = el;
            Object.defineProperties(el, {
              scrollTop: {
                get: () => actualScrollTop,
                set: (v: number) => {
                  const max = Math.max(0, totalScrollHeight - clientHeight);
                  actualScrollTop = Math.max(0, Math.min(v, max));
                },
                configurable: true,
              },
              scrollHeight: {
                get: () => totalScrollHeight,
                configurable: true,
              },
              clientHeight: {
                get: () => clientHeight,
                configurable: true,
              },
            });
            virtual.ref(el);
          }}
        >
          <div>
            <For each={virtual.visibleItems()}>{(item) => <div>{item.label}</div>}</For>
          </div>
        </div>
      );
    }, host);

    flush();
    virtual.scrollTo(totalScrollHeight);
    flush();
    expect(scrollerEl.style.getPropertyValue("mask-image")).toContain("transparent 0");
    expect(scrollerEl.style.getPropertyValue("mask-image")).not.toContain("transparent 100%");

    virtual.scrollTo(totalScrollHeight + 200);
    flush();
    clientHeight = 500;
    for (const cb of roCallbacks) cb();
    flush();
    expect(scrollerEl.style.getPropertyValue("mask-image")).toContain("transparent 0");
    expect(scrollerEl.style.getPropertyValue("mask-image")).toContain("transparent 100%");
  });

  it("batches viewportHeight and scrollTop updates inside ResizeObserver so visibleItems diffs once", () => {
    const { flush } = stubFrames();
    const roCallbacks: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private cb: () => void;
        constructor(cb: () => void) {
          this.cb = cb;
        }
        observe() {
          roCallbacks.push(this.cb);
        }
        disconnect() {}
      },
    );

    const items = makeRows(2800);
    let clientHeight = 600;
    let actualScrollTop = 10_000;
    let windowUpdates = 0;
    let virtual!: ReturnType<typeof createVirtualLineScroller<RowItem>>;

    dispose = render(() => {
      virtual = createVirtualLineScroller({
        items: () => items,
        paddingTop: 8,
        paddingBottom: 12,
      });
      createRenderEffect(virtual.visibleItems, () => {
        windowUpdates++;
      });
      return (
        <div
          ref={(el) => {
            Object.defineProperties(el, {
              scrollTop: {
                get: () => actualScrollTop,
                set: (v: number) => {
                  actualScrollTop = v;
                },
                configurable: true,
              },
              scrollHeight: {
                get: () => items.length * LINE_HEIGHT_PX + 20,
                configurable: true,
              },
              clientHeight: {
                get: () => clientHeight,
                configurable: true,
              },
            });
            virtual.ref(el);
          }}
        >
          <div>
            <For each={virtual.visibleItems()}>{(item) => <div>{item.label}</div>}</For>
          </div>
        </div>
      );
    }, host);

    flush();
    windowUpdates = 0;
    clientHeight = 400;
    actualScrollTop = 8_000;
    for (const cb of roCallbacks) cb();
    flushSync();
    expect(windowUpdates).toBe(1);
    expect(virtual.viewportHeight()).toBe(400);
  });

  it("retains mounted rows without DOM updates across scroll ticks inside the overscan margin", () => {
    stubFrames();
    const items = makeRows(2800);
    let scrollerEl!: HTMLDivElement;
    let windowUpdates = 0;
    let virtual!: ReturnType<typeof createVirtualLineScroller<RowItem>>;

    dispose = render(() => {
      virtual = createVirtualLineScroller({
        items: () => items,
        paddingTop: 8,
        paddingBottom: 12,
      });
      createRenderEffect(virtual.visibleItems, () => {
        windowUpdates++;
      });
      return (
        <div
          ref={(el) => {
            scrollerEl = el;
            Object.defineProperties(el, {
              scrollHeight: { get: () => items.length * LINE_HEIGHT_PX + 20, configurable: true },
              clientHeight: { get: () => 600, configurable: true },
            });
            virtual.ref(el);
          }}
        >
          <div>
            <For each={virtual.visibleItems()}>{(item) => <div>{item.label}</div>}</For>
          </div>
        </div>
      );
    }, host);

    windowUpdates = 0;
    const rowsEl = scrollerEl.firstElementChild as HTMLDivElement;
    const first = rowsEl.firstElementChild;

    for (const top of [120, 240, 360, 480, 600]) {
      scrollerEl.scrollTop = top;
      scrollerEl.dispatchEvent(new Event("scroll"));
      flushSync();
    }
    expect(windowUpdates).toBe(0);
    expect(rowsEl.firstElementChild).toBe(first);

    scrollerEl.scrollTop = 1200;
    scrollerEl.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(windowUpdates).toBe(1);
    expect(rowsEl.firstElementChild).not.toBe(first);
  });
});
