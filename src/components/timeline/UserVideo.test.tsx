import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createContentClickHandler } from "../../lib/shell/contentClicks";
import { TimelineRow } from "./TimelineRow";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

function renderUserMessage(options: {
  fileName: string;
  path?: string;
  size?: number;
  hostId?: string | null;
  withImage?: boolean;
}) {
  const host = document.createElement("div");
  host.setAttribute("data-host-id", options.hostId ?? "");
  document.body.append(host);
  dispose = render(
    () => (
      <TimelineRow
        hostId={options.hostId}
        item={{
          key: "m1",
          type: "user_message",
          text: "",
          messageId: "m1",
          ...(options.withImage
            ? {
                images: [
                  { id: "img-1", path: "https://example.com/shot.png", fileName: "shot.png" },
                ],
              }
            : {}),
          files: [
            {
              id: "clip",
              path: options.path ?? "https://example.com/clip.mp4",
              fileName: options.fileName,
              ...(options.size !== undefined ? { size: options.size } : {}),
              kind: "video",
            },
          ],
        }}
      />
    ),
    host,
  );
  return host;
}

describe("an attached user video", () => {
  it("renders a compact media tile with tooltip metadata and no inline player controls or Save button", () => {
    const host = renderUserMessage({
      fileName: "demo.mp4",
      path: "/Users/me/.ren-daemon/uploads/demo.mp4",
      size: 1_572_864,
    });
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Play demo.mp4"]')!;
    expect(trigger).not.toBeNull();
    expect(trigger.dataset.tooltip).toBe("demo.mp4");
    expect(trigger.dataset.tooltipDetail).toBe("1.5 MB");
    expect(trigger.dataset.mediaViewerVideoSrc).toBe(
      "/local-video?path=%2FUsers%2Fme%2F.ren-daemon%2Fuploads%2Fdemo.mp4",
    );
    expect(trigger.dataset.mediaViewerVideoPath).toBe("/Users/me/.ren-daemon/uploads/demo.mp4");
    expect(host.querySelector("figcaption")).toBeNull();
    expect(host.querySelector("video[controls]")).toBeNull();
    expect(host.querySelector('button[aria-label^="Save"]')).toBeNull();
    const preview = trigger.querySelector("video")!;
    expect(preview.muted).toBe(true);
    expect(preview.getAttribute("aria-hidden")).toBe("true");
  });

  it("falls back to Play video when unnamed and opens a unified mixed gallery with UserImage", () => {
    const openMediaViewer = vi.fn();
    const openFilePreview = vi.fn();
    const onContentClick = createContentClickHandler({
      stageHostId: () => null,
      openFilePreview,
      openMediaViewer,
    });
    const host = renderUserMessage({ fileName: "", withImage: true });
    host.addEventListener("click", onContentClick);

    const img = host.querySelector<HTMLImageElement>("img")!;
    img.dispatchEvent(new Event("load"));
    flushSync();

    const videoTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="Play video"]')!;
    expect(videoTrigger).not.toBeNull();
    expect(videoTrigger.dataset.tooltip).toBe("Play video");

    videoTrigger.click();
    flushSync();
    expect(openMediaViewer).toHaveBeenCalledTimes(1);
    const gallery = openMediaViewer.mock.calls[0]?.[0];
    expect(gallery?.index).toBe(1);
    expect(gallery.items).toHaveLength(2);
    expect(gallery.items[0]).toMatchObject({
      kind: "image",
      src: "https://example.com/shot.png",
      alt: "shot.png",
    });
    expect(gallery.items[1]).toMatchObject({
      kind: "video",
      src: "https://example.com/clip.mp4",
    });
    expect(openFilePreview).not.toHaveBeenCalled();
  });

  it("falls back to a non-playable file chip for remote /local-video paths", () => {
    const host = renderUserMessage({
      fileName: "remote.mp4",
      path: "/Users/remote/remote.mp4",
      hostId: "srv_gpu",
    });
    expect(host.querySelector("[data-media-viewer-video-src]")).toBeNull();
    expect(host.querySelector("video")).toBeNull();
    const chip = host.querySelector<HTMLButtonElement>(
      'button[data-file-path="/Users/remote/remote.mp4"]',
    );
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("remote.mp4");
  });
});
