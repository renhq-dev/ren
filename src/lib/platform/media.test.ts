import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANY_HOVER_QUERY,
  hasAnyHover,
  hasFinePointer,
  isCoarsePointer,
  isPhoneViewport,
  isStandaloneDisplay,
  PHONE_MEDIA_QUERY,
  prefersReducedMotion,
  subscribeMediaQuery,
  supportsMatchMedia,
} from "./media";

function fakeMediaHost(initial: Record<string, boolean>) {
  const states = new Map(Object.entries(initial));
  const listeners = new Map<string, Set<() => void>>();
  return {
    host: {
      matchMedia: (query: string) => ({
        get matches() {
          return states.get(query) ?? false;
        },
        addEventListener: (_type: string, fn: () => void) => {
          let set = listeners.get(query);
          if (!set) {
            set = new Set();
            listeners.set(query, set);
          }
          set.add(fn);
        },
        removeEventListener: (_type: string, fn: () => void) => {
          listeners.get(query)?.delete(fn);
        },
      }),
    },
    set(query: string, matches: boolean) {
      states.set(query, matches);
      for (const fn of listeners.get(query) ?? []) fn();
    },
    listenerCount(query: string) {
      return listeners.get(query)?.size ?? 0;
    },
  };
}

describe("media", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads pointer, hover, motion, standalone, and phone queries from an injected host", () => {
    const media = fakeMediaHost({
      "(pointer: coarse)": true,
      "(any-hover: hover)": true,
      "(any-pointer: fine)": true,
      "(prefers-reduced-motion: reduce)": true,
      "(display-mode: standalone)": true,
      [PHONE_MEDIA_QUERY]: true,
    });
    expect(supportsMatchMedia(media.host)).toBe(true);
    expect(supportsMatchMedia({})).toBe(false);
    expect(isCoarsePointer(media.host)).toBe(true);
    expect(hasAnyHover(media.host)).toBe(true);
    expect(hasFinePointer(media.host)).toBe(true);
    expect(prefersReducedMotion(media.host)).toBe(true);
    expect(isStandaloneDisplay(media.host)).toBe(true);
    expect(isPhoneViewport(media.host)).toBe(true);
  });

  it("subscribes with optional immediate delivery and cleans up listeners", () => {
    const media = fakeMediaHost({ [ANY_HOVER_QUERY]: true });
    const seen: boolean[] = [];
    const off = subscribeMediaQuery(ANY_HOVER_QUERY, (matches) => seen.push(matches), {
      host: media.host,
      immediate: true,
    });
    expect(seen).toEqual([true]);
    expect(media.listenerCount(ANY_HOVER_QUERY)).toBe(1);

    media.set(ANY_HOVER_QUERY, false);
    expect(seen).toEqual([true, false]);

    off();
    expect(media.listenerCount(ANY_HOVER_QUERY)).toBe(0);
    media.set(ANY_HOVER_QUERY, true);
    expect(seen).toEqual([true, false]);
  });
});
