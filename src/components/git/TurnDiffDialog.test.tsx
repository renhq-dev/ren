import { createSignal, flush as flushSync, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DIFF_LAYOUT_STORAGE_KEY,
  setDiffLayoutMode,
  syncDiffLayoutMode,
} from "../../lib/git/fileTree";
import {
  DIFF_ORDER_STORAGE_KEY,
  setDiffOrderMode,
  syncDiffOrderMode,
} from "../../lib/git/diffOrder";
import { turnDiffs } from "../../lib/timeline/stepsSummary";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { groupTimelineBlocks } from "../../lib/timeline/turns";
import type { TurnDiffTarget } from "../../lib/timeline/turnDiff";
import { must } from "../../test/assert";
import { makeToolItem } from "../../test/builders";
import { stubMatchMedia } from "../../test/domStubs";
import { defaultHostRuntime, HostRuntimeContext } from "../../lib/hostRuntime";
import { asHostId } from "../../lib/daemon/hostRef";
import { TurnDiffDialog } from "./TurnDiffDialog";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia((q) => q.includes("reduce"));
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  localStorage.removeItem(DIFF_ORDER_STORAGE_KEY);
  localStorage.removeItem(DIFF_LAYOUT_STORAGE_KEY);
  syncDiffOrderMode();
  syncDiffLayoutMode();
  Element.prototype.animate = vi.fn(
    () => ({ playState: "finished", cancel() {}, addEventListener() {} }) as unknown as Animation,
  );
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  localStorage.removeItem(DIFF_ORDER_STORAGE_KEY);
  localStorage.removeItem(DIFF_LAYOUT_STORAGE_KEY);
  setDiffOrderMode("smart");
  setDiffLayoutMode("tree");
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "animate");
});

function sampleTurnDiff() {
  const blocks = groupTimelineBlocks([
    makeToolItem("e1", {
      name: "Edit",
      detail: {
        type: "edit",
        filePath: "/repo/src/a.ts",
        oldString: "const a = 1;",
        newString: "const a = 2;",
      },
    }),
    makeToolItem("e2", {
      name: "Edit",
      detail: {
        type: "edit",
        filePath: "/repo/src/a.ts",
        oldString: "return a;",
        newString: "return a + 1;",
      },
    }),
    makeToolItem("w1", {
      name: "Write",
      detail: {
        type: "write",
        filePath: "/repo/src/b.ts",
        content: "export const b = 1;\n",
      },
    }),
    toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
  ]);
  return turnDiffs(blocks, "/repo").replies.get("reply")!;
}

const escape = () =>
  document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );

describe("TurnDiffDialog", () => {
  it("renders recorded multi-edit and write diffs on desktop, supports file switching, File open, Open Git, and restores focus", async () => {
    const opener = document.createElement("button");
    Object.defineProperty(opener, "offsetParent", { get: () => document.body });
    host.append(opener);
    opener.focus();

    const diff = sampleTurnDiff();
    const [target, setTarget] = createSignal<TurnDiffTarget | null>({
      diff,
      path: null,
      hostId: null,
      cwd: "/repo",
    });
    const onOpenFile = vi.fn();
    const onOpenGit = vi.fn();

    dispose = render(
      () => (
        <TurnDiffDialog
          target={target()}
          isMobile={false}
          hasGit
          connected
          getReturnFocusEl={() => opener}
          onSelectPath={(path) => setTarget((cur) => (cur ? { ...cur, path } : null))}
          onOpenFile={onOpenFile}
          onOpenGit={onOpenGit}
          onClose={() => setTarget(null)}
        />
      ),
      host,
    );
    flushSync();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-label")).toBe("Turn changes");
    await vi.waitFor(() => expect(dialog.textContent).toContain("Edit 1 of 2"));
    expect(dialog.textContent).toContain("Edit 2 of 2");
    expect(dialog.textContent).toContain("Edit 2 of 2");
    expect(dialog.textContent).toContain("return a + 1;");

    const fileB = [
      ...dialog.querySelectorAll<HTMLElement>('[role="treeitem"], [role="option"]'),
    ].find((el) => el.textContent?.includes("b.ts"))!;
    fileB.click();
    flushSync();
    expect(dialog.textContent).toContain("Full file write");
    expect(dialog.textContent).toContain("export const b = 1;");

    const openFileBtn = dialog.querySelector<HTMLButtonElement>(
      'button[data-tooltip="Open b.ts"]',
    )!;
    openFileBtn.click();
    expect(onOpenFile).toHaveBeenCalledWith(
      "/repo/src/b.ts",
      null,
      openFileBtn,
      expect.any(Boolean),
    );

    const openGitBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Open Git"),
    )!;
    openGitBtn.click();
    expect(onOpenGit).toHaveBeenCalledTimes(1);

    escape();
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("stays usable offline while disabling live File and Open Git actions with a blocked explanation", async () => {
    const diff = sampleTurnDiff();
    dispose = render(
      () => (
        <TurnDiffDialog
          target={{ diff, path: "src/a.ts", hostId: null, cwd: "/repo" }}
          isMobile={false}
          hasGit
          connected={false}
          onSelectPath={() => {}}
          onOpenFile={vi.fn()}
          onOpenGit={vi.fn()}
          onClose={() => {}}
        />
      ),
      host,
    );
    flushSync();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await vi.waitFor(() => expect(dialog.textContent).toContain("const a = 2;"));
    const openFileBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "File",
    )!;
    expect(openFileBtn.getAttribute("aria-disabled")).toBe("true");
    expect(openFileBtn.dataset.tooltip).toBeTruthy();
    const openGitBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Open Git"),
    )!;
    expect(openGitBtn.getAttribute("aria-disabled")).toBe("true");
  });

  it("drills directly into a linked file on phone, steps between files, and backs out on Escape", async () => {
    const diff = sampleTurnDiff();
    const [target, setTarget] = createSignal<TurnDiffTarget | null>({
      diff,
      path: "src/a.ts",
      hostId: null,
      cwd: "/repo",
    });

    dispose = render(
      () => (
        <TurnDiffDialog
          target={target()}
          isMobile
          hasGit={false}
          connected
          onSelectPath={(path) => setTarget((cur) => (cur ? { ...cur, path } : null))}
          onClose={() => setTarget(null)}
        />
      ),
      host,
    );
    flushSync();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await vi.waitFor(() => expect(dialog.textContent).toContain("1 / 2"));
    expect(dialog.textContent).toContain("const a = 2;");

    const nextBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Next file"]')!;
    nextBtn.click();
    flushSync();
    expect(untrack(target)?.path).toBe("src/b.ts");
    expect(dialog.textContent).toContain("2 / 2");
    expect(dialog.textContent).toContain("Full file write");

    escape();
    flushSync();
    expect(untrack(target)?.path).toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    escape();
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  it("shows a remote HostTag on desktop and at phone depth 0 only", async () => {
    const diff = sampleTurnDiff();
    const [target, setTarget] = createSignal<TurnDiffTarget | null>({
      diff,
      path: null,
      hostId: "srv_gpu",
      cwd: "/repo",
    });
    const [isMobile, setIsMobile] = createSignal(false);

    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (id) => (id === asHostId("srv_gpu") ? "GPU Box" : "Mac Studio"),
            hostStatus: () => ({ tone: "online", label: "Online" }),
          }}
        >
          <TurnDiffDialog
            target={target()}
            isMobile={isMobile()}
            hasGit={false}
            connected
            onSelectPath={(path) => setTarget((cur) => (cur ? { ...cur, path } : null))}
            onClose={() => setTarget(null)}
          />
        </HostRuntimeContext>
      ),
      host,
    );
    flushSync();

    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
    await vi.waitFor(() =>
      expect(dialog().querySelector("[data-host-tag]")?.textContent).toBe("GPU Box"),
    );

    setIsMobile(true);
    flushSync();
    expect(dialog().querySelector("[data-host-tag]")?.textContent).toBe("GPU Box");

    setTarget((cur) => (cur ? { ...cur, path: "src/a.ts" } : null));
    flushSync();
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();
  });

  it("supports in-pane Cmd+F on virtualized turn diffs and closes only the find bar on Escape without closing the dialog", async () => {
    class FakeHighlight extends Set<AbstractRange> {
      constructor(...initial: AbstractRange[]) {
        super(initial);
      }
    }
    const highlightMap = new Map<string, FakeHighlight>();
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { escape: (v: string) => v, highlights: highlightMap });

    const bigContent = Array.from({ length: 650 }, (_, i) =>
      i === 10 || i === 590 ? `export const turnMatch_${i} = ${i};` : `const row_${i} = ${i};`,
    ).join("\n");
    const blocks = groupTimelineBlocks([
      makeToolItem("w1", {
        name: "Write",
        detail: {
          type: "write",
          filePath: "/repo/src/large.ts",
          content: `${bigContent}\n`,
        },
      }),
      toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
    ]);
    const diff = turnDiffs(blocks, "/repo").replies.get("reply")!;
    const [target, setTarget] = createSignal<TurnDiffTarget | null>({
      diff,
      path: null,
      hostId: null,
      cwd: "/repo",
    });

    dispose = render(
      () => (
        <TurnDiffDialog
          target={target()}
          isMobile={false}
          hasGit={false}
          connected
          onSelectPath={(path) => setTarget((cur) => (cur ? { ...cur, path } : null))}
          onClose={() => setTarget(null)}
        />
      ),
      host,
    );
    flushSync();

    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="Diff for src/large.ts"]')).not.toBeNull(),
    );
    const scroller = document.querySelector<HTMLElement>('[aria-label="Diff for src/large.ts"]')!;
    Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
    expect(scroller.getAttribute("data-virtualized")).toBe("true");

    const scrollTo = (top: number) => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll"));
      flushSync();
    };
    const renderedRows = () => Array.from(scroller.querySelectorAll("[data-kind]"));
    scrollTo(5000);
    const slot = must(renderedRows()[5]);
    const previous = slot.textContent;
    const row = (index: number) =>
      must(renderedRows().find((el) => el.textContent?.includes(`row_${index} `)));
    const selection = must(window.getSelection() ?? undefined);
    const range = document.createRange();
    range.setStartBefore(row(270));
    range.setEndAfter(row(272));
    selection.removeAllRanges();
    selection.addRange(range);
    const selected = selection.toString();
    expect(selected).toContain("row_271");
    scrollTo(5700);
    expect(renderedRows()[5]).toBe(slot);
    expect(slot.textContent).not.toBe(previous);
    expect(selection.toString()).toBe(selected);
    scrollTo(0);
    expect(selection.rangeCount).toBe(0);

    const isMac = /^(Mac|iPhone|iPad|iPod)/i.test(navigator.platform);
    const findEvent = new KeyboardEvent("keydown", {
      key: "f",
      code: "KeyF",
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(findEvent);
    flushSync();
    expect(findEvent.defaultPrevented).toBe(true);
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Find in diff"]')!;
    input.value = "turnMatch";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    const status = document.querySelector<HTMLElement>('search [role="status"]')!;
    expect(status.textContent).toBe("1 of 2");

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(status.textContent).toBe("2 of 2");
    expect(scroller.scrollTop).toBeGreaterThan(10_000);
    expect(scroller.textContent).toContain("turnMatch_590");
    expect(highlightMap.get("ren-pane-search-active")?.size).toBe(1);

    escape();
    flushSync();
    expect(document.querySelector("search")).toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(highlightMap.size).toBe(0);

    escape();
    flushSync();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });
});
