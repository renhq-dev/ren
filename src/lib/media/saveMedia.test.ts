import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blobToBase64,
  MAX_INLINE_MEDIA_BYTES,
  mediaFileName,
  readCappedBlob,
  sameOriginHttpUrl,
  sanitizeFileName,
  saveMedia,
} from "./saveMedia";
import { must } from "../../test/assert";

const PAGE = "http://127.0.0.1:5173/?thread=a";
const MIB = 1024 * 1024;

function endlessStream(chunkBytes: number) {
  const stats = { pulled: 0, canceled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        stats.pulled += 1;
        c.enqueue(new Uint8Array(chunkBytes));
      },
      cancel() {
        stats.canceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, stats };
}

function stubPage(
  o: {
    coarse?: boolean;
    secure?: boolean;
    share?: (d: ShareData) => Promise<void>;
    shell?: { platform: "macos" | "ios"; commands: string[] };
    invoke?: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  } = {},
) {
  const anchors: Array<{
    href: string;
    download: string;
    click: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  }> = [];
  const invoke = vi.fn(o.invoke ?? (async () => ({ saved: true })));
  vi.stubGlobal("location", { href: PAGE, hostname: "127.0.0.1" });
  vi.stubGlobal("window", {
    isSecureContext: o.secure ?? true,
    ...(o.shell
      ? {
          __REN_SHELL__: { home: "tauri://localhost", ...o.shell },
          __TAURI_INTERNALS__: { invoke },
        }
      : {}),
  });
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(pointer: coarse)" && !!o.coarse,
  }));
  vi.stubGlobal("navigator", o.share ? { share: vi.fn(o.share), canShare: vi.fn(() => true) } : {});
  vi.stubGlobal("document", {
    body: { appendChild: vi.fn() },
    createElement: () => {
      const a = { href: "", download: "", rel: "", style: {}, click: vi.fn(), remove: vi.fn() };
      anchors.push(a);
      return a;
    },
  });
  const created = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:http://127.0.0.1:5173/saved");
  const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return { anchors, invoke, created, revoked };
}

describe("saveMedia contract", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sanitizes filenames, enforces same-origin URLs, and chunks base64", async () => {
    expect(sanitizeFileName("..\\..\\Windows\\evil.png")).toBe("evil.png");
    expect(sanitizeFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFileName("a\u0000b\nc.png")).toBe("abc.png");
    expect(sanitizeFileName("../..")).toBe("");
    expect(sanitizeFileName(`${"a".repeat(400)}.webm`).length).toBeLessThanOrEqual(200);
    expect(mediaFileName("/local-image?path=%2FUsers%2Fme%2Fshot.png", "image", null, PAGE)).toBe(
      "shot.png",
    );
    expect(mediaFileName("/api/files/abc", "image", "image/jpeg; charset=binary", PAGE)).toBe(
      "abc.jpg",
    );
    expect(sameOriginHttpUrl("/local-image?path=%2Fa.png#top", PAGE)).toBe(
      "http://127.0.0.1:5173/local-image?path=%2Fa.png",
    );
    for (const bad of [
      "http://127.0.0.1:5174/a.png",
      "//evil.example/a.png",
      "http://u:p@127.0.0.1:5173/a.png",
      "javascript:alert(1)",
    ]) {
      expect(sameOriginHttpUrl(bad, PAGE)).toBeNull();
    }
    const bytes = new Uint8Array(0x8000 * 2 + 5).map((_, i) => i % 256);
    expect(
      Uint8Array.from(atob(await blobToBase64(new Blob([bytes]))), (c) => c.charCodeAt(0)),
    ).toEqual(bytes);
  });

  it("caps streamed and declared-length bodies without over-reading", async () => {
    const s1 = endlessStream(MIB);
    await expect(readCappedBlob(new Response(s1.stream), 4 * MIB)).rejects.toThrow("too large");
    expect(s1.stats).toEqual({ pulled: 5, canceled: true });
    const s2 = endlessStream(MIB);
    await expect(
      readCappedBlob(
        new Response(s2.stream, { headers: { "content-length": String(4 * MIB + 1) } }),
        4 * MIB,
      ),
    ).rejects.toThrow("too large");
    expect(s2.stats).toEqual({ pulled: 0, canceled: true });
  });

  it("downloads on web, shares on coarse secure touch with abort/fallback handling, and routes native shell safely", async () => {
    const page = stubPage();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Blob(["png"], { type: "image/png" }), { status: 200 })),
    );
    await expect(saveMedia("/local-image?path=%2Ftmp%2Fshot.png", "image")).resolves.toEqual({
      saved: true,
    });
    expect(must(page.anchors[0]).download).toBe("shot.png");
    expect(page.revoked).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(page.revoked).toHaveBeenCalledOnce();

    await saveMedia("blob:http://127.0.0.1:5173/1f2e", "image", "final: chart.png");
    expect(must(page.anchors[1]).download).toBe("final- chart.png");

    const abortErr = Object.assign(new Error("abort"), { name: "AbortError" });
    const refErr = Object.assign(new Error("no"), { name: "NotAllowedError" });
    stubPage({ coarse: true, share: async () => Promise.reject(abortErr) });
    await expect(saveMedia("/local-image?path=%2Fa.png", "image")).resolves.toEqual({
      saved: false,
    });
    const fallback = stubPage({ coarse: true, share: async () => Promise.reject(refErr) });
    await expect(saveMedia("/local-image?path=%2Fa.png", "image")).resolves.toEqual({
      saved: true,
    });
    expect(must(fallback.anchors[0]).download).toBe("a.png");

    const native = stubPage({ shell: { platform: "macos", commands: ["save_media"] } });
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(saveMedia("/local-image?path=%2Ftmp%2Fshot.png#x", "image")).resolves.toEqual({
      saved: true,
    });
    expect(native.invoke).toHaveBeenCalledWith("save_media", {
      url: "http://127.0.0.1:5173/local-image?path=%2Ftmp%2Fshot.png",
      filename: "shot.png",
    });
    expect(fetcher).not.toHaveBeenCalled();

    const big = endlessStream(8 * MIB);
    vi.stubGlobal(
      "fetch",
      async () => new Response(big.stream, { headers: { "content-type": "video/mp4" } }),
    );
    await expect(saveMedia("https://cdn.example/big.mp4", "video")).rejects.toThrow("too large");
    expect(big.stats.pulled).toBe(MAX_INLINE_MEDIA_BYTES / (8 * MIB) + 1);
    expect(big.stats.canceled).toBe(true);
  });
});
