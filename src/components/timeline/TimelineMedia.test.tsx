import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PANE_LOADING_DELAY_MS } from "../../lib/pending";
import { IMAGE_RETRY_DELAYS_MS } from "../../lib/media/imageLoad";
import {
  getCachedImageDims,
  resetMediaCachesForTest,
  setCachedImageDims,
} from "../../lib/media/mediaCache";
import { clearRemoteImageCache } from "../../lib/media/remoteMedia";
import { collectLightboxGallery, isZoomableImage } from "../../lib/media/lightboxGallery";
import { resolveContextTarget } from "../../lib/interaction/contextMenu";
import { StandaloneImage, UserImage } from "./TimelineMedia";
import { Markdown } from "../ui/Markdown";
import type { RenDaemonClient } from "../../lib/daemon/daemon";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  host = document.createElement("div");
  host.setAttribute("data-context-scope", "");
  host.setAttribute("data-timeline-key", "row-1");
  document.body.appendChild(host);
  resetMediaCachesForTest();
  clearRemoteImageCache();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setImageDims(img: HTMLImageElement, w: number, h: number) {
  Object.defineProperty(img, "naturalWidth", { value: w, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: h, configurable: true });
}

describe("StandaloneImage", () => {
  it("delays spinner on initial load, recovers automatically from transient error, and gates zoomable state", async () => {
    vi.useFakeTimers();
    const baseSrc = "/local-image?path=%2Ftmp%2Fshot.png";
    setCachedImageDims(baseSrc, 640, 360);

    dispose = render(() => <StandaloneImage src={baseSrc} alt="Screenshot" />, host);

    const frame = host.querySelector<HTMLElement>("[data-image-state]")!;
    expect(frame.dataset.imageState).toBe("loading");
    expect(frame.style.width).toBe("640px");
    expect(host.querySelector('[role="status"][aria-label="Loading image"]')).toBeNull();

    const firstImg = host.querySelector("img")!;
    expect(firstImg.getAttribute("src")).toBe(baseSrc);
    expect(firstImg.getAttribute("data-zoomable")).toBeNull();
    expect(isZoomableImage(firstImg)).toBe(false);
    expect(resolveContextTarget(firstImg, () => undefined)).toBeNull();

    await vi.advanceTimersByTimeAsync(PANE_LOADING_DELAY_MS);
    expect(host.querySelector('[aria-label="Loading image"]')).not.toBeNull();

    firstImg.dispatchEvent(new Event("error"));
    expect(frame.dataset.imageState).toBe("retrying");
    expect(host.textContent).not.toContain("Couldn't load image");
    expect(host.querySelector("img")).toBeNull();

    await vi.advanceTimersByTimeAsync(IMAGE_RETRY_DELAYS_MS[0]);
    const retryImg = host.querySelector("img")!;
    expect(retryImg).not.toBeNull();
    expect(retryImg.getAttribute("src")).toBe(`${baseSrc}&_r=1`);

    setImageDims(retryImg, 640, 360);
    retryImg.dispatchEvent(new Event("load"));
    expect(frame.dataset.imageState).toBe("loaded");
    expect(retryImg.getAttribute("data-zoomable")).toBe("true");
    expect(isZoomableImage(retryImg)).toBe(true);
    expect(getCachedImageDims(baseSrc)).toEqual({ w: 640, h: 360 });
    expect(getCachedImageDims(`${baseSrc}&_r=1`)).toBeNull();
    expect(collectLightboxGallery(retryImg).items[0].src).toContain(baseSrc);
    expect(collectLightboxGallery(retryImg).items[0].src).not.toContain("_r=");
    expect(resolveContextTarget(retryImg, () => undefined)).toMatchObject({
      kind: "image",
      src: baseSrc,
    });
  });

  it("shows error state after retries exhaust, supports manual Retry with pending state, and recovers on online/reconnect", async () => {
    vi.useFakeTimers();
    const baseSrc = "/local-image?path=%2Ftmp%2Fmissing.png";
    const [connected, setConnected] = createSignal(true);

    dispose = render(
      () => <StandaloneImage src={baseSrc} alt="Build preview" connected={connected()} />,
      host,
    );

    host.querySelector("img")!.dispatchEvent(new Event("error"));
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
    }

    expect(host.textContent).toContain("Couldn't load image");
    expect(host.textContent).toContain("Build preview");
    expect(host.querySelector("img")).toBeNull();

    const retryBtn = host.querySelector<HTMLButtonElement>("button")!;
    expect(retryBtn.textContent).toBe("Retry");
    retryBtn.click();
    expect(retryBtn.getAttribute("aria-busy")).toBe("true");
    const manualImg = host.querySelector("img")!;
    expect(manualImg.getAttribute("src")).toBe(`${baseSrc}&_r=4`);

    manualImg.dispatchEvent(new Event("error"));
    expect(retryBtn.getAttribute("aria-busy")).toBeNull();
    expect(host.querySelector("img")).toBeNull();

    setConnected(false);
    setConnected(true);
    const reconnectImg = host.querySelector("img")!;
    expect(reconnectImg.getAttribute("src")).toBe(`${baseSrc}&_r=5`);
    reconnectImg.dispatchEvent(new Event("error"));
    expect(host.querySelector("img")).toBeNull();

    window.dispatchEvent(new Event("online"));
    const onlineImg = host.querySelector("img")!;
    expect(onlineImg.getAttribute("src")).toBe(`${baseSrc}&_r=6`);
    onlineImg.dispatchEvent(new Event("load"));

    expect(host.textContent).not.toContain("Couldn't load image");
    expect(onlineImg.getAttribute("data-zoomable")).toBe("true");
  });

  it("never mutates query strings on external URLs when retrying", async () => {
    vi.useFakeTimers();
    const externalUrl = "https://cdn.example.com/signed.png?X-Amz-Signature=secret";
    dispose = render(() => <StandaloneImage src={externalUrl} alt="External" />, host);

    const first = host.querySelector("img")!;
    expect(first.getAttribute("src")).toBe(externalUrl);
    first.dispatchEvent(new Event("error"));

    await vi.advanceTimersByTimeAsync(IMAGE_RETRY_DELAYS_MS[0]);
    const second = host.querySelector("img")!;
    expect(second).not.toBe(first);
    expect(second.getAttribute("src")).toBe(externalUrl);
  });

  it("renders compact contain error state and Retry inside bounded containers", async () => {
    vi.useFakeTimers();
    dispose = render(
      () => <StandaloneImage src="/local-image?path=%2Ftmp%2Ftool.png" alt="Tool shot" contain />,
      host,
    );

    host.querySelector("img")!.dispatchEvent(new Event("error"));
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
    }

    expect(host.textContent).toContain("Couldn't load image");
    expect(host.querySelector("button")?.textContent).toBe("Retry");
  });

  it("handles remote-host loading, failure, reconnect recovery, and manual Retry without hitting /local-image", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:remote-shot");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

    let shouldSucceed = false;
    const readFileImpl = vi.fn(async () => {
      if (!shouldSucceed) throw new Error("timeout");
      return {
        kind: "image" as const,
        bytes: new Uint8Array([137, 80, 78, 71]),
        mime: "image/png",
        size: 4,
      };
    });
    const [reader, setReader] = createSignal<RenDaemonClient["readFile"] | null>(
      readFileImpl as unknown as RenDaemonClient["readFile"],
    );

    dispose = render(
      () => (
        <StandaloneImage
          src="/remote/dir/shot.png"
          alt="Remote shot"
          hostId="srv_gpu"
          readFile={reader()}
        />
      ),
      host,
    );

    expect(host.innerHTML).not.toContain("/local-image");
    await vi.advanceTimersByTimeAsync(0);
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }

    expect(host.textContent).toContain("Couldn't load image");
    expect(host.innerHTML).not.toContain("/local-image");

    shouldSucceed = true;
    setReader(null);
    setReader(() => readFileImpl as unknown as RenDaemonClient["readFile"]);
    await vi.advanceTimersByTimeAsync(0);

    const img = host.querySelector("img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("blob:remote-shot");
    img.dispatchEvent(new Event("load"));
    expect(img.getAttribute("data-zoomable")).toBe("true");
    expect(host.textContent).not.toContain("Couldn't load image");
  });
});

describe("UserImage", () => {
  it("shows delayed loading spinner, interactive retry tile on error, and gates zoomability inside selectable user bubbles", async () => {
    vi.useFakeTimers();
    host.setAttribute("data-selectable", "true");
    dispose = render(() => <UserImage path="/tmp/thumb.png" alt="thumb.png" />, host);

    const firstImg = host.querySelector("img")!;
    expect(firstImg.getAttribute("data-zoomable")).toBeNull();
    expect(isZoomableImage(firstImg)).toBe(false);
    expect(resolveContextTarget(firstImg, () => undefined)).toBeNull();

    await vi.advanceTimersByTimeAsync(PANE_LOADING_DELAY_MS);
    expect(host.querySelector('[aria-label="Loading image"]')).not.toBeNull();

    firstImg.dispatchEvent(new Event("error"));
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
    }

    const retryBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Retry loading image"]',
    )!;
    expect(retryBtn).not.toBeNull();
    expect(retryBtn.getAttribute("data-tooltip")).toBe("Couldn't load image");
    expect(retryBtn.getAttribute("data-tooltip-detail")).toBe("Click to retry");

    retryBtn.click();
    const retryImg = host.querySelector("img")!;
    expect(retryImg.getAttribute("src")).toContain("&_r=4");
    retryImg.dispatchEvent(new Event("load"));
    expect(retryImg.getAttribute("data-zoomable")).toBe("true");
    expect(isZoomableImage(retryImg)).toBe(true);
    expect(host.querySelector('button[aria-label="Retry loading image"]')).toBeNull();
  });
});

describe("Markdown inline images", () => {
  it("recovers inline images across transient failures, streaming patches, and manual Retry without exposing broken images to lightbox", async () => {
    vi.useFakeTimers();
    const [text, setText] = createSignal("Intro ![Inline shot](/tmp/inline.png) mid");
    const [streaming, setStreaming] = createSignal(true);

    dispose = render(() => <Markdown text={text()} streaming={streaming()} />, host);

    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2Finline.png");
    expect(isZoomableImage(img)).toBe(false);
    expect(resolveContextTarget(img, () => undefined)).toBeNull();

    setText("Intro ![Inline shot](/tmp/inline.png) mid and more streamed words");
    expect(host.querySelector("img")).toBe(img);
    setStreaming(false);

    img.dispatchEvent(new Event("error"));
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
    }

    expect(host.textContent).toContain("Couldn't load image");
    expect(host.textContent).toContain("Inline shot");
    expect(host.querySelector("img")).toBeNull();

    const retryBtn = host.querySelector<HTMLButtonElement>("button")!;
    retryBtn.click();
    const recovered = host.querySelector("img")!;
    expect(recovered.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2Finline.png&_r=4");
    recovered.dispatchEvent(new Event("load"));

    expect(host.textContent).not.toContain("Couldn't load image");
    expect(recovered.getAttribute("data-zoomable")).toBe("true");
    expect(isZoomableImage(recovered)).toBe(true);
    expect(collectLightboxGallery(recovered).items[0].src).toBe(
      `${window.location.origin}/local-image?path=%2Ftmp%2Finline.png`,
    );
  });

  it("recovers failed remote markdown images on reconnect without hitting /local-image", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:remote-md");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

    let ok = false;
    const readFileImpl = vi.fn(async () => {
      if (!ok) throw new Error("offline");
      return {
        kind: "image" as const,
        bytes: new Uint8Array([137, 80, 78, 71]),
        mime: "image/png",
        size: 4,
      };
    });
    const [connected, setConnected] = createSignal(true);

    dispose = render(
      () => (
        <Markdown
          text="![Remote md](/remote/pic.png)"
          hostId="srv_gpu"
          readFile={readFileImpl as unknown as RenDaemonClient["readFile"]}
          connected={connected()}
        />
      ),
      host,
    );

    expect(host.innerHTML).not.toContain("/local-image");
    await vi.advanceTimersByTimeAsync(0);
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(host.textContent).toContain("Couldn't load image");

    ok = true;
    setConnected(false);
    setConnected(true);
    await vi.advanceTimersByTimeAsync(0);

    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("blob:remote-md");
    img.dispatchEvent(new Event("load"));
    expect(img.getAttribute("data-zoomable")).toBe("true");
    expect(host.textContent).not.toContain("Couldn't load image");
  });
});
