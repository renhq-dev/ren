import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asHostId } from "../../lib/daemon/hostRef";
import { fileBaseName } from "../../lib/links";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { LOCAL_FILE_ORIGIN } from "../../lib/media/filePreview";
import {
  imageFileGallery,
  type ImageFileTarget,
  type MediaViewerItem,
} from "../../lib/media/mediaViewerGallery";
import { must } from "../../test/assert";
import { FakeAnimatable } from "../../test/waapi";
import MediaViewerDialog, { type MediaViewerProps } from "./MediaViewerDialog";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

const saveMedia = vi.hoisted(() => vi.fn(async () => ({ saved: true })));
vi.mock("../../lib/media/saveMedia", () => ({ saveMedia }));

type ReadFile = NonNullable<MediaViewerProps["readFile"]>;

const LOCAL: ImageFileTarget = {
  path: "/Users/me/shots/final chart.png",
  origin: LOCAL_FILE_ORIGIN,
};
const origCreate = URL.createObjectURL;
const origRevoke = URL.revokeObjectURL;
let dispose: (() => void) | null = null;
let live: Set<string>;

beforeEach(() => {
  stubMatchMedia((query) => query.includes("reduce"));
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
  live = new Set();
  let seq = 0;
  URL.createObjectURL = () => {
    const url = `blob:file-${++seq}`;
    live.add(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => void live.delete(url);
  saveMedia.mockClear();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
  document.body.replaceChildren();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const png = { kind: "image", mime: "image/png", bytes: new Uint8Array(8), size: 8 };

function open(file: ImageFileTarget, initial: ReturnType<typeof vi.fn> | null) {
  const [image, setImage] = createSignal<MediaViewerItem | null>(null);
  const [readFile, setReadFile] = createSignal<ReadFile | null>(
    () => initial as unknown as ReadFile | null,
  );
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => (
      <MediaViewerDialog image={image()} readFile={readFile()} onClose={() => setImage(null)} />
    ),
    host,
  );
  const setImageFlushed = (next: MediaViewerItem | null) => {
    setImage(next);
    flush();
  };
  setImageFlushed(must(imageFileGallery(file).items[0], "image item"));
  return {
    setImage: setImageFlushed,
    connect: (next: ReturnType<typeof vi.fn>) => {
      setReadFile(() => next as unknown as ReadFile);
      flush();
    },
  };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const img = () => dialog()!.querySelector<HTMLImageElement>("img[data-active-slide]")!;
const button = (label: string) =>
  dialog()!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const retry = () =>
  [...dialog()!.querySelectorAll("button")].find((el) => el.textContent === "Retry")!;
const shown = () => vi.waitFor(() => expect(img().getAttribute("src")).toMatch(/^blob:/));

describe("MediaViewer for a linked file", () => {
  it("reads the file fresh with the 8 MB limit on every open and drops each blob URL", async () => {
    const readFile = vi.fn(async () => png);
    const { setImage } = open(LOCAL, readFile);
    expect(dialog()!.getAttribute("aria-label")).toBe("final chart.png");
    await shown();
    expect(readFile).toHaveBeenCalledWith(
      "/",
      "/Users/me/shots/final chart.png",
      undefined,
      8 * 1024 * 1024,
      expect.any(Number),
    );
    expect(live.size).toBe(1);

    setImage(null);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(live.size).toBe(0);

    setImage(must(imageFileGallery(LOCAL).items[0], "local image item"));
    await shown();
    expect(readFile).toHaveBeenCalledTimes(2);
    dispose!();
    dispose = null;
    expect(live.size).toBe(0);
  });

  it("drops an image that arrives after the media viewer closed", async () => {
    let finish!: (value: typeof png) => void;
    const { setImage } = open(
      LOCAL,
      vi.fn(() => new Promise((resolve) => (finish = resolve))),
    );
    setImage(null);
    finish(png);
    await Promise.resolve();
    await Promise.resolve();
    expect(live.size).toBe(0);
  });

  it.each([
    ["ENOENT: no such file or directory", "Image not found"],
    ["File is too large to display", "Too large to preview"],
    ["socket hang up", "Couldn't load the image"],
  ])("explains “%s” and loads the image on Retry", async (message, title) => {
    const readFile = vi.fn().mockRejectedValueOnce(new Error(message)).mockResolvedValue(png);
    open(LOCAL, readFile);
    await vi.waitFor(() => expect(dialog()!.textContent).toContain(title));
    expect(isDisabled(button("Save image")!)).toBe(true);
    retry().focus();
    retry().click();
    await shown();
    expect(dialog()!.textContent).not.toContain(title);
    expect(dialog()!.contains(document.activeElement)).toBe(true);
  });

  it("offers Retry when the bytes don't decode, and drops the broken blob URL", async () => {
    const readFile = vi.fn(async () => png);
    open(LOCAL, readFile);
    await shown();
    img().dispatchEvent(new Event("error"));
    flush();
    expect(dialog()!.textContent).toContain("Couldn't show the image");
    expect(live.size).toBe(0);
    retry().click();
    flush();
    await shown();
    expect(live.size).toBe(1);
  });

  it("says the host is offline without reading anywhere else, then loads once it reconnects", async () => {
    const { connect } = open(
      { path: "/home/ml/loss.png", origin: { kind: "remote", hostId: asHostId("gpu") } },
      null,
    );
    await vi.waitFor(() => expect(dialog()!.textContent).toContain("Host is offline"));
    expect(retry()).toBeDefined();
    const readFile = vi.fn(async () => png);
    connect(readFile);
    await shown();
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("saves the shown image under the file's own name", async () => {
    open(
      LOCAL,
      vi.fn(async () => png),
    );
    await shown();
    img().dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(isDisabled(button("Save image")!)).toBe(false));
    const save = button("Save image")!;
    const initialTooltip = save.dataset.tooltip;
    save.focus();
    save.click();
    flush();
    expect(save.dataset.tooltip).toBeUndefined();
    expect(isDisabled(save)).toBe(true);
    expect(save.disabled).toBe(false);
    expect(document.activeElement).toBe(save);
    await vi.waitFor(() =>
      expect(saveMedia).toHaveBeenCalledWith(
        expect.stringMatching(/^blob:/),
        "image",
        "final chart.png",
      ),
    );
    await vi.waitFor(() => expect(save.querySelector('[data-status="done"]')).not.toBeNull());
    expect(save.dataset.tooltip).toBeTruthy();
    expect(save.dataset.tooltip).not.toBe(initialTooltip);
  });

  it("keeps the bytes for a save that is still running when the media viewer closes", async () => {
    let finish!: () => void;
    const { setImage } = open(
      LOCAL,
      vi.fn(async () => png),
    );
    await shown();
    img().dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(isDisabled(button("Save image")!)).toBe(false));
    saveMedia.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve({ saved: true }))),
    );
    button("Save image")!.click();
    setImage(null);
    await vi.waitFor(() => expect(saveMedia).toHaveBeenCalled());
    const [src] = saveMedia.mock.calls[0] as unknown as [string];
    expect([...live]).toEqual([src]);
    finish();
    await vi.waitFor(() => expect(live.size).toBe(0));
  });

  it("drops a Finder failure that arrives after another image opened", async () => {
    let refuse!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise((resolve) => (refuse = resolve))),
    );
    const { setImage } = open(
      LOCAL,
      vi.fn(async () => png),
    );
    const reveal = async () => {
      button("File actions")!.click();
      const item = await vi.waitFor(() => {
        const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
          el.textContent.includes("Reveal in Finder"),
        );
        if (!found) throw new Error("The menu isn't open yet.");
        return found;
      });
      item.click();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    };

    await reveal();
    refuse(new Response("Finder said no", { status: 500 }));
    await vi.waitFor(() => expect(dialog()!.textContent).toContain("Finder said no"));

    vi.mocked(fetch).mockClear();
    await reveal();
    setImage(
      must(
        imageFileGallery({
          path: "/home/ml/loss.png",
          origin: { kind: "remote", hostId: asHostId("gpu") },
        }).items[0],
        "remote image item",
      ),
    );
    refuse(new Response("Finder said no", { status: 500 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dialog()!.textContent).not.toContain("Finder said no");
  });

  it("stays open when a link is reopened while the last close is still fading", async () => {
    stubMatchMedia();
    const motion = new FakeAnimatable();
    const settle = () => {
      [...motion.running].forEach((animation) => animation.finish());
      flush();
    };
    HTMLElement.prototype.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) =>
      motion.animate(frames, options)) as unknown as HTMLElement["animate"];
    const readFile = vi.fn(async () => png);
    const { setImage } = open(LOCAL, readFile);
    await shown();
    img().dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(isDisabled(button("Save image")!)).toBe(false));
    settle();
    setImage(null);
    expect(dialog()!.dataset.closing).toBe("true");
    setImage(must(imageFileGallery({ ...LOCAL }).items[0], "reopened image item"));
    expect(dialog()!.dataset.closing).toBeUndefined();
    expect(dialog()!.hasAttribute("inert")).toBe(false);
    settle();
    expect(dialog()).not.toBeNull();
    await shown();
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(live.size).toBe(1);
  });

  it("shows Mac file actions only for this host's files, and no file details on inline images", () => {
    const read = () => vi.fn(async () => png);
    const { setImage } = open(LOCAL, read());
    expect(button("File actions")).not.toBeNull();
    expect(button(`Copy path ${LOCAL.path}`)).not.toBeNull();
    expect(dialog()!.dataset.hostId).toBe("");

    setImage(
      must(
        imageFileGallery({
          path: "/home/ml/loss.png",
          origin: { kind: "remote", hostId: asHostId("gpu") },
        }).items[0],
        "remote image item",
      ),
    );
    expect(button("File actions")).toBeNull();
    expect(button("Copy path /home/ml/loss.png")).not.toBeNull();
    expect(dialog()!.dataset.hostId).toBe("gpu");

    setImage(
      must(
        imageFileGallery({
          path: "/Users/me/a.png",
          origin: { kind: "unresolved", readHostId: null },
        }).items[0],
        "unresolved image item",
      ),
    );
    expect(button("File actions")).toBeNull();
    expect(dialog()!.dataset.hostId).toBeUndefined();

    setImage({ src: "https://example.test/a.png", alt: "Shot" });
    expect(
      [...dialog()!.querySelectorAll("button")].map((el) => el.getAttribute("aria-label")),
    ).toEqual(["Save image", "Close preview", "Zoom out", "Reset zoom, 100%", "Zoom in"]);
  });
});

describe("MediaViewer for a directory gallery", () => {
  const names = ["a.png", "b.png", "c.png"];

  function openGallery(readFile: ReturnType<typeof vi.fn>) {
    const gallery = () =>
      names.map((name) => must(imageFileGallery({ ...LOCAL, path: `/shots/${name}` }).items[0]));
    const [items, setItems] = createSignal(gallery());
    const host = document.createElement("div");
    document.body.append(host);
    const [image, setImage] = createSignal<MediaViewerItem | null>(null);
    dispose = render(
      () => (
        <MediaViewerDialog
          image={image()}
          items={items()}
          index={0}
          readFile={readFile as unknown as ReadFile}
          onClose={() => setImage(null)}
        />
      ),
      host,
    );
    const show = (next: MediaViewerItem[]) => {
      setItems(next);
      setImage(must(next[0], "first gallery item"));
      flush();
    };
    show(gallery());
    return {
      open: () => show(gallery()),
      close: () => {
        setImage(null);
        flush();
      },
    };
  }

  const slide = (index: number) =>
    dialog()!.querySelector<HTMLImageElement>(`[data-slide-index="${index}"] img`)!;
  const counter = () => dialog()!.querySelector("[data-media-viewer-counter]")!.textContent;
  const press = (key: string) => {
    dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
  };
  const finishLoading = (index: number, width: number, height: number) => {
    const el = slide(index);
    Object.defineProperties(el, {
      complete: { value: true, configurable: true },
      naturalWidth: { value: width, configurable: true },
      naturalHeight: { value: height, configurable: true },
    });
    el.dispatchEvent(new Event("load"));
    flush();
  };
  const track = () => dialog()!.querySelector<HTMLElement>("[data-media-viewer-track]")!;
  const touch = (type: string, x: number, pointerId = 1) => {
    track().parentElement!.dispatchEvent(
      new PointerEvent(type, {
        pointerId,
        pointerType: "touch",
        clientX: x,
        clientY: 300,
        bubbles: true,
      }),
    );
    flush();
  };
  const swipe = (dx: number) => {
    touch("pointerdown", 600);
    touch("pointermove", 600 + dx / 2);
    touch("pointermove", 600 + dx);
    touch("pointerup", 600 + dx);
  };

  it("gives each slide its own bytes and dimensions, and keeps them while moving between slides", async () => {
    const blobs = new Map<string, string>();
    const create = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      blobs.set(url, (blob as Blob).type);
      return url;
    };
    openGallery(
      vi.fn(async (_dir: string, name: string) => ({
        ...png,
        mime: `image/${fileBaseName(name)}`,
      })),
    );
    await vi.waitFor(() => expect(slide(1).getAttribute("src")).toMatch(/^blob:/));
    expect([0, 1].map((index) => blobs.get(slide(index).getAttribute("src")!))).toEqual([
      "image/a.png",
      "image/b.png",
    ]);

    finishLoading(0, 640, 480);
    finishLoading(1, 80, 240);
    await vi.waitFor(() => expect(isDisabled(button("Save image")!)).toBe(false));
    press("ArrowRight");
    expect(counter()).toBe("2 / 3");
    expect(isDisabled(button("Save image")!)).toBe(false);
    expect([0, 1].map((index) => slide(index).style.getPropertyValue("--nw"))).toEqual([
      "640",
      "80",
    ]);
    button("Save image")!.click();
    await vi.waitFor(() =>
      expect(saveMedia).toHaveBeenCalledWith(expect.any(String), "image", "b.png"),
    );
    await vi.waitFor(() => expect(slide(2).getAttribute("src")).toMatch(/^blob:/));
    expect(live.size).toBe(3);
    press("ArrowRight");
    expect(live.size).toBe(2);
  });

  it("explains a sibling that failed to load, blocks saving it, and still moves past it by key or swipe", async () => {
    const readFile = vi.fn(async (_dir: string, name: string) => {
      if (name === "/shots/b.png") throw new Error("File is too large to display");
      return png;
    });
    openGallery(readFile);
    await shown();
    finishLoading(0, 640, 480);
    await vi.waitFor(() => expect(isDisabled(button("Save image")!)).toBe(false));
    expect(dialog()!.textContent).not.toContain("Too large to preview");

    press("ArrowRight");
    await vi.waitFor(() => expect(dialog()!.textContent).toContain("Too large to preview"));
    expect(isDisabled(button("Save image")!)).toBe(true);
    expect(retry()).toBeDefined();

    swipe(-700);
    expect(counter()).toBe("3 / 3");
    expect(dialog()!.textContent).not.toContain("Too large to preview");
    press("ArrowLeft");
    expect(counter()).toBe("2 / 3");
    press("ArrowLeft");
    expect(counter()).toBe("1 / 3");
  });

  it("keeps arrow keys working after leaving a failed image whose Retry had focus", async () => {
    openGallery(
      vi.fn(async (_dir: string, name: string) => {
        if (name === "/shots/a.png") throw new Error("File is too large to display");
        return png;
      }),
    );
    await vi.waitFor(() => expect(dialog()!.textContent).toContain("Too large to preview"));
    retry().focus();
    const pressFocused = () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
      flush();
    };
    pressFocused();
    expect(counter()).toBe("2 / 3");
    pressFocused();
    expect(counter()).toBe("3 / 3");
  });

  it("measures once per carousel drag and flushes the last move on release", () => {
    const frames = stubFrames();
    openGallery(vi.fn(() => new Promise(() => {})));
    const measure = vi.spyOn(track(), "clientWidth", "get");
    vi.spyOn(performance, "now").mockReturnValue(1000);
    touch("pointerdown", 600);
    touch("pointermove", 580);
    touch("pointermove", 550);
    expect(track().style.transform).toBe("");
    frames.flush();
    expect(track().style.transform).toContain("-50px");
    touch("pointermove", 200);
    touch("pointerup", 200);
    expect(counter()).toBe("2 / 3");
    expect(measure).toHaveBeenCalledTimes(1);
    frames.flush();
    expect(track().style.transform).toBe("");
  });

  it("puts the slides back when a second finger lands during a swipe on a loading image", () => {
    const frames = stubFrames();
    openGallery(vi.fn(() => new Promise(() => {})));
    touch("pointerdown", 600);
    touch("pointermove", 400);
    touch("pointermove", 260);
    frames.flush();
    expect(track().style.transform).not.toBe("");
    touch("pointerdown", 700, 2);
    touch("pointerup", 700, 2);
    touch("pointerup", 260);
    expect(track().style.transform).toBe("");
    expect(counter()).toBe("1 / 3");
  });

  it("shows a sibling again after the gallery reopened while that sibling was fading out", async () => {
    stubMatchMedia();
    const motion = new FakeAnimatable();
    HTMLElement.prototype.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) =>
      motion.animate(frames, options)) as unknown as HTMLElement["animate"];
    const mediaViewer = openGallery(vi.fn(async () => png));
    await vi.waitFor(() => expect(slide(1).getAttribute("src")).toMatch(/^blob:/));
    finishLoading(0, 640, 480);
    finishLoading(1, 80, 240);
    await vi.waitFor(() => expect(isDisabled(button("Save image")!)).toBe(false));
    press("ArrowRight");
    mediaViewer.close();
    expect(slide(1).style.opacity).toBe("0");
    mediaViewer.open();
    expect(counter()).toBe("1 / 3");
    await vi.waitFor(() => expect(slide(1).getAttribute("src")).toMatch(/^blob:/));
    press("ArrowRight");
    expect(counter()).toBe("2 / 3");
    expect(slide(1).style.opacity).toBe("");
  });
});
