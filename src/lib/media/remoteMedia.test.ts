import { createRenderEffect, createRoot, createSignal, flush } from "solid-js";
import { createImageLoad } from "./imageLoad";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearRemoteImageCache,
  extractLocalMediaPath,
  loadRemoteImage,
  mediaBlob,
  peekRemoteImage,
  pinRemoteImage,
  readPreviewFile,
  REMOTE_IMAGE_BG_TRIM_DELAY_MS,
  REMOTE_IMAGE_CACHE_MAX_BYTES,
  remoteImageCacheStats,
  trimRemoteImageCache,
} from "./remoteMedia";
import type { RenDaemonClient } from "../daemon/daemon";
import { fileBaseName } from "../links";
import { must } from "../../test/assert";

function fakeReader(bytesByName: Record<string, number>): RenDaemonClient["readFile"] {
  return vi.fn(async (_dir, file) => {
    const size = bytesByName[fileBaseName(file)] ?? 1024;
    return {
      kind: "image" as const,
      mime: "image/png",
      bytes: new Uint8Array(size),
      size,
      path: file,
      modifiedAt: "2026-12-20T00:00:00.000Z",
    };
  });
}

it("keeps only the image byte range when a file shares its buffer", async () => {
  const bytes = Uint8Array.of(0, 1, 2, 3).subarray(1, 3);
  const blob = mediaBlob({ bytes, mime: "image/png" });
  expect(blob.type).toBe("image/png");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(Uint8Array.of(1, 2));
});

it.each([
  ["/repo/link.png", "/", "/repo/link.png"],
  ["C:\\repo\\link.png", "C:\\", "C:\\repo\\link.png"],
  ["images/link.png", "images", "link.png"],
])("scopes preview reads for %s", async (path, cwd, file) => {
  const reader = fakeReader({});
  await readPreviewFile(reader, path, 50);
  expect(reader).toHaveBeenCalledWith(cwd, file, undefined, 50, expect.any(Number));
});

describe("extractLocalMediaPath", () => {
  it("reads any absolute path on a remote host, not just this host's home and temp roots", () => {
    expect(extractLocalMediaPath("/srv/data/plot.png")).toBe("/srv/data/plot.png");
    expect(extractLocalMediaPath("/root/chart.png")).toBe("/root/chart.png");
    expect(extractLocalMediaPath("file:///opt/run/shot.png")).toBe("/opt/run/shot.png");
  });

  it("leaves web and protocol-relative URLs alone", () => {
    expect(extractLocalMediaPath("https://example.com/a.png")).toBeNull();
    expect(extractLocalMediaPath("//cdn.example.com/a.png")).toBeNull();
  });
});

describe("remote image byte cache", () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  afterEach(() => {
    clearRemoteImageCache();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  it("switches directly between cached blobs with a fresh reveal", async () => {
    const reader = fakeReader({});
    const first = await loadRemoteImage("srv_1", "/img/a.png", reader);
    const second = await loadRemoteImage("srv_1", "/img/b.png", reader);
    const [remotePath, setPath] = createSignal("/img/a.png");
    const frames: unknown[] = [];
    const { image, dispose } = createRoot((dispose) => {
      const image = createImageLoad({ src: () => "", hostId: () => "srv_1", remotePath });
      createRenderEffect(
        () => [remotePath(), image.displaySrc(), image.reveal()],
        (frame) => {
          frames.push(frame);
        },
      );
      return { image, dispose };
    });
    flush();
    expect(image.displaySrc()).toBe(first);
    image.handleLoad(must(image.imgMountKey() ?? undefined));
    flush();
    frames.length = 0;
    setPath("/img/b.png");
    flush();
    expect(frames).toEqual([["/img/b.png", second, "pending"]]);
    dispose();
  });

  it("evicts oldest unpinned images over the byte budget and revokes their object URLs", async () => {
    let seq = 0;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => `blob:img-${++seq}`);
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));

    const chunk = 9 * 1024 * 1024;
    const readFile = fakeReader({
      "a.png": chunk,
      "b.png": chunk,
      "c.png": chunk,
    });

    const urlA = await loadRemoteImage("srv_1", "/img/a.png", readFile);
    const urlB = await loadRemoteImage("srv_1", "/img/b.png", readFile);
    expect(remoteImageCacheStats()).toEqual({ entries: 2, bytes: chunk * 2 });
    expect(revoked).toEqual([]);

    const urlC = await loadRemoteImage("srv_1", "/img/c.png", readFile);
    expect(urlA).toBe("blob:img-1");
    expect(urlB).toBe("blob:img-2");
    expect(urlC).toBe("blob:img-3");
    expect(peekRemoteImage("srv_1", "/img/a.png")).toBeNull();
    expect(peekRemoteImage("srv_1", "/img/b.png")).toBe(urlB);
    expect(peekRemoteImage("srv_1", "/img/c.png")).toBe(urlC);
    expect(remoteImageCacheStats()).toEqual({ entries: 2, bytes: chunk * 2 });
    expect(revoked).toEqual([urlA]);
  });

  it("protects pinned images during trim and eviction until released", async () => {
    let seq = 0;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => `blob:pin-${++seq}`);
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));

    const chunk = 8 * 1024 * 1024;
    const readFile = fakeReader({
      "pinned.png": chunk,
      "cold.png": chunk,
      "fresh.png": chunk,
    });

    const releasePinned = pinRemoteImage("srv_1", "/img/pinned.png");
    const releaseDuplicate = pinRemoteImage("srv_1", "/img/pinned.png");
    const pinnedUrl = await loadRemoteImage("srv_1", "/img/pinned.png", readFile);
    const coldUrl = await loadRemoteImage("srv_1", "/img/cold.png", readFile);

    expect(trimRemoteImageCache(Math.floor(REMOTE_IMAGE_CACHE_MAX_BYTES / 2))).toBe(1);
    expect(peekRemoteImage("srv_1", "/img/pinned.png")).toBe(pinnedUrl);
    expect(peekRemoteImage("srv_1", "/img/cold.png")).toBeNull();
    expect(revoked).toEqual([coldUrl]);

    releasePinned();
    releasePinned();
    expect(trimRemoteImageCache(0)).toBe(0);
    expect(peekRemoteImage("srv_1", "/img/pinned.png")).toBe(pinnedUrl);

    releaseDuplicate();
    expect(trimRemoteImageCache(0)).toBe(1);
    expect(peekRemoteImage("srv_1", "/img/pinned.png")).toBeNull();
    expect(revoked).toEqual([coldUrl, pinnedUrl]);
  });

  it("rejects an oversized image before creating an object URL and keeps warm entries", async () => {
    let seq = 0;
    const createSpy = vi.fn(() => `blob:big-${++seq}`);
    const revoked: string[] = [];
    URL.createObjectURL = createSpy;
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));

    const readFile = fakeReader({
      "small.png": 1024,
      "huge.png": REMOTE_IMAGE_CACHE_MAX_BYTES + 1,
    });

    const smallUrl = await loadRemoteImage("srv_1", "/img/small.png", readFile);
    const hugeUrl = await loadRemoteImage("srv_1", "/img/huge.png", readFile);
    expect(hugeUrl).toBeNull();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(peekRemoteImage("srv_1", "/img/small.png")).toBe(smallUrl);
    expect(peekRemoteImage("srv_1", "/img/huge.png")).toBeNull();
    expect(remoteImageCacheStats()).toEqual({ entries: 1, bytes: 1024 });
    expect(revoked).toEqual([]);
  });

  it("prunes back to byte budget as soon as the final pin is released", async () => {
    let seq = 0;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => `blob:over-${++seq}`);
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));

    const chunk = 8 * 1024 * 1024;
    const names = ["1.png", "2.png", "3.png", "4.png", "5.png"];
    const readFile = fakeReader(Object.fromEntries(names.map((n) => [n, chunk])));
    const releases: Array<() => void> = [];

    for (const name of names) {
      releases.push(pinRemoteImage("srv_1", `/img/${name}`));
      await loadRemoteImage("srv_1", `/img/${name}`, readFile);
    }

    expect(remoteImageCacheStats()).toEqual({ entries: 5, bytes: chunk * 5 });

    must(releases[0])();
    expect(remoteImageCacheStats()).toEqual({ entries: 4, bytes: chunk * 4 });
    expect(revoked).toEqual(["blob:over-1"]);

    must(releases[1])();
    expect(remoteImageCacheStats()).toEqual({ entries: 3, bytes: chunk * 3 });
    expect(revoked).toEqual(["blob:over-1", "blob:over-2"]);

    for (const release of releases.slice(2)) release();
    expect(remoteImageCacheStats()).toEqual({ entries: 3, bytes: chunk * 3 });
  });

  it("trims unpinned remote images after 15s hidden and cancels when visible again", async () => {
    vi.useFakeTimers();
    let visibilityState: DocumentVisibilityState = "visible";
    const listeners = new Set<() => void>();
    const fakeDoc = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: vi.fn((type: string, fn: () => void) => {
        if (type === "visibilitychange") listeners.add(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: () => void) => {
        if (type === "visibilitychange") listeners.delete(fn);
      }),
    };
    const setVisibility = (next: DocumentVisibilityState) => {
      visibilityState = next;
      for (const fn of listeners) fn();
    };
    vi.stubGlobal("document", fakeDoc);

    let seq = 0;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => `blob:bg-${++seq}`);
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));

    try {
      const readFile = fakeReader({
        "keep.png": 4 * 1024 * 1024,
        "drop1.png": 8 * 1024 * 1024,
        "drop2.png": 8 * 1024 * 1024,
      });
      const releaseKeep = pinRemoteImage("srv_1", "/img/keep.png");
      const keepUrl = await loadRemoteImage("srv_1", "/img/keep.png", readFile);
      const drop1Url = await loadRemoteImage("srv_1", "/img/drop1.png", readFile);
      const drop2Url = await loadRemoteImage("srv_1", "/img/drop2.png", readFile);

      setVisibility("hidden");
      vi.advanceTimersByTime(REMOTE_IMAGE_BG_TRIM_DELAY_MS - 1);
      expect(revoked).toEqual([]);

      setVisibility("visible");
      vi.advanceTimersByTime(REMOTE_IMAGE_BG_TRIM_DELAY_MS * 2);
      expect(revoked).toEqual([]);

      setVisibility("hidden");
      vi.advanceTimersByTime(REMOTE_IMAGE_BG_TRIM_DELAY_MS);
      expect(remoteImageCacheStats().bytes).toBeLessThanOrEqual(
        Math.floor(REMOTE_IMAGE_CACHE_MAX_BYTES * 0.5),
      );
      expect(peekRemoteImage("srv_1", "/img/keep.png")).toBe(keepUrl);
      expect(peekRemoteImage("srv_1", "/img/drop1.png")).toBeNull();
      expect(peekRemoteImage("srv_1", "/img/drop2.png")).toBe(drop2Url);
      expect(revoked).toEqual([drop1Url]);

      releaseKeep();
      clearRemoteImageCache();
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
