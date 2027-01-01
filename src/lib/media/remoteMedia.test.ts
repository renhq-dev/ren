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
  REMOTE_IMAGE_CACHE_MAX_BYTES,
  remoteImageCacheStats,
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

    const duplicate = pinRemoteImage("srv_1", "/img/1.png");
    must(releases[0])();
    must(releases[0])();
    expect(revoked).toEqual([]);
    duplicate();
    expect(remoteImageCacheStats()).toEqual({ entries: 4, bytes: chunk * 4 });
    expect(revoked).toEqual(["blob:over-1"]);

    must(releases[1])();
    expect(remoteImageCacheStats()).toEqual({ entries: 3, bytes: chunk * 3 });
    expect(revoked).toEqual(["blob:over-1", "blob:over-2"]);

    for (const release of releases.slice(2)) release();
    expect(remoteImageCacheStats()).toEqual({ entries: 3, bytes: chunk * 3 });
  });
});
