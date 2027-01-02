import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { asHostId, type HostInfo } from "../../lib/daemon/hostRef";
import { flush as flushSync, createMemo, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { setLocale, t } from "../../lib/i18n/runtime";
import { modalLayers } from "../../lib/interaction/overlay";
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
import {
  clearLocationDiffCache,
  createLocationDiffStore,
  type ChangesView,
  type LocationDiffFile,
} from "../../lib/git/locationDiff";
import type { DiffState } from "../../lib/daemon/domain";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import {
  fixtureCommit,
  fixtureDiff,
  fixtureFile,
  fixtureHistory,
  headingText,
} from "./git.fixtures";
import { GitDialog } from "./GitDialog";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

const BASE_REF = "refs/remotes/origin/main";
const OWN = fixtureCommit("aaa1111ffff", false, ["src/a.ts", "src/b.ts"]);
const MIXED = fixtureCommit("ddd4444ffff", false, ["AGENTS.md", "src/core.ts", "src/core.test.ts"]);
const BASE = fixtureCommit("bbb2222ffff", true, ["src/c.ts", "src/d.ts"]);
const SOLO = fixtureCommit("ccc3333ffff", true, ["src/solo.ts"]);

const slide = vi.fn(function (this: Element) {
  return { playState: "finished", cancel() {}, addEventListener() {} } as unknown as Animation;
});

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  localStorage.removeItem(DIFF_ORDER_STORAGE_KEY);
  localStorage.removeItem(DIFF_LAYOUT_STORAGE_KEY);
  syncDiffOrderMode();
  syncDiffLayoutMode();
  Element.prototype.animate = slide;
  slide.mockClear();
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

async function open(
  startMobile: boolean,
  options: {
    start?: ChangesView;
    baseRef?: string | null;
    hostId?: string;
    offline?: boolean;
    host?: () => HostInfo;
    detached?: boolean;
    behind?: number;
    uncommitted?: readonly ReturnType<typeof fixtureFile>[];
    cachedCommitFile?: () => ReturnType<typeof fixtureFile> | null;
  } = {},
) {
  const baseRef = options.baseRef === undefined ? BASE_REF : options.baseRef;
  const [isMobile, setMobile] = createSignal(startMobile);
  const [view, setView] = createSignal<ChangesView | null>(
    options.start ?? { tab: "changes", path: null, sha: null },
  );
  const diff = fixtureDiff({
    uncommitted: options.uncommitted ?? [fixtureFile("src/a.ts"), fixtureFile("src/b.ts")],
    branch: [fixtureFile("src/a.ts"), fixtureFile("src/b.ts"), fixtureFile("src/c.ts")],
    baseRef,
  });
  const onClose = vi.fn();
  const history = fixtureHistory(options.detached ? [] : [OWN, MIXED, BASE, SOLO], baseRef);
  if (options.cachedCommitFile) {
    history.file = options.cachedCommitFile;
  }
  diff.hostId = () => options.hostId ?? null;
  if (options.offline) {
    diff.offline = () => true;
    diff.settled = () => false;
  }
  dispose = render(
    () => (
      <HostRuntimeContext
        value={{ ...defaultHostRuntime, hostLabel: (id) => (id === "srv_gpu" ? "GPU Box" : null) }}
      >
        <GitDialog
          view={view()}
          diff={diff}
          history={history}
          host={options.host?.() ?? null}
          branch={options.detached ? null : "feature/split"}
          ahead={baseRef ? 1 : 0}
          behind={options.behind ?? 0}
          isMobile={isMobile()}
          onViewChange={setView}
          onClose={onClose}
        />
      </HostRuntimeContext>
    ),
    host,
  );
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"] [data-git-pane]')).not.toBeNull(),
  );
  return { setMobile, view, setView, diff, onClose };
}

const control = (selector: string) =>
  document.querySelector<HTMLElement>(`[role="dialog"] ${selector}`)!;
const all = (selector: string) => [
  ...document.querySelectorAll<HTMLElement>(`[role="dialog"] ${selector}`),
];
const tabs = () => all('[role="tab"]').map((tab) => tab.textContent);
const escape = () =>
  document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
const menuOption = (label: string) =>
  all('[role="menu"][aria-label="Diff options"] [role="menuitemradio"]').find((el) =>
    el.textContent?.startsWith(label),
  )!;

describe("GitDialog on desktop", () => {
  it("can escape before Git loads and restores the opener on click and keyboard reopens", async () => {
    const opener = document.createElement("button");
    opener.style.position = "fixed";
    host.append(opener);
    opener.focus();
    const [view, setView] = createSignal<ChangesView | null>(null);
    const show = () => setView({ tab: "changes", path: null, sha: null });
    opener.onclick = show;
    const diff = fixtureDiff({ uncommitted: [fixtureFile("a.ts")], baseRef: null });
    const history = fixtureHistory([]);
    dispose = render(
      () => (
        <GitDialog
          view={view()}
          diff={diff}
          history={history}
          branch="main"
          ahead={0}
          behind={0}
          isMobile={false}
          motion="none"
          onViewChange={setView}
          onClose={() => setView(null)}
        />
      ),
      host,
    );
    const dialog = () => document.querySelector('[role="dialog"]');
    show();
    flushSync();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.querySelector("[data-host-tag]")).toBeNull();
    escape();
    flushSync();
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    expect(dialog()).toBeNull();

    for (const keyboard of [false, true]) {
      if (keyboard) show();
      else opener.click();
      flushSync();
      await vi.waitFor(() => {
        expect(control("[data-git-pane]")).toBeTruthy();
        expect(dialog()?.contains(document.activeElement)).toBe(true);
      });
      if (keyboard) escape();
      else control(`[aria-label="${t("git.dialog.close")}"]`).click();
      await vi.waitFor(() => expect(document.activeElement).toBe(opener));
      expect(dialog()).toBeNull();
    }
  });

  it.each([false, true])(
    "shows how far behind the branch is on Commits (phone: %s)",
    async (mobile) => {
      await open(mobile, { behind: 5 });
      const commits = mobile ? tabs().at(-1) : control('[data-git-view="commits"]').textContent;
      expect(commits).toContain("1 ahead, 5 behind");
    },
  );

  it("names Git and the branch in the rail and switches three flat views there", async () => {
    const { view, diff } = await open(false);
    expect(control("[data-git-pane]").closest("[data-host-id]")?.getAttribute("data-host-id")).toBe(
      "",
    );
    expect(control("h2").parentElement!.textContent).toBe("Gitfeature/split");
    expect(all('[role="tablist"]')).toHaveLength(1);
    expect(control('[role="tablist"]').getAttribute("aria-orientation")).toBe("vertical");
    expect(tabs()).toEqual(["Uncommitted2", "vs main3", "Commits1 ahead"]);

    control('[data-git-view="branch"]').click();
    flushSync();
    expect(diff.mode()).toBe("branch");
    expect(view()).toEqual({ tab: "changes", path: null, sha: null });

    control('[data-git-view="branch"]').dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    flushSync();
    expect(view()?.tab).toBe("commits");
    expect(document.activeElement).toBe(control('[data-git-view="commits"]'));
  });

  it.each([false, true])(
    "keeps remote provenance with no branch or commits (phone: %s)",
    async (mobile) => {
      const [host, setHost] = createSignal<HostInfo>({
        isPrimary: false,
        hostId: asHostId("srv_gpu"),
        label: "GPU Box",
        enabled: true,
        status: "online",
        nextRetryAt: null,
      });
      await open(mobile, {
        host,
        hostId: "srv_gpu",
        detached: true,
        baseRef: null,
        uncommitted: [],
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.getAttribute("data-host-id")).toBe("srv_gpu");
      const tag = dialog.querySelector("[data-host-tag]")!;
      expect(tag.textContent).toBe("GPU Box");
      expect(tag.getAttribute("data-tone")).toBeNull();
      expect(tag.querySelector("svg.lucide-server")).toBeTruthy();
      setHost((prev) => ({ ...prev, status: "offline" }));
      flushSync();
      expect(tag.getAttribute("data-tone")).toBe("offline");
      expect(tag.querySelector("svg.lucide-server-off")).toBeTruthy();
      expect(tag.getAttribute("data-tooltip-detail")).toBe(t("locations.host.status.offline"));
      setHost((prev) => ({ ...prev, status: "online" }));
      flushSync();
      expect(tag.getAttribute("data-tone")).toBeNull();
      expect(tag.querySelector("svg.lucide-server")).toBeTruthy();
      expect(control('[role="region"]')?.closest("[data-host-id]")).toBe(dialog);
      all('[role="tab"]').at(-1)!.click();
      flushSync();
      expect(control("[data-git-pane]").hidden).toBe(false);
      expect(control("[data-git-row]")).toBeNull();
      expect(control("[data-git-pane]")?.closest("[data-host-id]")).toBe(dialog);
    },
  );

  it("explains uncached offline changes without a retryable Git failure", async () => {
    await open(false, { baseRef: null, uncommitted: [], offline: true });
    const pane = control("[data-git-pane]");
    expect(pane.textContent).toContain(t("errors.common.notConnected"));
    expect(pane.querySelector('[role="alert"]')).toBeNull();
    expect(pane.textContent).not.toContain(t("git.actions.retry"));
  });

  it("does not let held Enter toggle folders or activate the new stepper target", async () => {
    await open(true);
    const repeat = (target: HTMLElement) => {
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: true,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    const folder = control('[data-row-kind="folder"]');
    folder.focus();
    repeat(folder);
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    control('[data-key="src/a.ts"]').click();
    flushSync();
    const next = control('[aria-label="Next file"]');
    next.focus();
    next.click();
    flushSync();
    const previous = control('[aria-label="Previous file"]');
    expect(document.activeElement).toBe(previous);
    repeat(previous);
  });

  it("shows only Uncommitted and Commits on the base branch", async () => {
    await open(false, { baseRef: null });
    expect(tabs()).toEqual(["Uncommitted2", "Commits"]);
  });

  it("names the shown file once, in the stage header, with no second diff header", async () => {
    await open(false);
    const titles = all("h2").map(headingText);
    expect(titles).toEqual(["Git", "src/a.ts 2 additions, 1 deletion"]);
    expect(control('[data-tooltip="src/a.ts"]')).not.toBeNull();
    expect(all("[data-git-pane] h3")).toHaveLength(0);
  });

  it("slides only the stage from a commit's overview into a file on pointer click and snaps on keyboard", async () => {
    await open(false, { start: { tab: "commits", sha: OWN.sha, path: null } });
    const frames = stubFrames();
    const pointerClick = (selector: string) => {
      control(selector).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flushSync();
      frames.flush();
    };
    pointerClick('[aria-label^="Files in commit"] [data-key="src/a.ts"]');
    expect(slide).toHaveBeenCalledOnce();
    expect((slide.mock.contexts[0] as unknown as HTMLElement).hasAttribute("data-git-pane")).toBe(
      true,
    );
    pointerClick(`[aria-label="Commits"] [data-key="${BASE.sha}"]`);
    expect(slide).toHaveBeenCalledOnce();
    pointerClick('[aria-label^="Files in commit"] [data-key="src/c.ts"]');
    pointerClick(`[aria-label="Commits"] [data-key="${BASE.sha}"]`);
    expect(slide).toHaveBeenCalledTimes(3);
    control('[aria-label^="Files in commit"] [data-key="src/c.ts"]').click();
    flushSync();
    frames.flush();
    expect(slide).toHaveBeenCalledTimes(3);
  });

  it("steps Escape from a commit's file back to its overview without sliding, then closes", async () => {
    const { view, onClose } = await open(false, {
      start: { tab: "commits", sha: OWN.sha, path: "src/b.ts" },
    });
    escape();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: null });
    expect(slide).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    escape();
    flushSync();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("GitDialog on a one-file commit", () => {
  it("closes on the first Escape on desktop even when a phone had opened the file", async () => {
    const { view, onClose } = await open(false, {
      start: { tab: "commits", sha: SOLO.sha, path: "src/solo.ts" },
    });
    escape();
    flushSync();
    expect(onClose).toHaveBeenCalledOnce();
    expect(view()).toEqual({ tab: "commits", sha: SOLO.sha, path: "src/solo.ts" });
  });
});

describe("GitDialog on a phone", () => {
  it("puts the three views in one flat tab bar under the header", async () => {
    const { view, diff } = await open(true);
    expect(all('[role="tablist"]')).toHaveLength(1);
    expect(tabs()).toEqual(["Uncommitted2", "vs main3", "Commits1 ahead"]);
    const branchPill = control('[aria-label="Copy branch feature/split"]');
    expect(branchPill.textContent).toBe("feature/split");
    expect(branchPill.querySelector('[translate="no"]')).not.toBeNull();
    must(all('[role="tab"]')[1], "branch tab").click();
    flushSync();
    expect(diff.mode()).toBe("branch");
    expect(view()?.tab).toBe("changes");
  });

  it("returns focus to the file a phone stepped to when it steps back, auto-expanding collapsed folders", async () => {
    const { view } = await open(true, { start: { tab: "commits", sha: MIXED.sha, path: null } });
    const supportingSrc = control('[data-key="d:supporting:src"]');
    supportingSrc.click();
    flushSync();
    expect(supportingSrc.getAttribute("aria-expanded")).toBe("false");

    control('[aria-label^="Files in commit"] [data-key="src/core.ts"]').click();
    flushSync();
    control('[aria-label="Next file"]').click();
    flushSync();
    expect(view()?.path).toBe("src/core.test.ts");
    escape();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: MIXED.sha, path: null });
    expect(supportingSrc.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(
      control('[aria-label^="Files in commit"] [data-key="src/core.test.ts"]'),
    );
  });

  it("keeps the focused file as the sole mobile roving tab stop across repeated Back and Escape returns", async () => {
    await open(true);
    const tabbableKeys = () =>
      all('[role="tree"][aria-label="Changed files"] [role="treeitem"]')
        .filter((el) => el.tabIndex === 0)
        .map((el) => el.dataset.key);

    const bRow = control('[aria-label="Changed files"] [data-key="src/b.ts"]');
    bRow.focus();
    bRow.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flushSync();
    control("[data-crumb-back]").click();
    flushSync();
    expect(document.activeElement).toBe(
      control('[aria-label="Changed files"] [data-key="src/b.ts"]'),
    );
    expect(tabbableKeys()).toEqual(["src/b.ts"]);

    const aRow = control('[aria-label="Changed files"] [data-key="src/a.ts"]');
    aRow.focus();
    aRow.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flushSync();
    escape();
    flushSync();
    expect(document.activeElement).toBe(
      control('[aria-label="Changed files"] [data-key="src/a.ts"]'),
    );
    expect(tabbableKeys()).toEqual(["src/a.ts"]);

    control('[aria-label="Changed files"] [data-key="src/b.ts"]').click();
    flushSync();
    control("[data-crumb-back]").click();
    flushSync();
    expect(document.activeElement).toBe(
      control('[aria-label="Changed files"] [data-key="src/b.ts"]'),
    );
    expect(tabbableKeys()).toEqual(["src/b.ts"]);
  });

  it("steps Uncommitted and Branch diffs with GitStepper, anchors on pathname through live updates, falls back when a file disappears, and restores focus on back", async () => {
    const { view, diff } = await open(true, {
      uncommitted: [
        fixtureFile("AGENTS.md"),
        fixtureFile("src/core.ts"),
        fixtureFile("src/core.test.ts"),
      ],
    });
    const supportingSrc = control('[data-key="d:supporting:src"]');
    supportingSrc.click();
    flushSync();
    expect(supportingSrc.getAttribute("aria-expanded")).toBe("false");

    control('[aria-label="Changed files"] [data-key="src/core.ts"]').click();
    flushSync();
    expect(view()).toEqual({ tab: "changes", path: "src/core.ts", sha: null });
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("1 / 3");
    const status = document.querySelector<HTMLElement>(
      '[role="group"][aria-label="Step through files"] [role="status"]',
    )!;
    expect(status.textContent).toBe("File 1 of 3");
    expect(status.getAttribute("aria-hidden")).toBeNull();
    expect(
      document.querySelector('[role="group"][aria-label="Step through files"] [aria-hidden="true"]')
        ?.textContent,
    ).toBe("1 / 3");

    const nextBtn = control('[aria-label="Next file"]');
    nextBtn.focus();
    nextBtn.click();
    flushSync();
    expect(view()?.path).toBe("src/core.test.ts");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("2 / 3");
    expect(status.textContent).toBe("File 2 of 3");
    expect(document.activeElement).toBe(nextBtn);

    diff.setUncommitted([
      fixtureFile("AGENTS.md"),
      fixtureFile("src/alpha.ts"),
      fixtureFile("src/core.ts"),
      fixtureFile("src/core.test.ts"),
    ]);
    flushSync();
    expect(view()?.path).toBe("src/core.test.ts");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("3 / 4");
    expect(document.activeElement).toBe(nextBtn);

    escape();
    flushSync();
    expect(view()).toEqual({ tab: "changes", path: null, sha: null });
    expect(supportingSrc.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(
      control('[aria-label="Changed files"] [data-key="src/core.test.ts"]'),
    );

    must(all('[role="tab"]')[1], "branch tab").click();
    flushSync();
    expect(diff.mode()).toBe("branch");
    control('[aria-label="Changed files"] [data-key="src/a.ts"]').click();
    flushSync();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("1 / 3");
    control('[aria-label="Next file"]').click();
    flushSync();
    expect(view()?.path).toBe("src/b.ts");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("2 / 3");

    diff.setBranch([fixtureFile("src/a.ts"), fixtureFile("src/c.ts")]);
    flushSync();
    expect(view()).toEqual({ tab: "changes", path: null, sha: null });
    expect(document.activeElement).toBe(control('[aria-label="Changed files"] [tabindex="0"]'));

    control('[aria-label="Changed files"] [data-key="src/a.ts"]').click();
    flushSync();
    const branchNext = control('[aria-label="Next file"]');
    branchNext.focus();
    expect(document.activeElement).toBe(branchNext);

    diff.setBranch([fixtureFile("src/a.ts")]);
    flushSync();
    expect(view()).toEqual({ tab: "changes", path: "src/a.ts", sha: null });
    expect(document.activeElement).toBe(control("[data-crumb-back]"));

    diff.setBranch([]);
    flushSync();
    await Promise.resolve();
    expect(view()).toEqual({ tab: "changes", path: null, sha: null });
    expect(document.activeElement).toBe(control('[role="tab"][aria-selected="true"]'));
  });

  it("recovers focus when crossing from desktop to phone with a file already selected and protects branch/path breadcrumbs from translation", async () => {
    const { setMobile, view, diff } = await open(false, {
      start: { tab: "changes", path: "src/a.ts", sha: null },
    });
    control('[data-git-view="branch"]').click();
    flushSync();
    control('[aria-label="Changed files"] [data-key="src/a.ts"]').click();
    flushSync();

    setMobile(true);
    flushSync();
    expect(control('[data-crumb-back] [translate="no"]')?.textContent).toBe("vs main");
    expect(control("h2 button")?.getAttribute("translate")).toBe("no");

    const nextBtn = control('[aria-label="Next file"]');
    nextBtn.focus();
    expect(document.activeElement).toBe(nextBtn);

    diff.setBranch([fixtureFile("src/a.ts")]);
    flushSync();
    expect(view()).toEqual({ tab: "changes", path: "src/a.ts", sha: null });
    expect(document.activeElement).toBe(control("[data-crumb-back]"));

    diff.setBranch([]);
    flushSync();
    await Promise.resolve();
    expect(view()).toEqual({ tab: "changes", path: null, sha: null });
    expect(document.activeElement).toBe(control('[role="tab"][aria-selected="true"]'));
  });

  it("names the commit and steps between its files at the deepest level", async () => {
    const { view } = await open(true, {
      start: { tab: "commits", sha: OWN.sha, path: "src/a.ts" },
    });
    expect(all('[role="tablist"]')).toHaveLength(0);
    expect(control('[aria-label="Back to aaa1111"]')).not.toBeNull();
    control('[aria-label="Next file"]').click();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: "src/b.ts" });
    escape();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: null });
  });

  it("steps mobile commit GitStepper in Tree + Smart order and switches cleanly to Path and List", async () => {
    const { view } = await open(true, {
      start: { tab: "commits", sha: MIXED.sha, path: null },
    });
    const rowKeys = () =>
      all(
        '[aria-label^="Files in commit"] [role="treeitem"], [aria-label^="Files in commit"] [role="option"]',
      ).map((el) => el.dataset.key);
    expect(rowKeys()).toEqual([
      "d:core:src",
      "src/core.ts",
      "d:supporting:src",
      "src/core.test.ts",
      "AGENTS.md",
    ]);

    control('[aria-label^="Files in commit"] [data-key="src/core.ts"]').click();
    flushSync();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("1 / 3");
    control('[aria-label="Next file"]').click();
    flushSync();
    expect(view()?.path).toBe("src/core.test.ts");
    control('[aria-label="Next file"]').click();
    flushSync();
    expect(view()?.path).toBe("AGENTS.md");

    escape();
    flushSync();
    const viewButton = control('[aria-label="Diff options: Tree, Smart"]');
    viewButton.click();
    flushSync();
    menuOption("Path").click();
    flushSync();
    expect(rowKeys()).toEqual(["d:path:src", "src/core.test.ts", "src/core.ts", "AGENTS.md"]);

    control('[aria-label="Diff options: Tree, Path"]').click();
    flushSync();
    menuOption("List").click();
    flushSync();
    expect(rowKeys()).toEqual(["AGENTS.md", "src/core.test.ts", "src/core.ts"]);

    control('[aria-label^="Files in commit"] [data-key="AGENTS.md"]').click();
    flushSync();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("1 / 3");
    expect(control('[aria-haspopup="menu"]')).not.toBeNull();
    control('[aria-label="Next file"]').click();
    flushSync();
    expect(view()?.path).toBe("src/core.test.ts");
    control('[aria-label="Next file"]').click();
    flushSync();
    expect(view()?.path).toBe("src/core.ts");
  });

  it("offers whitespace filtering in phone file lists and diffs, including single files", async () => {
    await open(true);
    expect(control('[aria-label="Diff options: Tree, Smart"]')).not.toBeNull();
    expect(all('[aria-haspopup="menu"]')).toHaveLength(1);

    control('[aria-label="Changed files"] [data-key="src/a.ts"]').click();
    flushSync();
    expect(all('[aria-haspopup="menu"]')).toHaveLength(1);

    escape();
    flushSync();
    expect(all('[aria-haspopup="menu"]')).toHaveLength(1);

    must(all('[role="tab"]')[2], "commits tab").click();
    flushSync();
    expect(all('[aria-haspopup="menu"]')).toHaveLength(0);

    control(`[aria-label="Commits"] [data-key="${SOLO.sha}"]`).click();
    flushSync();
    expect(all('[aria-haspopup="menu"]')).toHaveLength(1);
    control('[data-key="src/solo.ts"]').click();
    flushSync();
    control('[aria-haspopup="menu"]').click();
    flushSync();
    expect(control('[role="menuitemcheckbox"]')).not.toBeNull();
    escape();
    flushSync();
    escape();
    flushSync();

    escape();
    flushSync();
    control(`[aria-label="Commits"] [data-key="${MIXED.sha}"]`).click();
    flushSync();
    expect(all('[aria-haspopup="menu"]')).toHaveLength(1);

    dispose?.();
    dispose = null;
    host.replaceChildren();
    await open(true, { uncommitted: [fixtureFile("src/only.ts")] });
    expect(all('[aria-haspopup="menu"]')).toHaveLength(1);
    control('[data-key="src/only.ts"]').click();
    flushSync();
    control('[aria-haspopup="menu"]').click();
    flushSync();
    expect(control('[role="menuitemcheckbox"]')).not.toBeNull();
  });

  it("closes only the open view popover on Escape without backing out or closing GitDialog", async () => {
    const { view, onClose } = await open(true, {
      start: { tab: "commits", sha: MIXED.sha, path: null },
    });
    const viewButton = control('[aria-label="Diff options: Tree, Smart"]');
    viewButton.click();
    flushSync();
    expect(viewButton.getAttribute("aria-expanded")).toBe("true");
    expect(control('[role="menu"][aria-label="Diff options"]')).not.toBeNull();

    escape();
    await Promise.resolve();
    expect(viewButton.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(viewButton);
    expect(view()).toEqual({ tab: "commits", sha: MIXED.sha, path: null });
    expect(onClose).not.toHaveBeenCalled();

    escape();
    flushSync();
    expect(view()).toEqual({ tab: "commits", sha: null, path: null });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes an open view popover on Escape on desktop without closing GitDialog", async () => {
    const { onClose } = await open(false);
    const viewButton = control('[aria-label="Diff options: Tree, Smart"]');
    viewButton.click();
    flushSync();
    expect(viewButton.getAttribute("aria-expanded")).toBe("true");

    escape();
    await Promise.resolve();
    expect(viewButton.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(viewButton);
    expect(onClose).not.toHaveBeenCalled();

    escape();
    flushSync();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes an open view popover when switching tabs or crossing the mobile breakpoint", async () => {
    const { setMobile } = await open(true);
    const viewButton = control('[aria-label="Diff options: Tree, Smart"]');
    viewButton.click();
    flushSync();
    expect(viewButton.getAttribute("aria-expanded")).toBe("true");

    must(all('[role="tab"]')[1], "branch tab").click();
    flushSync();
    expect(viewButton.getAttribute("aria-expanded")).toBe("false");

    viewButton.click();
    flushSync();
    expect(viewButton.getAttribute("aria-expanded")).toBe("true");

    setMobile(false);
    flushSync();
    expect(control('[aria-label="Diff options: Tree, Smart"]').getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it.each([false, true])(
    "closes the open view popover when its trigger is pressed again after option focus (phone: %s)",
    async (mobile) => {
      await open(mobile);
      const viewButton = control('[aria-label="Diff options: Tree, Smart"]');
      viewButton.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      flushSync();
      viewButton.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flushSync();
      expect(viewButton.getAttribute("aria-expanded")).toBe("true");

      const checkedOption = control(
        '[role="menu"][aria-label="Diff options"] [aria-checked="true"]',
      );
      checkedOption.focus();

      viewButton.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      flushSync();
      checkedOption.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: viewButton }),
      );
      flushSync();
      viewButton.focus();
      viewButton.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flushSync();

      expect(viewButton.getAttribute("aria-expanded")).toBe("false");

      viewButton.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      flushSync();
      viewButton.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flushSync();
      expect(viewButton.getAttribute("aria-expanded")).toBe("true");
    },
  );
});

describe("GitDialog across the phone breakpoint", () => {
  const controls = {
    tab: '[role="tab"][aria-selected="true"]',
    "branch pill": '[aria-label="Copy branch feature/split"]',
    close: '[aria-label="Close Git"]',
  };

  for (const [name, selector] of Object.entries(controls)) {
    it.each([true, false])(
      `keeps focus on the ${name} when the layout changes (from phone: %s)`,
      async (mobile) => {
        const { setMobile } = await open(mobile);
        const before = control(selector);
        before.focus();
        expect(document.activeElement).toBe(before);

        setMobile(!mobile);
        flushSync();

        expect(before.isConnected).toBe(false);
        expect(document.activeElement).toBe(control(selector));
      },
    );
  }

  it("restores focus from the mobile stepper when stepping collapses under a non-English locale", async () => {
    await setLocale("en-XA", "en");
    try {
      const { diff } = await open(true, {
        start: { tab: "changes", path: "src/a.ts", sha: null },
        uncommitted: [fixtureFile("src/a.ts"), fixtureFile("src/b.ts")],
      });
      const stepper = control("[data-git-stepper]");
      const nextBtn = must(
        stepper.querySelector<HTMLButtonElement>(`[aria-label="${t("git.stepper.next")}"]`) ??
          undefined,
        "localized next file button",
      );
      nextBtn.focus();
      expect(document.activeElement).toBe(nextBtn);

      diff.setUncommitted([fixtureFile("src/a.ts")]);
      flushSync();

      expect(control("[data-git-stepper]")).toBeNull();
      expect(document.activeElement).toBe(control("[data-crumb-back]"));
    } finally {
      await setLocale("en", "en");
    }
  });

  it("keeps the phone header and rail on the same file list until refresh", async () => {
    const { diff } = await open(true);
    control('[data-key="src/a.ts"]').focus();
    diff.setUncommitted([]);
    flushSync();
    expect(control("[data-git-pending-refresh]")).not.toBeNull();
    expect(control('[aria-haspopup="menu"]')).not.toBeNull();
    control("[data-git-refresh]").click();
    flushSync();
    expect(control('[aria-haspopup="menu"]')).toBeNull();
  });

  it("keeps mobile Refresh anchored next to Close when live changes cross the one-file threshold", async () => {
    const { diff } = await open(true, {
      start: { tab: "changes", path: null, sha: null },
      uncommitted: [fixtureFile("src/a.ts")],
    });
    const refresh = control("[data-git-refresh]");
    const close = control('[aria-label="Close Git"]');
    const actionsRow = must(close.parentElement ?? undefined, "header actions");
    expect([...actionsRow.children]).toEqual([control('[aria-haspopup="menu"]'), refresh, close]);

    const onlyRow = control('[data-key="src/a.ts"]');
    onlyRow.focus();
    diff.setUncommitted([fixtureFile("src/a.ts"), fixtureFile("src/b.ts")]);
    flushSync();

    const viewMenu = control('[aria-haspopup="menu"]');
    expect(refresh.getAttribute("data-git-pending-refresh")).toBe("true");
    expect(refresh.getAttribute("data-tone")).toBe("accent");
    expect(refresh.querySelector("[data-state-glyph]")).toBeNull();
    expect([...actionsRow.children]).toEqual([viewMenu, refresh, close]);
    expect(refresh.nextElementSibling).toBe(close);
  });

  it("reports offlinePane on the modal layer only when an uncached commit file shows the offline MessagePane, not on cached diffs, lists, or overviews", async () => {
    const [cachedFile, setCachedFile] = createSignal<ReturnType<typeof fixtureFile> | null>(null);
    const offlinePane = () => Boolean(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.());
    const { setView } = await open(false, {
      start: { tab: "commits", sha: OWN.sha, path: null },
      hostId: "srv_gpu",
      offline: true,
      cachedCommitFile: cachedFile,
    });
    expect(modalLayers().at(-1)?.offline?.hostId?.()).toBe("srv_gpu");
    expect(offlinePane()).toBe(false);

    setView({ tab: "commits", sha: OWN.sha, path: "src/a.ts" });
    flushSync();
    expect(offlinePane()).toBe(true);

    setCachedFile(fixtureFile("src/a.ts"));
    flushSync();
    expect(offlinePane()).toBe(false);

    setCachedFile(null);
    flushSync();
    expect(offlinePane()).toBe(true);

    setView({ tab: "commits", sha: OWN.sha, path: null });
    flushSync();
    expect(offlinePane()).toBe(false);

    setView({ tab: "commits", sha: SOLO.sha, path: null });
    flushSync();
    expect(offlinePane()).toBe(true);

    setCachedFile(fixtureFile("src/solo.ts"));
    flushSync();
    expect(offlinePane()).toBe(false);

    setCachedFile(null);
    flushSync();
    expect(offlinePane()).toBe(true);

    const unmount = () => {
      dispose?.();
      dispose = null;
      flushSync();
    };
    unmount();

    const phone = await open(true, {
      start: { tab: "commits", sha: null, path: null },
      hostId: "srv_gpu",
      offline: true,
      cachedCommitFile: cachedFile,
    });
    expect(offlinePane()).toBe(false);

    phone.setView({ tab: "commits", sha: OWN.sha, path: null });
    flushSync();
    expect(offlinePane()).toBe(false);

    phone.setView({ tab: "commits", sha: OWN.sha, path: "src/a.ts" });
    flushSync();
    expect(offlinePane()).toBe(true);

    unmount();
    expect(offlinePane()).toBe(false);
  });

  it("keeps the rendered patch intact during animated close even when summary arrives mid-exit, and waits for fresh bodies on reopen", async () => {
    clearLocationDiffCache();
    vi.useFakeTimers();
    const frames = stubFrames();
    const observers: Array<{ snapshot: (s: DiffState & { subscriptionId: string }) => void }> = [];
    const release = vi.fn().mockResolvedValue(undefined);
    const observeDiff = vi.fn<RenDaemonClient["observeDiff"]>(() => ({
      subscriptionId: "sub",
      ready: new Promise<never>(() => {}),
      closed: new Promise<never>(() => {}),
      subscribe: (obs) => {
        observers.push(obs);
        return () => {};
      },
      release,
    }));
    const readyState = (files: LocationDiffFile[]) => ({
      subscriptionId: "sub",
      phase: "ready" as const,
      revision: 1,
      resolved: { baseSha: "abc", headSha: "", mergeBaseSha: "" },
      diffTooLarge: false,
      files,
    });
    const makePatched = (line: string): LocationDiffFile => ({
      path: "src/a.ts",
      isNew: false,
      isDeleted: false,
      additions: 1,
      deletions: 0,
      status: "ok",
      hunks: [
        {
          oldStart: 1,
          oldCount: 0,
          newStart: 1,
          newCount: 1,
          lines: [{ type: "add", content: line }],
        },
      ],
    });
    const [view, setView] = createSignal<ChangesView | null>({
      tab: "changes",
      path: null,
      sha: null,
    });
    const history = fixtureHistory([]);
    let diff!: ReturnType<typeof createLocationDiffStore>;
    try {
      dispose = render(() => {
        const changesOpen = createMemo(() => view() !== null);
        diff = createLocationDiffStore({
          client: () => ({ observeDiff }),
          clientEpoch: () => 1,
          connState: () => "connected",
          cwd: () => "/repo/animated-close",
          enabled: () => true,
          includeBodies: changesOpen,
        });
        return (
          <GitDialog
            view={view()}
            diff={diff}
            history={history}
            branch="main"
            ahead={0}
            behind={0}
            isMobile={false}
            onViewChange={setView}
            onClose={() => setView(null)}
          />
        );
      }, host);
      flushSync();
      frames.flush();
      await vi.waitFor(() =>
        expect(document.querySelector('[role="dialog"] [data-git-pane]')).not.toBeNull(),
      );
      must(observers[0]).snapshot(readyState([makePatched("const addedLine = 42;")]));
      flushSync();
      frames.flush();
      expect(control('[role="region"]').textContent).toContain("const addedLine = 42;");

      setView(null);
      flushSync();
      expect(release).toHaveBeenCalledTimes(1);
      expect(observeDiff.mock.calls[1]?.[0]).toMatchObject({ includeBodies: false });
      expect(document.querySelector('[role="dialog"][data-exiting="true"]')).not.toBeNull();
      expect(control('[role="region"]').textContent).toContain("const addedLine = 42;");
      expect(control('[role="region"]').textContent).not.toContain(
        t("format.git.note.noLineChanges"),
      );

      must(observers[1]).snapshot(
        readyState([
          {
            path: "src/a.ts",
            isNew: false,
            isDeleted: false,
            additions: 1,
            deletions: 0,
            status: "ok",
            hunks: [],
          },
        ]),
      );
      flushSync();
      expect(document.querySelector('[role="dialog"][data-exiting="true"]')).not.toBeNull();
      expect(control('[role="region"]').textContent).toContain("const addedLine = 42;");
      expect(control('[role="region"]').textContent).not.toContain(
        t("format.git.note.noLineChanges"),
      );

      vi.advanceTimersByTime(5000);
      flushSync();
      expect(document.querySelector('[role="dialog"]')).toBeNull();

      setView({ tab: "changes", path: null, sha: null });
      flushSync();
      frames.flush();
      await vi.waitFor(() =>
        expect(document.querySelector('[role="dialog"] [data-git-pane]')).not.toBeNull(),
      );
      expect(diff.loading()).toBe(true);
      expect(control('[role="region"]').textContent).not.toContain("const addedLine = 42;");

      must(observers[2]).snapshot(readyState([makePatched("const addedLine = 99;")]));
      flushSync();
      expect(control('[role="region"]').textContent).toContain("const addedLine = 99;");
    } finally {
      dispose?.();
      dispose = null;
      vi.useRealTimers();
      clearLocationDiffCache();
    }
  });
});
