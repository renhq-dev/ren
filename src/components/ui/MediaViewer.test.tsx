import { createRoot, createRenderEffect, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMediaViewerController } from "../../lib/media/mediaViewerController";
import * as mediaStage from "../../lib/media/mediaViewerStage";
import { LOCAL_FILE_ORIGIN } from "../../lib/media/filePreview";
import type { MediaViewerItem } from "../../lib/media/mediaViewerGallery";
import {
  clearRemoteImageCache,
  loadRemoteImage,
  peekRemoteImage,
  pinRemoteImage,
} from "../../lib/media/remoteMedia";
import { MediaViewer } from "./MediaViewer";
import MediaViewerDialog from "./MediaViewerDialog";
import { FakeAnimatable } from "../../test/waapi";
import { must } from "../../test/assert";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  stubMatchMedia((query) => query.includes("reduce"));
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function thumbnail() {
  const img = document.createElement("img");
  img.src = "https://example.test/shot.png";
  img.alt = "Shot";
  img.getBoundingClientRect = () => new DOMRect(40, 40, 120, 80);
  document.body.append(img);
  return img;
}

describe("MediaViewer loading", () => {
  it("renders controlled slide changes and replacements with the incoming image", () => {
    const [index, setIndex] = createSignal(0);
    const [items, setItems] = createSignal([{ src: "a" }, { src: "b" }]);
    const frames: unknown[] = [];
    dispose = createRoot((stop) => {
      const viewer = createMediaViewerController({
        image: () => items()[index()] ?? null,
        items,
        index,
        onClose: () => {},
      });
      createRenderEffect(
        () => [items()[index()]?.src, viewer.activeItem()?.src, viewer.activeIndex()],
        (frame) => {
          frames.push(frame);
        },
      );
      return stop;
    });
    flush();
    setIndex(1);
    flush();
    setItems([{ src: "c" }]);
    setIndex(0);
    flush();
    expect(frames).toEqual([
      ["a", "a", 0],
      ["b", "b", 1],
      ["c", "c", 0],
    ]);
  });

  it("lets Escape dismiss an image clicked before the media viewer loaded, so it never opens", async () => {
    const source = thumbnail();
    const [image, setImage] = createSignal<MediaViewerItem | null>({
      src: source.src,
      alt: "Shot",
      sourceEl: source,
    });
    const frames = stubFrames();
    const onClose = vi.fn(() => setImage(null));
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => <MediaViewer image={image()} onClose={onClose} />, host);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await import("./MediaViewerDialog");
    frames.flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens an image clicked before the media viewer loaded once it arrives, then closes it", async () => {
    const createStage = vi.spyOn(mediaStage, "createMediaViewerStage");
    const source = thumbnail();
    const [image, setImage] = createSignal<MediaViewerItem | null>({
      src: source.src,
      alt: "Shot",
      sourceEl: source,
    });
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => <MediaViewer image={image()} onClose={() => setImage(null)} />, host);

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const dialog = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Shot"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(source.style.visibility).toBe("hidden");
    const stage = must(createStage.mock.results[0]).value;
    expect(stage.overlayEl()).toBe(dialog);
    expect(stage.backdropEl()?.isConnected).toBe(true);
    expect(stage.trackEl()?.isConnected).toBe(true);
    const measure = vi.spyOn(HTMLDivElement.prototype, "getBoundingClientRect");
    stage.targetRect();
    expect(measure).toHaveBeenCalled();

    setImage(null);
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(source.style.visibility).toBe("");
    expect(stage.overlayEl()).toBeUndefined();
    expect(stage.backdropEl()).toBeUndefined();
    expect(stage.trackEl()).toBeUndefined();
    measure.mockClear();
    stage.targetRect();
    expect(measure).not.toHaveBeenCalled();
  });

  it("pins gallery remote image blob URLs while open so row unmount and cache pressure cannot revoke them", async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => `blob:lb-${++seq}`);
    URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));

    try {
      const readFile = vi.fn(async (dir: string, file: string) => ({
        kind: "image" as const,
        mime: "image/png",
        bytes: new Uint8Array(1024),
        size: 1024,
        path: `${dir}/${file}`,
        modifiedAt: "2026-12-20T00:00:00.000Z",
      }));
      const releaseRowA = pinRemoteImage("srv_1", "/img/a.png");
      const releaseRowB = pinRemoteImage("srv_1", "/img/b.png");
      const urlA = (await loadRemoteImage("srv_1", "/img/a.png", readFile))!;
      const urlB = (await loadRemoteImage("srv_1", "/img/b.png", readFile))!;

      const items: MediaViewerItem[] = [
        { src: urlA, alt: "Shot A" },
        { src: urlB, alt: "Shot B" },
      ];
      const [index, setIndex] = createSignal<number | null>(0);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => (
          <MediaViewer
            image={index() === null ? null : (items[index()!] ?? null)}
            items={items}
            index={index() ?? 0}
            onIndexChange={setIndex}
            onClose={() => setIndex(null)}
          />
        ),
        host,
      );

      await vi.waitFor(() => {
        expect(document.querySelector('[role="dialog"][aria-label="Shot A"]')).not.toBeNull();
      });

      releaseRowA();
      releaseRowB();
      const fillCache = async (prefix: string) => {
        for (let i = 0; i < 64; i++)
          await loadRemoteImage("srv_1", `/img/${prefix}-${i}.png`, readFile);
      };
      await fillCache("open");
      expect(peekRemoteImage("srv_1", "/img/a.png")).toBe(urlA);
      expect(peekRemoteImage("srv_1", "/img/b.png")).toBe(urlB);
      expect(revoked).not.toContain(urlA);
      expect(revoked).not.toContain(urlB);

      setIndex(null);
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());

      await fillCache("closed");
      expect(peekRemoteImage("srv_1", "/img/a.png")).toBeNull();
      expect(peekRemoteImage("srv_1", "/img/b.png")).toBeNull();
      expect(revoked).toEqual(expect.arrayContaining([urlA, urlB]));
    } finally {
      clearRemoteImageCache();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("reuses desktop /local-image URLs and refreshes natural dimensions on load for active and adjacent slides", () => {
    const thumbA = thumbnail();
    thumbA.src = "/local-image?path=%2Ftmp%2FIMG_1.png";
    Object.defineProperty(thumbA, "naturalWidth", { configurable: true, value: 112 });
    Object.defineProperty(thumbA, "naturalHeight", { configurable: true, value: 242 });

    const thumbB = thumbnail();
    thumbB.src = "/local-image?path=%2Ftmp%2FIMG_2.png";
    Object.defineProperty(thumbB, "naturalWidth", { configurable: true, value: 112 });
    Object.defineProperty(thumbB, "naturalHeight", { configurable: true, value: 242 });

    const items: MediaViewerItem[] = [
      { src: "/local-image?path=%2Ftmp%2FIMG_1.png", alt: "Shot 1", sourceEl: thumbA },
      { src: "/local-image?path=%2Ftmp%2FIMG_2.png", alt: "Shot 2", sourceEl: thumbB },
    ];
    const [index, setIndex] = createSignal<number | null>(null);
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <MediaViewerDialog
          image={index() === null ? null : (items[index()!] ?? null)}
          items={items}
          index={index() ?? 0}
          onIndexChange={setIndex}
          onClose={() => setIndex(null)}
        />
      ),
      host,
    );
    setIndex(0);
    flush();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Shot 1"]')!;
    const slide0 = dialog.querySelector<HTMLImageElement>('[data-slide-index="0"] img')!;
    const slide1 = dialog.querySelector<HTMLImageElement>('[data-slide-index="1"] img')!;

    expect(slide0.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2FIMG_1.png");
    expect(slide1.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2FIMG_2.png");
    expect(slide0.style.getPropertyValue("--nw")).toBe("112");
    expect(slide0.style.getPropertyValue("--nh")).toBe("242");

    Object.defineProperty(slide0, "naturalWidth", { configurable: true, value: 1170 });
    Object.defineProperty(slide0, "naturalHeight", { configurable: true, value: 2532 });
    slide0.dispatchEvent(new Event("load"));
    expect(slide0.style.getPropertyValue("--nw")).toBe("1170");
    expect(slide0.style.getPropertyValue("--nh")).toBe("2532");

    Object.defineProperty(slide1, "naturalWidth", { configurable: true, value: 1170 });
    Object.defineProperty(slide1, "naturalHeight", { configurable: true, value: 2532 });
    slide1.dispatchEvent(new Event("load"));
    expect(slide1.style.getPropertyValue("--nw")).toBe("1170");
    expect(slide1.style.getPropertyValue("--nh")).toBe("2532");

    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flush();
    const activeAfterNext = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
    expect(activeAfterNext).toBe(slide1);
    expect(activeAfterNext.style.getPropertyValue("--nw")).toBe("1170");
    expect(activeAfterNext.style.getPropertyValue("--nh")).toBe("2532");
  });

  it("prefers an already-loaded media viewer image's natural dimensions over a smaller thumbnail on open", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPad");
    const origNatW = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
    const origNatH = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight");
    const thumb = thumbnail();
    thumb.src = "/local-image?path=%2Ftmp%2FIMG_3.png";
    Object.defineProperty(thumb, "naturalWidth", { configurable: true, value: 112 });
    Object.defineProperty(thumb, "naturalHeight", { configurable: true, value: 242 });

    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
      configurable: true,
      get() {
        return this.getAttribute("src")?.includes("view=lightbox") ? 1170 : 0;
      },
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", {
      configurable: true,
      get() {
        return this.getAttribute("src")?.includes("view=lightbox") ? 2532 : 0;
      },
    });

    try {
      const [image, setImage] = createSignal<MediaViewerItem | null>(null);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
        host,
      );
      setImage({ src: "/local-image?path=%2Ftmp%2FIMG_3.png", alt: "Shot 3", sourceEl: thumb });
      flush();

      const slide = document.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      expect(slide.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2FIMG_3.png&view=lightbox");
      expect(slide.style.getPropertyValue("--nw")).toBe("1170");
      expect(slide.style.getPropertyValue("--nh")).toBe("2532");
    } finally {
      if (origNatW) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", origNatW);
      else Reflect.deleteProperty(HTMLImageElement.prototype, "naturalWidth");
      if (origNatH) Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", origNatH);
      else Reflect.deleteProperty(HTMLImageElement.prototype, "naturalHeight");
    }
  });

  it.each(["error", "gesturestart"])(
    "finishes closing despite a late %s on a fallback image",
    (event) => {
      stubMatchMedia();
      const motion = new FakeAnimatable();
      const animate = motion.animate.bind(motion);
      Object.defineProperty(HTMLElement.prototype, "animate", {
        configurable: true,
        value: animate,
      });
      try {
        const [image, setImage] = createSignal<MediaViewerItem | null>(null);
        dispose = render(
          () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
          document.body,
        );
        const src = "/local-image?path=/tmp/late.png";
        setImage({ src });
        flush();
        const slide = document.querySelector<HTMLImageElement>("img[data-active-slide]")!;
        slide.dispatchEvent(new Event("error"));
        flush();
        expect(slide.getAttribute("src")).toBe(src);
        setImage(null);
        flush();
        expect(document.querySelector('[data-closing="true"]')).not.toBeNull();
        expect(slide.getAttribute("src")).toBe(src);
        slide.dispatchEvent(new Event(event, { bubbles: true, cancelable: true }));
        for (const animation of motion.running) animation.finish();
        flush();
        expect(document.querySelector('[role="dialog"]')).toBeNull();
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, "animate");
      }
    },
  );

  it("falls back to the original /local-image URL if view=lightbox fails and saves the displayed URL", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
    const fetchMock = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
    );
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    vi.stubGlobal("fetch", fetchMock);
    URL.createObjectURL = vi.fn(() => "blob:save-test");
    URL.revokeObjectURL = vi.fn();

    try {
      const thumb = thumbnail();
      thumb.src = "/local-image?path=%2Ftmp%2FIMG_4.png";
      const [image, setImage] = createSignal<MediaViewerItem | null>(null);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
        host,
      );
      setImage({ src: "/local-image?path=%2Ftmp%2FIMG_4.png", alt: "Shot 4", sourceEl: thumb });
      flush();

      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Shot 4"]')!;
      const slide = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const saveBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Save image"]')!;

      expect(slide.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2FIMG_4.png&view=lightbox");
      saveBtn.click();
      await vi.waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(
          "/local-image?path=%2Ftmp%2FIMG_4.png&view=lightbox",
        ),
      );

      await vi.waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1));
      slide.dispatchEvent(new Event("error"));
      flush();
      expect(slide.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2FIMG_4.png");

      saveBtn.click();
      await vi.waitFor(() =>
        expect(fetchMock).toHaveBeenLastCalledWith("/local-image?path=%2Ftmp%2FIMG_4.png"),
      );
      await vi.waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2));
      expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(2);

      setImage(null);
      flush();
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());

      setImage({ src: "/local-image?path=%2Ftmp%2FIMG_4.png", alt: "Shot 4", sourceEl: thumb });
      flush();
      const reopened = document.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      expect(reopened.getAttribute("src")).toBe(
        "/local-image?path=%2Ftmp%2FIMG_4.png&view=lightbox",
      );
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});

function pointerEvent(
  type: string,
  init: {
    pointerId: number;
    clientX: number;
    clientY: number;
    pointerType?: string;
    button?: number;
  },
): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true });
  return Object.assign(event, {
    pointerId: init.pointerId,
    clientX: init.clientX,
    clientY: init.clientY,
    pointerType: init.pointerType ?? "touch",
    button: init.button ?? 0,
  }) as unknown as PointerEvent;
}

function stubViewportSize(
  stage: HTMLElement,
  img: HTMLImageElement,
  width: number,
  height: number,
) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  Object.defineProperty(stage, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(stage, "clientHeight", { configurable: true, value: height });
  stage.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
  Object.defineProperty(img, "offsetWidth", { configurable: true, value: width });
  Object.defineProperty(img, "offsetHeight", { configurable: true, value: height });
  img.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
}

function parseTransform(transform: string): { x: number; y: number; scale: number } {
  const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)\s*scale\(([-\d.]+)\)/.exec(
    transform,
  );
  return {
    x: Number(match?.[1] ?? Number.NaN),
    y: Number(match?.[2] ?? Number.NaN),
    scale: Number(match?.[3] ?? Number.NaN),
  };
}

describe("MediaViewer gestures", () => {
  it("settles an overscrolled pan axis at its nearest edge instead of flinging to the opposite edge", () => {
    stubMatchMedia();
    const anims: Array<{ onfinish: (() => void) | null; cancel: () => void; currentTime: number }> =
      [];
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value() {
        const anim = { currentTime: 0, onfinish: null as (() => void) | null, cancel() {} };
        anims.push(anim);
        return anim;
      },
    });
    const frames = stubFrames();
    let now = 1000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const [image, setImage] = createSignal<MediaViewerItem | null>(null);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
        host,
      );
      setImage({ src: "https://example.test/pan.png", alt: "Pan" });
      flush();

      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Pan"]')!;
      const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const stage = dialog.querySelector<HTMLElement>("[data-media-viewer-track]")!.parentElement!;
      stubViewportSize(stage, img, 400, 600);

      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 1, clientX: 150, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 2, clientX: 250, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 1, clientX: 125, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 2, clientX: 275, clientY: 300 }),
      );
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 2, clientX: 275, clientY: 300 }));
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 1, clientX: 125, clientY: 300 }));
      expect(parseTransform(img.style.transform).scale).toBeCloseTo(1.5, 4);

      now = 2000;
      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 3, clientX: 200, clientY: 300 }),
      );
      now = 2040;
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 3, clientX: 330, clientY: 300 }),
      );
      now = 2060;
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 3, clientX: 315, clientY: 320 }),
      );
      expect(parseTransform(img.style.transform).x).toBe(0);
      frames.flush();
      expect(parseTransform(img.style.transform).x).toBeCloseTo(108.08, 1);

      now = 2070;
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 3, clientX: 315, clientY: 320 }));

      const settled = parseTransform(img.style.transform);
      expect(settled.x).toBeCloseTo(100, 1);
      expect(settled.y).toBeGreaterThan(20);
    } finally {
      nowSpy.mockRestore();
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

  it("keeps pinches at 1x until reveal, including one whose first finger landed before it", async () => {
    stubMatchMedia();
    const frames = stubFrames();
    const source = thumbnail();
    Object.defineProperty(source, "naturalWidth", { configurable: true, value: 800 });
    Object.defineProperty(source, "naturalHeight", { configurable: true, value: 600 });

    const origComplete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete");
    const origNatW = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
    const origNatH = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalHeight");
    const origDecode = HTMLImageElement.prototype.decode;

    let finishDecode: (() => void) | null = null;
    Object.defineProperty(HTMLImageElement.prototype, "complete", {
      configurable: true,
      get: () => true,
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
      configurable: true,
      get: () => 800,
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", {
      configurable: true,
      get: () => 600,
    });
    HTMLImageElement.prototype.decode = () =>
      new Promise<void>((resolve) => {
        finishDecode = resolve;
      });

    try {
      const [image, setImage] = createSignal<MediaViewerItem | null>(null);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
        host,
      );
      setImage({ src: source.src, alt: "Locked", sourceEl: source });
      flush();

      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Locked"]')!;
      const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const stage = dialog.querySelector<HTMLElement>("[data-media-viewer-track]")!.parentElement!;
      stubViewportSize(stage, img, 400, 600);
      expect(finishDecode).not.toBeNull();

      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 1, clientX: 150, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 2, clientX: 250, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 3, clientX: 200, clientY: 360 }),
      );
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 3, clientX: 200, clientY: 360 }));
      stage.dispatchEvent(pointerEvent("pointermove", { pointerId: 1, clientX: 50, clientY: 300 }));
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 2, clientX: 350, clientY: 300 }),
      );
      frames.flush();

      expect(parseTransform(img.style.transform).scale).toBeCloseTo(1, 4);
      expect(stage.className).not.toContain("stageZoomed");

      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 2, clientX: 350, clientY: 300 }));
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 1, clientX: 50, clientY: 300 }));
      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 6, clientX: 150, clientY: 300 }),
      );
      finishDecode!();
      await Promise.resolve();
      frames.flush();

      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 7, clientX: 250, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 6, clientX: 100, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 7, clientX: 300, clientY: 300 }),
      );
      frames.flush();
      expect(parseTransform(img.style.transform).scale).toBeCloseTo(1, 4);
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 7, clientX: 300, clientY: 300 }));
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 6, clientX: 100, clientY: 300 }));

      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 4, clientX: 150, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 5, clientX: 250, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 4, clientX: 100, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 5, clientX: 300, clientY: 300 }),
      );
      frames.flush();
      expect(parseTransform(img.style.transform).scale).toBeCloseTo(2, 4);
    } finally {
      if (origComplete) Object.defineProperty(HTMLImageElement.prototype, "complete", origComplete);
      else Reflect.deleteProperty(HTMLImageElement.prototype, "complete");
      if (origNatW) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", origNatW);
      else Reflect.deleteProperty(HTMLImageElement.prototype, "naturalWidth");
      if (origNatH) Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", origNatH);
      else Reflect.deleteProperty(HTMLImageElement.prototype, "naturalHeight");
      HTMLImageElement.prototype.decode = origDecode;
    }
  });

  it("zooms around the pointer on WebKit gesture events, which the iPad shell replays for a trackpad pinch", () => {
    const [image, setImage] = createSignal<MediaViewerItem | null>(null);
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
      host,
    );
    setImage({ src: "https://example.test/pinch.png", alt: "Pinch" });
    flush();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Pinch"]')!;
    const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
    const stage = dialog.querySelector<HTMLElement>("[data-media-viewer-track]")!.parentElement!;
    stubViewportSize(stage, img, 400, 600);
    const pinch = (type: string, scale: number) => {
      img.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          scale,
          clientX: 300,
          clientY: 300,
        }),
      );
      flush();
    };

    const measure = vi.spyOn(stage, "getBoundingClientRect");
    const live = dialog.querySelector<HTMLElement>("[data-media-viewer-status]")!;
    const reset = dialog.querySelector<HTMLButtonElement>('button[aria-label^="Reset zoom"]')!;
    pinch("gesturestart", 1);
    pinch("gesturechange", 1.5);
    pinch("gesturechange", 2);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(parseTransform(img.style.transform).scale).toBe(2);
    expect(reset.textContent).toContain("100%");
    expect(live.textContent).toBe("");
    pinch("gestureend", 2);
    expect(reset.textContent).toContain("200%");
    expect(live.textContent).toContain("200%");
    expect(parseTransform(img.style.transform)).toEqual({ x: -100, y: 0, scale: 2 });

    pinch("gesturestart", 1);
    pinch("gesturechange", 0.5);
    expect(parseTransform(img.style.transform).scale).toBe(1);
    window.dispatchEvent(new Event("blur"));
    pinch("gesturechange", 2);
    expect(parseTransform(img.style.transform).scale).toBe(1);
    expect(reset.textContent).toContain("100%");

    vi.useFakeTimers();
    try {
      measure.mockClear();
      const previous = live.textContent;
      for (let i = 0; i < 3; i++) {
        img.dispatchEvent(new WheelEvent("wheel", { bubbles: true, ctrlKey: true, deltaY: -10 }));
      }
      expect(measure).toHaveBeenCalledTimes(1);
      expect(parseTransform(img.style.transform).scale).toBeCloseTo(Math.exp(0.3), 4);
      expect(live.textContent).toBe(previous);
      vi.advanceTimersByTime(200);
      flush();
      expect(reset.textContent).toContain("135%");
      expect(live.textContent).toContain("135%");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pans with arrow keys when zoomed, resets with 0, and exposes prev/next gallery controls", () => {
    const items: MediaViewerItem[] = [
      { src: "https://example.test/one.png", alt: "One" },
      { src: "https://example.test/two.png", alt: "Two" },
    ];
    let currentIndex: number | null = 0;
    const [index, setIndex] = createSignal<number | null>(0);
    const updateIndex = (next: number | null) => {
      currentIndex = next;
      setIndex(next);
    };
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <MediaViewerDialog
          image={index() === null ? null : (items[index()!] ?? null)}
          items={items}
          index={index() ?? 0}
          onIndexChange={updateIndex}
          onClose={() => updateIndex(null)}
        />
      ),
      host,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="One"]')!;
    const img = () => dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
    const stage = dialog.querySelector<HTMLElement>("[data-media-viewer-track]")!.parentElement!;
    stubViewportSize(stage, img(), 400, 600);

    const prevBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Previous image"]')!;
    const nextBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Next image"]')!;
    expect(prevBtn.getAttribute("aria-disabled")).toBe("true");
    expect(nextBtn.getAttribute("aria-disabled")).toBeNull();

    const press = (key: string) => {
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      flush();
    };

    press("+");
    expect(parseTransform(img().style.transform).scale).toBeCloseTo(1.5, 4);

    press("ArrowRight");
    expect(currentIndex).toBe(0);
    expect(parseTransform(img().style.transform).x).toBeCloseTo(-80, 1);

    press("ArrowRight");
    expect(parseTransform(img().style.transform).x).toBeCloseTo(-100, 1);

    press("ArrowDown");
    expect(parseTransform(img().style.transform).y).toBeCloseTo(-80, 1);

    press("ArrowUp");
    expect(parseTransform(img().style.transform).y).toBeCloseTo(0, 1);

    nextBtn.focus();
    nextBtn.click();
    flush();
    expect(currentIndex).toBe(1);
    expect(dialog.getAttribute("aria-label")).toBe("Two");
    expect(parseTransform(img().style.transform).scale).toBeCloseTo(1, 4);
    expect(prevBtn.getAttribute("aria-disabled")).toBeNull();
    expect(nextBtn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(nextBtn);

    press("ArrowLeft");
    expect(currentIndex).toBe(0);
    expect(dialog.getAttribute("aria-label")).toBe("One");

    press("+");
    expect(parseTransform(img().style.transform).scale).toBeCloseTo(1.5, 4);
    press("0");
    expect(parseTransform(img().style.transform).scale).toBeCloseTo(1, 4);
  });

  it("omits prev/next gallery buttons for a single image", () => {
    const [image, setImage] = createSignal<MediaViewerItem | null>(null);
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
      host,
    );
    setImage({ src: "https://example.test/solo.png", alt: "Solo" });
    flush();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Solo"]')!;
    expect(dialog.querySelector('button[aria-label="Previous image"]')).toBeNull();
    expect(dialog.querySelector('button[aria-label="Next image"]')).toBeNull();
  });

  it("pans from the intended zoom destination when ArrowRight interrupts a keyboard zoom spring mid-flight", () => {
    stubMatchMedia();
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value() {
        return {
          currentTime: 90,
          onfinish: null as (() => void) | null,
          cancel() {},
        };
      },
    });
    try {
      const [image, setImage] = createSignal<MediaViewerItem | null>(null);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => <MediaViewerDialog image={image()} onClose={() => setImage(null)} />,
        host,
      );
      setImage({ src: "https://example.test/zoom-pan.png", alt: "ZoomPan" });
      flush();

      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="ZoomPan"]')!;
      const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const stage = dialog.querySelector<HTMLElement>("[data-media-viewer-track]")!.parentElement!;
      stubViewportSize(stage, img, 400, 600);

      const press = (key: string) =>
        dialog.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );

      press("+");
      press("ArrowRight");
      const settled = parseTransform(img.style.transform);
      expect(settled.scale).toBeCloseTo(1.5, 4);
      expect(settled.x).toBeCloseTo(-80, 1);

      press("+");
      press("+");
      press("ArrowLeft");
      const doubleZoomed = parseTransform(img.style.transform);
      expect(doubleZoomed.scale).toBeCloseTo(1.5 * 1.5 * 1.5, 3);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });
});

describe("MediaViewer unified video and mixed galleries", () => {
  it("navigates across mixed image and video slides, pauses on switch or close, saves video, and keeps native video interactions intact", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(new Uint8Array([0, 0, 0, 24]), { headers: { "content-type": "video/mp4" } }),
    );
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    vi.stubGlobal("fetch", fetchMock);
    URL.createObjectURL = vi.fn(() => "blob:save-video");
    URL.revokeObjectURL = vi.fn();

    const readFile = vi.fn();
    const items: MediaViewerItem[] = [
      { kind: "image", src: "https://example.test/one.png", alt: "Shot one" },
      {
        kind: "video",
        src: "/local-video?path=%2FUsers%2Fme%2Fclip.mp4",
        alt: "clip.mp4",
        file: { path: "/Users/me/clip.mp4", origin: LOCAL_FILE_ORIGIN },
      },
    ];
    let currentIndex: number | null = 0;
    const [index, setIndex] = createSignal<number | null>(0);
    const updateIndex = (next: number | null) => {
      currentIndex = next;
      setIndex(next);
    };
    const host = document.createElement("div");
    document.body.append(host);

    try {
      dispose = render(
        () => (
          <MediaViewerDialog
            image={index() === null ? null : (items[index()!] ?? null)}
            items={items}
            index={index() ?? 0}
            readFile={readFile as never}
            onIndexChange={updateIndex}
            onClose={() => updateIndex(null)}
          />
        ),
        host,
      );

      const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(dialog().getAttribute("aria-label")).toBe("Shot one");
      expect(dialog().querySelector("[data-media-viewer-counter]")?.textContent).toBe("1 / 2");
      expect(dialog().querySelector('button[aria-label="Save image"]')).not.toBeNull();
      const adjacentSlide = dialog().querySelector<HTMLElement>('[data-slide-index="1"]')!;
      expect(adjacentSlide.hasAttribute("inert")).toBe(true);
      expect(adjacentSlide.getAttribute("aria-hidden")).toBe("true");
      expect(adjacentSlide.querySelector("video")?.tabIndex).toBe(-1);
      const nextBtn = dialog().querySelector<HTMLButtonElement>('button[aria-label="Next item"]')!;
      expect(nextBtn).not.toBeNull();

      nextBtn.click();
      flush();
      expect(currentIndex).toBe(1);
      expect(dialog().getAttribute("aria-label")).toBe("clip.mp4");
      expect(dialog().querySelector("[data-media-viewer-counter]")?.textContent).toBe("2 / 2");
      expect(readFile).not.toHaveBeenCalled();

      const activeSlide = dialog().querySelector<HTMLElement>('[data-slide-index="1"]')!;
      expect(activeSlide.hasAttribute("inert")).toBe(false);
      expect(activeSlide.getAttribute("aria-hidden")).toBeNull();

      const video = dialog().querySelector<HTMLVideoElement>("video[data-active-slide]")!;
      expect(video).not.toBeNull();
      expect(video.getAttribute("src")).toBe("/local-video?path=%2FUsers%2Fme%2Fclip.mp4");
      expect(video.controls).toBe(true);
      const pauseSpy = vi.spyOn(video, "pause").mockImplementation(() => {});
      pauseSpy.mockClear();
      const play = vi
        .spyOn(video, "play")
        .mockRejectedValue(new DOMException("Paused", "AbortError"));

      const saveVideoBtn = dialog().querySelector<HTMLButtonElement>(
        'button[aria-label="Save video"]',
      )!;
      expect(saveVideoBtn).not.toBeNull();
      saveVideoBtn.click();
      await vi.waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith("/local-video?path=%2FUsers%2Fme%2Fclip.mp4"),
      );
      await vi.waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:save-video"));
      expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();

      video.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 1, clientX: 200, clientY: 200 }),
      );
      video.dispatchEvent(pointerEvent("pointerup", { pointerId: 1, clientX: 200, clientY: 200 }));
      expect(currentIndex).toBe(1);

      video.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
      );
      expect(currentIndex).toBe(1);

      video.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
      expect(currentIndex).toBe(1);

      dialog().dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
      expect(play).toHaveBeenCalledOnce();
      dialog().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
      );
      flush();
      expect(currentIndex).toBe(0);
      expect(pauseSpy).toHaveBeenCalledTimes(1);

      dialog().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
      flush();
      expect(currentIndex).toBe(1);
      const reopenedVideo = dialog().querySelector<HTMLVideoElement>("video[data-active-slide]")!;
      const closePauseSpy = vi.spyOn(reopenedVideo, "pause").mockImplementation(() => {});
      closePauseSpy.mockClear();
      expect(closePauseSpy).not.toHaveBeenCalled();

      dialog().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      flush();
      expect(currentIndex).toBeNull();
      expect(closePauseSpy).toHaveBeenCalled();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it("reveals hidden chrome when navigating from an image with hidden controls onto a video slide", async () => {
    vi.useFakeTimers();
    const items: MediaViewerItem[] = [
      { kind: "image", src: "https://example.test/one.png", alt: "Shot one" },
      { kind: "video", src: "https://example.test/clip.mp4", alt: "clip.mp4" },
    ];
    let currentIndex: number | null = 0;
    const [index, setIndex] = createSignal<number | null>(0);
    const updateIndex = (next: number | null) => {
      currentIndex = next;
      setIndex(next);
    };
    const host = document.createElement("div");
    document.body.append(host);

    try {
      dispose = render(
        () => (
          <MediaViewerDialog
            image={index() === null ? null : (items[index()!] ?? null)}
            items={items}
            index={index() ?? 0}
            onIndexChange={updateIndex}
            onClose={() => updateIndex(null)}
          />
        ),
        host,
      );

      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const stage = dialog.querySelector<HTMLElement>("[data-media-viewer-track]")!.parentElement!;
      stubViewportSize(stage, img, 400, 600);

      const tap = () => {
        stage.dispatchEvent(
          pointerEvent("pointerdown", { pointerId: 1, clientX: 200, clientY: 300 }),
        );
        stage.dispatchEvent(
          pointerEvent("pointerup", { pointerId: 1, clientX: 200, clientY: 300 }),
        );
      };
      tap();
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(350);
      expect(dialog.getAttribute("data-chrome")).toBeNull();
      tap();
      await vi.advanceTimersByTimeAsync(350);
      flush();
      expect(dialog.getAttribute("data-chrome")).toBe("hidden");

      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
      flush();
      expect(currentIndex).toBe(1);
      expect(dialog.getAttribute("data-chrome")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("provides single-pointer zoom-in, zoom-out, and reset-fit controls with polite live status updates", () => {
    const items: MediaViewerItem[] = [
      { kind: "image", src: "https://example.test/one.png", alt: "Shot one" },
      { kind: "video", src: "https://example.test/clip.mp4", alt: "clip.mp4" },
    ];
    const [index, setIndex] = createSignal<number | null>(0);
    const host = document.createElement("div");
    document.body.append(host);

    dispose = render(
      () => (
        <MediaViewerDialog
          image={index() === null ? null : (items[index()!] ?? null)}
          items={items}
          index={index() ?? 0}
          onIndexChange={setIndex}
          onClose={() => setIndex(null)}
        />
      ),
      host,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const status = () => dialog.querySelector<HTMLElement>("[data-media-viewer-status]")!;
    const zoomIn = () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
    const zoomOut = () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]')!;
    const resetZoom = () =>
      dialog.querySelector<HTMLButtonElement>('button[aria-label^="Reset zoom"]')!;

    expect(status().getAttribute("role")).toBe("status");
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(status().textContent).toBe("Image 1 of 2");
    expect(zoomOut().getAttribute("aria-disabled")).toBe("true");
    expect(resetZoom().getAttribute("aria-disabled")).toBe("true");
    expect(resetZoom().textContent).toBe("100%");

    zoomIn().click();
    flush();
    expect(resetZoom().textContent).toBe("150%");
    expect(zoomOut().getAttribute("aria-disabled")).toBeNull();
    expect(resetZoom().getAttribute("aria-disabled")).toBeNull();
    expect(status().textContent).toBe("Zoom 150%");

    resetZoom().click();
    flush();
    expect(resetZoom().textContent).toBe("100%");
    expect(status().textContent).toBe("Zoom reset to fit");

    dialog.querySelector<HTMLButtonElement>('button[aria-label="Next item"]')!.click();
    flush();
    expect(status().textContent).toBe("Video 2 of 2");
    expect(dialog.querySelector('button[aria-label="Zoom in"]')).toBeNull();
  });

  it("renders focus-edge sentinels so forward Tab enters <video controls> and wraps from the end sentinel", () => {
    const items: MediaViewerItem[] = [
      { kind: "video", src: "https://example.test/clip.mp4", alt: "clip.mp4" },
    ];
    const [image, setImage] = createSignal<MediaViewerItem | null>(must(items[0], "video item"));
    const host = document.createElement("div");
    document.body.append(host);
    const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      dispose = render(
        () => (
          <MediaViewerDialog
            image={image()}
            items={items}
            index={0}
            onClose={() => setImage(null)}
          />
        ),
        host,
      );

      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const startEdge = dialog.querySelector<HTMLElement>('[data-focus-edge="start"]');
      const endEdge = dialog.querySelector<HTMLElement>('[data-focus-edge="end"]');
      const video = dialog.querySelector<HTMLVideoElement>("video[data-active-slide]")!;
      expect(startEdge?.tabIndex).toBe(0);
      expect(endEdge?.tabIndex).toBe(0);

      const activeSpy = vi.spyOn(document, "activeElement", "get").mockReturnValue(video);
      const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      document.dispatchEvent(tab);
      activeSpy.mockRestore();
      expect(tab.defaultPrevented).toBe(false);

      endEdge!.focus();
      const firstControl = dialog.querySelector<HTMLElement>('button[aria-label="Save video"]')!;
      expect(document.activeElement).toBe(firstControl);
    } finally {
      if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
    }
  });

  it("commits keyboard zoom immediately without spring animation, guards IME 229, and offers single-pointer zoomed pan", () => {
    stubMatchMedia(() => false);
    const animateSpy = vi.fn(() => ({
      cancel: vi.fn(),
      addEventListener: vi.fn(),
      currentTime: 0,
      onfinish: null,
    }));
    Element.prototype.animate = animateSpy as unknown as typeof Element.prototype.animate;
    const items: MediaViewerItem[] = [
      { kind: "image", src: "https://example.test/one.png", alt: "Shot one" },
      { kind: "image", src: "https://example.test/two.png", alt: "Shot two" },
    ];
    const [index, setIndex] = createSignal<number | null>(0);
    const host = document.createElement("div");
    document.body.append(host);

    try {
      dispose = render(
        () => (
          <MediaViewerDialog
            image={index() === null ? null : (items[index()!] ?? null)}
            items={items}
            index={index() ?? 0}
            onIndexChange={setIndex}
            onClose={() => setIndex(null)}
          />
        ),
        host,
      );

      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const stage = dialog.querySelector<HTMLElement>("[data-media-viewer-track]")!.parentElement!;
      stubViewportSize(stage, img, 800, 600);
      animateSpy.mockClear();

      const imePlus = new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true });
      Object.defineProperty(imePlus, "keyCode", { value: 229 });
      dialog.dispatchEvent(imePlus);
      expect(imePlus.defaultPrevented).toBe(false);
      expect(dialog.querySelector('button[aria-label^="Reset zoom"]')?.textContent).toBe("100%");
      expect(dialog.querySelector('[role="group"][aria-label="Pan"]')).toBeNull();

      const plus = new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true });
      dialog.dispatchEvent(plus);
      flush();
      expect(plus.defaultPrevented).toBe(true);
      expect(dialog.querySelector('button[aria-label^="Reset zoom"]')?.textContent).toBe("150%");
      expect(animateSpy).not.toHaveBeenCalled();

      const panGroup = dialog.querySelector('[role="group"][aria-label="Pan"]');
      expect(panGroup).not.toBeNull();
      const panLeft = dialog.querySelector<HTMLButtonElement>('button[aria-label="Pan left"]')!;
      panLeft.focus();
      panLeft.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      flush();
      expect(img.style.transform).toContain("translate3d(");
      expect(img.style.transform).not.toBe("translate3d(0.00px, 0.00px, 0) scale(1.5000)");

      const zero = new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true });
      panLeft.dispatchEvent(zero);
      flush();
      expect(zero.defaultPrevented).toBe(true);
      expect(dialog.querySelector('button[aria-label^="Reset zoom"]')?.textContent).toBe("100%");
      expect(dialog.querySelector('[role="group"][aria-label="Pan"]')).toBeNull();
      expect(document.activeElement).toBe(dialog);
      expect(animateSpy).not.toHaveBeenCalled();

      const plusAgain = new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(plusAgain);
      flush();
      expect(plusAgain.defaultPrevented).toBe(true);
      expect(dialog.querySelector('button[aria-label^="Reset zoom"]')?.textContent).toBe("150%");
    } finally {
      Reflect.deleteProperty(Element.prototype, "animate");
    }
  });
});
