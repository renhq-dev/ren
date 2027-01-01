import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../lib/i18n/runtime";
import { PANE_LOADING_DELAY_MS } from "../../lib/pending";
import { IMAGE_RETRY_DELAYS_MS } from "../../lib/media/imageLoad";
import {
  getCachedImageDims,
  resetMediaCachesForTest,
  setCachedImageDims,
} from "../../lib/media/mediaCache";
import { clearRemoteImageCache } from "../../lib/media/remoteMedia";
import { collectMediaViewerGallery, isZoomableImage } from "../../lib/media/mediaViewerGallery";
import { createContentClickHandler } from "../../lib/shell/contentClicks";
import { resolveContextTarget } from "../../lib/interaction/contextMenu";
import { StandaloneImage, StandaloneVideo, UserImage } from "./TimelineMedia";
import { Markdown } from "../shared/Markdown";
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
    flushSync();
    expect(frame.dataset.imageState).toBe("retrying");
    expect(host.textContent).not.toContain("Couldn't load image");
    expect(host.querySelector("img")).toBeNull();

    await vi.advanceTimersByTimeAsync(IMAGE_RETRY_DELAYS_MS[0]);
    const retryImg = host.querySelector("img")!;
    expect(retryImg).not.toBeNull();
    expect(retryImg.getAttribute("src")).toBe(`${baseSrc}&_r=1`);

    setImageDims(retryImg, 640, 360);
    retryImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(frame.dataset.imageState).toBe("loaded");
    expect(retryImg.getAttribute("data-zoomable")).toBe("true");
    expect(isZoomableImage(retryImg)).toBe(true);
    expect(getCachedImageDims(baseSrc)).toEqual({ w: 640, h: 360 });
    expect(getCachedImageDims(`${baseSrc}&_r=1`)).toBeNull();
    expect(collectMediaViewerGallery(retryImg).items[0]?.src).toContain(baseSrc);
    expect(collectMediaViewerGallery(retryImg).items[0]?.src).not.toContain("_r=");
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
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      flushSync();
    }

    expect(host.textContent).toContain("Couldn't load image");
    expect(host.textContent).toContain("Build preview");
    expect(host.querySelector("img")).toBeNull();

    const retryBtn = host.querySelector<HTMLButtonElement>("button")!;
    expect(retryBtn.textContent).toBe("Retry");
    retryBtn.click();
    flushSync();
    expect(retryBtn.getAttribute("aria-busy")).toBe("true");
    const manualImg = host.querySelector("img")!;
    expect(manualImg.getAttribute("src")).toBe(`${baseSrc}&_r=4`);

    manualImg.dispatchEvent(new Event("error"));
    flushSync();
    expect(retryBtn.getAttribute("aria-busy")).toBeNull();
    expect(host.querySelector("img")).toBeNull();

    setConnected(false);
    flushSync();
    setConnected(true);
    flushSync();
    const reconnectImg = host.querySelector("img")!;
    expect(reconnectImg.getAttribute("src")).toBe(`${baseSrc}&_r=5`);
    reconnectImg.dispatchEvent(new Event("error"));
    flushSync();
    expect(host.querySelector("img")).toBeNull();

    window.dispatchEvent(new Event("online"));
    flushSync();
    const onlineImg = host.querySelector("img")!;
    expect(onlineImg.getAttribute("src")).toBe(`${baseSrc}&_r=6`);
    onlineImg.dispatchEvent(new Event("load"));
    flushSync();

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
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      flushSync();
    }

    expect(host.textContent).toContain("Couldn't load image");
    expect(host.querySelector("button")?.textContent).toBe("Retry");
  });

  it("preserves cached dimensions through error state and ignores superseded load events", async () => {
    vi.useFakeTimers();
    const baseSrc = "/local-image?path=%2Ftmp%2Fsized.png";
    setCachedImageDims(baseSrc, 640, 360);

    dispose = render(() => <StandaloneImage src={baseSrc} alt="Sized capture" />, host);
    const frame = host.querySelector<HTMLElement>("[data-image-state]")!;
    expect(frame.style.width).toBe("640px");
    expect(frame.style.aspectRatio).toBe("640 / 360");

    host.querySelector("img")!.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      flushSync();
    }

    expect(frame.dataset.imageState).toBe("error");
    expect(frame.style.width).toBe("640px");
    expect(frame.style.aspectRatio).toBe("640 / 360");

    window.dispatchEvent(new Event("online"));
    flushSync();
    const autoImg = host.querySelector("img")!;
    const retryBtn = host.querySelector<HTMLButtonElement>('[role="status"] button')!;
    retryBtn.click();
    flushSync();
    expect(retryBtn.getAttribute("aria-busy")).toBe("true");
    expect(host.querySelector("img")).toBe(autoImg);

    autoImg.dispatchEvent(new Event("error"));
    flushSync();
    expect(frame.dataset.imageState).toBe("error");
    expect(host.querySelector("img")).toBeNull();
    autoImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(frame.dataset.imageState).toBe("error");
    expect(host.querySelector('img[data-zoomable="true"]')).toBeNull();
  });

  it("recovers on the first reconnect when mounted offline and blocks relative /local-image on remote hosts", async () => {
    vi.useFakeTimers();
    const baseSrc = "/local-image?path=%2Ftmp%2Foffline-first.png";
    const [connected, setConnected] = createSignal(false);

    dispose = render(
      () => <StandaloneImage src={baseSrc} alt="Offline mount" connected={connected()} />,
      host,
    );
    host.querySelector("img")!.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      flushSync();
    }
    expect(host.textContent).toContain("Couldn't load image");

    setConnected(true);
    flushSync();
    const recoveredImg = host.querySelector("img")!;
    expect(recoveredImg).not.toBeNull();
    expect(recoveredImg.getAttribute("src")).toBe(`${baseSrc}&_r=4`);
    recoveredImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(recoveredImg.getAttribute("data-zoomable")).toBe("true");
    dispose();
    dispose = null;

    dispose = render(
      () => (
        <StandaloneImage
          src="./local-image?path=%2Ftmp%2Fsecret.png"
          alt="Blocked relative"
          hostId="srv_gpu"
          readFile={null}
        />
      ),
      host,
    );
    expect(host.querySelector("img")).toBeNull();
    expect(host.innerHTML).not.toContain("local-image");
  });

  it("evicts a corrupt cached remote blob on decode error and recovers when the first reader connects", async () => {
    vi.useFakeTimers();
    let blobCount = 0;
    const createObjectURL = vi.fn(() => `blob:remote-v${++blobCount}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

    const readFileImpl = vi.fn(async () => ({
      kind: "image" as const,
      bytes: new Uint8Array([137, 80, 78, 71]),
      mime: "image/png",
      size: 4,
    }));
    const [reader, setReader] = createSignal<RenDaemonClient["readFile"] | null>(null);

    dispose = render(
      () => (
        <StandaloneImage
          src="/remote/dir/repaired.png"
          alt="Repaired"
          hostId="srv_gpu"
          readFile={reader()}
        />
      ),
      host,
    );

    await vi.advanceTimersByTimeAsync(0);
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(host.textContent).toContain("Couldn't load image");

    setReader(() => readFileImpl as unknown as RenDaemonClient["readFile"]);
    await vi.advanceTimersByTimeAsync(0);
    const firstBlobImg = host.querySelector("img")!;
    expect(firstBlobImg.getAttribute("src")).toBe("blob:remote-v1");

    firstBlobImg.dispatchEvent(new Event("error"));
    flushSync();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:remote-v1");

    host.querySelector<HTMLButtonElement>("button")!.click();
    await vi.advanceTimersByTimeAsync(0);
    const secondBlobImg = host.querySelector("img")!;
    expect(secondBlobImg.getAttribute("src")).toBe("blob:remote-v2");
    expect(readFileImpl).toHaveBeenCalledTimes(2);
    secondBlobImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(secondBlobImg.getAttribute("data-zoomable")).toBe("true");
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
      () => readFileImpl as unknown as RenDaemonClient["readFile"],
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
    flushSync();
    setReader(() => readFileImpl as unknown as RenDaemonClient["readFile"]);
    await vi.advanceTimersByTimeAsync(0);

    const img = host.querySelector("img")!;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("blob:remote-shot");
    img.dispatchEvent(new Event("load"));
    flushSync();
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
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      flushSync();
    }

    const retryBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Retry loading image"]',
    )!;
    expect(retryBtn).not.toBeNull();
    expect(retryBtn.getAttribute("data-tooltip")).toBe("Couldn't load image");
    expect(retryBtn.getAttribute("data-tooltip-detail")).toBe(t("ui.actions.retry"));

    retryBtn.click();
    flushSync();
    const retryImg = host.querySelector("img")!;
    expect(retryImg.getAttribute("src")).toContain("&_r=4");
    retryImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(retryImg.getAttribute("data-zoomable")).toBe("true");
    expect(isZoomableImage(retryImg)).toBe(true);
    expect(host.querySelector('button[aria-label="Retry loading image"]')).toBeNull();
  });
});

describe("Markdown inline images", () => {
  it("recovers inline images across transient failures, streaming patches, and manual Retry without exposing broken images to the media viewer", async () => {
    vi.useFakeTimers();
    const [text, setText] = createSignal("Intro ![Inline shot](/tmp/inline.png) mid");
    const [streaming, setStreaming] = createSignal(true);

    dispose = render(() => <Markdown text={text()} streaming={streaming()} />, host);

    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2Finline.png");
    expect(isZoomableImage(img)).toBe(false);
    expect(resolveContextTarget(img, () => undefined)).toBeNull();

    setText("Intro ![Inline shot](/tmp/inline.png) mid and more streamed words");
    flushSync();
    expect(host.querySelector("img")).toBe(img);
    setStreaming(false);

    img.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      flushSync();
    }

    expect(host.textContent).toContain("Couldn't load image");
    expect(host.textContent).toContain("Inline shot");
    expect(host.querySelector("img")).toBeNull();

    const retryBtn = host.querySelector<HTMLButtonElement>("button")!;
    retryBtn.click();
    flushSync();
    const recovered = host.querySelector("img")!;
    expect(recovered.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2Finline.png&_r=4");
    recovered.dispatchEvent(new Event("load"));
    flushSync();

    expect(host.textContent).not.toContain("Couldn't load image");
    expect(recovered.getAttribute("data-zoomable")).toBe("true");
    expect(isZoomableImage(recovered)).toBe(true);
    expect(collectMediaViewerGallery(recovered).items[0]?.src).toBe(
      `${window.location.origin}/local-image?path=%2Ftmp%2Finline.png`,
    );
  });

  it("blocks relative local-image URLs on remote markdown, preserves authored image dimensions, and blocks clicks on non-loaded linked images", async () => {
    vi.useFakeTimers();
    const clickBubble = vi.fn();
    host.addEventListener("click", clickBubble);

    dispose = render(
      () => (
        <>
          <Markdown text="![Blocked](local-image?path=%2Ftmp%2Fsecret.png)" hostId="srv_gpu" />
          <Markdown
            text={'Streamed <img src="./local-image?path=blockedHtml" alt="Blocked html">'}
            hostId="srv_gpu"
          />
          <Markdown
            blocks={[
              '<p><img src="/local-image?path=%2Ftmp%2Fauthored.png" alt="Sized" width="120" height="80" decoding="async" /></p>',
              '<p><img src="/local-image?path=%2Ftmp%2Fshort.png" alt="Short" height="32" decoding="async" /></p>',
              '<p><button type="button" class="ren-file-link" data-file-path="/tmp/linked.png"><img src="/local-image?path=%2Ftmp%2Flinked.png" alt="Linked" decoding="async" /></button></p>',
            ]}
          />
        </>
      ),
      host,
    );

    expect(host.innerHTML).not.toContain("secret.png");
    expect(host.innerHTML).not.toContain("blockedHtml");
    expect(
      host.querySelectorAll(
        '[data-image-state="error"][role="status"], [data-image-state="error"] [role="status"]',
      ).length,
    ).toBe(2);

    const shortImg = host.querySelector<HTMLImageElement>('img[alt="Short"]')!;
    const shortFrame = shortImg.closest<HTMLElement>("span[data-image-state]")!;
    shortImg.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector<HTMLImageElement>('img[alt="Short"]')?.dispatchEvent(new Event("error"));
      flushSync();
    }
    expect(shortFrame.dataset.imageState).toBe("error");
    expect(shortFrame.style.height).toBe("");

    const sizedImg = host.querySelector<HTMLImageElement>('img[alt="Sized"]')!;
    expect(sizedImg.getAttribute("width")).toBe("120");
    expect(sizedImg.getAttribute("height")).toBe("80");
    setImageDims(sizedImg, 300, 200);
    sizedImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(sizedImg.style.width).toBe("");

    const linkedImg = host.querySelector<HTMLImageElement>('img[alt="Linked"]')!;
    const linkedFrame = linkedImg.closest<HTMLElement>("[data-image-state]")!;
    linkedFrame.click();
    expect(clickBubble).not.toHaveBeenCalled();

    linkedImg.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector<HTMLImageElement>('img[alt="Linked"]')?.dispatchEvent(new Event("error"));
      flushSync();
    }
    const linkedBtn = host.querySelector<HTMLElement>('[data-file-path="/tmp/linked.png"]')!;
    linkedBtn.querySelector<HTMLElement>('[role="status"]')!.click();
    expect(clickBubble).not.toHaveBeenCalled();

    linkedBtn.querySelector<HTMLButtonElement>("button")!.click();
    flushSync();
    const retriedLinked = linkedBtn.querySelector<HTMLImageElement>('img[alt="Linked"]')!;
    expect(retriedLinked).not.toBeNull();
    expect(retriedLinked.getAttribute("src")).toBe("/local-image?path=%2Ftmp%2Flinked.png&_r=4");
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
    flushSync();
    setConnected(true);
    await vi.advanceTimersByTimeAsync(0);

    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("blob:remote-md");
    img.dispatchEvent(new Event("load"));
    flushSync();
    expect(img.getAttribute("data-zoomable")).toBe("true");
    expect(host.textContent).not.toContain("Couldn't load image");
  });

  it("strips remote picture source local-image URLs, hydrates raw HTML remote file paths, and uses a compact retry tile for small reserved frames", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:raw-remote-shot");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

    const readFileImpl = vi.fn(async () => ({
      kind: "image" as const,
      bytes: new Uint8Array([137, 80, 78, 71]),
      mime: "image/png",
      size: 4,
    }));

    setCachedImageDims("/local-image?path=%2Ftmp%2Flogo.png", 140, 44);
    dispose = render(
      () => (
        <>
          <Markdown
            text={
              '<picture><source srcset="./local-image?path=preview"><img src="./local-image?path=fallback" alt="Preview"></picture>'
            }
            hostId="srv_gpu"
          />
          <Markdown
            text={'<img src="/home/dev/shot.png" width="120" alt="Raw remote">'}
            hostId="srv_gpu"
            readFile={readFileImpl as unknown as RenDaemonClient["readFile"]}
          />
          <StandaloneImage src="/local-image?path=%2Ftmp%2Flogo.png" alt="Logo" />
        </>
      ),
      host,
    );

    expect(host.innerHTML).not.toContain("local-image?path=preview");
    expect(host.innerHTML).not.toContain("local-image?path=fallback");
    await vi.advanceTimersByTimeAsync(0);
    const rawRemote = host.querySelector<HTMLImageElement>('img[alt="Raw remote"]')!;
    expect(rawRemote).not.toBeNull();
    expect(rawRemote.getAttribute("src")).toBe("blob:raw-remote-shot");
    expect(rawRemote.getAttribute("width")).toBe("120");
    expect(readFileImpl).toHaveBeenCalledWith(
      "/",
      "/home/dev/shot.png",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );

    const logoImg = host.querySelector<HTMLImageElement>('img[alt="Logo"]')!;
    logoImg.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector<HTMLImageElement>('img[alt="Logo"]')?.dispatchEvent(new Event("error"));
      flushSync();
    }
    const tileBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Retry loading image"]',
    )!;
    expect(tileBtn).not.toBeNull();
    tileBtn.click();
    flushSync();
    expect(host.querySelector<HTMLImageElement>('img[alt="Logo"]')?.getAttribute("src")).toBe(
      "/local-image?path=%2Ftmp%2Flogo.png&_r=4",
    );
  });

  it("renders span-valid small-frame retry tiles in Markdown without leaking link clicks", async () => {
    vi.useFakeTimers();
    const linkClick = vi.fn();
    host.addEventListener("click", linkClick);

    dispose = render(
      () => (
        <>
          <Markdown
            blocks={[
              '<p><a href="https://example.com"><img src="/local-image?path=%2Ftmp%2Fbadge.png" alt="Badge" width="64" height="32" decoding="async" /></a></p>',
            ]}
          />
          <Markdown
            text={'<img src="./local-image?path=secret" alt="Blocked tiny" width="64" height="32">'}
            hostId="srv_gpu"
          />
        </>
      ),
      host,
    );

    const badgeImg = host.querySelector<HTMLImageElement>('img[alt="Badge"]')!;
    const badgeFrame = badgeImg.parentElement!;
    badgeImg.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector<HTMLImageElement>('img[alt="Badge"]')?.dispatchEvent(new Event("error"));
      flushSync();
    }

    expect(badgeFrame.dataset.imageState).toBe("error");
    expect(badgeFrame.dataset.sized).toBe("true");
    expect(badgeFrame.querySelector("div")).toBeNull();

    const retryTile = badgeFrame.querySelector<HTMLButtonElement>("button[data-image-error-tile]")!;
    expect(retryTile).not.toBeNull();
    expect(retryTile.getAttribute("aria-label")).toBe("Retry loading image");
    retryTile.click();
    flushSync();
    expect(linkClick).not.toHaveBeenCalled();
    expect(retryTile.getAttribute("aria-busy")).toBe("true");
    expect(host.querySelector<HTMLImageElement>('img[alt="Badge"]')?.getAttribute("src")).toBe(
      "/local-image?path=%2Ftmp%2Fbadge.png&_r=4",
    );

    const blockedStatus = host.querySelector<HTMLElement>('[role="status"]')!;
    expect(blockedStatus.tagName).toBe("SPAN");
    expect(blockedStatus.textContent).toContain("Blocked tiny");
    expect(blockedStatus.querySelector("button")).toBeNull();
  });

  it("activates unlinked zoomable images via keyboard button while keeping linked Markdown images as links", () => {
    const openMediaViewer = vi.fn();
    const openFilePreview = vi.fn();
    const onContentClick = createContentClickHandler({
      stageHostId: () => null,
      openFilePreview,
      openMediaViewer,
    });
    host.addEventListener("click", (e) => {
      onContentClick(e);
      e.preventDefault();
    });

    dispose = render(
      () => (
        <>
          <StandaloneImage src="/local-image?path=%2Ftmp%2Fsolo.png" alt="Solo shot" />
          <Markdown
            blocks={[
              '<p><img src="/local-image?path=%2Ftmp%2Funlinked.png" alt="Unlinked" decoding="async" /></p>',
              '<p><a href="https://example.com"><img src="/local-image?path=%2Ftmp%2Fext.png" alt="Linked ext" decoding="async" /></a></p>',
            ]}
          />
        </>
      ),
      host,
    );

    const soloImg = host.querySelector<HTMLImageElement>('img[alt="Solo shot"]')!;
    const soloTrigger = soloImg.closest<HTMLButtonElement>("button")!;
    expect(soloTrigger.tabIndex).toBe(-1);
    expect(soloTrigger.disabled).toBe(true);
    soloImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(soloTrigger.tabIndex).toBe(0);
    expect(soloTrigger.disabled).toBe(false);
    expect(soloTrigger.getAttribute("data-zoom-trigger")).toBe("true");
    expect(soloTrigger.getAttribute("aria-label")).toBe("View Solo shot");
    soloTrigger.click();
    flushSync();
    expect(openMediaViewer).toHaveBeenCalledTimes(1);
    expect(openMediaViewer.mock.calls[0]?.[0].items[0]?.sourceEl).toBe(soloImg);

    const unlinkedImg = host.querySelector<HTMLImageElement>('img[alt="Unlinked"]')!;
    unlinkedImg.dispatchEvent(new Event("load"));
    flushSync();
    const unlinkedTrigger = unlinkedImg.closest<HTMLButtonElement>(
      'button[data-zoom-trigger="true"]',
    )!;
    expect(unlinkedTrigger).not.toBeNull();
    unlinkedTrigger.click();
    flushSync();
    expect(openMediaViewer).toHaveBeenCalledTimes(2);
    const secondGallery = openMediaViewer.mock.calls[1]?.[0];
    expect(secondGallery?.items[secondGallery.index]?.sourceEl).toBe(unlinkedImg);
    expect(secondGallery.items).toHaveLength(2);

    const linkedAnchor = host.querySelector<HTMLAnchorElement>('a[href="https://example.com"]')!;
    const linkedImg = linkedAnchor.querySelector<HTMLImageElement>('img[alt="Linked ext"]')!;
    linkedImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(linkedAnchor.querySelector("button")).toBeNull();
    linkedAnchor.click();
    flushSync();
    expect(openMediaViewer).toHaveBeenCalledTimes(2);
  });

  it("renders a bar error layout with Retry for downscaled panoramic images", async () => {
    vi.useFakeTimers();
    const baseSrc = "/local-image?path=%2Ftmp%2Fpanoramic.png";
    setCachedImageDims(baseSrc, 1200, 60);
    dispose = render(() => <StandaloneImage src={baseSrc} alt="Panoramic" />, host);

    host.querySelector("img")!.dispatchEvent(new Event("error"));
    flushSync();
    for (const delay of IMAGE_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
      host.querySelector("img")!.dispatchEvent(new Event("error"));
      flushSync();
    }

    const bar = host.querySelector<HTMLElement>('[data-image-error-layout="bar"]')!;
    expect(bar).not.toBeNull();
    expect(bar.querySelector<HTMLButtonElement>("button")?.textContent).toBe("Retry");
  });

  it("sets proportional --media-ratio on portrait StandaloneImage and StandaloneVideo frames for the shared height cap", () => {
    dispose = render(
      () => (
        <>
          <StandaloneImage src="/local-image?path=%2Ftmp%2Fportrait.png" alt="Portrait capture" />
          <StandaloneVideo src="https://example.com/portrait.mp4" caption="Portrait recording" />
        </>
      ),
      host,
    );

    const img = host.querySelector<HTMLImageElement>('img[alt="Portrait capture"]')!;
    const imgFrame = host.querySelector<HTMLElement>("[data-image-state]")!;
    setImageDims(img, 900, 1600);
    img.dispatchEvent(new Event("load"));
    flushSync();
    expect(Number(imgFrame.style.getPropertyValue("--media-ratio"))).toBeCloseTo(900 / 1600, 4);
    expect(Number(img.style.getPropertyValue("--media-ratio"))).toBeCloseTo(900 / 1600, 4);

    const video = host.querySelector<HTMLVideoElement>("video")!;
    const videoFrame = video.parentElement!;
    Object.defineProperty(video, "videoWidth", { value: 900, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1600, configurable: true });
    video.dispatchEvent(new Event("loadedmetadata"));
    flushSync();
    expect(videoFrame.style.aspectRatio).toBe("900 / 1600");
    expect(Number(videoFrame.style.getPropertyValue("--media-ratio"))).toBeCloseTo(900 / 1600, 4);
  });

  it("captures natural --media-ratio for width-only Markdown portrait images so frames shrink proportionally", () => {
    dispose = render(
      () => (
        <Markdown
          blocks={[
            '<p><img src="/local-image?path=%2Ftmp%2Fwidth-only.png" alt="Width only portrait" width="600" decoding="async" /></p>',
          ]}
        />
      ),
      host,
    );

    const img = host.querySelector<HTMLImageElement>('img[alt="Width only portrait"]')!;
    const frame = img.closest<HTMLElement>("span[data-image-state]")!;
    setImageDims(img, 900, 1600);
    img.dispatchEvent(new Event("load"));
    flushSync();
    expect(Number(frame.style.getPropertyValue("--media-ratio"))).toBeCloseTo(900 / 1600, 4);
    expect(img.getAttribute("width")).toBe("600");
  });

  it("caches and restores natural dimensions for remote StandaloneImage across cache trim and isolates hosts", async () => {
    vi.useFakeTimers();
    let blobSeq = 0;
    const createObjectURL = vi.fn(() => `blob:remote-dims-${++blobSeq}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

    let pendingResolve: ((value: unknown) => void) | null = null;
    const readFileImpl = vi.fn(
      () =>
        new Promise((resolve) => {
          pendingResolve = resolve;
        }),
    );

    dispose = render(
      () => (
        <StandaloneImage
          src="/remote/dir/chart.png"
          alt="Remote chart"
          hostId="srv_alpha"
          readFile={readFileImpl as unknown as RenDaemonClient["readFile"]}
        />
      ),
      host,
    );

    pendingResolve!({
      kind: "image" as const,
      bytes: new Uint8Array([137, 80, 78, 71]),
      mime: "image/png",
      size: 4,
    });
    await vi.advanceTimersByTimeAsync(0);
    const firstImg = host.querySelector("img")!;
    setImageDims(firstImg, 800, 400);
    firstImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(getCachedImageDims("remote:srv_alpha\0/remote/dir/chart.png")).toEqual({
      w: 800,
      h: 400,
    });
    expect(getCachedImageDims("remote:srv_beta\0/remote/dir/chart.png")).toBeNull();

    dispose();
    dispose = null;
    clearRemoteImageCache();

    dispose = render(
      () => (
        <>
          <StandaloneImage
            src="/remote/dir/chart.png"
            alt="Remote chart revisit"
            hostId="srv_alpha"
            readFile={readFileImpl as unknown as RenDaemonClient["readFile"]}
          />
          <StandaloneImage
            src="/remote/dir/chart.png"
            alt="Other host chart"
            hostId="srv_beta"
            readFile={readFileImpl as unknown as RenDaemonClient["readFile"]}
          />
        </>
      ),
      host,
    );

    const frames = host.querySelectorAll<HTMLElement>("[data-image-state]");
    expect(frames[0]?.dataset.imageState).toBe("loading");
    expect(frames[0]?.dataset.sized).toBe("true");
    expect(frames[0]?.style.width).toBe("800px");
    expect(frames[0]?.style.aspectRatio).toBe("800 / 400");

    expect(frames[1]?.dataset.imageState).toBe("loading");
    expect(frames[1]?.dataset.sized).toBeUndefined();
    expect(frames[1]?.style.width).toBe("");
  });

  it("marks standalone frames with data-sized when loaded dims exist before a failure", async () => {
    vi.useFakeTimers();
    dispose = render(
      () => <StandaloneImage src="data:image/png;base64,AAAA" alt="Ephemeral" />,
      host,
    );
    const frame = host.querySelector<HTMLElement>("[data-image-state]")!;
    const img = host.querySelector("img")!;
    expect(frame.dataset.sized).toBeUndefined();
    setImageDims(img, 500, 300);
    img.dispatchEvent(new Event("load"));
    flushSync();
    expect(frame.dataset.sized).toBe("true");
  });

  it("updates StandaloneVideo reserved aspect ratio immediately when src changes", () => {
    setCachedImageDims("https://example.com/wide.mp4", 1920, 1080);
    setCachedImageDims("https://example.com/tall.mp4", 720, 1280);
    const [src, setSrc] = createSignal("https://example.com/wide.mp4");

    dispose = render(() => <StandaloneVideo src={src()} caption="Clip" />, host);
    const videoFrame = host.querySelector("video")!.parentElement!;
    expect(videoFrame.style.aspectRatio).toBe("1920 / 1080");

    setSrc("https://example.com/tall.mp4");
    flushSync();
    expect(videoFrame.style.aspectRatio).toBe("720 / 1280");
    expect(Number(videoFrame.style.getPropertyValue("--media-ratio"))).toBeCloseTo(720 / 1280, 4);
  });
});
