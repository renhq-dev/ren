import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cachePreview, forgetPreview, previewCacheKey } from "../../lib/media/filePreview";
import type { DirectoryEntry } from "../../lib/media/directoryPreview";
import { FilePreviewDialog } from "./FilePreviewDialog";
import "./FilePreviewView";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
const numberedText = (count: number, prefix = "line") =>
  Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";
const reader = (content: string, mime = "text/plain", kind: "text" | "binary" = "text") =>
  vi.fn(async () => ({
    kind,
    bytes: kind === "binary" ? new Uint8Array() : new TextEncoder().encode(content),
    mime,
    size: kind === "binary" ? 4096 : content.length,
  }));
const renderDialog = (
  target: Parameters<typeof FilePreviewDialog>[0]["target"],
  readFile: ReturnType<typeof reader>,
) =>
  (dispose = render(
    () => (
      <FilePreviewDialog
        target={target}
        isMobile={false}
        readFile={readFile as unknown as Parameters<typeof FilePreviewDialog>[0]["readFile"]}
        listDirectory={null}
        connected
        onOpenLightbox={() => {}}
        onClose={() => {}}
      />
    ),
    host,
  ));

beforeEach(() => {
  stubMatchMedia();
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

describe("FilePreviewDialog", () => {
  it("hides local actions and /local-video for remote or unresolved-host files, keeping actions for local Mac files", async () => {
    const readText = reader("console.log('remote');\n");
    renderDialog(
      { path: "/home/ml/train.py", line: null, endLine: null, hostId: "srv_gpu", local: false },
      readText,
    );
    await vi.waitFor(() =>
      expect(readText).toHaveBeenCalledWith(
        "/home/ml",
        "train.py",
        undefined,
        expect.any(Number),
        expect.any(Number),
      ),
    );
    expect(document.querySelector('[aria-label="File actions"]')).toBeNull();
    dispose!();
    dispose = null;

    renderDialog(
      { path: "/Users/me/elsewhere.py", line: null, endLine: null, hostId: null, local: false },
      readText,
    );
    expect(document.querySelector('[aria-label="File actions"]')).toBeNull();
    dispose!();
    dispose = null;

    const readVideo = reader("", "video/mp4", "binary");
    renderDialog(
      { path: "/home/ml/demo.mp4", line: null, endLine: null, hostId: "srv_gpu", local: false },
      readVideo,
    );
    await vi.waitFor(() => expect(readVideo).toHaveBeenCalled());
    await vi.waitFor(() => expect(document.body.textContent).toContain("No preview for this file"));
    expect(document.querySelector("video")).toBeNull();
  });

  it("navigates file actions menu with ArrowDown/ArrowUp/Home/End and renders bare plain-text nodes", async () => {
    renderDialog(
      { path: "/Users/me/notes.txt", line: null, endLine: null, hostId: null, local: true },
      reader("first plain line\nsecond plain line\n"),
    );
    await vi.waitFor(() => expect(document.querySelector('[data-line="1"]')).not.toBeNull());
    expect(
      document.querySelector('[data-line="1"]')!.lastElementChild!.querySelectorAll("span"),
    ).toHaveLength(0);

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!;
    trigger.click();
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    trigger.focus();
    press("ArrowDown");
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
    expect(document.activeElement).toBe(items[0]);
    press("ArrowUp");
    expect(document.activeElement).toBe(items.at(-1));
    press("Home");
    expect(document.activeElement).toBe(items[0]);
    press("End");
    expect(document.activeElement).toBe(items.at(-1));
  });

  it("windows files over 1000 lines, keeps row DOM identity on scroll, jumps to deep ranges, and resets scrollLeft on cached switch", async () => {
    const aPath = "/Users/me/cache-a.txt";
    const bPath = "/Users/me/cache-b.txt";
    const aText = numberedText(1200, "alpha");
    const bText = numberedText(1200, "beta");
    cachePreview(previewCacheKey(aPath, null), { text: aText, size: aText.length });
    cachePreview(previewCacheKey(bPath, null), { text: bText, size: bText.length });
    const readFile = vi.fn(async (_dir: string, name: string) => {
      const text = name === "cache-a.txt" ? aText : bText;
      return {
        kind: "text" as const,
        bytes: new TextEncoder().encode(text),
        mime: "text/plain",
        size: text.length,
      };
    });
    const [target, setTarget] = createSignal({
      path: aPath,
      line: 950,
      endLine: 952,
      hostId: null as string | null,
      local: true,
    });
    try {
      dispose = render(
        () => (
          <FilePreviewDialog
            target={target()}
            isMobile={false}
            readFile={readFile as unknown as Parameters<typeof FilePreviewDialog>[0]["readFile"]}
            listDirectory={null}
            connected
            onOpenLightbox={() => {}}
            onClose={() => {}}
          />
        ),
        host,
      );
      await vi.waitFor(() => expect(document.querySelector('[data-line="950"]')).not.toBeNull());
      const scroller = document.querySelector<HTMLElement>('[aria-label="cache-a.txt contents"]')!;
      expect(scroller.getAttribute("data-virtualized")).toBe("true");
      expect(scroller.querySelectorAll("[data-line]").length).toBeLessThan(120);
      expect(scroller.querySelector('[data-line="950"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );
      expect(
        scroller.querySelector('[data-line="949"]')?.getAttribute("data-highlighted"),
      ).toBeNull();
      const row950 = scroller.querySelector('[data-line="950"]')!;
      scroller.scrollTop += 20;
      scroller.scrollLeft = 650;
      scroller.dispatchEvent(new Event("scroll"));
      expect(scroller.querySelector('[data-line="950"]')).toBe(row950);

      setTarget({ path: bPath, line: 950, endLine: 952, hostId: null, local: true });
      await vi.waitFor(() =>
        expect(scroller.getAttribute("aria-label")).toBe("cache-b.txt contents"),
      );
      expect(scroller.scrollLeft).toBe(0);
      expect(scroller.scrollTop).toBeGreaterThan(18000);
      expect(scroller.querySelector('[data-line="950"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );
    } finally {
      forgetPreview(previewCacheKey(aPath, null));
      forgetPreview(previewCacheKey(bPath, null));
    }
  });

  it("keeps <=1000-line files non-virtualized and transitions cleanly when crossing 1001 lines", async () => {
    const path = "/Users/me/grow.txt";
    const initialText = numberedText(1000, "grow");
    const grownText = numberedText(1001, "grow");
    cachePreview(previewCacheKey(path, null), { text: initialText, size: initialText.length });
    let resolveRefresh!: (v: {
      kind: "text";
      bytes: Uint8Array;
      mime: string;
      size: number;
    }) => void;
    const readFile = vi.fn(
      () =>
        new Promise<{ kind: "text"; bytes: Uint8Array; mime: string; size: number }>(
          (r) => (resolveRefresh = r),
        ),
    );
    try {
      dispose = render(
        () => (
          <FilePreviewDialog
            target={{ path, line: 501, endLine: 501, hostId: null, local: true }}
            isMobile={false}
            readFile={readFile as unknown as Parameters<typeof FilePreviewDialog>[0]["readFile"]}
            listDirectory={null}
            connected
            onOpenLightbox={() => {}}
            onClose={() => {}}
          />
        ),
        host,
      );
      await vi.waitFor(() => expect(document.querySelector('[data-line="1000"]')).not.toBeNull());
      const scroller = document.querySelector<HTMLElement>('[aria-label="grow.txt contents"]')!;
      Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
      expect(scroller.getAttribute("data-virtualized")).toBeNull();
      expect(scroller.querySelectorAll("[data-line]").length).toBe(1000);
      scroller.scrollTop = 500 * 20;
      resolveRefresh({
        kind: "text",
        bytes: new TextEncoder().encode(grownText),
        mime: "text/plain",
        size: grownText.length,
      });
      await vi.waitFor(() => expect(scroller.getAttribute("data-virtualized")).toBe("true"));
      expect(scroller.querySelector('[data-line="501"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );
      expect(scroller.querySelector('[data-line="1"]')).toBeNull();
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });
});

describe("FilePreviewDialog directories", () => {
  type DialogProps = Parameters<typeof FilePreviewDialog>[0];
  const entry = (name: string, kind: "file" | "directory" = "file"): DirectoryEntry => ({
    name,
    path: name,
    kind,
    size: 2048,
    modifiedAt: "2026-12-01T00:00:00.000Z",
  });
  const TREE: Record<string, DirectoryEntry[]> = {
    "/Users/me/evidence": [
      entry("shot-10.png"),
      entry("notes.md"),
      entry("shot-2.png"),
      entry("raw", "directory"),
    ],
    "/Users/me/evidence/raw": [entry("deep", "directory"), entry("log.txt")],
    "/Users/me/evidence/raw/deep": [],
  };
  const notFile = () => Promise.reject(new Error("Requested path is not a file"));
  const lister = () =>
    vi.fn(async (cwd: string, _path: string) => {
      if (!TREE[cwd]) throw new Error("Requested path is not a directory");
      return { path: ".", entries: TREE[cwd] };
    });
  const target = (path: string, extra: Partial<NonNullable<DialogProps["target"]>> = {}) => ({
    path,
    line: null,
    endLine: null,
    hostId: null,
    local: true,
    ...extra,
  });
  const mount = (props: Partial<DialogProps> & Pick<DialogProps, "target">) => {
    const calls = {
      readFile: vi.fn(notFile),
      listDirectory: lister(),
      onOpenLightbox: vi.fn(),
      onClose: vi.fn(),
    };
    dispose = render(
      () => <FilePreviewDialog isMobile={false} connected {...calls} {...props} />,
      host,
    );
    return calls;
  };
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>("[data-entry]")];
  const names = () => rows().map((row) => row.dataset.entry);
  const row = (name: string) => rows().find((el) => el.dataset.entry === name)!;
  const title = () => document.querySelector("h2")!.textContent;
  const crumbs = () => [
    ...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Breadcrumb"] button'),
  ];
  const escape = () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );

  it("lists a linked directory after the file read says it isn't a file, and keeps the dead end for special files", async () => {
    const calls = mount({ target: target("/Users/me/evidence") });
    await vi.waitFor(() =>
      expect(names()).toEqual(["raw", "notes.md", "shot-2.png", "shot-10.png"]),
    );
    expect(calls.readFile).toHaveBeenCalledTimes(1);
    expect(calls.listDirectory).toHaveBeenCalledWith("/Users/me/evidence", ".");
    expect(document.body.textContent).toContain("4 items");
    dispose!();
    dispose = null;

    mount({ target: target("/Users/me/pipe") });
    await vi.waitFor(() => expect(document.body.textContent).toContain("Not a file"));
    expect(rows()).toHaveLength(0);
  });

  it("drills through directories and files, steps back with Escape to the row it left, and closes only from the root", async () => {
    const readFile = vi.fn(async () => ({
      kind: "text" as const,
      bytes: new TextEncoder().encode("hello log\n"),
      mime: "text/plain",
      size: 10,
    }));
    const calls = mount({
      target: target("/Users/me/evidence", { kind: "directory" }),
      readFile: readFile as unknown as DialogProps["readFile"],
    });
    await vi.waitFor(() => expect(names()).toContain("raw"));
    expect(readFile).not.toHaveBeenCalled();
    expect(crumbs()).toHaveLength(0);

    row("raw").click();
    await vi.waitFor(() => expect(names()).toEqual(["deep", "log.txt"]));
    expect(crumbs().map((el) => el.textContent)).toEqual(["evidence"]);
    expect(
      document.querySelector('[aria-label="Copy path /Users/me/evidence/raw"]'),
    ).not.toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(crumbs()[0]));

    row("log.txt").click();
    await vi.waitFor(() =>
      expect(document.querySelector('[data-line="1"]')?.textContent).toContain("hello log"),
    );
    expect(readFile).toHaveBeenCalledWith(
      "/Users/me/evidence/raw",
      "log.txt",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );
    expect(crumbs().map((el) => el.textContent)).toEqual(["evidence", "raw"]);

    escape();
    await vi.waitFor(() => expect(names()).toEqual(["deep", "log.txt"]));
    expect(document.activeElement).toBe(row("log.txt"));

    row("deep").click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Empty directory"));
    crumbs()[0].click();
    await vi.waitFor(() => expect(names()).toContain("shot-2.png"));
    expect([title(), crumbs().length, document.activeElement === row("raw")]).toEqual([
      "evidence",
      0,
      true,
    ]);
    expect(calls.onClose).not.toHaveBeenCalled();
    escape();
    expect(calls.onClose).toHaveBeenCalledTimes(1);
    forgetPreview(previewCacheKey("/Users/me/evidence/raw/log.txt", null));
  });

  it("opens an image with its siblings in listed order and keeps the host on every item", async () => {
    const calls = mount({
      target: target("/Users/me/evidence", { kind: "directory", hostId: "srv_gpu", local: false }),
    });
    await vi.waitFor(() => expect(names()).toContain("shot-10.png"));
    row("shot-10.png").click();
    const file = (name: string) => ({
      path: `/Users/me/evidence/${name}`,
      hostId: "srv_gpu",
      local: false,
    });
    expect(calls.onOpenLightbox).toHaveBeenCalledWith({
      items: [
        { src: "", alt: "shot-2.png", file: file("shot-2.png") },
        { src: "", alt: "shot-10.png", file: file("shot-10.png") },
      ],
      index: 1,
    });
    expect(title()).toBe("evidence");
    expect(
      document
        .querySelector('[role="dialog"]')!
        .closest("[data-host-id]")!
        .getAttribute("data-host-id"),
    ).toBe("srv_gpu");
    expect(document.querySelector('[aria-label="File actions"]')).toBeNull();
  });

  it("offers Open in default app for files but not for directories", async () => {
    mount({
      target: target("/Users/me/evidence", { kind: "directory" }),
      readFile: reader("log") as unknown as DialogProps["readFile"],
    });
    await vi.waitFor(() => expect(names()).toContain("notes.md"));
    const menu = () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!.click();
      return [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map(
        (el) => el.textContent,
      );
    };
    expect(menu()).toEqual(["Copy path", "Reveal in Finder"]);
    document.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!.click();
    row("notes.md").click();
    await vi.waitFor(() => expect(document.querySelector('[data-line="1"]')).not.toBeNull());
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    expect(menu()).toEqual(["Copy path", "Reveal in Finder", "Open in default app"]);
    forgetPreview(previewCacheKey("/Users/me/evidence/notes.md", null));
  });

  it("reloads a failed listing after reconnecting and starts over at a new root", async () => {
    const [listDirectory, setListDirectory] = createSignal<DialogProps["listDirectory"]>(null);
    const [root, setRoot] = createSignal(target("/Users/me/evidence", { kind: "directory" }));
    dispose = render(
      () => (
        <FilePreviewDialog
          target={root()}
          isMobile={false}
          readFile={listDirectory() && notFile}
          listDirectory={listDirectory()}
          connected={listDirectory() !== null}
          onOpenLightbox={() => {}}
          onClose={() => {}}
        />
      ),
      host,
    );
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Couldn't load the directory"),
    );
    setListDirectory(() => lister());
    await vi.waitFor(() => expect(names()).toContain("raw"));
    row("raw").click();
    await vi.waitFor(() => expect(names()).toContain("deep"));
    setRoot(target("/Users/me/evidence/raw/deep", { kind: "directory" }));
    await vi.waitFor(() => expect(document.body.textContent).toContain("Empty directory"));
    expect([title(), crumbs().length]).toEqual(["deep", 0]);
  });
});
