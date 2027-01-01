import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { clearCopyAnnouncement, copyAnnouncement } from "../../lib/copyFeedback";
import {
  DIFF_ORDER_STORAGE_KEY,
  setDiffOrderMode,
  syncDiffOrderMode,
} from "../../lib/git/diffOrder";
import { ignoreWhitespace, setIgnoreWhitespace } from "../../lib/git/diffWhitespace";
import {
  DIFF_LAYOUT_STORAGE_KEY,
  setDiffLayoutMode,
  syncDiffLayoutMode,
} from "../../lib/git/fileTree";
import type { ChangesView, LocationDiffFile } from "../../lib/git/locationDiff";
import {
  fixtureCommit,
  fixtureDiff,
  fixtureFile,
  fixtureHistory,
  headingText,
} from "./git.fixtures";
import GitView from "./GitView";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  localStorage.removeItem(DIFF_ORDER_STORAGE_KEY);
  localStorage.removeItem(DIFF_LAYOUT_STORAGE_KEY);
  syncDiffOrderMode();
  syncDiffLayoutMode();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  localStorage.removeItem(DIFF_ORDER_STORAGE_KEY);
  localStorage.removeItem(DIFF_LAYOUT_STORAGE_KEY);
  setIgnoreWhitespace(false);
  setDiffOrderMode("smart");
  setDiffLayoutMode("tree");
  clearCopyAnnouncement();
  vi.unstubAllGlobals();
});

function unmount() {
  dispose?.();
  dispose = null;
  host.replaceChildren();
}

function mount(uncommitted: readonly LocationDiffFile[], baseRef: string | null, isMobile = false) {
  const [view, setView] = createSignal<ChangesView>({ tab: "changes", path: null, sha: null });
  const diff = fixtureDiff({ uncommitted, branch: [], baseRef });
  dispose = render(
    () => (
      <GitView
        view={view()}
        diff={diff}
        history={fixtureHistory([])}
        branch="feature"
        ahead={0}
        behind={0}
        isMobile={isMobile}
        stageRef={() => {}}
        onViewChange={setView}
        onClose={() => {}}
      />
    ),
    host,
  );
  return { view, setView, diff };
}

const stageTitle = () => [...host.querySelectorAll("h2")].at(-1)!;
const menuOption = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')].find((el) =>
    el.textContent?.startsWith(label),
  )!;

describe("GitView changes pane", () => {
  it("titles a clean comparison by its view", () => {
    const { diff } = mount([], "refs/remotes/origin/main");
    expect(stageTitle().textContent).toBe("Uncommitted");
    expect(host.textContent).toContain("No uncommitted changes");
    host.querySelector<HTMLElement>('[data-git-view="branch"]')!.click();
    flushSync();
    expect(diff.mode()).toBe("branch");
    expect(stageTitle().textContent).toBe("vs main");
  });

  it("names the shown file with its rename in the stage header as files are picked", () => {
    const renamed = {
      ...fixtureFile("src/new.ts"),
      oldPath: "src/old.ts",
      additions: 0,
      deletions: 0,
    };
    mount([fixtureFile("src/a.ts"), renamed], null);
    expect(headingText(stageTitle())).toBe("src/a.ts 2 additions, 1 deletion");
    host.querySelector<HTMLElement>('[data-key="src/new.ts"]')!.click();
    flushSync();
    expect(headingText(stageTitle())).toContain(renamed.oldPath);
    expect(headingText(stageTitle())).toContain(renamed.path);
    const title = stageTitle().querySelector<HTMLElement>("[data-tooltip]")!;
    expect(title.dataset.tooltip).toBe(renamed.path);
    expect(title.dataset.tooltipOverflow).toBe("true");
    expect(host.querySelector("[role=region][data-selectable]")?.textContent).toContain(
      renamed.oldPath,
    );
  });

  it("keeps the diff's own header on a phone, where the dialog header is shared", () => {
    mount([fixtureFile("src/a.ts")], null, true);
    expect(host.querySelectorAll("h2")).toHaveLength(0);
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    host.querySelector<HTMLElement>('[data-key="src/a.ts"]')!.click();
    flushSync();
    expect(host.querySelector("h3[data-tooltip]")?.textContent).toBe("src/");
  });

  it("opens in Tree + Smart by default, toggles Layout and Order independently via View popover, and preserves selection", () => {
    const files = [
      fixtureFile("AGENTS.md"),
      fixtureFile("pnpm-lock.yaml"),
      fixtureFile("src/lib/git/locationDiff.ts"),
      fixtureFile("src/lib/git/locationDiff.test.ts"),
    ];
    mount(files, null);

    const tree = host.querySelector<HTMLElement>('[role="tree"][aria-label="Changed files"]')!;
    const topHeader = tree.previousElementSibling as HTMLElement;
    expect(topHeader.textContent).toBe("Core1");
    expect(tree.querySelector('[aria-haspopup="menu"]')).toBeNull();

    const groups = [...tree.querySelectorAll(':scope > [role="group"]')];
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["Core", "Supporting"]);
    expect(groups[1]?.firstElementChild?.textContent).toBe("Supporting3");
    expect(
      [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')].map((el) => el.dataset.key),
    ).toEqual([
      "d:core:src/lib/git",
      "src/lib/git/locationDiff.ts",
      "d:supporting:src/lib/git",
      "src/lib/git/locationDiff.test.ts",
      "AGENTS.md",
      "pnpm-lock.yaml",
    ]);
    expect(headingText(stageTitle())).toBe("src/lib/git/locationDiff.ts 2 additions, 1 deletion");

    const trigger = topHeader.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    expect(trigger.getAttribute("aria-label")).toBe("Diff options: Tree, Smart");
    expect(trigger.getAttribute("data-tooltip")).toBe("Diff options");
    expect(trigger.getAttribute("data-tooltip-detail")).toBe("Tree, Smart");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    let pop = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(pop.hasAttribute("data-instant-open")).toBe(true);
    expect(pop.hasAttribute("data-motion")).toBe(false);
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();

    trigger.click();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    pop = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(pop.getAttribute("data-motion")).toBe("none");
    expect(pop.hasAttribute("data-instant-open")).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(document.querySelector('[role="menu"][aria-label="View files"]')).toBeNull();

    trigger.click();
    flushSync();
    const options = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="menu"][aria-label="Diff options"] [role="menuitemradio"]',
      ),
    ];
    expect(options.map((opt) => [opt.textContent, opt.getAttribute("aria-checked")])).toEqual([
      ["TreeGrouped by directory", "true"],
      ["ListFlat file rows", "false"],
      ["SmartCore first, supporting below", "true"],
      ["PathAlphabetical by path", "false"],
    ]);

    menuOption("Path").click();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-label")).toBe("Diff options: Tree, Path");
    expect(trigger.getAttribute("data-tooltip-detail")).toBe("Tree, Path");
    expect(topHeader.textContent).toBe("Files4");
    expect(localStorage.getItem(DIFF_ORDER_STORAGE_KEY)).toBe("path");
    expect(
      host.querySelectorAll('[role="tree"][aria-label="Changed files"] > [role="group"]'),
    ).toHaveLength(0);
    expect(
      [
        ...host.querySelectorAll<HTMLElement>(
          '[role="tree"][aria-label="Changed files"] [role="treeitem"]',
        ),
      ].map((el) => el.dataset.key),
    ).toEqual([
      "d:path:src/lib/git",
      "src/lib/git/locationDiff.test.ts",
      "src/lib/git/locationDiff.ts",
      "AGENTS.md",
      "pnpm-lock.yaml",
    ]);
    expect(headingText(stageTitle())).toBe("src/lib/git/locationDiff.ts 2 additions, 1 deletion");

    trigger.click();
    flushSync();
    menuOption("List").click();
    flushSync();
    expect(trigger.getAttribute("aria-label")).toBe("Diff options: List, Path");
    expect(localStorage.getItem(DIFF_LAYOUT_STORAGE_KEY)).toBe("list");
    expect(host.querySelector('[role="listbox"][aria-label="Changed files"]')).not.toBeNull();
    expect(
      [...host.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].map(
        (el) => el.dataset.key,
      ),
    ).toEqual([
      "AGENTS.md",
      "pnpm-lock.yaml",
      "src/lib/git/locationDiff.test.ts",
      "src/lib/git/locationDiff.ts",
    ]);
    expect(headingText(stageTitle())).toBe("src/lib/git/locationDiff.ts 2 additions, 1 deletion");
    expect(
      host
        .querySelector<HTMLElement>('[data-key="src/lib/git/locationDiff.ts"]')!
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("collapses folders with hidden counts, keeps open diff on desktop, and auto-expands on external selection", () => {
    const files = [
      fixtureFile("src/lib/git/a.ts"),
      fixtureFile("src/lib/git/b.ts"),
      fixtureFile("README.md"),
    ];
    const { setView } = mount(files, null);
    const folder = () => host.querySelector<HTMLElement>('[data-key="d:core:src/lib/git"]')!;

    expect(folder().getAttribute("aria-expanded")).toBe("true");
    expect(folder().textContent).toBe("src/lib/git");

    folder().click();
    flushSync();
    expect(folder().getAttribute("aria-expanded")).toBe("false");
    expect(folder().textContent).toBe("src/lib/git2, 2 files");
    expect(host.querySelector('[data-key="src/lib/git/a.ts"]')).toBeNull();
    expect(headingText(stageTitle())).toBe("src/lib/git/a.ts 2 additions, 1 deletion");

    setView({ tab: "changes", path: "src/lib/git/b.ts", sha: null });
    flushSync();
    expect(folder().getAttribute("aria-expanded")).toBe("true");
    expect(folder().textContent).toBe("src/lib/git");
    expect(host.querySelector('[data-key="src/lib/git/b.ts"]')).not.toBeNull();
  });

  it("preserves collapsed folders across mobile drill-in and back", () => {
    const files = [
      fixtureFile("src/lib/git/a.ts"),
      fixtureFile("src/lib/git/b.ts"),
      fixtureFile("README.md"),
    ];
    const { setView } = mount(files, null, true);
    const folder = () => host.querySelector<HTMLElement>('[data-key="d:core:src/lib/git"]')!;
    folder().click();
    flushSync();
    expect(folder().getAttribute("aria-expanded")).toBe("false");
    expect(folder().textContent).toBe("src/lib/git2, 2 files");

    host.querySelector<HTMLElement>('[data-key="README.md"]')!.click();
    flushSync();
    setView({ tab: "changes", path: null, sha: null });
    flushSync();
    expect(folder().getAttribute("aria-expanded")).toBe("false");
    expect(folder().textContent).toBe("src/lib/git2, 2 files");
  });

  it("shows Files header when flat on desktop, keeps whitespace accessible for one file, and keeps mobile list free of view controls", () => {
    mount([fixtureFile("src/a.ts"), fixtureFile("src/b.ts")], null);
    const tree = host.querySelector<HTMLElement>('[role="tree"][aria-label="Changed files"]')!;
    expect(tree.previousElementSibling?.textContent).toBe("Files2");
    expect(host.querySelector('[aria-haspopup="menu"]')).not.toBeNull();
    expect(
      host.querySelectorAll('[role="tree"][aria-label="Changed files"] > [role="group"]'),
    ).toHaveLength(0);

    unmount();
    mount([fixtureFile("src/only.ts")], null);
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    trigger.click();
    flushSync();
    expect(document.querySelector('[role="menuitemradio"]')).toBeNull();
    const checkbox = document.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!;
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    const initial = trigger.getAttribute("aria-label");
    checkbox.click();
    flushSync();
    expect(ignoreWhitespace()).toBe(true);
    expect(trigger.getAttribute("aria-label")).not.toBe(initial);
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    flushSync();
    expect(document.querySelector('[role="menuitemcheckbox"]')?.getAttribute("aria-checked")).toBe(
      "true",
    );
    document.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!.click();
    flushSync();
    expect(ignoreWhitespace()).toBe(false);

    unmount();
    mount([fixtureFile("AGENTS.md"), fixtureFile("src/a.ts")], null, true);
    expect(host.querySelector('[aria-haspopup="menu"]')).toBeNull();
    const mobileGroups = [
      ...host.querySelectorAll('[role="tree"][aria-label="Changed files"] > [role="group"]'),
    ];
    expect(mobileGroups.map((g) => g.firstElementChild?.textContent)).toEqual([
      "Core1",
      "Supporting1",
    ]);
  });

  it("navigates Tree folders and files with keyboard without changing diff on folder focus", () => {
    mount([fixtureFile("AGENTS.md"), fixtureFile("src/a.ts"), fixtureFile("src/a.test.ts")], null);
    const tree = host.querySelector<HTMLElement>('[role="tree"][aria-label="Changed files"]')!;
    const rows = () => [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows().map((r) => r.dataset.key)).toEqual([
      "d:core:src",
      "src/a.ts",
      "d:supporting:src",
      "src/a.test.ts",
      "AGENTS.md",
    ]);

    const fileRow = must(rows()[1], "file row");
    fileRow.focus();
    expect(headingText(stageTitle())).toBe("src/a.ts 2 additions, 1 deletion");

    fileRow.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    flushSync();
    expect(document.activeElement).toBe(rows()[2]);
    expect(headingText(stageTitle())).toBe("src/a.ts 2 additions, 1 deletion");

    must(rows()[2], "folder row").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
    flushSync();
    expect(rows()[2]?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-key="src/a.test.ts"]')).toBeNull();

    must(rows()[2], "folder row").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    flushSync();
    expect(rows()[2]?.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[data-key="src/a.test.ts"]')).not.toBeNull();

    must(rows()[2], "folder row").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(host.querySelector('[data-key="src/a.test.ts"]'));
    expect(headingText(stageTitle())).toBe("src/a.test.ts 2 additions, 1 deletion");

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(rows()[2]);

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(host.querySelector('[data-key="AGENTS.md"]'));
    expect(headingText(stageTitle())).toBe("AGENTS.md 2 additions, 1 deletion");

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(rows()[0]);
    expect(headingText(stageTitle())).toBe("AGENTS.md 2 additions, 1 deletion");
  });

  it.each(["tree", "list"] as const)(
    "preserves %s rows and keyboard focus across live regrouping without stealing focus from View",
    (layout) => {
      setDiffLayoutMode(layout);
      flushSync();
      const [uncommitted, setUncommitted] = createSignal<readonly LocationDiffFile[]>([
        fixtureFile("src/a.ts"),
        fixtureFile("src/b.ts"),
        fixtureFile("src/c.ts"),
      ]);
      const [view, setView] = createSignal<ChangesView>({ tab: "changes", path: null, sha: null });
      const baseDiff = fixtureDiff({ uncommitted: [], branch: [], baseRef: null });
      const liveDiff = {
        ...baseDiff,
        files: uncommitted,
        uncommitted: { ...baseDiff.uncommitted, files: uncommitted },
      };
      dispose = render(
        () => (
          <GitView
            view={view()}
            diff={liveDiff}
            history={fixtureHistory([])}
            branch="feature"
            ahead={0}
            behind={0}
            isMobile={false}
            stageRef={() => {}}
            onViewChange={setView}
            onClose={() => {}}
          />
        ),
        host,
      );

      const row = (key: string) =>
        host.querySelector<HTMLElement>(`[aria-label="Changed files"] [data-key="${key}"]`)!;

      const refreshBtn = () => host.querySelector<HTMLButtonElement>("[data-git-pending-refresh]")!;

      const original = row("src/b.ts");
      original.click();
      flushSync();
      row("src/b.ts").focus();
      expect(document.activeElement).toBe(row("src/b.ts"));

      setUncommitted([
        fixtureFile("src/a.ts"),
        fixtureFile("src/b.ts"),
        fixtureFile("src/c.ts"),
        fixtureFile("README.md"),
      ]);
      flushSync();
      expect(host.querySelectorAll('[aria-label="Changed files"] > [role="group"]')).toHaveLength(
        0,
      );
      expect(refreshBtn()).not.toBeNull();
      refreshBtn().click();
      flushSync();
      expect(host.querySelectorAll('[aria-label="Changed files"] > [role="group"]')).toHaveLength(
        2,
      );
      expect(row("src/b.ts")).toBe(original);
      expect(document.activeElement).toBe(original);

      row("src/b.ts").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      flushSync();
      expect(document.activeElement).toBe(row("src/c.ts"));
      expect(headingText(stageTitle())).toBe("src/c.ts 2 additions, 1 deletion");

      setUncommitted([fixtureFile("src/a.ts"), fixtureFile("src/b.ts"), fixtureFile("src/c.ts")]);
      flushSync();
      expect(host.querySelectorAll('[aria-label="Changed files"] > [role="group"]')).toHaveLength(
        2,
      );
      refreshBtn().click();
      flushSync();
      expect(host.querySelectorAll('[aria-label="Changed files"] > [role="group"]')).toHaveLength(
        0,
      );
      expect(document.activeElement).toBe(row("src/c.ts"));
      expect(row("src/b.ts")).toBe(original);

      setUncommitted([
        fixtureFile("src/a.ts"),
        fixtureFile("src/b.ts"),
        fixtureFile("src/c.ts"),
        fixtureFile("README.md"),
      ]);
      flushSync();
      refreshBtn().click();
      flushSync();
      const viewTrigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
      viewTrigger.focus();
      viewTrigger.click();
      flushSync();
      menuOption("Path").click();
      flushSync();
      expect(document.activeElement).toBe(viewTrigger);

      row("src/b.ts").focus();
      setDiffLayoutMode("list");
      flushSync();
      expect(document.activeElement).toBe(row("src/b.ts"));
      setDiffLayoutMode("tree");
      flushSync();
      expect(document.activeElement).toBe(row("src/b.ts"));
    },
  );

  it("preserves focus across live directory splits, keeps collapse stable on Smart regroup, syncs tab stop from List, uses mobile roving tabindex, and avoids folder-key collisions", () => {
    const [uncommitted, setUncommitted] = createSignal<readonly LocationDiffFile[]>([
      fixtureFile("src/lib/a.ts"),
      fixtureFile("src/lib/b.ts"),
      fixtureFile("README.md"),
    ]);
    const [view, setView] = createSignal<ChangesView>({ tab: "changes", path: null, sha: null });
    const baseDiff = fixtureDiff({ uncommitted: [], branch: [], baseRef: null });
    const liveDiff = {
      ...baseDiff,
      files: uncommitted,
      uncommitted: { ...baseDiff.uncommitted, files: uncommitted },
    };
    dispose = render(
      () => (
        <GitView
          view={view()}
          diff={liveDiff}
          history={fixtureHistory([])}
          branch="feature"
          ahead={0}
          behind={0}
          isMobile={false}
          stageRef={() => {}}
          onViewChange={setView}
          onClose={() => {}}
        />
      ),
      host,
    );

    const row = (key: string) =>
      host.querySelector<HTMLElement>(`[aria-label="Changed files"] [data-key="${key}"]`)!;

    const refreshBtn = () => host.querySelector<HTMLButtonElement>("[data-git-pending-refresh]")!;

    row("src/lib/b.ts").click();
    flushSync();
    row("src/lib/b.ts").focus();
    expect(document.activeElement).toBe(row("src/lib/b.ts"));

    setUncommitted([
      fixtureFile("src/lib/a.ts"),
      fixtureFile("src/lib/b.ts"),
      fixtureFile("src/c.ts"),
      fixtureFile("README.md"),
    ]);
    flushSync();
    expect(host.querySelector('[data-key="d:core:src"]')).toBeNull();
    refreshBtn().click();
    flushSync();
    expect(document.activeElement).toBe(row("src/lib/b.ts"));

    row("d:core:src").click();
    flushSync();
    expect(row("d:core:src").getAttribute("aria-expanded")).toBe("false");
    setUncommitted([
      fixtureFile("src/lib/a.ts"),
      fixtureFile("src/lib/b.ts"),
      fixtureFile("src/c.ts"),
    ]);
    flushSync();
    refreshBtn().click();
    flushSync();
    expect(row("d:core:src").getAttribute("aria-expanded")).toBe("false");

    setUncommitted([fixtureFile("src/lib/a.ts"), fixtureFile("src/lib/b.ts")]);
    flushSync();
    row("src/lib/b.ts").click();
    flushSync();
    row("src/lib/b.ts").focus();
    expect(document.activeElement).toBe(row("src/lib/b.ts"));
    setUncommitted([
      fixtureFile("src/lib/a.ts"),
      fixtureFile("src/lib/b.ts"),
      fixtureFile("src/c.ts"),
    ]);
    flushSync();
    refreshBtn().click();
    flushSync();
    expect(row("d:core:src").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(row("src/lib/b.ts"));
    row("src/lib/b.ts").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(row("src/c.ts"));

    row("src/lib/a.ts").click();
    flushSync();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    trigger.click();
    flushSync();
    menuOption("List").click();
    flushSync();
    row("src/lib/b.ts").click();
    flushSync();
    trigger.click();
    flushSync();
    menuOption("Tree").click();
    flushSync();
    const tabbable = [
      ...host.querySelectorAll<HTMLElement>(
        '[role="tree"][aria-label="Changed files"] [role="treeitem"]',
      ),
    ].filter((el) => el.tabIndex === 0);
    expect(tabbable.map((el) => el.dataset.key)).toEqual(["src/lib/b.ts"]);

    setUncommitted([fixtureFile("src/a.ts"), fixtureFile("d:core:src")]);
    flushSync();
    if (host.querySelector("[data-git-pending-refresh]")) refreshBtn().click();
    flushSync();
    expect(host.querySelector('[data-row-kind="folder"][data-key="d:core:src"]')).not.toBeNull();
    expect(host.querySelector('[data-row-kind="file"][data-key="d:core:src"]')).not.toBeNull();
    expect(host.querySelector('[data-row-kind="file"][data-key="src/a.ts"]')).not.toBeNull();

    unmount();
    mount([fixtureFile("src/a.ts"), fixtureFile("src/b.ts"), fixtureFile("README.md")], null, true);
    const mobileTabbable = [
      ...host.querySelectorAll<HTMLElement>(
        '[role="tree"][aria-label="Changed files"] [role="treeitem"]',
      ),
    ].filter((el) => el.tabIndex === 0);
    expect(mobileTabbable).toHaveLength(1);
  });

  it("keeps a single roving tab stop in mobile list ChangesRail, View popover menu, and pairs desktop GitNav tabs with tabpanel", async () => {
    setDiffLayoutMode("list");
    flushSync();
    mount([fixtureFile("src/a.ts"), fixtureFile("src/b.ts"), fixtureFile("src/c.ts")], null, true);
    await Promise.resolve();
    const mobileRows = [
      ...host.querySelectorAll<HTMLButtonElement>('[aria-label="Changed files"] [role="option"]'),
    ];
    expect(mobileRows.map((el) => el.tabIndex)).toEqual([0, -1, -1]);
    const firstMobileRow = must(mobileRows[0], "first mobile row");
    firstMobileRow.focus();
    firstMobileRow.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(mobileRows[1]);
    expect(mobileRows.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);

    unmount();
    setDiffLayoutMode("tree");
    flushSync();
    mount([fixtureFile("src/a.ts"), fixtureFile("src/b.ts")], null, false);
    const activeTab = host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
    const panelId = activeTab.getAttribute("aria-controls")!;
    const panel = document.getElementById(panelId)!;
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(activeTab.id);

    activeTab.focus();
    const imeTabArrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeTabArrow, "keyCode", { value: 229 });
    activeTab.dispatchEvent(imeTabArrow);
    expect(imeTabArrow.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(activeTab);

    const preventedTabArrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    preventedTabArrow.preventDefault();
    activeTab.dispatchEvent(preventedTabArrow);
    flushSync();
    expect(document.activeElement).toBe(activeTab);

    const viewTrigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    viewTrigger.click();
    await Promise.resolve();
    const viewItems = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="menu"][aria-label="Diff options"] [role="menuitemradio"]',
      ),
    ];
    expect(viewItems.filter((el) => el.tabIndex === 0)).toHaveLength(1);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    const treeItem = host.querySelector<HTMLButtonElement>(
      '[role="tree"][aria-label="Changed files"] [role="treeitem"]',
    )!;
    treeItem.focus();
    const imeArrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeArrow, "keyCode", { value: 229 });
    treeItem.dispatchEvent(imeArrow);
    expect(imeArrow.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(treeItem);
    for (const layout of ["tree", "list"] as const) {
      setDiffLayoutMode(layout);
      flushSync();
      const row = host.querySelector<HTMLElement>('[data-key="src/a.ts"]')!;
      row.focus();
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      event.preventDefault();
      row.dispatchEvent(event);
      flushSync();
      expect(document.activeElement).toBe(row);
    }
  });

  it("announces branch and commit SHA copies solely through copyFeedback without a duplicate live region", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const [view, setView] = createSignal<ChangesView>({ tab: "changes", path: null, sha: null });
    const diff = fixtureDiff({ uncommitted: [fixtureFile("src/a.ts")], branch: [], baseRef: null });
    const [branch, setBranch] = createSignal("feature/kbd");
    const history = fixtureHistory([
      fixtureCommit("1234567ffff", true, ["b.ts"]),
      {
        sha: "abcdef1234567890",
        shortSha: "abcdef1",
        subject: "Test commit",
        authorName: "Dev",
        authorDate: "2026-12-20T00:00:00.000Z",
        isOnRemote: true,
        files: [{ path: "src/a.ts", additions: 1, deletions: 0, status: "modified" }],
      },
    ]);
    dispose = render(
      () => (
        <GitView
          view={view()}
          diff={diff}
          history={history}
          branch={branch()}
          ahead={0}
          behind={0}
          isMobile={false}
          stageRef={() => {}}
          onViewChange={setView}
          onClose={() => {}}
        />
      ),
      host,
    );

    const branchBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy branch feature/kbd"]',
    )!;
    branchBtn.click();
    await vi.waitFor(() => expect(copyAnnouncement()?.message).toBe("Copied branch"));
    expect(document.querySelector('[data-live-announcement="polite"]')).toBeNull();

    setBranch("other");
    flushSync();
    expect(host.querySelector('[aria-label="Copy branch other"]')).not.toBeNull();
    setView({ tab: "commits", sha: "abcdef1234567890", path: null });
    flushSync();
    const shaBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy commit SHA abcdef1"]',
    )!;
    shaBtn.click();
    await vi.waitFor(() => expect(copyAnnouncement()?.message).toBe("Copied commit SHA"));
    setView({ tab: "commits", sha: "1234567ffff", path: null });
    flushSync();
    expect(host.querySelector('[aria-label="Copy commit SHA 1234567"]')).not.toBeNull();
    expect(document.querySelector('[data-live-announcement="polite"]')).toBeNull();
  });

  it("wires FileTree aria-owns, aria-setsize, aria-posinset, accessible collapsed counts, and omits aria-selected on mobile drill rows", () => {
    const files = [fixtureFile("src/a.ts"), fixtureFile("src/b.ts"), fixtureFile("README.md")];
    mount(files, null, false);
    const tree = host.querySelector<HTMLElement>('[role="tree"][aria-label="Changed files"]')!;
    const folder = tree.querySelector<HTMLButtonElement>('[data-key="d:core:src"]')!;
    const ownedId = folder.getAttribute("aria-owns");
    expect(ownedId).toBeTruthy();
    const group = document.getElementById(ownedId!);
    expect(group?.getAttribute("role")).toBe("group");
    expect(folder.getAttribute("aria-setsize")).toBe("1");
    expect(folder.getAttribute("aria-posinset")).toBe("1");

    const fileA = group!.querySelector<HTMLButtonElement>('[data-key="src/a.ts"]')!;
    const fileB = group!.querySelector<HTMLButtonElement>('[data-key="src/b.ts"]')!;
    expect(fileA.getAttribute("aria-setsize")).toBe("2");
    expect(fileA.getAttribute("aria-posinset")).toBe("1");
    expect(fileA.getAttribute("aria-selected")).toBe("true");
    expect(fileB.getAttribute("aria-setsize")).toBe("2");
    expect(fileB.getAttribute("aria-posinset")).toBe("2");
    expect(fileB.getAttribute("aria-selected")).toBe("false");

    folder.click();
    flushSync();
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(folder.getAttribute("aria-owns")).toBeNull();
    expect(document.getElementById(ownedId!)).toBeNull();
    const visibleCount = [...folder.querySelectorAll('span[aria-hidden="true"]')].find(
      (el) => el.textContent === "2",
    );
    expect(visibleCount).toBeDefined();
    expect(folder.textContent).toContain("2 files");

    unmount();
    mount(files, null, true);
    const mobileFile = host.querySelector<HTMLButtonElement>('[data-key="src/a.ts"]')!;
    expect(mobileFile.getAttribute("aria-selected")).toBeNull();
  });

  it("holds structural observeDiff updates while ChangesRail is hovered or focused and applies on refresh or leave without dropping focus", async () => {
    const [uncommitted, setUncommitted] = createSignal<readonly LocationDiffFile[]>([
      fixtureFile("src/a.ts"),
      fixtureFile("src/b.ts"),
    ]);
    const [view, setView] = createSignal<ChangesView>({ tab: "changes", path: null, sha: null });
    const baseDiff = fixtureDiff({ uncommitted: [], branch: [], baseRef: null });
    const liveDiff = {
      ...baseDiff,
      files: uncommitted,
      uncommitted: { ...baseDiff.uncommitted, files: uncommitted },
    };
    dispose = render(
      () => (
        <GitView
          view={view()}
          diff={liveDiff}
          history={fixtureHistory([])}
          branch="feature"
          ahead={0}
          behind={0}
          isMobile={false}
          stageRef={() => {}}
          onViewChange={setView}
          onClose={() => {}}
        />
      ),
      host,
    );

    const railBody = host.querySelector<HTMLElement>('[aria-label="Changed files"]')!.parentElement!
      .parentElement!;
    const fileKeys = () =>
      [
        ...host.querySelectorAll<HTMLElement>(
          '[aria-label="Changed files"] [data-row-kind="file"]',
        ),
      ].map((el) => el.dataset.key);
    const refreshSlot = host.querySelector<HTMLButtonElement>("[data-git-refresh]")!;
    const refreshBtn = () => host.querySelector<HTMLButtonElement>("[data-git-pending-refresh]");

    expect(refreshSlot).not.toBeNull();
    expect(fileKeys()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(refreshBtn()).toBeNull();

    railBody.dispatchEvent(new Event("pointerenter"));
    flushSync();
    setUncommitted([
      fixtureFile("src/a.ts"),
      fixtureFile("src/b.ts"),
      fixtureFile("src/c.ts"),
      fixtureFile("README.md"),
    ]);
    flushSync();
    expect(fileKeys()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(refreshBtn()).toBe(refreshSlot);
    expect(railBody.contains(refreshSlot)).toBe(false);

    railBody.dispatchEvent(
      new MouseEvent("pointerleave", { bubbles: false, relatedTarget: refreshSlot }),
    );
    flushSync();
    expect(refreshBtn()).toBe(refreshSlot);
    refreshSlot.click();
    flushSync();
    expect(fileKeys()).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "README.md"]);
    expect(refreshBtn()).toBeNull();

    setUncommitted([fixtureFile("src/a.ts"), fixtureFile("src/b.ts")]);
    flushSync();
    expect(fileKeys()).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "README.md"]);
    railBody.dispatchEvent(new Event("pointerleave"));
    flushSync();
    expect(fileKeys()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(refreshBtn()).toBeNull();

    const rowA = host.querySelector<HTMLElement>('[data-key="src/a.ts"]')!;
    rowA.click();
    flushSync();
    rowA.focus();
    setUncommitted([{ ...fixtureFile("src/a.ts"), status: "binary" }, fixtureFile("src/b.ts")]);
    flushSync();
    expect(host.querySelectorAll('[aria-label="Changed files"] > [role="group"]')).toHaveLength(0);
    expect(document.activeElement).toBe(rowA);
    expect(refreshBtn()).toBe(refreshSlot);

    refreshSlot.focus();
    refreshSlot.click();
    await Promise.resolve();
    expect(host.querySelectorAll('[aria-label="Changed files"] > [role="group"]')).toHaveLength(2);
    expect(refreshBtn()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector<HTMLElement>('[data-key="src/a.ts"]'));

    setUncommitted([]);
    flushSync();
    expect(refreshBtn()).toBe(refreshSlot);
    refreshSlot.focus();
    refreshSlot.click();
    await Promise.resolve();
    expect(fileKeys()).toEqual([]);
    expect(refreshBtn()).toBeNull();
    expect(document.activeElement).toBe(refreshSlot);

    setUncommitted([fixtureFile("src/new1.ts")]);
    flushSync();
    expect(fileKeys()).toEqual(["src/new1.ts"]);
    setUncommitted([fixtureFile("src/new1.ts"), fixtureFile("src/new2.ts")]);
    flushSync();
    expect(fileKeys()).toEqual(["src/new1.ts", "src/new2.ts"]);
    expect(refreshBtn()).toBeNull();
  });

  it.each(["list", "tree"] as const)(
    "keeps focus in the %s when refresh removes a focused file",
    (layout) => {
      setDiffLayoutMode(layout);
      flushSync();
      const { diff } = mount([fixtureFile("a"), fixtureFile("b")], null);
      const first = host.querySelector<HTMLElement>('[data-key="a"]')!;
      first.focus();
      diff.setUncommitted([fixtureFile("b")]);
      flushSync();
      host.querySelector<HTMLElement>("[data-git-pending-refresh]")!.click();
      flushSync();
      expect(document.activeElement).toBe(host.querySelector('[data-key="b"]'));
    },
  );

  it("gates DiffViewButton focus on keyboard open and supports ArrowDown/ArrowUp open and entry", async () => {
    mount([fixtureFile("src/a.ts"), fixtureFile("src/b.ts")], null, false);

    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    trigger.focus();

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await new Promise((r) => requestAnimationFrame(r));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(trigger);

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await new Promise((r) => requestAnimationFrame(r));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector<HTMLElement>("[data-popover]")?.getAttribute("data-motion")).toBe(
      "none",
    );

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(document.activeElement).toBe(trigger);

    const scrollIntoView = vi.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
      );
      await new Promise((r) => requestAnimationFrame(r));
      const checkbox = document.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!;
      expect(document.activeElement).toBe(checkbox);
      checkbox.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      flushSync();
      expect(document.activeElement).toBe(menuOption("Path"));
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });
});
