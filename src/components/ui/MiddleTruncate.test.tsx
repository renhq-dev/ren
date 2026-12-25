import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyPathButton } from "./FileActions";
import { FileChip } from "./FileChip";
import { MiddleTruncate, splitMiddleText } from "./MiddleTruncate";
import { FloatingNotice } from "./States";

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
      "feat/split",
      "feature/continuity-mobile-v",
      "release🚀1234567",
      "team-👩‍👩‍👧‍👦-preview-v2",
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
    expect(splitMiddleText("~/Developer/ren/src/components/ui/MiddleTruncate.tsx")).toEqual({
      start: "~/Developer/ren/src/components/ui",
      end: "/MiddleTruncate.tsx",
    });
    expect(splitMiddleText("feature/continuity-mobile-v")).toEqual({
      start: "feature/continuity",
      end: "-mobile-v",
    });
    expect(splitMiddleText("release🚀1234567")).toEqual({
      start: "release🚀",
      end: "1234567",
    });
    expect(splitMiddleText("feat/very-long-branch-name-for-testing-on-360px").end).toBe("-360px");
    expect(splitMiddleText("feat/ds-continuity-mobile-stepper").end).toBe("-stepper");
    expect(splitMiddleText("report.pdf")).toEqual({ start: "report", end: ".pdf" });
  });
});

describe("MiddleTruncate", () => {
  it("applies translate=no, preserves full accessible/selectable text, and wires overflow tooltip", () => {
    const fullPath = "~/Developer/ren/src/components/ui/MiddleTruncate.tsx";
    dispose = render(() => <MiddleTruncate text={fullPath} tooltip />, document.body);
    const el = document.body.firstElementChild as HTMLElement;
    expect(el.getAttribute("translate")).toBe("no");
    expect(el.textContent).toBe(fullPath);
    expect(el.textContent).not.toContain("...");
    expect(el.getAttribute("data-tooltip")).toBe(fullPath);
    expect(el.getAttribute("data-tooltip-overflow")).toBe("true");
    expect(el.children).toHaveLength(2);
    expect(el.children[1].textContent).toBe("/MiddleTruncate.tsx");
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

  it("marks overflowing swipeable FloatingNotice text scrollable so touch panning still reads long errors", () => {
    const callbacks: Array<() => void> = [];
    class StubRO {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(() => cb([], this as unknown as ResizeObserver));
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", StubRO);

    dispose = render(
      () => (
        <FloatingNotice danger animated={false} onDismiss={() => {}}>
          {"Long error line ".repeat(40)}
        </FloatingNotice>
      ),
      document.body,
    );
    const notice = document.body.querySelector<HTMLElement>("[data-floating-notice]")!;
    const text = notice.querySelector<HTMLElement>('[data-selectable="true"]')!;
    expect(notice.getAttribute("data-swipeable")).toBe("true");
    expect(text.getAttribute("data-scrollable")).toBeNull();

    Object.defineProperty(text, "clientHeight", { configurable: true, value: 96 });
    Object.defineProperty(text, "scrollHeight", { configurable: true, value: 188 });
    for (const notify of callbacks) notify();
    expect(text.getAttribute("data-scrollable")).toBe("true");

    Object.defineProperty(text, "scrollHeight", { configurable: true, value: 40 });
    for (const notify of callbacks) notify();
    expect(text.getAttribute("data-scrollable")).toBeNull();
  });
});
