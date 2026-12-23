import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LightboxImage } from "../../lib/media/lightboxGallery";
import {
  clearRemoteImageCache,
  loadRemoteImage,
  peekRemoteImage,
  pinRemoteImage,
  trimRemoteImageCache,
} from "../../lib/media/remoteMedia";
import { ImageLightbox } from "./ImageLightbox";
import ImageLightboxView from "./ImageLightboxView";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia((query) => query.includes("reduce"));
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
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

describe("ImageLightbox loading", () => {
  it("lets Escape dismiss an image clicked before the lightbox loaded, so it never opens", async () => {
    const source = thumbnail();
    const [image, setImage] = createSignal<LightboxImage | null>({
      src: source.src,
      alt: "Shot",
      sourceEl: source,
    });
    const onClose = vi.fn(() => setImage(null));
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => <ImageLightbox image={image()} onClose={onClose} />, host);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await import("./ImageLightboxView");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens an image clicked before the lightbox loaded once it arrives, then closes it", async () => {
    const source = thumbnail();
    const [image, setImage] = createSignal<LightboxImage | null>({
      src: source.src,
      alt: "Shot",
      sourceEl: source,
    });
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => <ImageLightbox image={image()} onClose={() => setImage(null)} />, host);

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const dialog = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Shot"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(source.style.visibility).toBe("hidden");

    setImage(null);
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(source.style.visibility).toBe("");
  });

  it("pins gallery remote image blob URLs while open so row unmount and trim cannot revoke them", async () => {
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

      const items: LightboxImage[] = [
        { src: urlA, alt: "Shot A" },
        { src: urlB, alt: "Shot B" },
      ];
      const [index, setIndex] = createSignal<number | null>(0);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => (
          <ImageLightbox
            image={index() === null ? null : items[index()!]}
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
      expect(trimRemoteImageCache(0)).toBe(0);
      expect(peekRemoteImage("srv_1", "/img/a.png")).toBe(urlA);
      expect(peekRemoteImage("srv_1", "/img/b.png")).toBe(urlB);
      expect(revoked).toEqual([]);

      setIndex(null);
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());

      expect(trimRemoteImageCache(0)).toBe(2);
      expect(peekRemoteImage("srv_1", "/img/a.png")).toBeNull();
      expect(peekRemoteImage("srv_1", "/img/b.png")).toBeNull();
      expect(revoked).toEqual([urlA, urlB]);
    } finally {
      clearRemoteImageCache();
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

describe("ImageLightbox gestures", () => {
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
    let now = 1000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const [image, setImage] = createSignal<LightboxImage | null>(null);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => <ImageLightboxView image={image()} onClose={() => setImage(null)} />,
        host,
      );
      setImage({ src: "https://example.test/pan.png", alt: "Pan" });

      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Pan"]')!;
      const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const stage = dialog.querySelector<HTMLElement>("[data-lightbox-track]")!.parentElement!;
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
      const [image, setImage] = createSignal<LightboxImage | null>(null);
      const host = document.createElement("div");
      document.body.append(host);
      dispose = render(
        () => <ImageLightboxView image={image()} onClose={() => setImage(null)} />,
        host,
      );
      setImage({ src: source.src, alt: "Locked", sourceEl: source });

      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Locked"]')!;
      const img = dialog.querySelector<HTMLImageElement>("img[data-active-slide]")!;
      const stage = dialog.querySelector<HTMLElement>("[data-lightbox-track]")!.parentElement!;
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

      expect(parseTransform(img.style.transform).scale).toBeCloseTo(1, 4);
      expect(stage.className).not.toContain("stageZoomed");

      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 2, clientX: 350, clientY: 300 }));
      stage.dispatchEvent(pointerEvent("pointerup", { pointerId: 1, clientX: 50, clientY: 300 }));
      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 6, clientX: 150, clientY: 300 }),
      );
      finishDecode!();
      await Promise.resolve();
      await new Promise((resolve) => requestAnimationFrame(resolve));

      stage.dispatchEvent(
        pointerEvent("pointerdown", { pointerId: 7, clientX: 250, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 6, clientX: 100, clientY: 300 }),
      );
      stage.dispatchEvent(
        pointerEvent("pointermove", { pointerId: 7, clientX: 300, clientY: 300 }),
      );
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
});
