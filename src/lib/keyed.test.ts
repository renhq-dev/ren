import { describe, expect, it } from "vitest";
import {
  batch,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { Keyed } from "./keyed";
import { must } from "../test/assert";

interface Item {
  id: string;
  name: string;
}

interface Row {
  id: string;
  item: Accessor<Item>;
  index: Accessor<number>;
  seen: string[];
  lastRead: string | null;
  disposed: boolean;
}

const items = (...specs: string[]): Item[] =>
  specs.map((spec) => {
    const [id = "", name = id] = spec.split(":");
    return { id, name };
  });

function render(initial: Item[]) {
  const [list, setList] = createSignal(initial);
  const rows: Row[] = [];
  const view = createRoot(
    () =>
      Keyed({
        get each() {
          return list();
        },
        by: (item: Item) => item.id,
        children: (item, index) => {
          const row: Row = {
            id: item().id,
            item,
            index,
            seen: [],
            lastRead: null,
            disposed: false,
          };
          onCleanup(() => {
            row.disposed = true;
          });
          createEffect(() => {
            row.seen.push(item().name);
            onCleanup(() => {
              row.lastRead = item().name;
            });
          });
          return rows.push(row) - 1;
        },
      }) as unknown as Accessor<number[]>,
  );
  return { rows, setList, view };
}

describe("Keyed", () => {
  it("keeps every row and updates only the ones whose item changed", () => {
    const { rows, setList, view } = render(items("a", "b"));
    const unchanged = must(rows[1]).item();
    const rendered = view();
    setList([{ id: "a", name: "renamed" }, unchanged]);
    expect(view()).toBe(rendered);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.seen)).toEqual([["a", "renamed"], ["b"]]);
  });

  it("moves rows on reorder and insertion", () => {
    const { rows, setList, view } = render(items("a", "b", "c"));
    setList(items("b", "c", "a"));
    expect(view()).toEqual([1, 2, 0]);
    setList(items("c", "new", "a", "b"));
    expect(view()).toEqual([2, 3, 0, 1]);
    expect(rows.map((row) => row.index())).toEqual([2, 3, 0, 1]);
    expect(rows.map((row) => row.item().id)).toEqual(["a", "b", "c", "new"]);
  });

  it("disposes only the removed row, whose item stays readable during cleanup", () => {
    const { rows, setList, view } = render(items("a", "b", "c"));
    setList([must(rows[0]).item(), must(rows[2]).item()]);
    expect(view()).toEqual([0, 2]);
    expect(rows.map((row) => row.disposed)).toEqual([false, true, false]);
    expect(must(rows[1]).lastRead).toBe("b");
    setList(items("a:later", "b:later", "c:later"));
    expect(must(rows[1]).seen).toEqual(["b"]);
  });

  it("creates a new row when a key comes back", () => {
    const { rows, setList, view } = render(items("a", "b"));
    setList(items("a"));
    setList(items("a", "b"));
    expect(view()).toEqual([0, 2]);
    expect(must(rows[2]).id).toBe("b");
  });

  it("renders one row per duplicate key, each reading the last item", () => {
    const { rows, setList, view } = render(items("a:first", "a:last", "b"));
    expect(view()).toEqual([0, 1, 2]);
    expect(rows.map((row) => row.item().name)).toEqual(["last", "last", "b"]);
    setList(items("b", "a:only"));
    expect(view()).toEqual([2, 0]);
    expect(rows.map((row) => row.disposed)).toEqual([false, true, false]);
  });

  it("keeps keys and items consistent across batched multi-hop scope switches", () => {
    const [scopeId, setScopeId] = createSignal("thread-a");
    const [selectedId, setSelectedId] = createSignal("thread-a");
    const [source, setSource] = createSignal(items("m1:a1", "m2:a2"));
    const [activeFlag, setActiveFlag] = createSignal(true);
    const seen: { key: string; item: Item | undefined; label: Accessor<string> }[] = [];
    let byCalls = 0;
    const view = createRoot(() => {
      const renderedId = createMemo(() => scopeId());
      const isActiveView = () => renderedId() === selectedId();
      const showWorking = createMemo(() => isActiveView() && activeFlag());
      const projected = createMemo(() => source());
      const blocks = createMemo(() => projected().slice());
      const workingStatus = createMemo<Item | null>(() =>
        showWorking() ? { id: "status", name: `status:${renderedId()}` } : null,
      );
      const renderedBlocks = createMemo(() => {
        const list = blocks();
        const status = workingStatus();
        return status ? [...list, status] : list;
      });
      const keyFor = (item: Item) => `${renderedId()}:${item.id}`;
      const by = (item: Item) => {
        byCalls += 1;
        return keyFor(item);
      };
      const keyed = Keyed({
        get each() {
          return renderedBlocks();
        },
        by,
        children: (item) => {
          const current = item();
          const key = keyFor(current);
          return (
            seen.push({
              key,
              item: current,
              label: () => `${renderedId()}:${item().id}:${item().name}`,
            }) - 1
          );
        },
      }) as unknown as Accessor<number[]>;
      const hostObserver = createMemo(() => renderedId());
      const lengthObserver = createMemo(() => renderedBlocks().length);
      createEffect(() => {
        hostObserver();
        lengthObserver();
        keyed();
      });
      return keyed;
    });

    const snapshot = () => view().map((idx) => must(seen[idx]).label());
    expect(snapshot()).toEqual([
      "thread-a:m1:a1",
      "thread-a:m2:a2",
      "thread-a:status:status:thread-a",
    ]);
    expect(byCalls).toBe(3);

    byCalls = 0;
    batch(() => {
      setScopeId("thread-b");
      setSelectedId("thread-b");
      setSource(items("b1:one"));
      setActiveFlag(false);
    });
    expect(snapshot()).toEqual(["thread-b:b1:one"]);
    expect(byCalls).toBe(1);

    byCalls = 0;
    batch(() => {
      setScopeId("thread-c");
      setSelectedId("thread-c");
      setSource(items("c1:first", "c2:second"));
      setActiveFlag(true);
    });
    expect(snapshot()).toEqual([
      "thread-c:c1:first",
      "thread-c:c2:second",
      "thread-c:status:status:thread-c",
    ]);
    expect(byCalls).toBe(3);

    byCalls = 0;
    batch(() => {
      setScopeId("thread-a");
      setSelectedId("thread-a");
      setSource(items("m1:a1", "m2:a2"));
      setActiveFlag(true);
    });
    expect(snapshot()).toEqual([
      "thread-a:m1:a1",
      "thread-a:m2:a2",
      "thread-a:status:status:thread-a",
    ]);
    expect(byCalls).toBe(3);
    expect(seen.every((entry) => entry.item !== undefined)).toBe(true);
  });

  it("never passes undefined to children during re-entrant nested reads", () => {
    const [scopeId, setScopeId] = createSignal("thread-a");
    const [selectedId, setSelectedId] = createSignal("thread-a");
    const [source, setSource] = createSignal(items("m1:a1", "m2:a2"));
    const [activeFlag, setActiveFlag] = createSignal(true);
    let reentrantReads = 0;
    const seen: { key: string; item: Item | undefined; label: Accessor<string> }[] = [];
    const view = createRoot(() => {
      const renderedId = createMemo(() => scopeId());
      const isActiveView = () => renderedId() === selectedId();
      const showWorking = createMemo(() => isActiveView() && activeFlag());
      const readKeyed: { current?: Accessor<number[]> } = {};
      const projected = createMemo(() => {
        const list = source();
        if (readKeyed.current) {
          reentrantReads += 1;
          untrack(readKeyed.current);
        }
        return list;
      });
      const blocks = createMemo(() => projected().slice());
      const workingStatus = createMemo<Item | null>(() =>
        showWorking() ? { id: "status", name: `status:${renderedId()}` } : null,
      );
      const renderedBlocks = createMemo(() => {
        const list = blocks();
        const status = workingStatus();
        return status ? [...list, status] : list;
      });
      const keyFor = (item: Item) => `${renderedId()}:${item.id}`;
      const keyed = Keyed({
        get each() {
          return renderedBlocks();
        },
        by: keyFor,
        children: (item) => {
          const current = item();
          const key = keyFor(current);
          return (
            seen.push({
              key,
              item: current,
              label: () => `${renderedId()}:${item().id}:${item().name}`,
            }) - 1
          );
        },
      }) as unknown as Accessor<number[]>;
      readKeyed.current = keyed;
      createEffect(() => {
        keyed();
      });
      return keyed;
    });

    const snapshot = () => view().map((idx) => must(seen[idx]).label());
    expect(snapshot()).toEqual([
      "thread-a:m1:a1",
      "thread-a:m2:a2",
      "thread-a:status:status:thread-a",
    ]);

    batch(() => {
      setScopeId("thread-b");
      setSelectedId("thread-b");
      setSource(items("b1:one"));
      setActiveFlag(false);
      must(seen[0]).label();
    });
    expect(snapshot()).toEqual(["thread-b:b1:one"]);

    batch(() => {
      setScopeId("thread-c");
      setSelectedId("thread-c");
      setSource(items("c1:first", "c2:second"));
      setActiveFlag(true);
    });
    expect(snapshot()).toEqual([
      "thread-c:c1:first",
      "thread-c:c2:second",
      "thread-c:status:status:thread-c",
    ]);

    batch(() => {
      setScopeId("thread-a");
      setSelectedId("thread-a");
      setSource(items("m1:a1", "m2:a2"));
      setActiveFlag(true);
    });
    expect(snapshot()).toEqual([
      "thread-a:m1:a1",
      "thread-a:m2:a2",
      "thread-a:status:status:thread-a",
    ]);
    expect(reentrantReads).toBe(3);
    expect(seen.every((entry) => entry.item !== undefined)).toBe(true);
  });
});
