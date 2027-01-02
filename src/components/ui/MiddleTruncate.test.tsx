import { createSignal, flush, For, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { stubFrames } from "../../test/domStubs";
import { fitMiddleText, MiddleTruncate, splitMiddleText } from "./MiddleTruncate";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
    const frames = stubFrames();
    const width = vi.spyOn(Element.prototype, "clientWidth", "get");
    const observe = vi.spyOn(ResizeObserver.prototype, "observe");
    const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect");
    const [value, setValue] = createSignal("src/components/ui/first.ts");
    dispose = render(() => <MiddleTruncate text={value()} />, document.body);
    const root = document.body.firstElementChild!;
    expect(observe).toHaveBeenCalledWith(root);
    observe.mockClear();
    frames.flush();
    expect(width.mock.contexts).toContain(root);

    for (const text of ["src/components/ui/other.ts", "a.ts"]) {
      width.mockClear();
      setValue(text);
      flush();
      expect(root.textContent).toBe(text);
      frames.flush();
      expect(width.mock.contexts).toContain(root);
    }
    expect(observe).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    dispose();
    dispose = null;
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("shares one ResizeObserver across mounted instances and batches all reads before writes in one frame", () => {
    const frames = stubFrames();
    const callbacks: Array<(entries: Pick<ResizeObserverEntry, "target">[]) => void> = [];
    const observed = new Set<Element>();
    const unobserved: Element[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: Pick<ResizeObserverEntry, "target">[]) => void) {
          callbacks.push(callback);
        }
        observe(el: Element) {
          observed.add(el);
        }
        unobserve(el: Element) {
          observed.delete(el);
          unobserved.push(el);
        }
        disconnect = disconnect;
      },
    );

    const [showSecond, setShowSecond] = createSignal(true);
    dispose = render(
      () => (
        <div>
          <MiddleTruncate text="src/components/ui/first-very-long-file.tsx" />
          <Show when={showSecond()}>
            <MiddleTruncate text="src/components/ui/second-very-long-file.tsx" />
          </Show>
        </div>
      ),
      document.body,
    );
    expect(callbacks).toHaveLength(1);
    const container = must(document.body.firstElementChild ?? undefined, "truncate container");
    const roots = Array.from(container.querySelectorAll<HTMLElement>(":scope > span"));
    expect(roots).toHaveLength(2);
    const firstRoot = must(roots[0], "first truncate root");
    const secondRoot = must(roots[1], "second truncate root");
    expect(observed.has(firstRoot)).toBe(true);
    expect(observed.has(secondRoot)).toBe(true);

    frames.flush();

    const ops: string[] = [];
    const origRange = document.createRange.bind(document);
    vi.spyOn(document, "createRange").mockImplementation(() => {
      const range = origRange();
      range.getBoundingClientRect = () =>
        new DOMRect(0, 0, (range.endOffset - range.startOffset) * 8, 16);
      return range;
    });

    for (const [idx, root] of roots.entries()) {
      const spans = Array.from(root.querySelectorAll<HTMLElement>(":scope > span"));
      const startEl = must(spans[0], "start span");
      const displayEl = must(spans[3], "display span");
      Object.defineProperty(root, "clientWidth", {
        configurable: true,
        get: () => {
          ops.push(`read:${idx}`);
          return 120;
        },
      });
      Object.defineProperty(startEl, "clientWidth", { configurable: true, get: () => 80 });
      Object.defineProperty(startEl, "scrollWidth", { configurable: true, get: () => 240 });
      vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 16));
      vi.spyOn(startEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 80, 16));
      vi.spyOn(displayEl, "getBoundingClientRect").mockReturnValue(new DOMRect(110, 0, 10, 16));
      const realDataset = displayEl.dataset;
      Object.defineProperty(displayEl, "dataset", {
        configurable: true,
        get: () =>
          new Proxy(realDataset, {
            set(target, prop, value, receiver) {
              if (prop === "start") ops.push(`write:${idx}`);
              return Reflect.set(target, prop, value, receiver);
            },
          }),
      });
    }

    callbacks[0]?.([{ target: firstRoot }, { target: secondRoot }]);
    expect(ops).toEqual([]);
    expect(frames.pending()).toBe(1);

    frames.flush();
    expect(ops).toEqual(["read:0", "read:1", "write:0", "write:1"]);
    expect(firstRoot.querySelector("[data-start]")).not.toBeNull();
    expect(secondRoot.querySelector("[data-start]")).not.toBeNull();

    setShowSecond(false);
    flush();
    expect(unobserved).toContain(secondRoot);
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
});
