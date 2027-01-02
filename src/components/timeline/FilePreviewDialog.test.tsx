import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { asHostId } from "../../lib/daemon/hostRef";
import {
  cachePreview,
  forgetPreview,
  LOCAL_FILE_ORIGIN,
  MAX_HIGHLIGHT_BYTES,
  previewCacheKey,
  type FilePreviewTarget,
} from "../../lib/media/filePreview";
import { clearRemoteImageCache } from "../../lib/media/remoteMedia";
import type { DirectoryEntry } from "../../lib/media/directoryPreview";
import { FilePreviewDialog } from "./FilePreviewDialog";
import "./FilePreviewView";
import { stubMatchMedia } from "../../test/domStubs";

type DialogProps = Parameters<typeof FilePreviewDialog>[0];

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
      <HostRuntimeContext
        value={{ ...defaultHostRuntime, hostLabel: (id) => (id === "srv_gpu" ? "GPU Box" : null) }}
      >
        <FilePreviewDialog
          target={target}
          isMobile={false}
          readFile={readFile as unknown as Parameters<typeof FilePreviewDialog>[0]["readFile"]}
          listDirectory={null}
          connected
          onOpenMediaViewer={() => {}}
          onClose={() => {}}
        />
      </HostRuntimeContext>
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
  it("hides local actions for remote or unresolved-host files", async () => {
    const readText = reader("console.log('remote');\n");
    renderDialog(
      {
        path: "/home/ml/train.py",
        line: null,
        endLine: null,
        origin: { kind: "remote", hostId: asHostId("srv_gpu") },
      },
      readText,
    );
    await vi.waitFor(() =>
      expect(readText).toHaveBeenCalledWith(
        "/",
        "/home/ml/train.py",
        undefined,
        expect.any(Number),
        expect.any(Number),
      ),
    );
    expect(document.querySelector('[aria-label="File actions"]')).toBeNull();
    expect(document.querySelector("[data-host-tag]")?.textContent).toBe("GPU Box");
    dispose!();
    dispose = null;

    renderDialog(
      {
        path: "/Users/me/elsewhere.py",
        line: null,
        endLine: null,
        origin: { kind: "unresolved", readHostId: null },
      },
      readText,
    );
    expect(document.querySelector('[aria-label="File actions"]')).toBeNull();
    dispose!();
    dispose = null;
  });

  it("plays peer video blobs and revokes each URL on target change and close", async () => {
    const createObjectURL = vi.fn((blob: Blob) => `blob:${blob.type}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = revokeObjectURL;
      },
    );
    const readFile = vi.fn<NonNullable<DialogProps["readFile"]>>(async (_cwd, path) => ({
      path,
      kind: "binary",
      mime: path.endsWith(".mov") ? "application/octet-stream" : "video/mp4",
      bytes: new Uint8Array(32),
      size: 32,
      modifiedAt: "",
    }));
    const targetFor = (path: string): FilePreviewTarget => ({
      path,
      line: null,
      endLine: null,
      origin: { kind: "remote", hostId: asHostId("srv_gpu") },
    });
    const [target, setTarget] = createSignal<FilePreviewTarget | null>(
      targetFor("/home/ml/demo.mp4"),
    );
    dispose = render(
      () => (
        <FilePreviewDialog
          target={target()}
          isMobile={false}
          readFile={readFile}
          listDirectory={null}
          connected
          onOpenMediaViewer={() => {}}
          onClose={() => setTarget(null)}
        />
      ),
      host,
    );
    const src = () => document.querySelector("video")?.getAttribute("src");
    await vi.waitFor(() => expect(src()).toBe("blob:video/mp4"));
    expect(readFile).toHaveBeenCalledWith(
      "/",
      "/home/ml/demo.mp4",
      undefined,
      25 * 1024 * 1024,
      expect.any(Number),
    );
    expect(document.querySelector('[aria-label="File actions"]')).toBeNull();
    expect(createObjectURL.mock.calls[0]?.[0].size).toBe(32);
    document.querySelector("video")!.dispatchEvent(new Event("error"));
    flushSync();
    document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    flushSync();
    expect(src()).toBe("blob:video/mp4");
    setTarget(targetFor("/home/ml/take.mov"));
    await vi.waitFor(() => expect(src()).toBe("blob:video/quicktime"));
    expect(revokeObjectURL.mock.calls).toEqual([["blob:video/mp4"]]);
    setTarget(null);
    await vi.waitFor(() =>
      expect(revokeObjectURL.mock.calls).toEqual([["blob:video/mp4"], ["blob:video/quicktime"]]),
    );
  });

  it("shows the remote video size limit after a bounded read fails", async () => {
    const readFile = reader("", "video/webm", "binary").mockRejectedValue(
      new Error("File is too large to display"),
    );
    renderDialog(
      {
        path: "/home/ml/big.webm",
        line: null,
        endLine: null,
        origin: { kind: "remote", hostId: asHostId("srv_gpu") },
      },
      readFile,
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain("25 MB"));
    expect(document.querySelector("video")).toBeNull();
  });

  it("navigates file actions menu with ArrowDown/ArrowUp/Home/End and renders bare plain-text nodes", async () => {
    renderDialog(
      { path: "/Users/me/notes.txt", line: null, endLine: null, origin: LOCAL_FILE_ORIGIN },
      reader("first plain line\nsecond plain line\n"),
    );
    await vi.waitFor(() => expect(document.querySelector('[data-line="1"]')).not.toBeNull());
    expect(
      document.querySelector('[data-line="1"]')!.lastElementChild!.querySelectorAll("span"),
    ).toHaveLength(0);

    expect(document.querySelector("[data-host-tag]")).toBeNull();
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!;
    trigger.click();
    flushSync();
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    trigger.focus();
    press("ArrowDown");
    flushSync();
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
    expect(document.activeElement).toBe(items[0]);
    press("ArrowUp");
    flushSync();
    expect(document.activeElement).toBe(items.at(-1));
    press("Home");
    flushSync();
    expect(document.activeElement).toBe(items[0]);
    press("End");
    flushSync();
    expect(document.activeElement).toBe(items.at(-1));
  });

  it("windows files over 400 lines, keeps row DOM identity on scroll, jumps to deep ranges, and resets scrollLeft on cached switch", async () => {
    const aPath = "/Users/me/cache-a.txt";
    const bPath = "/Users/me/cache-b.txt";
    const aText = numberedText(2800, "alpha");
    const bText = numberedText(2800, "beta");
    cachePreview(previewCacheKey(aPath, null), { text: aText, size: aText.length });
    cachePreview(previewCacheKey(bPath, null), { text: bText, size: bText.length });
    const readFile = vi.fn(async (_dir: string, name: string) => {
      const text = name === aPath ? aText : bText;
      return {
        kind: "text" as const,
        bytes: new TextEncoder().encode(text),
        mime: "text/plain",
        size: text.length,
      };
    });
    const [target, setTarget] = createSignal<FilePreviewTarget>({
      path: aPath,
      line: 950,
      endLine: 952,
      origin: LOCAL_FILE_ORIGIN,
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
            onOpenMediaViewer={() => {}}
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
      flushSync();
      expect(scroller.querySelector('[data-line="950"]')).toBe(row950);

      setTarget({ path: bPath, line: 950, endLine: 952, origin: LOCAL_FILE_ORIGIN });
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

  it("keeps <=400-line files non-virtualized and transitions cleanly when crossing 401 lines", async () => {
    const path = "/Users/me/grow.txt";
    const initialText = numberedText(400, "grow");
    const grownText = numberedText(401, "grow");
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
            target={{ path, line: 251, endLine: 251, origin: LOCAL_FILE_ORIGIN }}
            isMobile={false}
            readFile={readFile as unknown as Parameters<typeof FilePreviewDialog>[0]["readFile"]}
            listDirectory={null}
            connected
            onOpenMediaViewer={() => {}}
            onClose={() => {}}
          />
        ),
        host,
      );
      await vi.waitFor(() => expect(document.querySelector('[data-line="400"]')).not.toBeNull());
      const scroller = document.querySelector<HTMLElement>('[aria-label="grow.txt contents"]')!;
      Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
      expect(scroller.getAttribute("data-virtualized")).toBeNull();
      expect(scroller.querySelectorAll("[data-line]").length).toBe(400);
      scroller.scrollTop = 250 * 20;
      resolveRefresh({
        kind: "text",
        bytes: new TextEncoder().encode(grownText),
        mime: "text/plain",
        size: grownText.length,
      });
      await vi.waitFor(() => expect(scroller.getAttribute("data-virtualized")).toBe("true"));
      expect(scroller.querySelector('[data-line="251"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );
      expect(scroller.querySelector('[data-line="1"]')).toBeNull();
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });
});

describe("FilePreviewDialog directories", () => {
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
    origin: LOCAL_FILE_ORIGIN,
    ...extra,
  });
  const mount = (props: Partial<DialogProps> & Pick<DialogProps, "target">) => {
    const calls = {
      readFile: vi.fn(notFile),
      listDirectory: lister(),
      onOpenMediaViewer: vi.fn(),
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
      "/",
      "/Users/me/evidence/raw/log.txt",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );
    expect(crumbs().map((el) => el.textContent)).toEqual(["evidence", "raw"]);
    expect(crumbs().every((el) => el.querySelector('[translate="no"]') !== null)).toBe(true);

    escape();
    flushSync();
    await vi.waitFor(() => expect(names()).toEqual(["deep", "log.txt"]));
    expect(document.activeElement).toBe(row("log.txt"));

    row("deep").click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Empty directory"));
    must(crumbs()[0], "root crumb").click();
    await vi.waitFor(() => expect(names()).toContain("shot-2.png"));
    expect([title(), crumbs().length, document.activeElement === row("raw")]).toEqual([
      "evidence",
      0,
      true,
    ]);
    expect(calls.onClose).not.toHaveBeenCalled();
    escape();
    flushSync();
    expect(calls.onClose).toHaveBeenCalledTimes(1);
    forgetPreview(previewCacheKey("/Users/me/evidence/raw/log.txt", null));
  });

  it("updates a cached row when a file becomes a directory with the same name", async () => {
    const calls = mount({ target: target("/Users/me/evidence", { kind: "directory" }) });
    await vi.waitFor(() => expect(names()).toContain("raw"));
    row("raw").click();
    await vi.waitFor(() => expect(names()).toContain("log.txt"));
    calls.listDirectory.mockResolvedValueOnce({
      path: ".",
      entries: [entry("raw", "directory"), entry("shot-2.png", "directory")],
    });
    escape();
    flushSync();
    await vi.waitFor(() => expect(names()).toEqual(["raw", "shot-2.png"]));
    expect(row("shot-2.png").querySelector('[role="img"]')).not.toBeNull();
    expect(document.activeElement).toBe(row("raw"));
  });

  it("opens an image with its siblings in listed order and keeps the host on every item", async () => {
    const remoteOrigin = { kind: "remote", hostId: asHostId("srv_gpu") } as const;
    const calls = mount({
      target: target("/Users/me/evidence", { kind: "directory", origin: remoteOrigin }),
    });
    await vi.waitFor(() => expect(names()).toContain("shot-10.png"));
    row("shot-10.png").click();
    flushSync();
    const file = (name: string) => ({
      path: `/Users/me/evidence/${name}`,
      origin: remoteOrigin,
    });
    expect(calls.onOpenMediaViewer).toHaveBeenCalledWith({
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
      flushSync();
      return [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map(
        (el) => el.textContent,
      );
    };
    expect(menu()).toEqual(["Copy path", "Reveal in Finder"]);
    document.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!.click();
    row("notes.md").click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="notes.md preview"]')).not.toBeNull(),
    );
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
          onOpenMediaViewer={() => {}}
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

describe("FilePreviewDialog markdown preview", () => {
  const SAMPLE_MD = [
    "---",
    "scope: [client, daemon]",
    "status: active",
    "---",
    "",
    "# Architecture",
    "",
    "See [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) or jump to [Processes](#processes).",
    "",
    "Wrapped line one",
    "continues here with ~~old~~ text.",
    "",
    "## Processes",
    "",
    "```ts",
    "export const ok = true;",
    "```",
    "",
    "![Diagram](./diagram.png)",
    "",
    '<script>window.__xss = true;</script><img src="x" onerror="window.__xss = true">',
  ].join("\n");

  const SIBLING_MD = "# Design System\n\nTokens only.\n";

  const mountMarkdown = (
    props: Partial<DialogProps> & Pick<DialogProps, "target">,
    files: Record<string, string> = {
      "/Users/me/ren/docs/ARCHITECTURE.md": SAMPLE_MD,
      "/Users/me/ren/docs/DESIGN_SYSTEM.md": SIBLING_MD,
    },
  ) => {
    const readFile = vi.fn(async (_cwd: string, fullPath: string) => {
      const content = files[fullPath];
      if (content === undefined) throw new Error("ENOENT: no such file");
      return {
        kind: "text" as const,
        bytes: new TextEncoder().encode(content),
        mime: "text/markdown",
        size: content.length,
      };
    });
    const onOpenMediaViewer = vi.fn();
    const onClose = vi.fn();
    dispose = render(
      () => (
        <FilePreviewDialog
          isMobile={false}
          readFile={readFile as unknown as DialogProps["readFile"]}
          listDirectory={null}
          connected
          onOpenMediaViewer={onOpenMediaViewer}
          onClose={onClose}
          {...props}
        />
      ),
      host,
    );
    return { readFile, onOpenMediaViewer, onClose };
  };

  afterEach(() => {
    for (const key of [
      previewCacheKey("/Users/me/ren/docs/ARCHITECTURE.md", null),
      previewCacheKey("/Users/me/ren/docs/DESIGN_SYSTEM.md", null),
      previewCacheKey("/Users/me/ren/docs/HUGE.md", null),
      previewCacheKey("/home/dev/docs/REMOTE.md", "srv_gpu"),
    ]) {
      forgetPreview(key);
    }
    clearRemoteImageCache();
  });

  it("defaults plain .md files to Preview, strips XSS, and switches between Preview and Source via the header rail", async () => {
    mountMarkdown({
      target: {
        path: "/Users/me/ren/docs/ARCHITECTURE.md",
        line: null,
        endLine: null,
        origin: LOCAL_FILE_ORIGIN,
      },
    });

    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).not.toBeNull(),
    );
    const preview = document.querySelector<HTMLElement>('[aria-label="ARCHITECTURE.md preview"]')!;
    expect(preview.querySelector("h1")?.textContent).toBe("Architecture");
    expect(preview.querySelector("del")?.textContent).toBe("old");
    expect(preview.querySelector('[aria-label="Document metadata"]')?.textContent).toContain(
      "client · daemon",
    );
    expect(
      [...preview.querySelectorAll('[aria-label="Document metadata"] dd')].every(
        (dd) => dd.getAttribute("translate") === "no",
      ),
    ).toBe(true);
    expect(preview.querySelector("pre code")?.textContent).toContain("export const ok = true;");
    expect(preview.querySelector("script")).toBeNull();
    expect(preview.innerHTML).not.toContain("onerror");

    const previewTab = document.querySelector<HTMLButtonElement>(
      '[role="radiogroup"][aria-label="Document view"] [role="radio"]:first-of-type',
    )!;
    const sourceTab = document.querySelector<HTMLButtonElement>(
      '[role="radiogroup"][aria-label="Document view"] [role="radio"]:last-of-type',
    )!;
    expect(previewTab.getAttribute("aria-checked")).toBe("true");
    expect(sourceTab.getAttribute("aria-checked")).toBe("false");

    sourceTab.click();
    await vi.waitFor(() => expect(document.querySelector('[data-line="1"]')).not.toBeNull());
    expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).toBeNull();
    expect(document.querySelector('[data-line="1"]')?.textContent).toContain("---");

    previewTab.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).not.toBeNull(),
    );
  });

  it("keeps markdown headings and metadata mounted on same-file fragment changes", async () => {
    const [fragment, setFragment] = createSignal<string | null>(null);
    mountMarkdown({
      get target() {
        return {
          path: "/Users/me/ren/docs/ARCHITECTURE.md",
          line: null,
          endLine: null,
          origin: { kind: "local" as const },
          fragment: fragment(),
        };
      },
    });
    const heading = () => document.querySelector<HTMLElement>('[data-md-heading="processes"]');
    await vi.waitFor(() => expect(heading()).not.toBeNull());
    const original = heading();
    const metadata = document.querySelector("dl dd");
    expect(metadata).not.toBeNull();
    setFragment("processes");
    flushSync();
    expect(heading()).toBe(original);
    expect(document.querySelector("dl dd")).toBe(metadata);
  });

  it("defaults line-range .md citations to Source with highlighted lines and switches to Preview", async () => {
    mountMarkdown({
      target: {
        path: "/Users/me/ren/docs/ARCHITECTURE.md",
        line: 6,
        endLine: 8,
        origin: LOCAL_FILE_ORIGIN,
      },
    });

    await vi.waitFor(() => expect(document.querySelector('[data-line="6"]')).not.toBeNull());
    expect(document.querySelector('[data-line="6"]')?.getAttribute("data-highlighted")).toBe(
      "true",
    );
    expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).toBeNull();

    const previewTab = document.querySelector<HTMLButtonElement>(
      '[role="radiogroup"][aria-label="Document view"] [role="radio"]:first-of-type',
    )!;
    previewTab.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).not.toBeNull(),
    );
  });

  it("renders a compact icon toggle on mobile instead of the wide rail", async () => {
    mountMarkdown({
      isMobile: true,
      target: {
        path: "/Users/me/ren/docs/ARCHITECTURE.md",
        line: null,
        endLine: null,
        origin: LOCAL_FILE_ORIGIN,
      },
    });

    await vi.waitFor(() =>
      expect(document.querySelector('button[aria-label="Show source"]')).not.toBeNull(),
    );
    expect(document.querySelector('[role="radiogroup"][aria-label="Document view"]')).toBeNull();
    const toSource = document.querySelector<HTMLButtonElement>('button[aria-label="Show source"]')!;
    expect(toSource.getAttribute("data-tooltip")).toBe("Source");

    toSource.click();
    await vi.waitFor(() => expect(document.querySelector('[data-line="1"]')).not.toBeNull());
    const toPreview = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Show preview"]',
    )!;
    expect(toPreview.getAttribute("data-tooltip")).toBe("Preview");

    toPreview.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).not.toBeNull(),
    );
  });

  it("keeps oversized .md files in CodeView and hides the mode toggle", async () => {
    const huge = `# Big\n${"a".repeat(MAX_HIGHLIGHT_BYTES + 128)}`;
    mountMarkdown(
      {
        target: {
          path: "/Users/me/ren/docs/HUGE.md",
          line: null,
          endLine: null,
          origin: LOCAL_FILE_ORIGIN,
        },
      },
      { "/Users/me/ren/docs/HUGE.md": huge },
    );

    await vi.waitFor(() => expect(document.querySelector('[data-line="1"]')).not.toBeNull());
    expect(document.querySelector('[aria-label="HUGE.md preview"]')).toBeNull();
    expect(document.querySelector('[role="radiogroup"][aria-label="Document view"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Show source"]')).toBeNull();
  });

  it("drills into relative .md links on the breadcrumb stack, returns on Escape, scrolls #anchors without mutating hash, and opens images in the media viewer", async () => {
    const initialHash = window.location.hash;
    const { onOpenMediaViewer, onClose } = mountMarkdown({
      target: {
        path: "/Users/me/ren/docs/ARCHITECTURE.md",
        line: null,
        endLine: null,
        origin: LOCAL_FILE_ORIGIN,
      },
    });

    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).not.toBeNull(),
    );
    const preview = document.querySelector<HTMLElement>('[aria-label="ARCHITECTURE.md preview"]')!;
    const processesHeading = preview.querySelector<HTMLElement>('[data-md-heading="processes"]')!;
    vi.spyOn(preview, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 800, 600));
    vi.spyOn(processesHeading, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 520, 640, 28),
    );

    const anchorLink = preview.querySelector<HTMLAnchorElement>('a[href="#processes"]')!;
    anchorLink.click();
    flushSync();
    expect(window.location.hash).toBe(initialHash);
    expect(preview.scrollTop).toBe(404);
    expect(processesHeading.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(processesHeading);

    const img = preview.querySelector<HTMLImageElement>('img[alt="Diagram"]')!;
    expect(img.getAttribute("src")).toBe(
      "/local-image?path=%2FUsers%2Fme%2Fren%2Fdocs%2Fdiagram.png",
    );
    img.click();
    expect(onOpenMediaViewer).not.toHaveBeenCalled();
    img.dispatchEvent(new Event("load"));
    flushSync();
    img.click();
    flushSync();
    expect(onOpenMediaViewer).toHaveBeenCalledTimes(1);

    const fileLink = preview.querySelector<HTMLButtonElement>(
      'button.ren-file-link[data-file-path="/Users/me/ren/docs/DESIGN_SYSTEM.md"]',
    )!;
    fileLink.focus();
    fileLink.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="DESIGN_SYSTEM.md preview"]')).not.toBeNull(),
    );
    const crumbs = [
      ...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Breadcrumb"] button'),
    ];
    expect(crumbs.map((el) => el.textContent)).toEqual(["ARCHITECTURE.md"]);
    await vi.waitFor(() => expect(document.activeElement).toBe(crumbs[0]));

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).not.toBeNull(),
    );
    expect(onClose).not.toHaveBeenCalled();
    const restoredLink = document.querySelector<HTMLButtonElement>(
      'button.ren-file-link[data-file-path="/Users/me/ren/docs/DESIGN_SYSTEM.md"]',
    )!;
    await vi.waitFor(() => expect(document.activeElement).toBe(restoredLink));

    restoredLink.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="DESIGN_SYSTEM.md preview"]')).not.toBeNull(),
    );
    const backCrumb = document.querySelector<HTMLButtonElement>(
      'nav[aria-label="Breadcrumb"] button',
    )!;
    backCrumb.focus();
    backCrumb.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="ARCHITECTURE.md preview"]')).not.toBeNull(),
    );
    const restoredAfterCrumb = document.querySelector<HTMLButtonElement>(
      'button.ren-file-link[data-file-path="/Users/me/ren/docs/DESIGN_SYSTEM.md"]',
    )!;
    await vi.waitFor(() => expect(document.activeElement).toBe(restoredAfterCrumb));
  });

  it("hydrates remote relative images via readFile and never emits /local-image on remote hosts", async () => {
    const createObjectURL = vi.fn(() => "blob:remote-diagram");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const readFile = vi.fn(async (cwd: string, name: string) => {
      if (name === "/home/dev/docs/REMOTE.md") {
        const text = "# Remote\n\n![Shot](./shot.png)\n";
        return {
          kind: "text" as const,
          bytes: new TextEncoder().encode(text),
          mime: "text/markdown",
          size: text.length,
        };
      }
      if (cwd === "/" && name === "/home/dev/docs/shot.png") {
        return {
          kind: "image" as const,
          bytes: new Uint8Array([137, 80, 78, 71]),
          mime: "image/png",
          size: 4,
        };
      }
      throw new Error("ENOENT");
    });

    dispose = render(
      () => (
        <FilePreviewDialog
          target={{
            path: "/home/dev/docs/REMOTE.md",
            line: null,
            endLine: null,
            origin: { kind: "remote", hostId: asHostId("srv_gpu") },
          }}
          isMobile={false}
          readFile={readFile as unknown as DialogProps["readFile"]}
          listDirectory={null}
          connected
          onOpenMediaViewer={() => {}}
          onClose={() => {}}
        />
      ),
      host,
    );

    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="REMOTE.md preview"]')).not.toBeNull(),
    );
    const preview = document.querySelector<HTMLElement>('[aria-label="REMOTE.md preview"]')!;
    expect(preview.innerHTML).not.toContain("/local-image");
    const img = preview.querySelector<HTMLImageElement>('img[alt="Shot"]')!;
    expect(img.getAttribute("data-remote-image-path")).toBe("/home/dev/docs/shot.png");
    await vi.waitFor(() => expect(img.getAttribute("src")).toBe("blob:remote-diagram"));
    expect(readFile).toHaveBeenCalledWith(
      "/",
      "/home/dev/docs/shot.png",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("opens the media viewer for linked images and never reads stale images under the destination directory on drill-in", async () => {
    const createObjectURL = vi.fn(() => "blob:linked-one");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const readFile = vi.fn(async (cwd: string, name: string) => {
      if (cwd === "/" && name === "/home/dev/a/README.md") {
        const text = "# Root\n\n[![one](one.png)](sub/other.md)\n\n[more](sub/other.md)\n";
        return {
          kind: "text" as const,
          bytes: new TextEncoder().encode(text),
          mime: "text/markdown",
          size: text.length,
        };
      }
      if (cwd === "/" && name === "/home/dev/a/one.png") {
        return {
          kind: "image" as const,
          bytes: new Uint8Array([137, 80, 78, 71]),
          mime: "image/png",
          size: 4,
        };
      }
      if (cwd === "/" && name === "/home/dev/a/sub/other.md") {
        const text = "# Other\n\nPlain body.\n";
        return {
          kind: "text" as const,
          bytes: new TextEncoder().encode(text),
          mime: "text/markdown",
          size: text.length,
        };
      }
      throw new Error(`Unexpected read: ${cwd}/${name}`);
    });
    const onOpenMediaViewer = vi.fn();

    dispose = render(
      () => (
        <FilePreviewDialog
          target={{
            path: "/home/dev/a/README.md",
            line: null,
            endLine: null,
            origin: { kind: "remote", hostId: asHostId("srv_gpu") },
          }}
          isMobile={false}
          readFile={readFile as unknown as DialogProps["readFile"]}
          listDirectory={null}
          connected
          onOpenMediaViewer={onOpenMediaViewer}
          onClose={() => {}}
        />
      ),
      host,
    );

    try {
      await vi.waitFor(() =>
        expect(
          document.querySelector('[aria-label="README.md preview"] img[src="blob:linked-one"]'),
        ).not.toBeNull(),
      );
      const linkedImg = document.querySelector<HTMLImageElement>(
        '[aria-label="README.md preview"] img[src="blob:linked-one"]',
      )!;
      linkedImg.dispatchEvent(new Event("load"));
      flushSync();
      linkedImg.click();
      flushSync();
      expect(onOpenMediaViewer).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[aria-label="README.md preview"]')).not.toBeNull();

      const moreLink = document.querySelector<HTMLButtonElement>(
        'button.ren-file-link[data-file-path="/home/dev/a/sub/other.md"]',
      )!;
      moreLink.click();
      await vi.waitFor(() =>
        expect(document.querySelector('[aria-label="other.md preview"]')).not.toBeNull(),
      );
      const requested = readFile.mock.calls.map(([, path]) => path);
      expect(requested).not.toContain("/home/dev/a/sub/one.png");
    } finally {
      forgetPreview(previewCacheKey("/home/dev/a/README.md", "srv_gpu"));
      forgetPreview(previewCacheKey("/home/dev/a/sub/other.md", "srv_gpu"));
    }
  });
});

describe("FilePreviewDialog in-pane Cmd+F find", () => {
  const triggerFind = () => {
    const isMac = /^(Mac|iPhone|iPad|iPod)/i.test(navigator.platform);
    const event = new KeyboardEvent("keydown", {
      key: "f",
      code: "KeyF",
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event;
  };

  it("finds offscreen matches in virtualized files, steps with wrap-around, syncs CSS.highlights, and closes only the find bar on Escape while preserving breadcrumb depth", async () => {
    class FakeHighlight extends Set<AbstractRange> {
      constructor(...initial: AbstractRange[]) {
        super(initial);
      }
    }
    const highlightMap = new Map<string, FakeHighlight>();
    const externalMatch = new FakeHighlight();
    const externalActive = new FakeHighlight();
    highlightMap.set("ren-search", externalMatch);
    highlightMap.set("ren-search-active", externalActive);
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { escape: (v: string) => v, highlights: highlightMap });

    const dirPath = "/Users/me/find-dir";
    const filePath = "/Users/me/find-dir/big.ts";
    const lines = Array.from({ length: 1200 }, (_, i) => {
      if (i === 5) return "const needle = 1;";
      if (i === 820) return "const NEEDLE_OFFSCREEN = 2;";
      if (i === 1150) return `${" ".repeat(120)}const needleTail = 3;`;
      return `const line_${i + 1} = ${i + 1};`;
    });
    const text = lines.join("\n");
    const listDirectory: NonNullable<DialogProps["listDirectory"]> = vi.fn(async (cwd) => ({
      path: cwd,
      entries: [
        {
          name: "big.ts",
          path: filePath,
          kind: "file" as const,
          size: text.length,
          modifiedAt: "",
        },
      ],
    }));
    const readFile: NonNullable<DialogProps["readFile"]> = vi.fn(async (cwd) => ({
      kind: "text" as const,
      path: cwd,
      bytes: new TextEncoder().encode(text),
      mime: "text/plain",
      size: text.length,
      modifiedAt: "",
    }));
    const onClose = vi.fn();

    const offsetParentDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      dispose = render(
        () => (
          <FilePreviewDialog
            target={{
              path: dirPath,
              kind: "directory",
              line: null,
              endLine: null,
              origin: LOCAL_FILE_ORIGIN,
            }}
            isMobile={false}
            readFile={readFile}
            listDirectory={listDirectory}
            connected
            onOpenMediaViewer={() => {}}
            onClose={onClose}
          />
        ),
        host,
      );

      await vi.waitFor(() =>
        expect(document.querySelector('[data-entry="big.ts"]')).not.toBeNull(),
      );

      const dirFindEvent = triggerFind();
      flushSync();
      expect(dirFindEvent.defaultPrevented).toBe(false);
      expect(document.querySelector("search")).toBeNull();

      document.querySelector<HTMLElement>('[data-entry="big.ts"]')!.click();
      await vi.waitFor(() =>
        expect(document.querySelector('[aria-label="big.ts contents"]')).not.toBeNull(),
      );
      const scroller = document.querySelector<HTMLElement>('[aria-label="big.ts contents"]')!;
      Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
      expect(scroller.getAttribute("data-virtualized")).toBe("true");
      expect(scroller.querySelector('[data-line="821"]')).toBeNull();

      const wrapBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]')!;
      wrapBtn.focus();

      const findEvent = triggerFind();
      flushSync();
      expect(findEvent.defaultPrevented).toBe(true);
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));

      const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in file"]')!;
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);

      input.value = "needle";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();

      const status = document.querySelector<HTMLElement>('search [role="status"]')!;
      expect(status.textContent).toBe("1 of 3");
      expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);

      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(status.textContent).toBe("2 of 3");
      expect(scroller.scrollTop).toBeGreaterThan(15_000);
      expect(scroller.querySelector('[data-line="821"]')).not.toBeNull();
      expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);

      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(status.textContent).toBe("3 of 3");
      expect(scroller.querySelector('[data-line="1151"]')).not.toBeNull();

      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(status.textContent).toBe("1 of 3");

      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      flushSync();
      expect(status.textContent).toBe("3 of 3");

      wrapBtn.click();
      flushSync();
      expect(scroller.getAttribute("data-virtualized")).toBeNull();
      expect(scroller.getAttribute("data-wrap")).toBe("true");
      expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);

      input.focus();
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(document.querySelector("search")).toBeNull();
      expect(document.querySelector('[aria-label="big.ts contents"]')).not.toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(wrapBtn);
      expect(highlightMap.get("ren-search")).toBe(externalMatch);
      expect(highlightMap.get("ren-search-active")).toBe(externalActive);
      expect(highlightMap.has("ren-pane-search")).toBe(false);
      expect(highlightMap.has("ren-pane-search-active")).toBe(false);
    } finally {
      if (offsetParentDesc) {
        Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParentDesc);
      }
      forgetPreview(previewCacheKey(filePath, null));
    }
  });

  it("searches full loaded files past the 5,000-line previewWindow cap and shifts the rendered window in both directions", async () => {
    class FakeHighlight extends Set<AbstractRange> {
      constructor(...initial: AbstractRange[]) {
        super(initial);
      }
    }
    const highlightMap = new Map<string, FakeHighlight>();
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { escape: (v: string) => v, highlights: highlightMap });

    const filePath = "/Users/me/huge-6000.ts";
    const lines = Array.from({ length: 5300 }, (_, i) => {
      if (i === 9) return "const boundaryNeedle = 10;";
      if (i === 5199) return "const boundaryNeedle = 5200;";
      return `const pad_${i + 1} = ${i + 1};`;
    });
    const text = lines.join("\n");
    const readFile: NonNullable<DialogProps["readFile"]> = vi.fn(async (cwd) => ({
      kind: "text" as const,
      path: cwd,
      bytes: new TextEncoder().encode(text),
      mime: "text/plain",
      size: text.length,
      modifiedAt: "",
    }));

    try {
      dispose = render(
        () => (
          <FilePreviewDialog
            target={{ path: filePath, line: 5250, endLine: 5250, origin: LOCAL_FILE_ORIGIN }}
            isMobile={false}
            readFile={readFile}
            listDirectory={null}
            connected
            onOpenMediaViewer={() => {}}
            onClose={() => {}}
          />
        ),
        host,
      );

      await vi.waitFor(() =>
        expect(document.querySelector('[aria-label="huge-6000.ts contents"]')).not.toBeNull(),
      );
      const scroller = document.querySelector<HTMLElement>('[aria-label="huge-6000.ts contents"]')!;
      Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
      expect(document.querySelector("p")?.textContent).toBe("Showing lines 301–5,300 of 5,300");

      triggerFind();
      flushSync();
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));

      const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in file"]')!;
      const status = document.querySelector<HTMLElement>('search [role="status"]')!;
      input.value = "boundaryNeedle";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();

      expect(status.textContent).toBe("1 of 2");
      expect(scroller.querySelector('[data-line="10"]')).not.toBeNull();
      expect(document.querySelector("p")?.textContent).toBe("Showing lines 1–5,000 of 5,300");
      expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);

      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(status.textContent).toBe("2 of 2");
      expect(scroller.querySelector('[data-line="5200"]')).not.toBeNull();
      expect(document.querySelector("p")?.textContent).toBe("Showing lines 301–5,300 of 5,300");
      expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);

      const wrapBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]')!;
      wrapBtn.click();
      flushSync();
      expect(scroller.getAttribute("data-virtualized")).toBeNull();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(status.textContent).toBe("1 of 2");
      expect(scroller.querySelector('[data-line="10"]')).not.toBeNull();
      expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);
    } finally {
      forgetPreview(previewCacheKey(filePath, null));
    }
  });
});
