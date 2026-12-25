import { describe, expect, it, vi } from "vitest";
import { createByteLru } from "./byteLru";

describe("createByteLru", () => {
  it("tracks bytes and evicts least-recently-used entries until both budgets hold", () => {
    const evicted: string[] = [];
    const lru = createByteLru<string>({
      maxBytes: 10,
      maxEntries: 3,
      sizeOf: (value) => value.length,
      onEvict: (key) => evicted.push(key),
    });

    expect(lru.set("a", "1234")).toBe(true);
    expect(lru.set("b", "1234")).toBe(true);
    expect(lru.get("a")).toBe("1234");
    expect(lru.set("c", "1234")).toBe(true);

    expect(evicted).toEqual(["b"]);
    expect(lru.size).toBe(2);
    expect(lru.bytes).toBe(8);
    expect(lru.has("b")).toBe(false);
    expect(lru.peek("a")).toBe("1234");

    lru.set("d", "12");
    expect(lru.size).toBe(3);
    expect(lru.bytes).toBe(10);

    lru.set("e", "1");
    expect(evicted).toEqual(["b", "a"]);
    expect(lru.size).toBe(3);
    expect(lru.bytes).toBe(7);
  });

  it("supports optional maxEntries and leaves bytes as the sole ceiling", () => {
    const lru = createByteLru<string>({
      maxBytes: 6,
      sizeOf: (value) => value.length,
    });

    for (let i = 0; i < 6; i++) lru.set(`k${i}`, "x");
    expect(lru.size).toBe(6);
    expect(lru.bytes).toBe(6);

    lru.set("k6", "x");
    expect(lru.size).toBe(6);
    expect(lru.has("k0")).toBe(false);
    expect(lru.has("k6")).toBe(true);
  });

  it("does not cache oversized single items and removes any stale entry under the same key", () => {
    const evicted: Array<[string, string]> = [];
    const lru = createByteLru<string>({
      maxBytes: 10,
      sizeOf: (value) => value.length,
      onEvict: (key, value) => evicted.push([key, value]),
    });

    lru.set("keep", "1234");
    lru.set("big", "1234");
    expect(lru.set("big", "0123456789abcdef")).toBe(false);
    expect(lru.has("big")).toBe(false);
    expect(lru.has("keep")).toBe(true);
    expect(lru.bytes).toBe(4);
    expect(evicted).toEqual([["big", "1234"]]);
  });

  it("updates bytes and notifies eviction when replacing a key with a new value", () => {
    const evicted: Array<[string, string]> = [];
    const lru = createByteLru<string>({
      maxBytes: 10,
      sizeOf: (value) => value.length,
      onEvict: (key, value) => evicted.push([key, value]),
    });

    lru.set("a", "123456");
    lru.set("b", "1234");
    lru.set("a", "12");
    expect(lru.bytes).toBe(6);
    expect(evicted).toEqual([["a", "123456"]]);

    lru.set("a", "12");
    expect(evicted).toEqual([["a", "123456"]]);
  });

  it("deletes, trims to a target byte budget, evicts all unpinned entries, and clears unconditionally", () => {
    const pinned = new Set<string>(["b"]);
    const onEvict = vi.fn();
    const lru = createByteLru<string>({
      maxBytes: 20,
      sizeOf: (value) => value.length,
      onEvict,
      isPinned: (key) => pinned.has(key),
    });

    lru.set("a", "12345");
    lru.set("b", "12345");
    lru.set("c", "12345");
    lru.set("d", "12345");

    expect(lru.delete("d")).toBe(true);
    expect(lru.delete("missing")).toBe(false);
    expect(lru.bytes).toBe(15);

    expect(lru.trim(10)).toBe(1);
    expect(lru.has("a")).toBe(false);
    expect(lru.has("b")).toBe(true);
    expect(lru.has("c")).toBe(true);
    expect(lru.bytes).toBe(10);

    expect(lru.evictAll()).toBe(1);
    expect(lru.has("c")).toBe(false);
    expect(lru.has("b")).toBe(true);
    expect(lru.bytes).toBe(5);

    lru.clear();
    expect(lru.size).toBe(0);
    expect(lru.bytes).toBe(0);
    expect(onEvict).toHaveBeenCalledTimes(4);
  });

  it("clamps invalid sizes and honors zero budgets without looping", () => {
    const lru = createByteLru<string>({
      maxBytes: 0,
      sizeOf: () => Number.NaN,
    });
    expect(lru.set("a", "hello")).toBe(false);
    expect(lru.size).toBe(0);
    expect(lru.bytes).toBe(0);

    const tolerant = createByteLru<string>({
      maxBytes: 10,
      sizeOf: () => -5,
    });
    expect(tolerant.set("a", "hello")).toBe(true);
    expect(tolerant.bytes).toBe(0);
    expect(tolerant.trim(-1)).toBe(0);
  });

  it("never immediately evicts the newly inserted entry when older entries are pinned", () => {
    const pinned = new Set<string>(["a"]);
    const onEvict = vi.fn();
    const lru = createByteLru<string>({
      maxBytes: 10,
      sizeOf: (value) => value.length,
      onEvict,
      isPinned: (key) => pinned.has(key),
    });

    expect(lru.set("a", "12345678")).toBe(true);
    expect(lru.set("b", "1234")).toBe(true);
    expect(lru.has("a")).toBe(true);
    expect(lru.has("b")).toBe(true);
    expect(onEvict).not.toHaveBeenCalled();

    pinned.delete("a");
    lru.trim(10);
    expect(lru.has("a")).toBe(false);
    expect(lru.has("b")).toBe(true);
    expect(onEvict).toHaveBeenCalledWith("a", "12345678");
  });

  it("supports entry-count-only LRU caches and returns entries in recency order", () => {
    const lru = createByteLru<number>({ maxEntries: 2 });
    expect(lru.set("a", 1)).toBe(true);
    expect(lru.set("b", 2)).toBe(true);
    expect(lru.get("a")).toBe(1);
    expect(lru.set("c", 3)).toBe(true);
    expect(lru.entries()).toEqual([
      ["a", 1],
      ["c", 3],
    ]);
    expect(lru.bytes).toBe(0);
  });
});
