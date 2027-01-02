import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import {
  cachePreview,
  forgetPreview,
  LOCAL_FILE_ORIGIN,
  previewCacheKey,
  type FilePreviewTarget,
} from "../../lib/media/filePreview";
import {
  getCachedImageDims,
  resetMediaCachesForTest,
  setCachedImageDims,
} from "../../lib/media/mediaCache";
import { setLocale } from "../../lib/i18n/runtime";
import { createHighlightWorkerHandler } from "../../lib/timeline/highlightWorkerRuntime";
import { stubMatchMedia } from "../../test/domStubs";
import FilePreviewView from "./FilePreviewView";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  resetMediaCachesForTest();
  window.localStorage?.clear?.();
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  resetMediaCachesForTest();
  window.localStorage?.clear?.();
  vi.unstubAllGlobals();
});

const textReader = (text: string) =>
  vi.fn(async () => ({
    kind: "text" as const,
    bytes: new TextEncoder().encode(text),
    mime: "text/plain",
    size: text.length,
  }));

describe("FilePreviewView CodeView DOM stability", () => {
  it("reuses line DOM elements when jumping between #L targets within the same window", async () => {
    const path = "/Users/me/jump-stable.txt";
    const text = "alpha\nbeta\ngamma\ndelta\nepsilon\n";
    const readFile = textReader(text);
    const [target, setTarget] = createSignal<FilePreviewTarget>({
      path,
      line: 2,
      endLine: 2,
      origin: LOCAL_FILE_ORIGIN,
    });
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={target()}
            readFile={readFile as unknown as Parameters<typeof FilePreviewView>[0]["readFile"]}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      await vi.waitFor(() => expect(host.querySelector('[data-line="5"]')).not.toBeNull());
      const linesBefore = [1, 2, 3, 4, 5].map((n) => host.querySelector(`[data-line="${n}"]`)!);
      expect(must(linesBefore[1], "line 2 before").getAttribute("data-highlighted")).toBe("true");
      expect(must(linesBefore[3], "line 4 before").getAttribute("data-highlighted")).toBeNull();

      setTarget({ path, line: 4, endLine: 5, origin: LOCAL_FILE_ORIGIN });
      flushSync();
      const linesAfter = [1, 2, 3, 4, 5].map((n) => host.querySelector(`[data-line="${n}"]`)!);
      expect(linesAfter).toEqual(linesBefore);
      expect(must(linesAfter[1], "line 2 after").getAttribute("data-highlighted")).toBeNull();
      expect(must(linesAfter[3], "line 4 after").getAttribute("data-highlighted")).toBe("true");
      expect(must(linesAfter[4], "line 5 after").getAttribute("data-highlighted")).toBe("true");
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });

  it("reuses line DOM elements when async syntax grammar loading resolves", async () => {
    const path = "/Users/me/highlight-stable.rs";
    const text = 'fn main() {\n  let answer = 42;\n  println!("hi {}", answer);\n}\n';
    cachePreview(previewCacheKey(path, null), { text, size: text.length });
    const readFile = vi.fn(() => new Promise<never>(() => {}));
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={{ path, line: 2, endLine: 2, origin: LOCAL_FILE_ORIGIN }}
            readFile={readFile}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      const line1Before = host.querySelector('[data-line="1"]')!;
      const line2Before = host.querySelector('[data-line="2"]')!;
      expect(line1Before).not.toBeNull();
      expect(line2Before.getAttribute("data-highlighted")).toBe("true");

      await vi.waitFor(() =>
        expect(line1Before.lastElementChild!.querySelectorAll("span").length).toBeGreaterThan(0),
      );
      expect(host.querySelector('[data-line="1"]')).toBe(line1Before);
      expect(host.querySelector('[data-line="2"]')).toBe(line2Before);
      expect(line1Before.lastElementChild!.textContent).toBe("fn main() {");
      expect(line2Before.getAttribute("data-highlighted")).toBe("true");
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });

  it("formats truncated-line notice counts via active locale while leaving raw line numbers untouched", async () => {
    const path = "/Users/me/long-file.txt";
    const text = Array.from({ length: 5005 }, (_, i) => `line ${i + 1}`).join("\n");
    const readFile = textReader(text);
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={{ path, line: 1000, endLine: 1000, origin: LOCAL_FILE_ORIGIN }}
            readFile={readFile as unknown as Parameters<typeof FilePreviewView>[0]["readFile"]}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      await vi.waitFor(() =>
        expect(host.querySelector("p")?.textContent).toBe("Showing lines 1–5,000 of 5,005"),
      );
      const renderedLine =
        host.querySelector<HTMLElement>('[data-line="1000"]') ??
        host.querySelector<HTMLElement>("[data-line]");
      expect(renderedLine?.querySelector("span")?.textContent).toBe(
        renderedLine?.getAttribute("data-line"),
      );

      await setLocale("en", "de-DE");
      await Promise.resolve();
      expect(host.querySelector("p")?.textContent).toBe("Showing lines 1–5.000 of 5.005");
      expect(
        host.querySelector<HTMLElement>("[data-line]")?.querySelector("span")?.textContent,
      ).toBe(host.querySelector<HTMLElement>("[data-line]")?.getAttribute("data-line"));
    } finally {
      await setLocale("en");
      forgetPreview(previewCacheKey(path, null));
    }
  });

  it("toggles Wrap consistently across virtualized and non-virtualized files, marks code translate=no, and copies file contents", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const path = "/Users/me/long-wrap.ts";
    const text = Array.from(
      { length: 2600 },
      (_, i) => `const line_${i + 1} = "${"x".repeat(80)}";`,
    ).join("\n");
    const readFile = textReader(text);
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={{ path, line: null, endLine: null, origin: LOCAL_FILE_ORIGIN }}
            readFile={readFile as unknown as Parameters<typeof FilePreviewView>[0]["readFile"]}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      await vi.waitFor(() =>
        expect(host.querySelector('[aria-label="long-wrap.ts contents"]')).not.toBeNull(),
      );
      const scroller = host.querySelector<HTMLElement>('[aria-label="long-wrap.ts contents"]')!;
      Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
      expect(scroller.getAttribute("data-virtualized")).toBe("true");
      expect(scroller.getAttribute("data-wrap")).toBeNull();
      expect(scroller.firstElementChild?.getAttribute("translate")).toBe("no");

      const track = scroller.firstElementChild!.firstElementChild as HTMLElement;
      const rowsEl = track.firstElementChild as HTMLElement;
      const expectedTrackHeight = `${2600 * 20}px`;
      expect(track.style.height).toBe(expectedTrackHeight);
      expect(rowsEl.style.transform).toBe("translate3d(0px, 0px, 0px)");

      scroller.scrollTop = 500 * 20 + 10;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();
      expect(track.style.height).toBe(expectedTrackHeight);
      expect(rowsEl.style.transform).toBe(`translate3d(0px, ${(500 - 40) * 20}px, 0px)`);

      const wrapBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]')!;
      expect(wrapBtn.getAttribute("aria-pressed")).toBe("false");
      scroller.scrollLeft = 240;

      wrapBtn.click();
      flushSync();
      expect(wrapBtn.getAttribute("aria-pressed")).toBe("true");
      expect(wrapBtn.getAttribute("aria-label")).toBe("Wrap lines");
      expect(scroller.getAttribute("data-wrap")).toBe("true");
      expect(scroller.getAttribute("data-virtualized")).toBeNull();
      expect(scroller.scrollLeft).toBe(0);

      wrapBtn.click();
      flushSync();
      expect(wrapBtn.getAttribute("aria-pressed")).toBe("false");
      expect(scroller.getAttribute("data-wrap")).toBeNull();
      expect(scroller.getAttribute("data-virtualized")).toBe("true");

      const copyBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy long-wrap.ts"]',
      )!;
      copyBtn.click();
      await Promise.resolve();
      expect(writeText).toHaveBeenCalledWith(text);
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });

  it("recycles virtualized CodeView row slots and token spans in place across disjoint scrolls without stale highlights", async () => {
    const path = "/Users/me/recycle-highlighted.rs";
    const text = Array.from({ length: 2600 }, (_, i) =>
      i % 50 === 49 ? "" : `let item_${i + 1} = ${i + 1};`,
    ).join("\n");
    cachePreview(previewCacheKey(path, null), { text, size: text.length });
    const readFile = vi.fn(() => new Promise<never>(() => {}));
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={{ path, line: 2, endLine: 3, origin: LOCAL_FILE_ORIGIN }}
            readFile={readFile}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      const scroller = host.querySelector<HTMLElement>(
        '[aria-label="recycle-highlighted.rs contents"]',
      )!;
      Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();

      await vi.waitFor(() =>
        expect(
          scroller.querySelector('[data-line="1"]')?.lastElementChild?.querySelectorAll("span")
            .length ?? 0,
        ).toBeGreaterThan(0),
      );

      const initialRows = Array.from(scroller.querySelectorAll<HTMLDivElement>("[data-line]"));
      const firstRow = initialRows[0]!;
      const firstTokenSpan = firstRow.lastElementChild!.querySelector("span")!;
      expect(scroller.querySelector('[data-line="2"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );
      expect(scroller.querySelector('[data-line="3"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );

      scroller.scrollTop = 1500 * 20 + 10;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();

      expect(initialRows.every((row) => scroller.contains(row))).toBe(true);
      expect(scroller.querySelector('[data-highlighted="true"]')).toBeNull();
      const line1500 = scroller.querySelector<HTMLDivElement>('[data-line="1500"]');
      expect(line1500).not.toBeNull();
      expect(line1500?.firstElementChild?.textContent).toBe("1500");
      expect(line1500?.lastElementChild?.textContent).toBe("");
      expect(line1500?.lastElementChild?.childNodes.length).toBe(0);

      const line1501 = scroller.querySelector<HTMLDivElement>('[data-line="1501"]');
      expect(line1501?.firstElementChild?.textContent).toBe("1501");
      expect(line1501?.lastElementChild?.textContent).toBe("let item_1501 = 1501;");
      expect(firstRow.lastElementChild!.contains(firstTokenSpan)).toBe(true);

      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();
      expect(scroller.querySelector('[data-line="1"]')).toBe(firstRow);
      expect(scroller.querySelector('[data-line="2"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );
      expect(scroller.querySelector('[data-line="3"]')?.getAttribute("data-highlighted")).toBe(
        "true",
      );
      expect(
        scroller.querySelector('[data-line="4"]')?.getAttribute("data-highlighted"),
      ).toBeNull();
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });

  it("preserves native selection across overlapping virtual scroll shifts and clears it when scrolled out of range", async () => {
    const path = "/Users/me/select-virtual.ts";
    const text = Array.from({ length: 3000 }, (_, i) => `const row_${i + 1} = ${i + 1};`).join(
      "\n",
    );
    cachePreview(previewCacheKey(path, null), { text, size: text.length });
    const readFile = vi.fn(() => new Promise<never>(() => {}));
    try {
      dispose = render(
        () => (
          <FilePreviewView
            target={{ path, line: null, endLine: null, origin: LOCAL_FILE_ORIGIN }}
            readFile={readFile}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );
      const scroller = host.querySelector<HTMLElement>(
        '[aria-label="select-virtual.ts contents"]',
      )!;
      Object.defineProperty(scroller, "clientHeight", { value: 800, configurable: true });
      scroller.scrollTop = 10_000;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();

      await vi.waitFor(() =>
        expect(
          scroller.querySelector('[data-line="535"]')?.lastElementChild?.querySelectorAll("span")
            .length ?? 0,
        ).toBeGreaterThan(0),
      );

      const row535 = scroller.querySelector<HTMLDivElement>('[data-line="535"]')!;
      const row537 = scroller.querySelector<HTMLDivElement>('[data-line="537"]')!;
      const sel = window.getSelection()!;
      const range = document.createRange();
      range.setStart(row535.lastElementChild!, 0);
      range.setEnd(row537.lastElementChild!, row537.lastElementChild!.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(range);
      const beforeText = sel.toString();
      expect(beforeText).toContain("const row_535 = 535;");
      expect(beforeText).toContain("const row_536 = 536;");
      expect(beforeText).toContain("const row_537 = 537;");

      scroller.scrollTop = 10_640;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();
      expect(sel.toString()).toBe(beforeText);

      const shifted537 = scroller.querySelector<HTMLDivElement>('[data-line="537"]')!;
      const shifted535 = scroller.querySelector<HTMLDivElement>('[data-line="535"]')!;
      sel.setBaseAndExtent(
        shifted537.lastElementChild!,
        shifted537.lastElementChild!.childNodes.length,
        shifted535.lastElementChild!,
        0,
      );
      scroller.scrollTop = 10_000;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();
      expect(sel.toString()).toBe(beforeText);
      expect(sel.anchorNode?.parentElement?.closest("[data-line]")?.getAttribute("data-line")).toBe(
        "537",
      );
      expect(sel.focusNode?.parentElement?.closest("[data-line]")?.getAttribute("data-line")).toBe(
        "535",
      );

      scroller.scrollTop = 30_000;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();
      expect(sel.rangeCount).toBe(0);
      expect(sel.toString()).toBe("");
    } finally {
      forgetPreview(previewCacheKey(path, null));
    }
  });

  it("offloads large FilePreviewView highlighting to the worker, reuses row DOM slots, and discards stale file results", async () => {
    const pending: (() => Promise<void>)[] = [];
    class FakeWorker {
      private listeners = new Map<string, ((event: MessageEvent<unknown>) => void)[]>();
      private handler = createHighlightWorkerHandler((response) => {
        const event = { data: response } as MessageEvent<unknown>;
        for (const fn of this.listeners.get("message") ?? []) fn(event);
      });

      postMessage(data: unknown) {
        pending.push(() => this.handler(data));
      }

      addEventListener(type: string, fn: (event: MessageEvent<unknown>) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }

      terminate() {}
    }

    vi.stubGlobal("Worker", FakeWorker);
    vi.resetModules();
    const freshSolid = await import("solid-js");
    const freshWeb = await import("@solidjs/web");
    const { default: FreshFilePreviewView } = await import("./FilePreviewView");
    const highlight = await import("../../lib/timeline/highlight");
    const preload = vi.spyOn(highlight, "raceGrammar");
    const freshPreview = await import("../../lib/media/filePreview");

    const pathA = "/Users/me/worker-a.ts";
    const pathB = "/Users/me/worker-b.ts";
    const textA = Array.from(
      { length: 900 },
      (_, i) => `const alpha_${i + 1}: number = ${i + 1};`,
    ).join("\n");
    const textB = Array.from(
      { length: 900 },
      (_, i) => `export function beta_${i + 1}(): string { return "${i + 1}"; }`,
    ).join("\n");
    freshPreview.cachePreview(freshPreview.previewCacheKey(pathB, null), {
      text: textB,
      size: textB.length,
    });

    const [target, setTarget] = freshSolid.createSignal<FilePreviewTarget>({
      path: pathA,
      line: null,
      endLine: null,
      origin: freshPreview.LOCAL_FILE_ORIGIN,
    });
    const readFile: Parameters<typeof FilePreviewView>[0]["readFile"] = async (_cwd, path) => {
      const text = path === pathA ? textA : textB;
      return {
        kind: "text",
        bytes: new TextEncoder().encode(text),
        mime: "text/plain",
        size: text.length,
        path,
        modifiedAt: "",
      };
    };

    try {
      dispose = freshWeb.render(
        () => (
          <FreshFilePreviewView
            target={target()}
            readFile={readFile}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );

      const line1Before = await vi.waitFor(() =>
        must(host.querySelector<HTMLDivElement>('[data-line="1"]') ?? undefined),
      );
      expect(
        host
          .querySelector<HTMLElement>('[aria-label="worker-a.ts contents"]')
          ?.getAttribute("data-virtualized"),
      ).toBe("true");
      expect(line1Before.lastElementChild?.textContent).toBe("const alpha_1: number = 1;");
      expect(line1Before.lastElementChild?.querySelectorAll("span").length).toBe(0);

      await vi.waitFor(() => expect(pending).toHaveLength(1));
      expect(preload).not.toHaveBeenCalled();

      setTarget({
        path: pathB,
        line: null,
        endLine: null,
        origin: freshPreview.LOCAL_FILE_ORIGIN,
      });
      freshSolid.flush();
      expect(host.querySelector('[data-line="1"]')?.lastElementChild?.textContent).toBe(
        'export function beta_1(): string { return "1"; }',
      );

      await pending.shift()!();
      freshSolid.flush();
      expect(
        host.querySelector('[data-line="1"]')?.lastElementChild?.querySelectorAll("span").length,
      ).toBe(0);

      const line1TextBefore =
        host.querySelector<HTMLDivElement>('[data-line="1"]')!.lastElementChild!;
      const line2TextBefore =
        host.querySelector<HTMLDivElement>('[data-line="2"]')!.lastElementChild!;
      const sel = window.getSelection()!;
      const range = document.createRange();
      range.setStart(line1TextBefore.firstChild!, 7);
      range.setEnd(line2TextBefore.firstChild!, 22);
      sel.removeAllRanges();
      sel.addRange(range);
      const selectedBefore = sel.toString();
      expect(selectedBefore).toContain("function beta_1()");

      await vi.waitFor(() => expect(pending).toHaveLength(1));
      await pending.shift()!();
      freshSolid.flush();

      const line1After = host.querySelector<HTMLDivElement>('[data-line="1"]')!;
      expect(line1After).toBe(line1Before);
      expect(line1After.lastElementChild?.textContent).toBe(
        'export function beta_1(): string { return "1"; }',
      );
      expect(line1After.lastElementChild?.querySelectorAll("span").length).toBeGreaterThan(0);
      expect(sel.rangeCount).toBe(1);
      expect(sel.toString()).toBe(selectedBefore);
    } finally {
      preload.mockRestore();
      freshPreview.forgetPreview(freshPreview.previewCacheKey(pathA, null));
      freshPreview.forgetPreview(freshPreview.previewCacheKey(pathB, null));
      vi.resetModules();
    }
  });

  it("preserves user selection across async syntax coloring in non-virtualized wrapped FilePreviewView", async () => {
    const pending: (() => Promise<void>)[] = [];
    class FakeWorker {
      private listeners = new Map<string, ((event: MessageEvent<unknown>) => void)[]>();
      private handler = createHighlightWorkerHandler((response) => {
        const event = { data: response } as MessageEvent<unknown>;
        for (const fn of this.listeners.get("message") ?? []) fn(event);
      });

      postMessage(data: unknown) {
        pending.push(() => this.handler(data));
      }

      addEventListener(type: string, fn: (event: MessageEvent<unknown>) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }

      terminate() {}
    }

    vi.stubGlobal("Worker", FakeWorker);
    vi.resetModules();
    const freshSolid = await import("solid-js");
    const freshWeb = await import("@solidjs/web");
    const { default: FreshFilePreviewView } = await import("./FilePreviewView");
    const freshPreview = await import("../../lib/media/filePreview");

    const path = "/Users/me/wrapped-selection.ts";
    const text = Array.from(
      { length: 700 },
      (_, i) => `const wrapped_${i + 1}: number = ${i + 1};`,
    ).join("\n");
    freshPreview.cachePreview(freshPreview.previewCacheKey(path, null), {
      text,
      size: text.length,
    });
    const readFile = vi.fn(() => new Promise<never>(() => {}));

    try {
      dispose = freshWeb.render(
        () => (
          <FreshFilePreviewView
            target={{ path, line: null, endLine: null, origin: freshPreview.LOCAL_FILE_ORIGIN }}
            readFile={readFile}
            listDirectory={null}
            connected
            onOpen={() => {}}
            onOpenMediaViewer={() => {}}
            onListing={() => {}}
          />
        ),
        host,
      );

      host.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]')!.click();
      freshSolid.flush();
      const scroller = host.querySelector<HTMLElement>(
        '[aria-label="wrapped-selection.ts contents"]',
      )!;
      expect(scroller.getAttribute("data-virtualized")).toBeNull();
      expect(scroller.getAttribute("data-wrap")).toBe("true");

      const row1 = scroller.querySelector<HTMLDivElement>('[data-line="1"]')!;
      const row2 = scroller.querySelector<HTMLDivElement>('[data-line="2"]')!;
      const sel = window.getSelection()!;
      const range = document.createRange();
      range.setStart(row1.lastElementChild!.firstChild!, 6);
      range.setEnd(row2.lastElementChild!.firstChild!, 15);
      sel.removeAllRanges();
      sel.addRange(range);
      const beforeText = sel.toString();
      expect(beforeText).toContain("wrapped_1");

      await vi.waitFor(() => expect(pending).toHaveLength(1));
      await pending.shift()!();
      freshSolid.flush();
      await Promise.resolve();

      expect(row1.lastElementChild!.querySelectorAll("span").length).toBeGreaterThan(0);
      expect(sel.rangeCount).toBe(1);
      expect(sel.toString()).toBe(beforeText);
    } finally {
      freshPreview.forgetPreview(freshPreview.previewCacheKey(path, null));
      vi.resetModules();
    }
  });
});

function setVideoMetrics(
  video: HTMLVideoElement,
  metrics: { videoWidth: number; videoHeight: number; readyState?: number },
) {
  Object.defineProperty(video, "videoWidth", {
    configurable: true,
    value: metrics.videoWidth,
  });
  Object.defineProperty(video, "videoHeight", {
    configurable: true,
    value: metrics.videoHeight,
  });
  if (metrics.readyState !== undefined) {
    Object.defineProperty(video, "readyState", {
      configurable: true,
      value: metrics.readyState,
    });
  }
}

function renderVideoPreview(initialPath: string) {
  const [target, setTarget] = createSignal<FilePreviewTarget>({
    path: initialPath,
    line: null,
    endLine: null,
    origin: LOCAL_FILE_ORIGIN,
  });
  dispose = render(
    () => (
      <FilePreviewView
        target={target()}
        readFile={null}
        listDirectory={null}
        connected
        onOpen={() => {}}
        onOpenMediaViewer={() => {}}
        onListing={() => {}}
      />
    ),
    host,
  );
  return {
    setPath: (path: string) =>
      setTarget({ path, line: null, endLine: null, origin: LOCAL_FILE_ORIGIN }),
  };
}

describe("FilePreviewView VideoView lifecycle", () => {
  it("hides uncached video until loadedmetadata, then sizes, reveals, and caches dimensions", () => {
    const path = "/Users/me/demo.mp4";
    const src = `/local-video?path=${encodeURIComponent(path)}`;
    renderVideoPreview(path);

    const video = host.querySelector("video")!;
    expect(video).not.toBeNull();
    expect(video.getAttribute("src")).toBe(src);
    expect(video.getAttribute("data-pending")).toBe("true");
    expect(video.getAttribute("aria-hidden")).toBe("true");
    expect(video.getAttribute("tabindex")).toBe("-1");
    expect(video.getAttribute("data-sized")).toBeNull();
    expect(video.getAttribute("data-reveal")).toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();

    setVideoMetrics(video, { videoWidth: 800, videoHeight: 640, readyState: 1 });
    video.dispatchEvent(new Event("loadedmetadata"));
    flushSync();

    expect(host.querySelector("video")).toBe(video);
    expect(video.getAttribute("data-pending")).toBeNull();
    expect(video.getAttribute("aria-hidden")).toBeNull();
    expect(video.getAttribute("tabindex")).toBe("0");
    expect(video.getAttribute("data-sized")).toBe("true");
    expect(video.style.getPropertyValue("--vw")).toBe("800");
    expect(video.style.getPropertyValue("--vh")).toBe("640");
    expect(video.getAttribute("data-reveal")).toBe("fade");
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(getCachedImageDims(src)).toEqual({ w: 800, h: 640 });
  });

  it("renders cached video immediately, ignores matching metadata, and updates when overwritten", () => {
    const path = "/Users/me/cached.mp4";
    const src = `/local-video?path=${encodeURIComponent(path)}`;
    setCachedImageDims(src, 800, 640);
    renderVideoPreview(path);

    const video = host.querySelector("video")!;
    expect(video.getAttribute("data-pending")).toBeNull();
    expect(video.getAttribute("aria-hidden")).toBeNull();
    expect(video.getAttribute("tabindex")).toBe("0");
    expect(video.getAttribute("data-reveal")).toBeNull();
    expect(video.getAttribute("data-sized")).toBe("true");
    expect(video.style.getPropertyValue("--vw")).toBe("800");
    expect(video.style.getPropertyValue("--vh")).toBe("640");
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();

    const setAttrSpy = vi.spyOn(video, "setAttribute");
    setVideoMetrics(video, { videoWidth: 800, videoHeight: 640, readyState: 1 });
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(setAttrSpy).not.toHaveBeenCalled();

    setVideoMetrics(video, { videoWidth: 480, videoHeight: 800, readyState: 1 });
    video.dispatchEvent(new Event("loadedmetadata"));
    flushSync();
    expect(video.style.getPropertyValue("--vw")).toBe("480");
    expect(video.style.getPropertyValue("--vh")).toBe("800");
    expect(video.getAttribute("data-reveal")).toBeNull();
    expect(getCachedImageDims(src)).toEqual({ w: 480, h: 800 });
  });

  it("settles synchronously when browser metadata is already available on mount", () => {
    const path = "/Users/me/sync-cached.mp4";
    const src = `/local-video?path=${encodeURIComponent(path)}`;
    const readySpy = vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
    const widthSpy = vi
      .spyOn(HTMLVideoElement.prototype, "videoWidth", "get")
      .mockReturnValue(1280);
    const heightSpy = vi
      .spyOn(HTMLVideoElement.prototype, "videoHeight", "get")
      .mockReturnValue(720);
    try {
      renderVideoPreview(path);
      const video = host.querySelector("video")!;
      expect(video.getAttribute("data-pending")).toBeNull();
      expect(video.getAttribute("data-sized")).toBe("true");
      expect(video.style.getPropertyValue("--vw")).toBe("1280");
      expect(video.style.getPropertyValue("--vh")).toBe("720");
      expect(video.getAttribute("data-reveal")).toBeNull();
      expect(getCachedImageDims(src)).toEqual({ w: 1280, h: 720 });
    } finally {
      readySpy.mockRestore();
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    }
  });

  it("transitions out of loading without data-sized for audio-only or zero-dimension metadata", () => {
    const path = "/Users/me/audio-only.mp4";
    const src = `/local-video?path=${encodeURIComponent(path)}`;
    renderVideoPreview(path);

    const video = host.querySelector("video")!;
    expect(video.getAttribute("data-pending")).toBe("true");

    setVideoMetrics(video, { videoWidth: 0, videoHeight: 0, readyState: 1 });
    video.dispatchEvent(new Event("loadedmetadata"));
    flushSync();

    expect(video.getAttribute("data-pending")).toBeNull();
    expect(video.getAttribute("aria-hidden")).toBeNull();
    expect(video.getAttribute("tabindex")).toBe("0");
    expect(video.getAttribute("data-sized")).toBeNull();
    expect(video.style.getPropertyValue("--vw")).toBe("");
    expect(video.style.getPropertyValue("--vh")).toBe("");
    expect(video.getAttribute("data-reveal")).toBe("fade");
    expect(getCachedImageDims(src)).toBeNull();
  });

  it("shows error pane on failure, remounts in loading state on Retry, and recovers", () => {
    const path = "/Users/me/flaky.mp4";
    const src = `/local-video?path=${encodeURIComponent(path)}`;
    setCachedImageDims(src, 800, 640);
    renderVideoPreview(path);

    const firstVideo = host.querySelector("video")!;
    firstVideo.dispatchEvent(new Event("error"));
    flushSync();

    expect(host.querySelector("video")).toBeNull();
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert).not.toBeNull();
    expect(alert.textContent).toContain("Couldn't load the video");

    const retryBtn = alert.querySelector("button")!;
    retryBtn.click();
    flushSync();

    const secondVideo = host.querySelector("video")!;
    expect(secondVideo).not.toBeNull();
    expect(secondVideo).not.toBe(firstVideo);
    expect(secondVideo.getAttribute("src")).toBe(`${src}&_r=1`);
    expect(secondVideo.getAttribute("data-pending")).toBe("true");
    expect(secondVideo.getAttribute("data-sized")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    setVideoMetrics(firstVideo, { videoWidth: 640, videoHeight: 480, readyState: 1 });
    firstVideo.dispatchEvent(new Event("loadedmetadata"));
    flushSync();
    expect(secondVideo.getAttribute("data-pending")).toBe("true");

    setVideoMetrics(secondVideo, { videoWidth: 1280, videoHeight: 720, readyState: 1 });
    secondVideo.dispatchEvent(new Event("loadedmetadata"));
    flushSync();
    expect(secondVideo.getAttribute("data-pending")).toBeNull();
    expect(secondVideo.getAttribute("data-sized")).toBe("true");
    expect(secondVideo.style.getPropertyValue("--vw")).toBe("1280");
    expect(secondVideo.style.getPropertyValue("--vh")).toBe("720");
    expect(secondVideo.getAttribute("data-reveal")).toBe("fade");
    expect(getCachedImageDims(src)).toEqual({ w: 1280, h: 720 });
  });

  it("resets synchronously on path change, remounts video, and ignores stale events", () => {
    const firstPath = "/Users/me/first.mp4";
    const secondPath = "/Users/me/second.mp4";
    const { setPath } = renderVideoPreview(firstPath);

    const firstVideo = host.querySelector("video")!;
    setVideoMetrics(firstVideo, { videoWidth: 800, videoHeight: 640, readyState: 1 });
    firstVideo.dispatchEvent(new Event("loadedmetadata"));
    flushSync();
    expect(firstVideo.getAttribute("data-pending")).toBeNull();

    setPath(secondPath);
    flushSync();
    const secondVideo = host.querySelector("video")!;
    expect(secondVideo).not.toBeNull();
    expect(secondVideo).not.toBe(firstVideo);
    expect(secondVideo.getAttribute("src")).toBe(
      `/local-video?path=${encodeURIComponent(secondPath)}`,
    );
    expect(secondVideo.getAttribute("data-pending")).toBe("true");
    expect(secondVideo.getAttribute("data-sized")).toBeNull();

    firstVideo.dispatchEvent(new Event("error"));
    flushSync();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector("video")).toBe(secondVideo);

    setVideoMetrics(firstVideo, { videoWidth: 320, videoHeight: 240, readyState: 1 });
    firstVideo.dispatchEvent(new Event("loadedmetadata"));
    flushSync();
    expect(secondVideo.getAttribute("data-pending")).toBe("true");

    setPath(firstPath);
    flushSync();
    const revisitedFirst = host.querySelector("video")!;
    expect(revisitedFirst).not.toBe(secondVideo);
    expect(revisitedFirst.getAttribute("data-pending")).toBeNull();
    expect(revisitedFirst.getAttribute("data-sized")).toBe("true");
    expect(revisitedFirst.style.getPropertyValue("--vw")).toBe("800");
    expect(revisitedFirst.style.getPropertyValue("--vh")).toBe("640");
  });

  it("evicts stale cached dimensions when a cached file becomes audio-only", () => {
    const path = "/Users/me/replaced-audio.mp4";
    const src = `/local-video?path=${encodeURIComponent(path)}`;
    setCachedImageDims(src, 480, 800);
    renderVideoPreview(path);

    const video = host.querySelector("video")!;
    expect(video.getAttribute("data-sized")).toBe("true");
    expect(video.style.getPropertyValue("--vw")).toBe("480");
    expect(video.style.getPropertyValue("--vh")).toBe("800");

    setVideoMetrics(video, { videoWidth: 0, videoHeight: 0, readyState: 1 });
    video.dispatchEvent(new Event("loadedmetadata"));
    flushSync();

    expect(video.getAttribute("data-sized")).toBeNull();
    expect(video.style.getPropertyValue("--vw")).toBe("");
    expect(video.style.getPropertyValue("--vh")).toBe("");
    expect(getCachedImageDims(src)).toBeNull();

    dispose?.();
    dispose = null;

    renderVideoPreview(path);
    const reopened = host.querySelector("video")!;
    expect(reopened.getAttribute("data-pending")).toBe("true");
    expect(reopened.getAttribute("data-sized")).toBeNull();
  });

  it("keeps focus inside the dialog across keyboard Retry and restores it to the video unless moved", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.tabIndex = 0;
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    const body = document.createElement("div");
    dialog.append(closeBtn, body);
    host.append(dialog);

    const path = "/Users/me/retry-focus.mp4";
    dispose = render(
      () => (
        <FilePreviewView
          target={{ path, line: null, endLine: null, origin: LOCAL_FILE_ORIGIN }}
          readFile={null}
          listDirectory={null}
          connected
          onOpen={() => {}}
          onOpenMediaViewer={() => {}}
          onListing={() => {}}
        />
      ),
      body,
    );

    body.querySelector("video")!.dispatchEvent(new Event("error"));
    flushSync();
    const retryBtn = body.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    retryBtn.focus();
    expect(document.activeElement).toBe(retryBtn);

    retryBtn.click();
    flushSync();
    expect(document.activeElement).toBe(dialog);

    const recovered = body.querySelector("video")!;
    setVideoMetrics(recovered, { videoWidth: 800, videoHeight: 640, readyState: 1 });
    recovered.dispatchEvent(new Event("loadedmetadata"));
    await Promise.resolve();
    expect(document.activeElement).toBe(recovered);

    recovered.dispatchEvent(new Event("error"));
    flushSync();
    const secondRetryBtn = body.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    await Promise.resolve();
    expect(document.activeElement).toBe(secondRetryBtn);

    secondRetryBtn.click();
    flushSync();
    expect(document.activeElement).toBe(dialog);

    closeBtn.focus();
    const thirdVideo = body.querySelector("video")!;
    setVideoMetrics(thirdVideo, { videoWidth: 800, videoHeight: 640, readyState: 1 });
    thirdVideo.dispatchEvent(new Event("loadedmetadata"));
    await Promise.resolve();
    expect(document.activeElement).toBe(closeBtn);

    thirdVideo.dispatchEvent(new Event("error"));
    await Promise.resolve();
    expect(document.activeElement).toBe(closeBtn);
  });
});
