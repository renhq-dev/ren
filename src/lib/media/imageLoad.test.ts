import { flush as flushSync, createRenderEffect, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isLocalImageUrl, isLocalVideoUrl, stripImageRetryParam } from "../platform/edgeContract";
import {
  createImageLoad,
  IMAGE_RETRY_DELAYS_MS,
  imageAltDetail,
  isImageFetchActive,
  resolveImageSrc,
  withImageRetryParam,
  withMediaViewerImageParam,
} from "./imageLoad";
import { resolveImageUrl } from "../timeline/imageUrl";
import { collectMediaViewerGallery } from "./mediaViewerGallery";
import { IMAGE_TARGET, resolveContextTarget, CONTEXT_SCOPE } from "../interaction/contextMenu";
import { must } from "../../test/assert";

function createFakeWake() {
  const listeners = new Set<() => void>();
  const wakeSource = (handler: () => void) => {
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
    };
  };
  return {
    wakeSource,
    count: () => listeners.size,
    fire: () => {
      for (const fn of Array.from(listeners)) fn();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("imageLoad URL helpers", () => {
  it("enforces explicit allowBlob policy across imageLoad and Markdown URL resolvers", () => {
    const blobUrl = "blob:http://127.0.0.1:5173/1234-5678";
    expect(resolveImageSrc(blobUrl, false)).toBe(blobUrl);
    expect(resolveImageSrc(blobUrl, true)).toBe(blobUrl);
    expect(resolveImageUrl(blobUrl, { kind: "markdown", remote: false })).toBe("");
    expect(resolveImageUrl(blobUrl, { kind: "markdown", remote: true })).toBe("");

    const defaultBlocked = createRoot((dispose) => {
      const img = createImageLoad({ src: () => blobUrl });
      const res = { canonical: img.canonicalSrc(), mountKey: img.imgMountKey() };
      dispose();
      return res;
    });
    expect(defaultBlocked).toEqual({ canonical: "", mountKey: null });

    const remoteBlocked = createRoot((dispose) => {
      const img = createImageLoad({ src: () => blobUrl, hostId: () => "srv_gpu" });
      const res = { canonical: img.canonicalSrc(), mountKey: img.imgMountKey() };
      dispose();
      return res;
    });
    expect(remoteBlocked).toEqual({ canonical: "", mountKey: null });

    const explicitAllowed = createRoot((dispose) => {
      const img = createImageLoad({ src: () => blobUrl, allowBlob: () => true });
      const res = { canonical: img.canonicalSrc(), mountKey: img.imgMountKey() };
      dispose();
      return res;
    });
    expect(explicitAllowed.canonical).toBe(blobUrl);
    expect(explicitAllowed.mountKey).not.toBeNull();
  });

  it("appends and strips retry params only for same-origin /local-image URLs", () => {
    const local = "/local-image?path=%2Ftmp%2Fshot.png";
    expect(isLocalImageUrl(local)).toBe(true);
    expect(isLocalVideoUrl("/local-video?path=%2Ftmp%2Fclip.mp4")).toBe(true);
    expect(
      isLocalVideoUrl(
        "https://ren.local:5173/local-video?path=%2Ftmp%2Fclip.mp4",
        "https://ren.local:5173",
      ),
    ).toBe(true);
    expect(
      isLocalVideoUrl(
        "//ren.local:5173/local-video?path=%2Ftmp%2Fclip.mp4",
        "https://ren.local:5173",
      ),
    ).toBe(true);
    expect(isLocalVideoUrl("./local-video?path=%2Ftmp%2Fclip.mp4", "https://ren.local:5173")).toBe(
      true,
    );
    expect(
      isLocalVideoUrl(
        "https://evil.example.com/local-video?path=%2Ftmp%2Fclip.mp4",
        "https://ren.local:5173",
      ),
    ).toBe(false);
    expect(withImageRetryParam(local, 0)).toBe(local);
    expect(withImageRetryParam(local, 1)).toBe("/local-image?path=%2Ftmp%2Fshot.png&_r=1");
    expect(withImageRetryParam("/local-image?path=%2Ftmp%2Fshot.png&_r=1", 2)).toBe(
      "/local-image?path=%2Ftmp%2Fshot.png&_r=2",
    );
    expect(stripImageRetryParam("/local-image?path=%2Ftmp%2Fshot.png&_r=3")).toBe(local);

    const sameOriginAbs = "https://ren.local:5173/local-image?path=%2Ftmp%2Fshot.png";
    expect(isLocalImageUrl(sameOriginAbs, "https://ren.local:5173")).toBe(true);
    expect(isLocalImageUrl("./local-image?path=%2Ftmp%2Fshot.png", "https://ren.local:5173")).toBe(
      true,
    );
    expect(isLocalImageUrl("local-image?path=%2Ftmp%2Fshot.png", "https://ren.local:5173")).toBe(
      true,
    );
    expect(
      isLocalImageUrl(
        "//ren.local:5173/local-image?path=%2Ftmp%2Fshot.png",
        "https://ren.local:5173",
      ),
    ).toBe(true);
    expect(withImageRetryParam(sameOriginAbs, 2, "https://ren.local:5173")).toBe(
      "https://ren.local:5173/local-image?path=%2Ftmp%2Fshot.png&_r=2",
    );
    expect(
      stripImageRetryParam(
        "https://ren.local:5173/local-image?path=%2Ftmp%2Fshot.png&_r=2",
        "https://ren.local:5173",
      ),
    ).toBe(sameOriginAbs);

    const signedExternal = "https://s3.example.com/bucket/a.png?X-Amz-Signature=abc123";
    const trickyExternal = "https://evil.example.com/local-image?path=%2Ftmp%2Fa.png&_r=keep";
    const blobUrl = "blob:http://127.0.0.1:5173/1234-5678";
    const dataUrl = "data:image/png;base64,AAAA";
    for (const url of [signedExternal, trickyExternal, blobUrl, dataUrl]) {
      expect(isLocalImageUrl(url, "https://ren.local:5173")).toBe(false);
      expect(withImageRetryParam(url, 2, "https://ren.local:5173")).toBe(url);
      expect(stripImageRetryParam(url, "https://ren.local:5173")).toBe(url);
      expect(withMediaViewerImageParam(url, "https://ren.local:5173")).toBe(url);
    }
  });

  it("shares the local image URL on macOS and other desktops", () => {
    const local = "/local-image?path=%2Ftmp%2Fshot.png";
    vi.stubGlobal("navigator", { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0 });
    expect(withMediaViewerImageParam(local)).toBe(local);
    vi.stubGlobal("navigator", { userAgent: "Windows", platform: "Win32", maxTouchPoints: 5 });
    expect(withMediaViewerImageParam(local)).toBe(local);
  });

  it("appends view=lightbox on iPadOS with a desktop user agent", () => {
    vi.stubGlobal("navigator", { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 });
    const local = "/local-image?path=%2Ftmp%2Fshot.png";
    expect(withMediaViewerImageParam("")).toBe("");
    expect(withMediaViewerImageParam(local)).toBe(
      "/local-image?path=%2Ftmp%2Fshot.png&view=lightbox",
    );
    expect(withMediaViewerImageParam("/local-image?path=%2Ftmp%2Fshot.png&view=lightbox")).toBe(
      "/local-image?path=%2Ftmp%2Fshot.png&view=lightbox",
    );
    expect(withMediaViewerImageParam("/local-image?path=%2Ftmp%2Fshot.png#top")).toBe(
      "/local-image?path=%2Ftmp%2Fshot.png&view=lightbox#top",
    );
    expect(
      withMediaViewerImageParam(
        "https://ren.local:5173/local-image?path=%2Ftmp%2Fshot.png",
        "https://ren.local:5173",
      ),
    ).toBe("https://ren.local:5173/local-image?path=%2Ftmp%2Fshot.png&view=lightbox");
  });

  it("extracts concise non-generic alt or filename detail", () => {
    expect(imageAltDetail("Timeline screenshot", "/local-image?path=%2Ftmp%2Fa.png")).toBe(
      "Timeline screenshot",
    );
    expect(imageAltDetail("Image", "/local-image?path=%2Ftmp%2Fcapture.png")).toBe("capture.png");
    expect(imageAltDetail("", "/local-image?path=%2Ftmp%2Fdir%2Fphoto.webp")).toBe("photo.webp");
    expect(imageAltDetail("Attached image", "", "/remote/dir/diagram.png")).toBe("diagram.png");
    expect(imageAltDetail("", "https://example.com/pic.png")).toBeNull();
  });

  it("enforces URL security boundaries across safe remote, dangerous schemes, local provenance, and retry/media viewer rewrites", () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    const origin = "https://ren.local:5173";
    vi.stubGlobal("window", { location: { origin, href: `${origin}/` } });

    const safeRemoteUrls = [
      "https://cdn.example.com/a.png",
      "https://cdn.example.com/img%201.png?sig=abc&r=1#top",
      "https://images.example.org/api/thumbnail/11.png?width=360#top",
      "http://images.example.org/pic.webp?w=800#frag",
      "data:image/png;base64,iVBORw0KGgo=",
      "data:image/webp;base64,UklGRh4=",
      "blob:https://ren.local:5173/1234-5678",
    ];
    for (const safe of safeRemoteUrls) {
      expect(resolveImageSrc(safe, false), safe).toBe(safe);
      expect(resolveImageSrc(safe, true), safe).toBe(safe);
      expect(isLocalImageUrl(safe, origin), safe).toBe(false);
      expect(isLocalVideoUrl(safe, origin), safe).toBe(false);
      expect(withImageRetryParam(safe, 2, origin), safe).toBe(safe);
      expect(withMediaViewerImageParam(safe, origin), safe).toBe(safe);
    }

    const dangerousInputs = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "  javascript:alert(1) ",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "vbscript:msgbox(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:text/html,<script>alert(1)</script>",
      "/api/daemon",
      "/api/restart",
      `${origin}/api/daemon`,
      "/%61pi/daemon",
      "\\api\\daemon",
      "/local-video?path=%2Ftmp%2Fa.mp4",
      "/local-visual?path=%2Ftmp%2Fa.html",
      "C:\\Users\\me\\shot.png",
      "file://evil.example.com/share/a.png",
      "/tmp/a%00.png",
      "/Users/me/a\0b.png",
      "https://example.com/a\nb.png",
      "/tmp/\ud800.png",
      "file:///tmp/\ud800.png",
    ];
    for (const danger of dangerousInputs) {
      expect(resolveImageSrc(danger, false), `local:${JSON.stringify(danger)}`).toBe("");
      expect(resolveImageSrc(danger, true), `remote:${JSON.stringify(danger)}`).toBe("");
    }

    const localPaths = [
      "/Users/dev/my shot #1.png",
      "/home/alice/dir%20a/photo.webp",
      "/tmp/screenshot.png",
      "file:///Users/dev/pic%201.png#frag",
      "file://localhost/tmp/pic.png?foo=bar#L10",
      "sandbox:/tmp/out.png",
    ];
    for (const local of localPaths) {
      expect(resolveImageSrc(local, false), local).toMatch(/^\/local-image\?path=/);
      expect(resolveImageSrc(local, true), `remote:${local}`).toBe("");
      expect(resolveImageSrc(`  ${local}  `, true), `remote-padded:${local}`).toBe("");
    }
    expect(resolveImageSrc("  /Users/me/secret.png", true)).toBe("");
    expect(resolveImageSrc("  /etc/passwd", true)).toBe("");
    expect(resolveImageSrc(`${origin}/local-image?path=%2Ftmp%2Fa.png`, true)).toBe("");

    const relativeLocalImageCandidates = [
      "/local-image?path=%2Ftmp%2Fshot.png",
      "/local-image?path=%2Ftmp%2Fmy%20pic.png&_r=1#section",
      "/local-image?path=%2Ftmp%2Fa.png&_r=1&_r=2&view=thumb#top",
      "./local-image?path=%2Ftmp%2Fshot.png",
      "../local-image?path=%2Ftmp%2Fshot.png#a?b=c",
      "../local-image",
      "./local-image?path=%2Ftmp%2Fshot.png%00",
      "/local-image?path=%2Ftmp%2Fshot.png&x=\ud800",
      "/local-image?path=%2Ftmp%2F\ud800.png",
    ];
    const sameOriginAbsImageCandidates = [
      `${origin}/local-image?path=%2Ftmp%2Fshot.png&_r=3#frag`,
      "//ren.local:5173/local-image?path=%2Ftmp%2Fshot.png#h",
    ];
    const localImageCandidates = [...relativeLocalImageCandidates, ...sameOriginAbsImageCandidates];
    const nonLocalImageCandidates = [
      "/local-video?path=%2Ftmp%2Fclip.mp4#t=1",
      `${origin}/local-video?path=%2Ftmp%2Fclip.mp4`,
      "https://evil.example.com/local-image?path=%2Ftmp%2Fa.png&_r=keep#h",
      "https://evil.example.com/local-video?path=%2Ftmp%2Fa.mp4",
      "\\\\evil.example.com/local-image?path=%2Ftmp%2Fa.png",
      "/\\evil.example.com/local-image?path=%2Ftmp%2Fa.png",
      "",
      "   ",
    ];
    const origins: Array<string | null | undefined> = [
      origin,
      undefined,
      null,
      "null",
      "not-a-url",
    ];
    const invalidAttempts = [
      0,
      -1,
      -3,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const candidate of [...localImageCandidates, ...nonLocalImageCandidates]) {
      const rLocal = resolveImageSrc(candidate, false);
      const rRemote = resolveImageSrc(candidate, true);
      for (const resolved of [rLocal, rRemote]) {
        expect(resolved).not.toMatch(/^\s*(?:javascript|vbscript):/i);
        expect(resolved).not.toMatch(/^\s*data:(?:image\/svg|text\/html)/i);
      }
      expect(rRemote === "" || !isLocalImageUrl(rRemote, origin), `remote leak:${candidate}`).toBe(
        true,
      );

      for (const usedOrigin of origins) {
        const isImg = isLocalImageUrl(candidate, usedOrigin);
        const isVid = isLocalVideoUrl(candidate, usedOrigin);
        expect(isImg && isVid, `${candidate} @ ${String(usedOrigin)}`).toBe(false);

        for (const badAttempt of invalidAttempts) {
          const retried = withImageRetryParam(candidate, badAttempt, usedOrigin);
          expect(retried).toBe(candidate);
          expect(retried).not.toContain("_r=NaN");
          expect(retried).not.toContain("_r=Infinity");
        }
      }
    }

    for (const candidate of nonLocalImageCandidates) {
      for (const usedOrigin of origins) {
        expect(isLocalImageUrl(candidate, usedOrigin)).toBe(false);
        expect(withImageRetryParam(candidate, 2, usedOrigin)).toBe(candidate);
        expect(withMediaViewerImageParam(candidate, usedOrigin)).toBe(candidate);
      }
    }

    for (const candidate of sameOriginAbsImageCandidates) {
      for (const badOrigin of [undefined, null, "null", "not-a-url"] as const) {
        expect(isLocalImageUrl(candidate, badOrigin)).toBe(false);
        expect(withImageRetryParam(candidate, 2, badOrigin)).toBe(candidate);
        expect(withMediaViewerImageParam(candidate, badOrigin)).toBe(candidate);
      }
    }

    const assertLocalImageRewrites = (candidate: string, usedOrigin?: string | null) => {
      const originalParsed = new URL(candidate.trim(), `${origin}/`);
      expect(isLocalImageUrl(candidate, usedOrigin), candidate).toBe(true);
      const mediaViewer = withMediaViewerImageParam(candidate, usedOrigin);
      expect(withMediaViewerImageParam(mediaViewer, usedOrigin)).toBe(mediaViewer);

      const r1 = withImageRetryParam(candidate, 1, usedOrigin);
      const r2 = withImageRetryParam(r1, 2, usedOrigin);
      const r3 = withImageRetryParam(r2, 3, usedOrigin);
      const parsedR3 = new URL(r3, `${origin}/`);
      expect(parsedR3.searchParams.getAll("_r")).toEqual(["3"]);
      expect(parsedR3.searchParams.get("path")).toBe(originalParsed.searchParams.get("path"));
      expect(parsedR3.hash).toBe(originalParsed.hash);

      const stripped = stripImageRetryParam(r3, usedOrigin);
      const parsedStripped = new URL(stripped, `${origin}/`);
      expect(parsedStripped.searchParams.has("_r")).toBe(false);
      expect(parsedStripped.searchParams.get("path")).toBe(originalParsed.searchParams.get("path"));
      expect(parsedStripped.hash).toBe(originalParsed.hash);
    };

    for (const candidate of relativeLocalImageCandidates) {
      for (const usedOrigin of [origin, undefined]) {
        assertLocalImageRewrites(candidate, usedOrigin);
      }
    }
    for (const candidate of sameOriginAbsImageCandidates) {
      assertLocalImageRewrites(candidate, origin);
    }
  });
});

describe("createImageLoad", () => {
  it("runs bounded backoff retries before transitioning to error and cleans up wake listeners on load", () => {
    vi.useFakeTimers();
    const wake = createFakeWake();
    let dispose!: () => void;
    const img = createRoot((d) => {
      dispose = d;
      return createImageLoad({
        src: () => "/local-image?path=%2Ftmp%2Fshot.png",
        wakeSource: wake.wakeSource,
      });
    });

    expect(img.state()).toEqual({ status: "loading", attempt: 0, reloadKey: 0 });
    expect(isImageFetchActive(img.state())).toBe(true);
    expect(wake.count()).toBe(0);

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "retrying", attempt: 1, reloadKey: 0, scheduled: true });
    expect(isImageFetchActive(img.state())).toBe(false);
    expect(wake.count()).toBe(1);

    vi.advanceTimersByTime(IMAGE_RETRY_DELAYS_MS[0] - 1);
    flushSync();
    expect(img.state()).toEqual({ status: "retrying", attempt: 1, reloadKey: 0, scheduled: true });
    vi.advanceTimersByTime(1);
    flushSync();
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 1,
      reloadKey: 1,
      scheduled: false,
    });
    expect(isImageFetchActive(img.state())).toBe(true);

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "retrying", attempt: 2, reloadKey: 1, scheduled: true });
    vi.advanceTimersByTime(IMAGE_RETRY_DELAYS_MS[1]);
    flushSync();
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 2,
      reloadKey: 2,
      scheduled: false,
    });

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "retrying", attempt: 3, reloadKey: 2, scheduled: true });
    vi.advanceTimersByTime(IMAGE_RETRY_DELAYS_MS[2]);
    flushSync();
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 3,
      reloadKey: 3,
      scheduled: false,
    });

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "error", attempt: 3, reloadKey: 3, retryKind: "idle" });
    expect(isImageFetchActive(img.state())).toBe(false);
    expect(wake.count()).toBe(1);

    img.retry();
    flushSync();
    expect(img.state()).toEqual({
      status: "error",
      attempt: 4,
      reloadKey: 4,
      retryKind: "manual",
    });
    expect(isImageFetchActive(img.state())).toBe(true);

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "error", attempt: 4, reloadKey: 4, retryKind: "idle" });

    wake.fire();
    flushSync();
    expect(img.state()).toEqual({ status: "error", attempt: 5, reloadKey: 5, retryKind: "auto" });
    expect(isImageFetchActive(img.state())).toBe(true);

    img.retry();
    flushSync();
    expect(img.state()).toEqual({
      status: "error",
      attempt: 5,
      reloadKey: 5,
      retryKind: "manual",
    });

    img.handleLoad(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "loaded", attempt: 5, reloadKey: 5 });
    expect(wake.count()).toBe(0);

    dispose();
  });

  it("accelerates a pending backoff timer immediately on wake or reconnect", () => {
    vi.useFakeTimers();
    const wake = createFakeWake();
    const [connected, setConnected] = createSignal(false);
    let dispose!: () => void;
    const img = createRoot((d) => {
      dispose = d;
      return createImageLoad({
        src: () => "/local-image?path=%2Ftmp%2Fshot.png",
        connected,
        wakeSource: wake.wakeSource,
      });
    });

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "retrying", attempt: 1, reloadKey: 0, scheduled: true });

    setConnected(true);
    flushSync();
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 1,
      reloadKey: 1,
      scheduled: false,
    });

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "retrying", attempt: 2, reloadKey: 1, scheduled: true });
    wake.fire();
    flushSync();
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 2,
      reloadKey: 2,
      scheduled: false,
    });

    img.handleLoad(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(img.state()).toEqual({ status: "loaded", attempt: 2, reloadKey: 2 });
    expect(wake.count()).toBe(0);

    dispose();
  });

  it("cancels timers and wake listeners on src change and dispose", () => {
    vi.useFakeTimers();
    const wake = createFakeWake();
    const [src, setSrc] = createSignal("/local-image?path=%2Ftmp%2Fa.png");
    let dispose!: () => void;
    const img = createRoot((d) => {
      dispose = d;
      return createImageLoad({ src, wakeSource: wake.wakeSource });
    });

    const frames: string[] = [];
    const stop = createRoot((dispose) => {
      createRenderEffect(
        () => [src(), img.status()] as const,
        ([, status]) => {
          frames.push(status);
        },
      );
      return dispose;
    });
    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(wake.count()).toBe(1);
    frames.length = 0;
    setSrc("/local-image?path=%2Ftmp%2Fb.png");
    flushSync();
    expect(frames).toEqual(["loading"]);
    stop();
    expect(wake.count()).toBe(0);
    expect(img.state()).toEqual({ status: "loading", attempt: 0, reloadKey: 0 });

    vi.advanceTimersByTime(10_000);
    flushSync();
    expect(img.state()).toEqual({ status: "loading", attempt: 0, reloadKey: 0 });

    img.handleError(must(img.imgMountKey() ?? undefined));
    flushSync();
    expect(wake.count()).toBe(1);
    const stateBeforeDispose = img.state();
    dispose();
    expect(wake.count()).toBe(0);

    vi.advanceTimersByTime(10_000);
    flushSync();
    wake.fire();
    flushSync();
    img.retry();
    flushSync();
    expect(img.state()).toEqual(stateBeforeDispose);
  });

  it("strips retry params from media viewer gallery items and context menu image targets", () => {
    const img = {
      src: "/local-image?path=%2Ftmp%2Fa.png&_r=2",
      alt: "Shot",
      closest: () => null,
    } as unknown as HTMLImageElement;
    expect(must(collectMediaViewerGallery(img).items[0]).src).toBe(
      "/local-image?path=%2Ftmp%2Fa.png",
    );

    const scope = {
      parentElement: null,
      textContent: null,
      matches: (s: string) => s === CONTEXT_SCOPE,
      closest: (s: string) => (s === CONTEXT_SCOPE ? scope : null),
      getAttribute: () => null,
    };
    const target = {
      parentElement: scope,
      textContent: null,
      matches: (s: string) => s === IMAGE_TARGET,
      closest: (s: string) => (s === CONTEXT_SCOPE ? scope : null),
      getAttribute: (name: string) =>
        name === "src" ? "/local-image?path=%2Ftmp%2Fa.png&_r=4" : null,
    };
    expect(resolveContextTarget(target, () => undefined)).toEqual({
      kind: "image",
      el: target,
      src: "/local-image?path=%2Ftmp%2Fa.png",
    });
  });

  it("derives host-scoped dimsKey values for remote images and canonicalSrc for local images", () => {
    const keys = createRoot((dispose) => {
      const local = createImageLoad({ src: () => "/local-image?path=%2Ftmp%2Fshot.png&_r=2" });
      const remoteA = createImageLoad({
        src: () => "/tmp/shot.png",
        hostId: () => "srv_a",
      });
      const remoteB = createImageLoad({
        src: () => "/tmp/shot.png",
        hostId: () => "srv_b",
      });
      const res = {
        local: local.dimsKey(),
        remoteA: remoteA.dimsKey(),
        remoteB: remoteB.dimsKey(),
        remoteACanonical: remoteA.canonicalSrc(),
      };
      dispose();
      return res;
    });

    expect(keys.local).toBe("/local-image?path=%2Ftmp%2Fshot.png");
    expect(keys.remoteACanonical).toBe("");
    expect(keys.remoteA).toBe("remote:srv_a\0/tmp/shot.png");
    expect(keys.remoteB).toBe("remote:srv_b\0/tmp/shot.png");
    expect(keys.remoteA).not.toBe(keys.remoteB);
    expect(keys.remoteA).not.toBe(keys.local);
  });
});
