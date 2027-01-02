import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocationDiffFile } from "../../lib/git/locationDiff";
import { FileDiff } from "./FileDiff";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

const diffFile = (
  path: string,
  lines: Array<{ type: "context" | "add" | "remove"; content: string }>,
): LocationDiffFile => ({
  path,
  status: "ok",
  isNew: false,
  isDeleted: false,
  additions: lines.filter((l) => l.type === "add").length,
  deletions: lines.filter((l) => l.type === "remove").length,
  hunks: [
    {
      oldStart: 1,
      oldCount: lines.filter((l) => l.type !== "add").length,
      newStart: 1,
      newCount: lines.filter((l) => l.type !== "remove").length,
      lines,
    },
  ],
});

describe("FileDiff contract", () => {
  it("formats headers cleanly and drops empty root bars", () => {
    const check = (
      path: string,
      expected: { additions: number; deletions: number; tag: string | null },
    ) => {
      dispose?.();
      dispose = render(
        () => (
          <FileDiff
            path={path}
            showHeader
            file={null}
            expected={expected}
            loading={false}
            fallback="Empty"
          />
        ),
        host,
      );
      return (
        host.querySelector('[role="region"]')!.parentElement!.previousElementSibling?.textContent ??
        null
      );
    };
    expect(check("src/lib/one.ts", { additions: 3, deletions: 1, tag: null })).toBe(
      "src/lib/+3−13 additions, 1 deletion",
    );
    expect(check("README.md", { additions: 0, deletions: 0, tag: null })).toBeNull();
    expect(check("logo.png", { additions: 0, deletions: 0, tag: "Binary" })).toBe("Binary");
  });

  it("keys diff DOM by path, resets scroll on switch, and keeps DOM on same-path refresh", () => {
    const [active, setActive] = createSignal(
      diffFile("src/a.ts", [{ type: "add", content: "alpha" }]),
    );
    dispose = render(
      () => <FileDiff path={active().path} file={active()} loading={false} fallback="Empty" />,
      host,
    );
    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    const firstLines = region.firstElementChild!;
    region.scrollTop = 180;
    setActive(diffFile("src/b.ts", [{ type: "add", content: "beta" }]));
    flushSync();
    expect(region.scrollTop).toBe(0);
    const secondLines = region.firstElementChild!;
    expect(secondLines).not.toBe(firstLines);
    setActive(
      diffFile("src/b.ts", [
        { type: "add", content: "beta" },
        { type: "add", content: "gamma" },
      ]),
    );
    flushSync();
    expect(region.firstElementChild).toBe(secondLines);
  });

  it.each([0, 400])("updates paired marks and plain rows with %i trailing lines", (count) => {
    const file = (content: string) =>
      diffFile("a.ts", [
        { type: "remove", content: "const value = old;" },
        { type: "add", content },
        ...Array.from({ length: count }, () => ({ type: "context" as const, content: "rest" })),
      ]);
    const [active, setActive] = createSignal(file("const value = next;"));
    dispose = render(
      () => <FileDiff path="a.ts" file={active()} loading={false} fallback="Empty" />,
      host,
    );
    expect(Array.from(host.querySelectorAll("mark"), (mark) => mark.textContent)).toEqual([
      "old",
      "next",
    ]);
    setActive(file("return;"));
    flushSync();
    expect(host.querySelector("mark")).toBeNull();
    expect(host.querySelector('[data-kind="remove"]')?.textContent).toBe("- const value = old;");
    setActive(file("break;"));
    flushSync();
    expect(host.querySelector('[data-kind="add"]')?.textContent).toBe("+ break;");
  });

  it("virtualizes diffs strictly over 400 rows, updates on scroll, and preserves scroll when crossing 400 -> 401", () => {
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ type: "context" as const, content: `row ${i + 1}` }));
    const [active, setActive] = createSignal(diffFile("src/grow.ts", rows(400)));
    dispose = render(
      () => <FileDiff path={active().path} file={active()} loading={false} fallback="Empty" />,
      host,
    );
    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    Object.defineProperty(region, "clientHeight", { value: 600, configurable: true });
    expect(region.getAttribute("data-virtualized")).toBeNull();
    expect(region.querySelectorAll("[data-kind]").length).toBe(400);
    region.scrollTop = 100 * 20;

    setActive(diffFile("src/grow.ts", rows(401)));
    flushSync();
    expect(region.getAttribute("data-virtualized")).toBe("true");
    expect(region.scrollTop).toBe(100 * 20);
    expect(region.querySelectorAll("[data-kind]").length).toBeLessThan(120);
    expect(region.textContent).toContain("row 101");

    const track = region.firstElementChild!.firstElementChild as HTMLElement;
    const rowsEl = track.firstElementChild as HTMLElement;
    const expectedHeight = `${401 * 20}px`;
    expect(track.style.height).toBe(expectedHeight);
    const initialTransform = `translate3d(0px, ${(100 - 1 - 40) * 20}px, 0px)`;
    expect(rowsEl.style.transform).toBe(initialTransform);

    region.scrollTop = 100 * 20 + 200;
    region.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(track.style.height).toBe(expectedHeight);
    expect(rowsEl.style.transform).toBe(initialTransform);

    const overlapping = Array.from(region.querySelectorAll("[data-kind]")).find((row) =>
      row.textContent?.endsWith("row 151"),
    );
    expect(overlapping).toBeDefined();
    region.scrollTop = 150 * 20;
    region.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(region.contains(overlapping!)).toBe(true);

    region.scrollTop = 250 * 20;
    region.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(track.style.height).toBe(expectedHeight);
    expect(rowsEl.style.transform).toBe(`translate3d(0px, ${(250 - 1 - 40) * 20}px, 0px)`);

    setActive(diffFile("src/other.ts", rows(2800)));
    flushSync();
    expect(region.getAttribute("data-virtualized")).toBe("true");
    expect(region.scrollTop).toBe(0);
    expect(region.textContent).toContain("row 1");
  });

  it("recycles virtual diff row DOM slots across disjoint scroll jumps and clears stale attributes and marks", () => {
    const file: LocationDiffFile = {
      path: "src/recycle.ts",
      status: "ok",
      isNew: false,
      isDeleted: false,
      additions: 20,
      deletions: 20,
      hunks: [
        {
          oldStart: 1,
          oldCount: 2620,
          newStart: 1,
          newCount: 2620,
          lines: [
            ...Array.from({ length: 20 }, (_, i) => ({
              type: "remove" as const,
              content: `const value_${i} = old_${i};`,
            })),
            ...Array.from({ length: 20 }, (_, i) => ({
              type: "add" as const,
              content: `const value_${i} = next_${i};`,
            })),
            ...Array.from({ length: 2600 }, (_, i) => ({
              type: "context" as const,
              content: `context line ${i + 1}`,
            })),
          ],
        },
        {
          oldStart: 3000,
          oldCount: 5,
          newStart: 3000,
          newCount: 5,
          lines: Array.from({ length: 5 }, (_, i) => ({
            type: "context" as const,
            content: `plain tail ${i + 1}`,
          })),
        },
      ],
    };

    dispose = render(
      () => <FileDiff path={file.path} file={file} loading={false} fallback="Empty" />,
      host,
    );
    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    Object.defineProperty(region, "clientHeight", { value: 400, configurable: true });
    region.scrollTop = 0;
    region.dispatchEvent(new Event("scroll"));
    flushSync();

    const initialSlots = Array.from(region.querySelectorAll<HTMLDivElement>("[data-kind]"));
    expect(initialSlots.length).toBeGreaterThan(20);
    expect(initialSlots[0]?.getAttribute("data-kind")).toBe("remove");
    expect(initialSlots[0]?.getAttribute("data-paired")).toBe("true");
    expect(initialSlots[0]?.getAttribute("translate")).toBe("no");
    expect(initialSlots[0]?.querySelector("mark")?.textContent).toBe("old_0");

    region.scrollTop = 2630 * 20;
    region.dispatchEvent(new Event("scroll"));
    flushSync();

    const reusedCount = initialSlots.filter((el) => region.contains(el)).length;
    expect(reusedCount).toBe(initialSlots.length);

    const gapRow = region.querySelector<HTMLDivElement>('[data-kind="gap"]');
    expect(gapRow).not.toBeNull();
    expect(gapRow?.getAttribute("data-paired")).toBeNull();
    expect(gapRow?.getAttribute("translate")).toBeNull();
    expect(gapRow?.querySelector("mark")).toBeNull();
    expect(gapRow?.querySelector("span")).toBeNull();

    const contextRows = Array.from(
      region.querySelectorAll<HTMLDivElement>('[data-kind="context"]'),
    );
    const tailRow = contextRows.find((el) => el.textContent === "  plain tail 1");
    expect(tailRow).toBeDefined();
    expect(tailRow?.getAttribute("data-paired")).toBeNull();
    expect(tailRow?.getAttribute("translate")).toBe("no");
    expect(tailRow?.querySelector("mark")).toBeNull();

    region.scrollTop = 0;
    region.dispatchEvent(new Event("scroll"));
    flushSync();
    const topAgain = region.querySelector<HTMLDivElement>("[data-kind]");
    expect(topAgain).toBe(initialSlots[0]);
    expect(topAgain?.getAttribute("data-kind")).toBe("remove");
    expect(topAgain?.getAttribute("data-paired")).toBe("true");
    expect(topAgain?.getAttribute("translate")).toBe("no");
    expect(topAgain?.querySelector("mark")?.textContent).toBe("old_0");
  });

  it("preserves native selection across overlapping virtual scroll shifts and clears it when scrolled out of range", () => {
    const file = diffFile(
      "src/select.ts",
      Array.from({ length: 3000 }, (_, i) => ({
        type: "context" as const,
        content: `line_${i + 1} value_${i + 1}`,
      })),
    );
    dispose = render(
      () => <FileDiff path={file.path} file={file} loading={false} fallback="Empty" />,
      host,
    );
    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    Object.defineProperty(region, "clientHeight", { value: 800, configurable: true });
    region.scrollTop = 10_000;
    region.dispatchEvent(new Event("scroll"));
    flushSync();

    const findRow = (label: string) =>
      Array.from(region.querySelectorAll<HTMLDivElement>("[data-kind]")).find((el) =>
        el.textContent?.includes(label),
      )!;
    const row535 = findRow("line_535 ");
    const row537 = findRow("line_537 ");
    expect(row535).toBeDefined();
    expect(row537).toBeDefined();

    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(row535.lastChild!, 0);
    range.setEnd(row537.lastChild!, "line_537 value_537".length);
    sel.removeAllRanges();
    sel.addRange(range);
    const beforeText = sel.toString();
    expect(beforeText).toContain("line_535 value_535");
    expect(beforeText).toContain("line_536 value_536");
    expect(beforeText).toContain("line_537 value_537");

    region.scrollTop = 10_640;
    region.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(sel.toString()).toBe(beforeText);

    region.scrollTop = 30_000;
    region.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(sel.rangeCount).toBe(0);
    expect(sel.toString()).toBe("");
  });

  it("preserves native selection across same-file offscreen updates and clears it if a selected row changes", () => {
    const makeAddedFile = (overrides: Readonly<Record<number, string>> = {}, prependCount = 0) =>
      diffFile("src/live.ts", [
        ...Array.from({ length: prependCount }, (_, i) => ({
          type: "remove" as const,
          content: `removed_${i + 1}`,
        })),
        ...Array.from({ length: 3000 }, (_, i) => ({
          type: "add" as const,
          content: overrides[i + 1] ?? `added_${i + 1} payload_${i + 1}`,
        })),
      ]);
    const [active, setActive] = createSignal(makeAddedFile());
    dispose = render(
      () => <FileDiff path={active().path} file={active()} loading={false} fallback="Empty" />,
      host,
    );
    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    Object.defineProperty(region, "clientHeight", { value: 800, configurable: true });
    region.scrollTop = 10_000;
    region.dispatchEvent(new Event("scroll"));
    flushSync();

    const findRow = (label: string) =>
      Array.from(region.querySelectorAll<HTMLDivElement>("[data-kind]")).find((el) =>
        el.textContent?.includes(label),
      )!;
    const row535 = findRow("added_535 ");
    const row537 = findRow("added_537 ");
    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(row535.lastChild!, 0);
    range.setEnd(row537.lastChild!, "added_537 payload_537".length);
    sel.removeAllRanges();
    sel.addRange(range);
    const beforeText = sel.toString();
    expect(beforeText).toContain("added_535 payload_535");
    expect(beforeText).toContain("added_536 payload_536");
    expect(beforeText).toContain("added_537 payload_537");

    setActive(makeAddedFile({ 3000: "added_3000 edited_tail" }));
    flushSync();
    expect(sel.toString()).toBe(beforeText);

    setActive(makeAddedFile({ 3000: "added_3000 edited_tail_2" }, 3));
    flushSync();
    expect(sel.toString()).toBe(beforeText);

    setActive(
      makeAddedFile({ 536: "added_536 mutated_middle", 3000: "added_3000 edited_tail_2" }, 3),
    );
    flushSync();
    expect(sel.rangeCount).toBe(0);
    expect(sel.toString()).toBe("");
  });

  it("supports Cmd+F across virtualized diff rows, skips gap rows, resets on file switch, and yields when inactive", async () => {
    class FakeHighlight extends Set<AbstractRange> {
      constructor(...initial: AbstractRange[]) {
        super(initial);
      }
    }
    const highlightMap = new Map<string, FakeHighlight>();
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { escape: (v: string) => v, highlights: highlightMap });

    const makeLargeDiff = (path: string): LocationDiffFile => ({
      path,
      status: "ok",
      isNew: false,
      isDeleted: false,
      additions: 2,
      deletions: 1,
      hunks: [
        {
          oldStart: 1,
          oldCount: 5,
          newStart: 1,
          newCount: 5,
          lines: [
            { type: "remove", content: "const targetAlpha = oldValue;" },
            { type: "add", content: "const targetAlpha = newValue;" },
            { type: "context", content: "const filler = 1;" },
            { type: "context", content: "const filler = 2;" },
            { type: "context", content: "const filler = 3;" },
          ],
        },
        {
          oldStart: 25,
          oldCount: 520,
          newStart: 25,
          newCount: 520,
          lines: Array.from({ length: 520 }, (_, i) => ({
            type: "context" as const,
            content: i === 480 ? "return targetAlpha + 1;" : `const ctx_${i} = ${i};`,
          })),
        },
      ],
    });

    const [active, setActive] = createSignal(true);
    const [file, setFile] = createSignal(makeLargeDiff("src/first.ts"));
    dispose = render(
      () => (
        <FileDiff
          path={file().path}
          active={active()}
          file={file()}
          loading={false}
          fallback="Empty"
        />
      ),
      host,
    );
    const region = host.querySelector<HTMLElement>('[role="region"]')!;
    Object.defineProperty(region, "clientHeight", { value: 600, configurable: true });
    expect(region.getAttribute("data-virtualized")).toBe("true");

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

    const opened = triggerFind();
    flushSync();
    expect(opened.defaultPrevented).toBe(true);
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Find in diff"]')!;
    input.value = "targetAlpha";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    const status = host.querySelector<HTMLElement>('search [role="status"]')!;
    expect(status.textContent).toBe("1 of 3");
    expect(host.querySelectorAll("mark").length).toBeGreaterThan(0);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(status.textContent).toBe("2 of 3");

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(status.textContent).toBe("3 of 3");
    expect(region.scrollTop).toBeGreaterThan(8000);
    expect(region.textContent).toContain("return targetAlpha + 1;");
    expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);

    setFile(makeLargeDiff("src/second.ts"));
    flushSync();
    expect(host.querySelector("search")).toBeNull();
    expect(highlightMap.size).toBe(0);

    setActive(false);
    flushSync();
    const ignored = triggerFind();
    flushSync();
    expect(ignored.defaultPrevented).toBe(false);
    expect(host.querySelector("search")).toBeNull();
  });
});
