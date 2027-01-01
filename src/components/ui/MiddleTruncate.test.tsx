import { createSignal, flush, For } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyPathButton } from "./FileActions";
import { FileChip } from "./FileChip";
import { fitMiddleText, MiddleTruncate, splitMiddleText } from "./MiddleTruncate";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("splitMiddleText", () => {
  it("preserves exact original text across paths, branches, filenames, and unbroken strings", () => {
    const samples = [
      "main",
      "report.pdf",
      "Default branch",
      "Pasted text",
      "Screen Shot 2026.png",
      "a b c d e f g h",
      "foo  bar  baz.txt",
      "feat/split",
      "feature/continuity-mobile-v",
      "list-日本語名称",
      "release🚀1234567",
      "team-👩‍👩‍👧‍👦-preview-v2",
      "~/Developer/ren/src/components/ui/FileChip.tsx",
      "~/Developer/ren/src/components/ui/MiddleTruncate.tsx",
      "feat/very-long-branch-name-for-testing-on-360px",
      "very-long-attachment-filename-with-hyphens-2026-12-24-final-v2.pdf",
      `${"a".repeat(60)}.tsx`,
    ];
    for (const sample of samples) {
      const parts = splitMiddleText(sample);
      expect(parts.start + parts.end).toBe(sample);
      expect(parts.start).not.toContain("...");
      expect(parts.end).not.toContain("...");
      expect(parts.start.isWellFormed()).toBe(true);
      expect(parts.end.isWellFormed()).toBe(true);
    }
    expect(splitMiddleText("~/Developer/ren/src/components/ui/FileChip.tsx")).toEqual({
      start: "~/Developer/ren/src/components/ui",
      end: "/FileChip.tsx",
    });
    expect(splitMiddleText("~/Developer/ren/src/components/ui/MiddleTruncate.tsx")).toEqual({
      start: "~/Developer/ren/src/components/ui/MiddleTrun",
      end: "cate.tsx",
    });
    expect(splitMiddleText("feature/continuity-mobile-v")).toEqual({
      start: "feature/continuity",
      end: "-mobile-v",
    });
    expect(splitMiddleText("list-日本語名称")).toEqual({
      start: "list-日本",
      end: "語名称",
    });
    expect(splitMiddleText("release🚀1234567")).toEqual({
      start: "release🚀",
      end: "1234567",
    });
    expect(splitMiddleText("feat/very-long-branch-name-for-testing-on-360px").end).toBe("-360px");
    expect(splitMiddleText("feat/ds-continuity-mobile-stepper").end).toBe("-stepper");
    expect(splitMiddleText("report.pdf")).toEqual({ start: "report", end: ".pdf" });
    expect(splitMiddleText("Default branch")).toEqual({ start: "Default ", end: "branch" });
    expect(splitMiddleText("Pasted text")).toEqual({ start: "Pasted ", end: "text" });
    expect(splitMiddleText("Screen Shot 2026.png")).toEqual({
      start: "Screen Shot ",
      end: "2026.png",
    });
    expect(splitMiddleText("a b c d e f g h")).toEqual({
      start: "a b c d e",
      end: " f g h",
    });
    expect(splitMiddleText("foo  bar  baz.txt")).toEqual({
      start: "foo  bar  baz",
      end: ".txt",
    });
  });
});

describe("MiddleTruncate", () => {
  it("remeasures live text without waiting for a resize or replacing the observer", () => {
    const width = vi.spyOn(Element.prototype, "clientWidth", "get");
    const observe = vi.spyOn(ResizeObserver.prototype, "observe");
    const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect");
    const [value, setValue] = createSignal("src/components/ui/first.ts");
    dispose = render(() => <MiddleTruncate text={value()} />, document.body);
    const root = document.body.firstElementChild!;
    expect(observe).toHaveBeenCalledWith(root);
    observe.mockClear();
    expect(width.mock.contexts).toContain(root);

    for (const text of ["src/components/ui/other.ts", "a.ts"]) {
      width.mockClear();
      setValue(text);
      flush();
      expect(root.textContent).toBe(text);
      expect(width.mock.contexts).toContain(root);
    }
    expect(observe).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    dispose();
    dispose = null;
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("exposes one intact text node across path, filename and branch updates", () => {
    const [value, setValue] = createSignal("");
    dispose = render(() => <MiddleTruncate text={value()} tooltip />, document.body);
    const el = document.body.firstElementChild!;
    for (const text of ["src/cache/lru.ts", "lru.ts", "feat/stream-cache"]) {
      setValue(text);
      flush();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const exposed = [];
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.parentElement?.closest('[aria-hidden="true"]')) exposed.push(node.textContent);
      }
      expect(exposed).toEqual([text]);
      expect(el.textContent).toBe(text);
      expect(el.getAttribute("data-tooltip")).toBe(text);
    }
  });

  it("fits complete graphemes around the ellipsis and preserves the filename tail", () => {
    const fit = (text: string, budget: number) =>
      fitMiddleText(splitMiddleText(text), budget, (_, start, end) => end - start);
    expect(fit("seq-0003-shell-curl-logs_fan.txt", 25)).toEqual({
      start: "seq-0003-shell-cu",
      end: "_fan.txt",
    });
    expect(fit("seq-0003-shell-curl-logs_fan.txt", 4)).toEqual({ start: "", end: ".txt" });
    expect(fit("a👩‍💻-notes.txt", 5)).toEqual({ start: "a", end: ".txt" });
  });

  it("keeps boundary and consecutive spaces intact in labels and tooltips", () => {
    const samples = [
      "Default branch",
      "Pasted text",
      "Screen Shot 2026.png",
      "a b c d e f g h",
      "foo  bar  baz.txt",
    ];
    dispose = render(
      () => (
        <div>
          <For each={samples}>{(text) => <MiddleTruncate text={text} tooltip />}</For>
        </div>
      ),
      document.body,
    );
    const items = Array.from(document.body.firstElementChild!.children) as HTMLElement[];
    expect(items).toHaveLength(samples.length);
    for (const [index, text] of samples.entries()) {
      const el = items[index]!;
      expect(el.getAttribute("translate")).toBe("no");
      expect(el.textContent).toBe(text);
      expect(el.getAttribute("data-tooltip")).toBe(text);
      expect(el.getAttribute("data-tooltip-overflow")).toBe("true");
    }
  });

  it("flattens embedded line breaks for single-line display while preserving raw copy and tooltip values", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const rawPath = "/demo/one\ntwo\r\nthree.txt";
    dispose = render(
      () => (
        <div>
          <MiddleTruncate text={rawPath} tooltip />
          <CopyPathButton path={rawPath} />
        </div>
      ),
      document.body,
    );

    const truncateEl = document.body.querySelector<HTMLElement>('[data-tooltip-overflow="true"]')!;
    expect(truncateEl.textContent).toBe("/demo/one two three.txt");
    expect(truncateEl.getAttribute("data-tooltip")).toBe(rawPath);

    const pathBtn = document.body.querySelector<HTMLButtonElement>("button")!;
    expect(pathBtn.getAttribute("aria-label")).toBe(`Copy path ${rawPath}`);
    expect(pathBtn.querySelector('[translate="no"]')?.textContent).toBe("/demo/one two three.txt");
    pathBtn.click();
    expect(writeText).toHaveBeenCalledWith(rawPath);
  });

  it("applies translate=no, preserves full accessible/selectable text, and wires overflow tooltip", () => {
    const fullPath = "~/Developer/ren/src/components/ui/MiddleTruncate.tsx";
    dispose = render(() => <MiddleTruncate text={fullPath} tooltip />, document.body);
    const el = document.body.firstElementChild as HTMLElement;
    expect(el.getAttribute("translate")).toBe("no");
    expect(el.textContent).toBe(fullPath);
    expect(el.textContent).not.toContain("...");
    expect(el.getAttribute("data-tooltip")).toBe(fullPath);
    expect(el.getAttribute("data-tooltip-overflow")).toBe("true");
    const selection = window.getSelection()!;
    selection.selectAllChildren(el);
    expect(selection.toString()).toBe(fullPath);
    selection.removeAllRanges();
  });

  it("wires into CopyPathButton and FileChip with translate=no and full copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const fullPath = "/Users/alex/Developer/ren/src/components/ui/MiddleTruncate.tsx";
    dispose = render(
      () => (
        <div>
          <CopyPathButton path={fullPath} />
          <FileChip kind="file" label="very-long-attachment-filename-final-v2.pdf" />
        </div>
      ),
      document.body,
    );

    const pathBtn = document.body.querySelector<HTMLButtonElement>(
      `[aria-label="Copy path ${fullPath}"]`,
    )!;
    expect(pathBtn.querySelector('[translate="no"]')).not.toBeNull();
    pathBtn.click();
    expect(writeText).toHaveBeenCalledWith(fullPath);

    const chipTruncate = document.body.querySelector<HTMLElement>(
      '[data-tooltip="very-long-attachment-filename-final-v2.pdf"][data-tooltip-overflow="true"]',
    )!;
    expect(chipTruncate).not.toBeNull();
    expect(chipTruncate.getAttribute("translate")).toBe("no");
    expect(chipTruncate.textContent).toBe("very-long-attachment-filename-final-v2.pdf");
  });
});
