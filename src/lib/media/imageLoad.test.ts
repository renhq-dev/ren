import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stripImageRetryParam } from "../platform/edgeContract";
import {
  createImageLoad,
  IMAGE_RETRY_DELAYS_MS,
  imageAltDetail,
  isImageFetchActive,
  isLocalImageUrl,
  isLocalVideoUrl,
  resolveImageSrc,
  withImageRetryParam,
  withLightboxImageParam,
} from "./imageLoad";
import { resolveImageUrl } from "../timeline/imageUrl";
import { collectLightboxGallery } from "./lightboxGallery";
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
});

describe("imageLoad URL helpers", () => {
  it("enforces explicit allowBlob policy across imageLoad and Markdown URL resolvers", () => {
    const blobUrl = "blob:http://127.0.0.1:5173/1234-5678";
    expect(resolveImageSrc(blobUrl, false)).toBe(blobUrl);
    expect(resolveImageSrc(blobUrl, true)).toBe(blobUrl);
    expect(resolveImageUrl(blobUrl, { allowBlob: false })).toBe("");
    expect(resolveImageUrl(blobUrl, { remote: true, allowBlob: false })).toBe("");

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
      expect(withLightboxImageParam(url, "https://ren.local:5173")).toBe(url);
    }
  });

  it("appends view=lightbox only for same-origin /local-image URLs", () => {
    const local = "/local-image?path=%2Ftmp%2Fshot.png";
    expect(withLightboxImageParam("")).toBe("");
    expect(withLightboxImageParam(local)).toBe("/local-image?path=%2Ftmp%2Fshot.png&view=lightbox");
    expect(withLightboxImageParam("/local-image?path=%2Ftmp%2Fshot.png&view=lightbox")).toBe(
      "/local-image?path=%2Ftmp%2Fshot.png&view=lightbox",
    );
    expect(withLightboxImageParam("/local-image?path=%2Ftmp%2Fshot.png#top")).toBe(
      "/local-image?path=%2Ftmp%2Fshot.png&view=lightbox#top",
    );
    expect(
      withLightboxImageParam(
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
    expect(img.state()).toEqual({ status: "retrying", attempt: 1, reloadKey: 0, scheduled: true });
    expect(isImageFetchActive(img.state())).toBe(false);
    expect(wake.count()).toBe(1);

    vi.advanceTimersByTime(IMAGE_RETRY_DELAYS_MS[0] - 1);
    expect(img.state()).toEqual({ status: "retrying", attempt: 1, reloadKey: 0, scheduled: true });
    vi.advanceTimersByTime(1);
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 1,
      reloadKey: 1,
      scheduled: false,
    });
    expect(isImageFetchActive(img.state())).toBe(true);

    img.handleError(must(img.imgMountKey() ?? undefined));
    expect(img.state()).toEqual({ status: "retrying", attempt: 2, reloadKey: 1, scheduled: true });
    vi.advanceTimersByTime(IMAGE_RETRY_DELAYS_MS[1]);
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 2,
      reloadKey: 2,
      scheduled: false,
    });

    img.handleError(must(img.imgMountKey() ?? undefined));
    expect(img.state()).toEqual({ status: "retrying", attempt: 3, reloadKey: 2, scheduled: true });
    vi.advanceTimersByTime(IMAGE_RETRY_DELAYS_MS[2]);
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 3,
      reloadKey: 3,
      scheduled: false,
    });

    img.handleError(must(img.imgMountKey() ?? undefined));
    expect(img.state()).toEqual({ status: "error", attempt: 3, reloadKey: 3, retryKind: "idle" });
    expect(isImageFetchActive(img.state())).toBe(false);
    expect(wake.count()).toBe(1);

    img.retry();
    expect(img.state()).toEqual({
      status: "error",
      attempt: 4,
      reloadKey: 4,
      retryKind: "manual",
    });
    expect(isImageFetchActive(img.state())).toBe(true);

    img.handleError(must(img.imgMountKey() ?? undefined));
    expect(img.state()).toEqual({ status: "error", attempt: 4, reloadKey: 4, retryKind: "idle" });

    wake.fire();
    expect(img.state()).toEqual({ status: "error", attempt: 5, reloadKey: 5, retryKind: "auto" });
    expect(isImageFetchActive(img.state())).toBe(true);

    img.retry();
    expect(img.state()).toEqual({
      status: "error",
      attempt: 5,
      reloadKey: 5,
      retryKind: "manual",
    });

    img.handleLoad(must(img.imgMountKey() ?? undefined));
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
    expect(img.state()).toEqual({ status: "retrying", attempt: 1, reloadKey: 0, scheduled: true });

    setConnected(true);
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 1,
      reloadKey: 1,
      scheduled: false,
    });

    img.handleError(must(img.imgMountKey() ?? undefined));
    expect(img.state()).toEqual({ status: "retrying", attempt: 2, reloadKey: 1, scheduled: true });
    wake.fire();
    expect(img.state()).toEqual({
      status: "retrying",
      attempt: 2,
      reloadKey: 2,
      scheduled: false,
    });

    img.handleLoad(must(img.imgMountKey() ?? undefined));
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

    img.handleError(must(img.imgMountKey() ?? undefined));
    expect(wake.count()).toBe(1);
    setSrc("/local-image?path=%2Ftmp%2Fb.png");
    expect(wake.count()).toBe(0);
    expect(img.state()).toEqual({ status: "loading", attempt: 0, reloadKey: 0 });

    vi.advanceTimersByTime(10_000);
    expect(img.state()).toEqual({ status: "loading", attempt: 0, reloadKey: 0 });

    img.handleError(must(img.imgMountKey() ?? undefined));
    expect(wake.count()).toBe(1);
    const stateBeforeDispose = img.state();
    dispose();
    expect(wake.count()).toBe(0);

    vi.advanceTimersByTime(10_000);
    wake.fire();
    img.retry();
    expect(img.state()).toEqual(stateBeforeDispose);
  });

  it("strips retry params from lightbox gallery items and context menu image targets", () => {
    const img = {
      src: "/local-image?path=%2Ftmp%2Fa.png&_r=2",
      alt: "Shot",
      closest: () => null,
    } as unknown as HTMLImageElement;
    expect(must(collectLightboxGallery(img).items[0]).src).toBe("/local-image?path=%2Ftmp%2Fa.png");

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
});
