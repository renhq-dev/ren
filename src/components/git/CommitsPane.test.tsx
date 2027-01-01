import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import {
  DIFF_ORDER_STORAGE_KEY,
  setDiffOrderMode,
  syncDiffOrderMode,
} from "../../lib/git/diffOrder";
import {
  DIFF_LAYOUT_STORAGE_KEY,
  setDiffLayoutMode,
  syncDiffLayoutMode,
} from "../../lib/git/fileTree";
import { isDisabled } from "../../lib/interaction/inputGuards";
import type { GitCommit } from "../../lib/git/gitHistory";
import type { ChangesView } from "../../lib/git/locationDiff";
import { fixtureCommit, fixtureDiff, fixtureHistory, headingText } from "./git.fixtures";
import GitView from "./GitView";
import { stubMatchMedia } from "../../test/domStubs";

const OWN = fixtureCommit("aaa1111ffff", false, ["src/lib/one.ts", "README.md", "docs/guide.md"]);
const SOLO = fixtureCommit("ccc3333ffff", false, ["src/solo.ts"]);
const BASE = fixtureCommit("bbb2222ffff", true, ["src/base.ts", "src/other.ts"]);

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
  setDiffOrderMode("smart");
  setDiffLayoutMode("tree");
  vi.unstubAllGlobals();
});

function open(commits: GitCommit[], isMobile: boolean, start: ChangesView = LIST) {
  const [view, setView] = createSignal(start);
  const history = fixtureHistory(commits);
  dispose = render(
    () => (
      <GitView
        view={view()}
        diff={fixtureDiff({ uncommitted: [], baseRef: "refs/remotes/origin/main" })}
        history={history}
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
  return { view, setView, history };
}

const LIST: ChangesView = { tab: "commits", sha: null, path: null };
const headings = () =>
  [...host.querySelectorAll('[aria-label="Commits"] [role="group"]')].map(
    (group) => group.firstElementChild?.textContent,
  );
const commitRow = (commit: GitCommit) =>
  host.querySelector<HTMLElement>(`[aria-label="Commits"] [data-key="${commit.sha}"]`)!;
const stage = () => host.querySelector<HTMLElement>("[data-git-pane]")!;
const shown = (el: Element | null) => !!el && !el.closest("[hidden]");
const overview = () => host.querySelector('[aria-label^="Files in commit"]');
const stageTitle = () => [...host.querySelectorAll("h2")].at(-1)!;
const menuOption = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')].find((el) =>
    el.textContent?.startsWith(label),
  )!;

describe("CommitsPane", () => {
  it("keeps push status on the focusable row and the exact date in the selected commit", () => {
    open([{ ...OWN, subject: "" }, BASE], false);
    const local = commitRow(OWN);
    local.focus();
    expect(document.activeElement).toBe(local);
    expect(local.dataset.tooltip).toBe(
      local.querySelector("[role=img]")?.getAttribute("aria-label"),
    );
    expect(local.dataset.tooltipOverflowText).toBeTruthy();
    expect(local.textContent).toContain(local.dataset.tooltipOverflowText);
    expect(commitRow(BASE).dataset.tooltipOverflow).toBe("true");
    expect(commitRow(BASE).dataset.tooltip).toBe(BASE.subject);
    const date = stageTitle().querySelector<HTMLTimeElement>("time")!;
    date.focus();
    expect(document.activeElement).toBe(date);
    expect(date.dateTime).toBe(OWN.authorDate);
    expect(date.dataset.tooltip).toBeTruthy();
  });

  it("only revisits buttons affected by a move between commits", () => {
    open([OWN, SOLO, BASE], false);
    const untouched = vi.spyOn(commitRow(BASE), "nodeName", "get");
    commitRow(OWN).focus();
    commitRow(OWN).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    flushSync();
    expect(document.activeElement).toBe(commitRow(SOLO));
    expect(untouched).not.toHaveBeenCalled();
    untouched.mockRestore();
  });

  it.each([true, false])(
    "names the groups without repeating the ahead count (phone: %s)",
    (mobile) => {
      open([OWN, BASE], mobile);
      expect(headings()).toEqual(["This branch", "Basemain"]);
      expect(host.querySelector('[aria-label="Commits"]')!.textContent).not.toContain("ahead");
    },
  );

  it("says once that a branch has no commits of its own outside the commits listbox", () => {
    open([BASE], false);
    expect(host.textContent).toContain("No commits on this branch yet");
    expect(host.textContent).not.toContain("0 ahead");
    const listbox = host.querySelector('[role="listbox"][aria-label="Commits"]')!;
    expect(listbox.textContent).not.toContain("No commits on this branch yet");
    expect(listbox.querySelector('[role="group"][aria-label="This branch"]')).toBeNull();
  });

  it("keeps the commit list in the rail and selects the same way on click and arrow keys", () => {
    const { view, setView } = open([OWN, SOLO, BASE], false);
    expect(commitRow(OWN).getAttribute("aria-selected")).toBe("true");

    setView({ tab: "commits", sha: OWN.sha, path: "README.md" });
    flushSync();
    commitRow(BASE).click();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: BASE.sha, path: null });
    expect(shown(commitRow(OWN))).toBe(true);

    commitRow(BASE).focus();
    commitRow(BASE).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: SOLO.sha, path: null });
    expect(commitRow(SOLO).getAttribute("aria-selected")).toBe("true");
    expect(shown(host.querySelector('[aria-label="Commits"]'))).toBe(true);
  });

  it("opens a multi-file commit on its tree overview, then a file under one stage header with steppers", () => {
    const { view } = open([OWN, BASE], false, { tab: "commits", sha: OWN.sha, path: null });
    expect(shown(overview())).toBe(true);
    expect(stage().textContent).toContain("3 files changed");
    expect(stageTitle().textContent).toContain(OWN.shortSha);
    expect(stageTitle().textContent).toContain("Not pushed");

    overview()!.querySelector<HTMLElement>('[data-key="docs/guide.md"]')!.click();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: "docs/guide.md" });
    expect(shown(overview())).toBe(false);
    expect(host.querySelector(`[aria-label="Back to ${OWN.shortSha}"]`)).not.toBeNull();
    expect(headingText(stageTitle())).toBe("docs/guide.md 3 additions, 1 deletion");
    expect(stage().querySelector("h3")).toBeNull();
    expect(host.textContent).toContain("2 / 3");

    host.querySelector<HTMLElement>('[aria-label="Next file"]')!.focus();
    host.querySelector<HTMLElement>('[aria-label="Next file"]')!.click();
    flushSync();
    expect(view().path).toBe("README.md");
    expect(isDisabled(host.querySelector('[aria-label="Next file"]')!)).toBe(true);
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Previous file"]'));
    host.querySelector<HTMLElement>('[aria-label="Previous file"]')!.click();
    flushSync();
    expect(view().path).toBe("docs/guide.md");

    host.querySelector<HTMLElement>(`[aria-label="Back to ${OWN.shortSha}"]`)!.click();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: null });
    expect(shown(overview())).toBe(true);
  });

  it("focuses the back crumb on the first file opened after mounting", async () => {
    open([OWN, BASE], false, { tab: "commits", sha: OWN.sha, path: null });
    overview()!.querySelector<HTMLElement>('[data-key="src/lib/one.ts"]')!.click();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        host.querySelector(`[aria-label="Back to ${OWN.shortSha}"]`),
      ),
    );
  });

  it("keeps one commit row tabbable once a refresh drops the selected commit", () => {
    const { history } = open([OWN, SOLO, BASE], false, {
      tab: "commits",
      sha: SOLO.sha,
      path: null,
    });
    history.setCommits([OWN, BASE]);
    flushSync();
    expect(host.textContent).toContain("Commit no longer listed");
    const tabbable = [
      ...host.querySelectorAll<HTMLElement>('[aria-label="Commits"] [role="option"]'),
    ].filter((row) => row.tabIndex === 0);
    expect(tabbable).toEqual([commitRow(OWN)]);
  });

  it("keeps keyboard focus on a commit moved to the base group by refresh", () => {
    const { history } = open([OWN, BASE], false);
    commitRow(OWN).focus();
    history.setCommits([{ ...OWN, isOnBase: true }, BASE]);
    flushSync();
    host.querySelector<HTMLElement>("[data-git-pending-refresh]")!.click();
    flushSync();
    expect(document.activeElement).toBe(commitRow(OWN));
  });

  it("opens a one-file commit straight on its diff with the subject above it", () => {
    open([SOLO, BASE], false, { tab: "commits", sha: SOLO.sha, path: null });
    expect(shown(overview())).toBe(false);
    expect(shown(host.querySelector('[aria-label="Diff for src/solo.ts"]'))).toBe(true);
    expect(stage().textContent).toContain(SOLO.subject);
    expect(stageTitle().textContent).toContain(SOLO.shortSha);
    expect(stageTitle().textContent).toContain("solo.ts");
    expect(host.querySelector('[aria-label="Next file"]')).toBeNull();
    expect(host.querySelector("[data-crumb-back]")).toBeNull();
  });

  it("drills a phone from the list to the commit's tree to one file and preserves collapsed folders on return", () => {
    const { view, setView } = open([OWN, BASE], true);
    expect(shown(host.querySelector('[aria-label="Commits"]'))).toBe(true);

    commitRow(OWN).click();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: null });
    expect(shown(host.querySelector('[aria-label="Commits"]'))).toBe(false);
    expect(shown(overview())).toBe(true);
    expect(host.querySelector(`[aria-label="Copy commit SHA ${OWN.shortSha}"]`)).not.toBeNull();

    const docsFolder = () =>
      overview()!.querySelector<HTMLElement>('[data-key="d:supporting:docs"]')!;
    docsFolder().click();
    flushSync();
    expect(docsFolder().getAttribute("aria-expanded")).toBe("false");
    expect(docsFolder().textContent).toBe("docs1, 1 file");

    overview()!.querySelector<HTMLElement>('[data-key="src/lib/one.ts"]')!.click();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: "src/lib/one.ts" });
    expect(shown(overview())).toBe(false);
    expect(host.querySelector("h3[data-tooltip]")?.textContent).toBe("src/lib/");

    setView({ tab: "commits", sha: OWN.sha, path: null });
    flushSync();
    expect(shown(overview())).toBe(true);
    expect(docsFolder().getAttribute("aria-expanded")).toBe("false");
    expect(docsFolder().textContent).toBe("docs1, 1 file");
    expect(document.activeElement).toBe(
      overview()!.querySelector<HTMLElement>('[data-key="src/lib/one.ts"]'),
    );
  });

  it("renders Tree + Smart by default, switches Order and Layout via View popover, and aligns GitStepper", () => {
    const { view } = open([OWN, BASE], false, { tab: "commits", sha: OWN.sha, path: null });
    const fileGroups = () => [...overview()!.querySelectorAll(':scope > [role="group"]')];
    const rowKeys = () =>
      [...overview()!.querySelectorAll<HTMLElement>('[role="treeitem"], [role="option"]')].map(
        (el) => el.dataset.key,
      );

    expect(fileGroups().map((g) => g.getAttribute("aria-label"))).toEqual(["Core", "Supporting"]);
    expect(rowKeys()).toEqual([
      "d:core:src/lib",
      "src/lib/one.ts",
      "d:supporting:docs",
      "docs/guide.md",
      "README.md",
    ]);

    const rows = [...overview()!.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const firstRow = must(rows[0], "first treeitem");
    firstRow.focus();
    firstRow.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    flushSync();
    expect(document.activeElement).toBe(rows[1]);

    const viewTrigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    expect(viewTrigger.getAttribute("aria-label")).toBe("Diff options: Tree, Smart");
    viewTrigger.click();
    flushSync();
    menuOption("Path").click();
    flushSync();
    expect(viewTrigger.getAttribute("aria-label")).toBe("Diff options: Tree, Path");
    expect(fileGroups()).toHaveLength(0);
    expect(rowKeys()).toEqual([
      "d:path:docs",
      "docs/guide.md",
      "d:path:src/lib",
      "src/lib/one.ts",
      "README.md",
    ]);

    overview()!.querySelector<HTMLElement>('[data-key="docs/guide.md"]')!.click();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: "docs/guide.md" });
    expect(host.textContent).toContain("1 / 3");
    host.querySelector<HTMLElement>('[aria-label="Next file"]')!.click();
    flushSync();
    expect(view().path).toBe("src/lib/one.ts");
    host.querySelector<HTMLElement>('[aria-label="Next file"]')!.click();
    flushSync();
    expect(view().path).toBe("README.md");

    host.querySelector<HTMLElement>(`[aria-label="Back to ${OWN.shortSha}"]`)!.click();
    flushSync();
    viewTrigger.click();
    flushSync();
    menuOption("List").click();
    flushSync();
    expect(viewTrigger.getAttribute("aria-label")).toBe("Diff options: List, Path");
    expect(rowKeys()).toEqual(["README.md", "docs/guide.md", "src/lib/one.ts"]);
  });

  it("closes an open commit View popover when switching commits or drilling into a file", () => {
    open([OWN, BASE], false, { tab: "commits", sha: OWN.sha, path: null });
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    trigger.click();
    flushSync();
    expect(document.querySelector('[role="menu"][aria-label="Diff options"]')).not.toBeNull();

    commitRow(BASE).click();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.click();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    overview()!.querySelector<HTMLElement>('[data-key="src/base.ts"]')!.click();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("offers whitespace filtering on a single-file commit and omits it inside mobile commit overview", () => {
    open([SOLO], false, { tab: "commits", sha: SOLO.sha, path: null });
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    expect(shown(trigger)).toBe(true);
    trigger.click();
    flushSync();
    expect(document.querySelector('[role="menuitemcheckbox"]')).not.toBeNull();
    expect(document.querySelector('[role="menuitemradio"]')).toBeNull();

    dispose?.();
    dispose = null;
    host.replaceChildren();
    open([OWN], true, { tab: "commits", sha: OWN.sha, path: null });
    expect(shown(overview())).toBe(true);
    expect(host.querySelector('[aria-haspopup="menu"]')).toBeNull();
  });

  it("holds stale-while-revalidate commit prepends and isOnBase regrouping while CommitsRail is hovered or focused and updates immediately when cold", async () => {
    const NEWER = fixtureCommit("ddd4444ffff", false, ["src/new.ts"]);
    const { history } = open([OWN, BASE], false);
    const railBody =
      host.querySelector<HTMLElement>('[aria-label="Commits"]')!.parentElement!.parentElement!;
    const commitKeys = () =>
      [...host.querySelectorAll<HTMLElement>('[aria-label="Commits"] [role="option"]')].map(
        (el) => el.dataset.key,
      );
    const refreshSlot = host.querySelector<HTMLButtonElement>("[data-git-refresh]")!;
    const refreshBtn = () => host.querySelector<HTMLButtonElement>("[data-git-pending-refresh]");

    expect(refreshSlot).not.toBeNull();
    expect(commitKeys()).toEqual([OWN.sha, BASE.sha]);
    expect(refreshBtn()).toBeNull();

    railBody.dispatchEvent(new Event("pointerenter"));
    flushSync();
    history.setCommits([NEWER, OWN, BASE]);
    flushSync();
    expect(commitKeys()).toEqual([OWN.sha, BASE.sha]);
    expect(refreshBtn()).toBe(refreshSlot);
    expect(railBody.contains(refreshSlot)).toBe(false);

    railBody.dispatchEvent(new Event("pointerleave"));
    flushSync();
    expect(commitKeys()).toEqual([NEWER.sha, OWN.sha, BASE.sha]);
    expect(refreshBtn()).toBeNull();

    const ownRow = commitRow(OWN);
    ownRow.focus();
    history.setCommits([{ ...NEWER, isOnBase: true }, { ...OWN, isOnBase: true }, BASE]);
    flushSync();
    expect(headings()).toEqual(["This branch", "Basemain"]);
    expect(host.textContent).not.toContain("No commits on this branch yet");
    expect(document.activeElement).toBe(ownRow);
    expect(refreshBtn()).toBe(refreshSlot);
    refreshSlot.focus();
    refreshSlot.click();
    await Promise.resolve();
    expect(host.textContent).toContain("No commits on this branch yet");
    expect(refreshBtn()).toBeNull();
    expect(document.activeElement).not.toBe(document.body);

    dispose?.();
    dispose = null;
    host.replaceChildren();
    const cold = open([], false);
    cold.history.setCommits([OWN, BASE]);
    flushSync();
    expect(commitKeys()).toEqual([OWN.sha, BASE.sha]);
  });
});
