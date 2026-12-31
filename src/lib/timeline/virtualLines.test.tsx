import { flush as flushSync, createRenderEffect, createSignal, onCleanup } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVirtualLineScroller, LINE_HEIGHT_PX, VirtualRows } from "./virtualLines";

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

describe("VirtualRows", () => {
  it("batches incremental downward and upward shifts into one fragment insertion, retains overlapping nodes, and disposes removed rows", () => {
    const all = makeRows(30);
    const [visible, setVisible] = createSignal<readonly RowItem[]>(all.slice(0, 10));
    const disposed: number[] = [];

    dispose = render(
      () => (
        <VirtualRows
          class="rows"
          items={visible()}
          render={(item) => {
            onCleanup(() => disposed.push(item.id));
            return <div data-row={item.id}>{item.label}</div>;
          }}
        />
      ),
      host,
    );

    const container = host.querySelector<HTMLDivElement>(".rows")!;
    const ids = () => [...container.children].map((el) => Number(el.getAttribute("data-row")));
    expect(ids()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const retainedDown = new Map<number, Element>();
    for (let id = 4; id < 10; id++) {
      retainedDown.set(id, container.querySelector(`[data-row="${id}"]`)!);
    }

    const insertions: Array<{ isFragment: boolean; count: number; before: Node | null }> = [];
    const origAppend = container.appendChild.bind(container);
    const origInsert = container.insertBefore.bind(container);
    container.appendChild = <T extends Node>(node: T): T => {
      insertions.push({
        isFragment: node instanceof DocumentFragment,
        count: node instanceof DocumentFragment ? node.childNodes.length : 1,
        before: null,
      });
      return origAppend(node);
    };
    container.insertBefore = <T extends Node>(node: T, child: Node | null): T => {
      insertions.push({
        isFragment: node instanceof DocumentFragment,
        count: node instanceof DocumentFragment ? node.childNodes.length : 1,
        before: child,
      });
      return origInsert(node, child);
    };

    setVisible(all.slice(4, 14));
    flushSync();
    expect(ids()).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(insertions).toEqual([{ isFragment: true, count: 4, before: null }]);
    expect(disposed).toEqual([0, 1, 2, 3]);
    for (const [id, el] of retainedDown) {
      expect(container.querySelector(`[data-row="${id}"]`)).toBe(el);
    }

    insertions.length = 0;
    disposed.length = 0;
    const retainedUp = new Map<number, Element>();
    for (let id = 4; id < 10; id++) {
      retainedUp.set(id, container.querySelector(`[data-row="${id}"]`)!);
    }
    const firstRetained = retainedUp.get(4)!;

    setVisible(all.slice(0, 10));
    flushSync();
    expect(ids()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(insertions).toEqual([{ isFragment: true, count: 4, before: firstRetained }]);
    expect(disposed).toEqual([10, 11, 12, 13]);
    for (const [id, el] of retainedUp) {
      expect(container.querySelector(`[data-row="${id}"]`)).toBe(el);
    }
  });

  it("handles disjoint jumps, reactive row updates, file switches, empty lists, and unmount disposal", () => {
    const fileA = makeRows(80, "a");
    const fileB = makeRows(80, "b");
    const [visible, setVisible] = createSignal<readonly RowItem[]>(fileA.slice(0, 8));
    const [highlighted, setHighlighted] = createSignal(2);
    const disposed: string[] = [];
    let reactiveRuns = 0;

    dispose = render(
      () => (
        <VirtualRows
          class="rows"
          items={visible()}
          render={(item) => {
            onCleanup(() => disposed.push(item.label));
            return (
              <div
                data-label={item.label}
                data-highlighted={(() => {
                  reactiveRuns++;
                  return highlighted() === item.id ? "true" : undefined;
                })()}
              >
                {item.label}
              </div>
            );
          }}
        />
      ),
      host,
    );

    const container = host.querySelector<HTMLDivElement>(".rows")!;
    const labels = () => [...container.children].map((el) => el.getAttribute("data-label"));
    expect(labels()).toEqual(["a-0", "a-1", "a-2", "a-3", "a-4", "a-5", "a-6", "a-7"]);
    const row2 = container.querySelector('[data-label="a-2"]')!;
    expect(row2.getAttribute("data-highlighted")).toBe("true");

    setHighlighted(5);
    flushSync();
    expect(container.querySelector('[data-label="a-2"]')).toBe(row2);
    expect(row2.getAttribute("data-highlighted")).toBeNull();
    expect(container.querySelector('[data-label="a-5"]')?.getAttribute("data-highlighted")).toBe(
      "true",
    );

    let batchInsertions = 0;
    const origAppend = container.appendChild.bind(container);
    container.appendChild = <T extends Node>(node: T): T => {
      batchInsertions++;
      return origAppend(node);
    };

    setVisible(fileA.slice(50, 56));
    flushSync();
    expect(batchInsertions).toBe(1);
    expect(labels()).toEqual(["a-50", "a-51", "a-52", "a-53", "a-54", "a-55"]);
    expect(disposed).toEqual(["a-0", "a-1", "a-2", "a-3", "a-4", "a-5", "a-6", "a-7"]);

    const runsBefore = reactiveRuns;
    setHighlighted(52);
    flushSync();
    expect(reactiveRuns - runsBefore).toBe(6);

    disposed.length = 0;
    batchInsertions = 0;
    setVisible(fileB.slice(0, 4));
    flushSync();
    expect(batchInsertions).toBe(1);
    expect(labels()).toEqual(["b-0", "b-1", "b-2", "b-3"]);
    expect(disposed).toEqual(["a-50", "a-51", "a-52", "a-53", "a-54", "a-55"]);

    disposed.length = 0;
    setVisible([]);
    flushSync();
    expect(container.children).toHaveLength(0);
    expect(disposed).toEqual(["b-0", "b-1", "b-2", "b-3"]);

    disposed.length = 0;
    setVisible(fileB.slice(10, 13));
    flushSync();
    expect(labels()).toEqual(["b-10", "b-11", "b-12"]);
    dispose();
    dispose = null;
    expect(disposed.toSorted()).toEqual(["b-10", "b-11", "b-12"]);
  });

  it("positions rows via translate3d when offsetY is set and clears transform when omitted", () => {
    const all = makeRows(10);
    const [offsetY, setOffsetY] = createSignal<number | undefined>(0);
    dispose = render(
      () => (
        <VirtualRows
          class="rows"
          offsetY={offsetY()}
          items={all.slice(0, 4)}
          render={(item) => <div>{item.label}</div>}
        />
      ),
      host,
    );

    const container = host.querySelector<HTMLDivElement>(".rows")!;
    expect(container.style.transform).toBe("translate3d(0px, 0px, 0px)");

    setOffsetY(480);
    flushSync();
    expect(container.style.transform).toBe("translate3d(0px, 480px, 0px)");

    setOffsetY(undefined);
    flushSync();
    expect(container.style.transform).toBe("");
  });
});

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
          <VirtualRows items={virtual.visibleItems()} render={(item) => <div>{item.label}</div>} />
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
          <VirtualRows items={virtual.visibleItems()} render={(item) => <div>{item.label}</div>} />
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
          <VirtualRows items={virtual.visibleItems()} render={(item) => <div>{item.label}</div>} />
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
          <VirtualRows
            offsetY={virtual.window()?.topSpacerPx}
            items={virtual.visibleItems()}
            render={(item) => <div>{item.label}</div>}
          />
        </div>
      );
    }, host);

    windowUpdates = 0;
    const rowsEl = scrollerEl.firstElementChild as HTMLDivElement;
    const initialTransform = rowsEl.style.transform;

    for (const top of [120, 240, 360, 480, 600]) {
      scrollerEl.scrollTop = top;
      scrollerEl.dispatchEvent(new Event("scroll"));
      flushSync();
    }
    expect(windowUpdates).toBe(0);
    expect(rowsEl.style.transform).toBe(initialTransform);

    scrollerEl.scrollTop = 1200;
    scrollerEl.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(windowUpdates).toBe(1);
    expect(rowsEl.style.transform).not.toBe(initialTransform);
  });
});
