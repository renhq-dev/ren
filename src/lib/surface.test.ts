import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindSurface,
  isEffectiveVibrancy,
  onSurfaceChange,
  parseSurface,
  resolveSurface,
  setSurface,
  surface,
  SURFACE_STORAGE_KEY,
} from "./surface";

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function makeEnv(search = "") {
  const dataset: Record<string, string | undefined> = {};
  const target = new EventTarget();
  const doc = { documentElement: { dataset } };
  const win = {
    location: { search },
    addEventListener: target.addEventListener.bind(target) as (
      type: "storage",
      listener: (event: StorageEvent) => void,
    ) => void,
    removeEventListener: target.removeEventListener.bind(target) as (
      type: "storage",
      listener: (event: StorageEvent) => void,
    ) => void,
    dispatchStorage: (key: string | null, newValue: string | null) => {
      const event = new Event("storage") as StorageEvent;
      Object.defineProperties(event, {
        key: { value: key },
        newValue: { value: newValue },
      });
      target.dispatchEvent(event);
    },
  };
  return { doc, win, dataset };
}

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  const resetEnv = makeEnv();
  const off = bindSurface(resetEnv.doc, resetEnv.win, makeMemoryStorage());
  off();
  flush();
});

describe("surface preference", () => {
  it("parses valid values and ignores invalid ones", () => {
    expect(parseSurface("slate")).toBe("slate");
    expect(parseSurface("amoled")).toBe("amoled");
    expect(parseSurface("  AMOLED ")).toBe("amoled");
    expect(parseSurface("black")).toBe("amoled");
    expect(parseSurface("  BLACK ")).toBe("amoled");
    expect(parseSurface("SLATE")).toBe("slate");
    expect(parseSurface("high-contrast")).toBeNull();
    expect(parseSurface("")).toBeNull();
    expect(parseSurface(null)).toBeNull();
    expect(parseSurface(undefined)).toBeNull();
  });

  it("resolves query override over storage and falls back to slate for invalid values", () => {
    expect(resolveSurface({})).toBe("slate");
    expect(resolveSurface({ stored: "amoled" })).toBe("amoled");
    expect(resolveSurface({ stored: "black" })).toBe("amoled");
    expect(resolveSurface({ stored: "invalid" })).toBe("slate");
    expect(resolveSurface({ search: "?surface=amoled", stored: "slate" })).toBe("amoled");
    expect(resolveSurface({ search: "?surface=black", stored: "slate" })).toBe("amoled");
    expect(resolveSurface({ search: "?surface=slate", stored: "amoled" })).toBe("slate");
    expect(resolveSurface({ search: "?surface=unknown", stored: "amoled" })).toBe("amoled");
    expect(resolveSurface({ search: "?surface=unknown", stored: "bad" })).toBe("slate");
  });

  it("syncs dataset.surface on bind, persists setSurface, syncs cross-tab storage, and notifies subscribers", () => {
    const env = makeEnv();
    const storage = makeMemoryStorage({ [SURFACE_STORAGE_KEY]: "amoled" });
    const listener = vi.fn();
    const offListener = onSurfaceChange(listener);

    dispose = bindSurface(env.doc, env.win, storage);
    flush();
    expect(surface()).toBe("amoled");
    expect(env.dataset.surface).toBe("amoled");

    listener.mockClear();

    setSurface("slate");
    flush();
    expect(surface()).toBe("slate");
    expect(env.dataset.surface).toBeUndefined();
    expect(storage.getItem(SURFACE_STORAGE_KEY)).toBe("slate");
    expect(listener).toHaveBeenCalledExactlyOnceWith("slate");

    setSurface("slate");
    flush();
    expect(listener).toHaveBeenCalledTimes(1);

    setSurface("amoled");
    flush();
    expect(surface()).toBe("amoled");
    expect(env.dataset.surface).toBe("amoled");
    expect(storage.getItem(SURFACE_STORAGE_KEY)).toBe("amoled");
    expect(listener).toHaveBeenLastCalledWith("amoled");

    env.win.dispatchStorage("unrelated:key", "slate");
    flush();
    expect(surface()).toBe("amoled");
    expect(listener).toHaveBeenCalledTimes(2);

    env.win.dispatchStorage(SURFACE_STORAGE_KEY, "slate");
    flush();
    expect(surface()).toBe("slate");
    expect(env.dataset.surface).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(3);

    env.win.dispatchStorage(SURFACE_STORAGE_KEY, "amoled");
    flush();
    expect(surface()).toBe("amoled");
    expect(env.dataset.surface).toBe("amoled");

    env.win.dispatchStorage(SURFACE_STORAGE_KEY, "garbage");
    flush();
    expect(surface()).toBe("slate");
    expect(env.dataset.surface).toBeUndefined();

    env.win.dispatchStorage(SURFACE_STORAGE_KEY, "amoled");
    env.win.dispatchStorage(null, null);
    flush();
    expect(surface()).toBe("slate");
    expect(env.dataset.surface).toBeUndefined();

    listener.mockClear();
    offListener();
    setSurface("amoled");
    flush();
    expect(listener).not.toHaveBeenCalled();

    dispose();
    dispose = null;
    env.win.dispatchStorage(SURFACE_STORAGE_KEY, "slate");
    flush();
    expect(surface()).toBe("amoled");
  });

  it("clears pre-existing data-surface when bound to slate", () => {
    const env = makeEnv("?surface=slate");
    env.dataset.surface = "amoled";
    const storage = makeMemoryStorage({ [SURFACE_STORAGE_KEY]: "amoled" });
    dispose = bindSurface(env.doc, env.win, storage);
    flush();
    expect(surface()).toBe("slate");
    expect(env.dataset.surface).toBeUndefined();
  });

  it("computes effective vibrancy only on Slate and reacts to surface switches and native vibrancy mutations", () => {
    expect(isEffectiveVibrancy("slate", true)).toBe(true);
    expect(isEffectiveVibrancy("slate", false)).toBe(false);
    expect(isEffectiveVibrancy("amoled", true)).toBe(false);
    expect(isEffectiveVibrancy("amoled", false)).toBe(false);

    const observers: Array<() => void> = [];
    class FakeObserver {
      private readonly cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observers.push(this.cb);
      }
      disconnect() {
        const idx = observers.indexOf(this.cb);
        if (idx >= 0) observers.splice(idx, 1);
      }
    }
    vi.stubGlobal("MutationObserver", FakeObserver);
    try {
      const env = makeEnv();
      Object.assign(env.doc.documentElement, { nodeType: 1 });
      env.dataset.vibrancy = "true";
      const storage = makeMemoryStorage({ [SURFACE_STORAGE_KEY]: "amoled" });
      dispose = bindSurface(env.doc, env.win, storage);
      expect(env.dataset.surface).toBe("amoled");
      expect(env.dataset.vibrancy).toBe("true");
      expect(env.dataset.vibrancyActive).toBeUndefined();

      setSurface("slate");
      expect(env.dataset.surface).toBeUndefined();
      expect(env.dataset.vibrancyActive).toBe("true");

      delete env.dataset.vibrancy;
      for (const cb of observers) cb();
      expect(env.dataset.vibrancyActive).toBeUndefined();

      env.dataset.vibrancy = "true";
      for (const cb of observers) cb();
      expect(env.dataset.vibrancyActive).toBe("true");

      setSurface("amoled");
      expect(env.dataset.vibrancyActive).toBeUndefined();
      expect(env.dataset.vibrancy).toBe("true");

      for (const cb of observers) cb();
      expect(env.dataset.vibrancyActive).toBeUndefined();

      dispose();
      dispose = null;
      expect(observers).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
