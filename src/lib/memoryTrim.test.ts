import { createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearLocationDiffCache, createLocationDiffStore } from "./git/locationDiff";
import {
  cachePreview,
  clearPreviewCache,
  MAX_PREVIEW_CACHE_BYTES,
  previewCacheStats,
} from "./media/filePreview";
import {
  clearMarkdownCache,
  MARKDOWN_CACHE_MAX_BYTES,
  markdownCacheStats,
  renderMarkdownBlocks,
} from "./timeline/markdown";
import {
  BACKGROUND_TRIM_DELAY_MS,
  COLD_CACHE_TRIM_RATIO,
  createMemoryTrimCoordinator,
  MEDIA_CACHE_TRIM_RATIO,
  trimBackgroundCaches,
} from "./memoryTrim";
import {
  clearRemoteImageCache,
  loadRemoteImage,
  peekRemoteImage,
  pinRemoteImage,
  REMOTE_IMAGE_CACHE_MAX_BYTES,
  remoteImageCacheStats,
} from "./media/remoteMedia";
import { visualDocs } from "./visuals/visualStore";

function createFakeDocument(initial: DocumentVisibilityState = "visible") {
  let visibilityState: DocumentVisibilityState = initial;
  const listeners = new Set<() => void>();
  return {
    doc: {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === "visibilitychange" && typeof listener === "function") {
          listeners.add(listener as () => void);
        }
      }),
      removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === "visibilitychange" && typeof listener === "function") {
          listeners.delete(listener as () => void);
        }
      }),
    },
    setState(next: DocumentVisibilityState) {
      visibilityState = next;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

function cacheDiff(cwd: string) {
  const dispose = createRoot((d) => {
    const observeDiff = () => ({
      subscriptionId: "sub",
      ready: new Promise<never>(() => {}),
      subscribe: (observer: { snapshot: (state: unknown) => void }) => {
        const content = "a".repeat(600_000);
        observer.snapshot({
          phase: "ready",
          files: [{ path: `${cwd}.ts`, hunks: [{ lines: [{ type: "add", content }] }] }],
        });
        return () => {};
      },
      release: async () => {},
    });
    createLocationDiffStore({
      client: () => ({ observeDiff }) as never,
      clientEpoch: () => 1,
      connState: () => "connected",
      cwd: () => cwd,
      enabled: () => true,
    });
    return d;
  });
  dispose();
}

function hasCachedDiff(cwd: string): boolean {
  const { store, dispose } = createRoot((d) => ({
    store: createLocationDiffStore({
      client: () => null,
      clientEpoch: () => 1,
      connState: () => "connected",
      cwd: () => cwd,
      enabled: () => true,
    }),
    dispose: d,
  }));
  const cached = store.files().length > 0;
  dispose();
  return cached;
}

describe("memoryTrim", () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  afterEach(() => {
    vi.useRealTimers();
    clearMarkdownCache();
    clearPreviewCache();
    clearRemoteImageCache();
    clearLocationDiffCache();
    visualDocs.clear();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  it("debounces trim when hidden and cancels immediately if visible again before the delay", () => {
    vi.useFakeTimers();
    const fake = createFakeDocument("visible");
    const onTrim = vi.fn();
    const coordinator = createMemoryTrimCoordinator({ doc: fake.doc, onTrim });

    fake.setState("hidden");
    expect(coordinator.pending()).toBe(true);
    vi.advanceTimersByTime(BACKGROUND_TRIM_DELAY_MS - 1);
    expect(onTrim).not.toHaveBeenCalled();

    fake.setState("visible");
    expect(coordinator.pending()).toBe(false);
    vi.advanceTimersByTime(BACKGROUND_TRIM_DELAY_MS * 2);
    expect(onTrim).not.toHaveBeenCalled();

    fake.setState("hidden");
    vi.advanceTimersByTime(BACKGROUND_TRIM_DELAY_MS);
    expect(onTrim).toHaveBeenCalledTimes(1);
    expect(coordinator.pending()).toBe(false);

    coordinator.dispose();
    expect(fake.listenerCount()).toBe(0);
  });

  it("cancels pending timer and removes the listener on dispose", () => {
    vi.useFakeTimers();
    const fake = createFakeDocument("visible");
    const onTrim = vi.fn();
    const coordinator = createMemoryTrimCoordinator({ doc: fake.doc, onTrim });

    fake.setState("hidden");
    expect(coordinator.pending()).toBe(true);
    coordinator.dispose();
    expect(coordinator.pending()).toBe(false);
    expect(fake.listenerCount()).toBe(0);

    vi.advanceTimersByTime(BACKGROUND_TRIM_DELAY_MS * 2);
    expect(onTrim).not.toHaveBeenCalled();
  });

  it("keeps the active thread's changes when it trims in the background", () => {
    vi.useFakeTimers();
    for (const cwd of ["/active", "/b", "/c", "/d"]) cacheDiff(cwd);
    const fake = createFakeDocument("visible");
    const coordinator = createMemoryTrimCoordinator({ doc: fake.doc, activeCwd: () => "/active" });
    fake.setState("hidden");
    vi.advanceTimersByTime(BACKGROUND_TRIM_DELAY_MS);
    expect(["/active", "/b", "/c", "/d"].map(hasCachedDiff)).toEqual([true, false, false, false]);
    coordinator.dispose();
  });

  it("trims markdown, file preview, and unpinned remote media to their background floors", async () => {
    let seq = 0;
    URL.createObjectURL = vi.fn(() => `blob:trim-${++seq}`);
    URL.revokeObjectURL = vi.fn();

    for (let i = 0; i < 6; i++) {
      renderMarkdownBlocks(`trim-md-${i}-${"a".repeat(300_000)}`);
    }
    for (let i = 0; i < 4; i++) {
      cachePreview(`/trim/${i}.ts`, { text: "b".repeat(550_000), size: 550_000 });
    }
    const releasePin = pinRemoteImage("srv_1", "/img/keep.png");
    const readFile = vi.fn(async (dir: string, file: string) => {
      const size = file === "keep.png" ? 4 * 1024 * 1024 : 8 * 1024 * 1024;
      return {
        kind: "image" as const,
        mime: "image/png",
        bytes: new Uint8Array(size),
        size,
        path: `${dir}/${file}`,
        modifiedAt: "2026-12-20T00:00:00.000Z",
      };
    });
    const keepUrl = await loadRemoteImage("srv_1", "/img/keep.png", readFile);
    await loadRemoteImage("srv_1", "/img/drop1.png", readFile);
    await loadRemoteImage("srv_1", "/img/drop2.png", readFile);

    expect(markdownCacheStats().bytes).toBeGreaterThan(
      MARKDOWN_CACHE_MAX_BYTES * COLD_CACHE_TRIM_RATIO,
    );
    expect(previewCacheStats().bytes).toBeGreaterThan(
      MAX_PREVIEW_CACHE_BYTES * COLD_CACHE_TRIM_RATIO,
    );
    expect(remoteImageCacheStats().bytes).toBeGreaterThan(
      REMOTE_IMAGE_CACHE_MAX_BYTES * MEDIA_CACHE_TRIM_RATIO,
    );

    const evicted = trimBackgroundCaches();
    expect(evicted).toBeGreaterThan(0);
    expect(markdownCacheStats().bytes).toBeLessThanOrEqual(
      Math.floor(MARKDOWN_CACHE_MAX_BYTES * COLD_CACHE_TRIM_RATIO),
    );
    expect(previewCacheStats().bytes).toBeLessThanOrEqual(
      Math.floor(MAX_PREVIEW_CACHE_BYTES * COLD_CACHE_TRIM_RATIO),
    );
    expect(remoteImageCacheStats().bytes).toBeLessThanOrEqual(
      Math.floor(REMOTE_IMAGE_CACHE_MAX_BYTES * MEDIA_CACHE_TRIM_RATIO),
    );
    expect(peekRemoteImage("srv_1", "/img/keep.png")).toBe(keepUrl);
    releasePin();
  });
});
