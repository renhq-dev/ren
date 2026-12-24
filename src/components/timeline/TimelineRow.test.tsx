import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { resetMediaCachesForTest } from "../../lib/media/mediaCache";
import { clearRemoteImageCache } from "../../lib/media/remoteMedia";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { TimelineRow } from "./TimelineRow";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  resetMediaCachesForTest();
  clearRemoteImageCache();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TimelineRow user images", () => {
  it("preserves mounted UserImage DOM elements across item reference replacement including duplicate paths", () => {
    const initial: TimelineItem = {
      key: "user:c1",
      type: "user_message",
      text: "Check these",
      clientMessageId: "c1",
      images: [
        { id: "opt-1", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a.png" },
        { id: "opt-2", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a-dup.png" },
        { id: "opt-3", path: "/local-image?path=%2Ftmp%2Fb.png", fileName: "b.png" },
      ],
    };
    const [item, setItem] = createSignal<TimelineItem>(initial);

    dispose = render(() => <TimelineRow item={item()} />, host);

    const beforeImgs = [...host.querySelectorAll<HTMLImageElement>("img")];
    expect(beforeImgs).toHaveLength(3);
    for (const img of beforeImgs) {
      img.dispatchEvent(new Event("load"));
    }
    expect(beforeImgs.map((img) => img.dataset.imageState)).toEqual(["loaded", "loaded", "loaded"]);
    expect(beforeImgs.map((img) => img.alt)).toEqual(["a.png", "a-dup.png", "b.png"]);

    setItem({
      ...initial,
      messageId: "srv-1",
      images: [
        { id: "srv-img-1", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a.png" },
        { id: "srv-img-2", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a-dup.png" },
        { id: "srv-img-3", path: "/local-image?path=%2Ftmp%2Fb.png", fileName: "b.png" },
      ],
    });

    const afterImgs = [...host.querySelectorAll<HTMLImageElement>("img")];
    expect(afterImgs).toHaveLength(3);
    expect(afterImgs[0]).toBe(beforeImgs[0]);
    expect(afterImgs[1]).toBe(beforeImgs[1]);
    expect(afterImgs[2]).toBe(beforeImgs[2]);
    expect(afterImgs.map((img) => img.dataset.imageState)).toEqual(["loaded", "loaded", "loaded"]);
  });

  it("preserves remote hostId image state without re-reading the file on item replacement", async () => {
    const createObjectURL = vi.fn(() => "blob:remote-user-shot");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

    const readFile = vi.fn(async () => ({
      kind: "image" as const,
      bytes: new Uint8Array([137, 80, 78, 71]),
      mime: "image/png",
      size: 4,
    }));
    const client = { readFile } as unknown as RenDaemonClient;
    const initial: TimelineItem = {
      key: "user:r1",
      type: "user_message",
      text: "",
      images: [{ id: "img-1", path: "/remote/shot.png", fileName: "shot.png" }],
    };
    const [item, setItem] = createSignal<TimelineItem>(initial);

    dispose = render(
      () => <TimelineRow item={item()} hostId="peer-1" client={client} connected />,
      host,
    );

    await vi.waitFor(() => {
      const img = host.querySelector<HTMLImageElement>("img");
      expect(img?.getAttribute("src")).toBe("blob:remote-user-shot");
    });
    const beforeImg = host.querySelector<HTMLImageElement>("img")!;
    beforeImg.dispatchEvent(new Event("load"));
    expect(readFile).toHaveBeenCalledTimes(1);

    setItem({
      ...initial,
      messageId: "srv-r1",
      images: [{ id: "img-1", path: "/remote/shot.png", fileName: "shot.png" }],
    });

    const afterImg = host.querySelector<HTMLImageElement>("img")!;
    expect(afterImg).toBe(beforeImg);
    expect(afterImg.dataset.imageState).toBe("loaded");
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(host.innerHTML).not.toContain("/local-image");
  });
});
