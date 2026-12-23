import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserStorage,
  readStoredItem,
  readStoredJson,
  writeStoredItem,
  writeStoredJson,
} from "./browserStorage";

afterEach(() => vi.unstubAllGlobals());

const holding = (raw: string | null) => ({ getItem: () => raw });

describe("browser storage", () => {
  it("reads missing, empty, and corrupted values as null and keeps falsy JSON", () => {
    expect([null, "", "{", "null"].map((raw) => readStoredJson("k", holding(raw)))).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(["0", "false", '""', "[]"].map((raw) => readStoredJson("k", holding(raw)))).toEqual([
      0,
      false,
      "",
      [],
    ]);
  });

  it("survives a browser that blocks or lacks storage", () => {
    const blocked = () => {
      throw new DOMException("denied", "SecurityError");
    };
    expect(browserStorage()).toBeNull();
    expect(readStoredItem("k")).toBeNull();
    expect(readStoredJson("k")).toBeNull();
    expect(() => writeStoredItem("k", "1")).not.toThrow();
    expect(() => writeStoredItem("k", null)).not.toThrow();
    expect(() => writeStoredJson("k", 1)).not.toThrow();
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(readStoredItem("k")).toBeNull();
    expect(readStoredJson("k")).toBeNull();
    expect(() => writeStoredItem("k", "1")).not.toThrow();
    expect(() => writeStoredItem("k", null)).not.toThrow();
    expect(() => writeStoredJson("k", 1)).not.toThrow();
  });

  it("round-trips items and JSON through localStorage and removes null items", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
    writeStoredItem("raw", "abc");
    expect(readStoredItem("raw")).toBe("abc");
    writeStoredItem("raw", null);
    expect(readStoredItem("raw")).toBeNull();
    writeStoredJson("k", { a: [1] });
    expect(saved.get("k")).toBe('{"a":[1]}');
    expect(readStoredJson("k")).toEqual({ a: [1] });
  });
});
