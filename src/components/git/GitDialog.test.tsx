import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DIFF_ORDER_STORAGE_KEY,
  setDiffOrderMode,
  syncDiffOrderMode,
} from "../../lib/git/diffOrder";
import type { ChangesView, LocationDiffStore } from "../../lib/git/locationDiff";
import { fixtureCommit, fixtureDiff, fixtureFile, fixtureHistory } from "./git.fixtures";
import { GitDialog } from "./GitDialog";
import { stubMatchMedia } from "../../test/domStubs";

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
  syncDiffOrderMode();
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
  setDiffOrderMode("smart");
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "animate");
});

async function open(
  startMobile: boolean,
  options: { start?: ChangesView; baseRef?: string | null; behind?: number } = {},
) {
  const baseRef = options.baseRef === undefined ? BASE_REF : options.baseRef;
  const [isMobile, setMobile] = createSignal(startMobile);
  const [view, setView] = createSignal<ChangesView | null>(
    options.start ?? { tab: "changes", path: null, sha: null },
  );
  const diff: LocationDiffStore = fixtureDiff({
    uncommitted: [fixtureFile("src/a.ts"), fixtureFile("src/b.ts")],
    branch: [fixtureFile("src/a.ts"), fixtureFile("src/b.ts"), fixtureFile("src/c.ts")],
    baseRef,
  });
  const onClose = vi.fn();
  dispose = render(
    () => (
      <GitDialog
        view={view()}
        diff={diff}
        history={fixtureHistory([OWN, MIXED, BASE, SOLO], baseRef)}
        branch="feature/split"
        ahead={baseRef ? 1 : 0}
        behind={options.behind ?? 0}
        isMobile={isMobile()}
        onViewChange={setView}
        onClose={onClose}
      />
    ),
    host,
  );
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"] [data-git-pane]')).not.toBeNull(),
  );
  return { setMobile, view, diff, onClose };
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

describe("GitDialog on desktop", () => {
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
    expect(control("h2").parentElement!.textContent).toBe("Gitfeature/split");
    expect(all('[role="tablist"]')).toHaveLength(1);
    expect(control('[role="tablist"]').getAttribute("aria-orientation")).toBe("vertical");
    expect(tabs()).toEqual(["Uncommitted2", "vs main3", "Commits1 ahead"]);

    control('[data-git-view="branch"]').click();
    expect(diff.mode()).toBe("branch");
    expect(view()).toEqual({ tab: "changes", path: null, sha: null });

    control('[data-git-view="branch"]').dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(view()?.tab).toBe("commits");
    expect(document.activeElement).toBe(control('[data-git-view="commits"]'));
  });

  it("shows only Uncommitted and Commits on the base branch", async () => {
    await open(false, { baseRef: null });
    expect(tabs()).toEqual(["Uncommitted2", "Commits"]);
  });

  it("names the shown file once, in the stage header, with no second diff header", async () => {
    await open(false);
    const titles = all("h2").map((title) => title.textContent);
    expect(titles).toEqual(["Git", "src/a.ts+2−1"]);
    expect(control('[data-tooltip="src/a.ts"]')).not.toBeNull();
    expect(all("[data-git-pane] h3")).toHaveLength(0);
  });

  it("slides only the stage from a commit's overview into a file on pointer click and snaps on keyboard", async () => {
    const pointerClick = (selector: string) =>
      control(selector).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await open(false, { start: { tab: "commits", sha: OWN.sha, path: null } });
    pointerClick('[role="listbox"][aria-label^="Files in commit"] [role="option"]');
    expect(slide).toHaveBeenCalledOnce();
    expect((slide.mock.contexts[0] as unknown as HTMLElement).hasAttribute("data-git-pane")).toBe(
      true,
    );
    pointerClick(`[aria-label="Commits"] [data-key="${BASE.sha}"]`);
    expect(slide).toHaveBeenCalledOnce();
    pointerClick('[role="listbox"][aria-label^="Files in commit"] [role="option"]');
    pointerClick(`[aria-label="Commits"] [data-key="${BASE.sha}"]`);
    expect(slide).toHaveBeenCalledTimes(3);
    control('[role="listbox"][aria-label^="Files in commit"] [role="option"]').click();
    expect(slide).toHaveBeenCalledTimes(3);
  });

  it("steps Escape from a commit's file back to its overview without sliding, then closes", async () => {
    const { view, onClose } = await open(false, {
      start: { tab: "commits", sha: OWN.sha, path: "src/b.ts" },
    });
    escape();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: null });
    expect(slide).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    escape();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("GitDialog on a one-file commit", () => {
  it("closes on the first Escape on desktop even when a phone had opened the file", async () => {
    const { view, onClose } = await open(false, {
      start: { tab: "commits", sha: SOLO.sha, path: "src/solo.ts" },
    });
    escape();
    expect(onClose).toHaveBeenCalledOnce();
    expect(view()).toEqual({ tab: "commits", sha: SOLO.sha, path: "src/solo.ts" });
  });
});

describe("GitDialog on a phone", () => {
  it("puts the three views in one flat tab bar under the header", async () => {
    const { view, diff } = await open(true);
    expect(all('[role="tablist"]')).toHaveLength(1);
    expect(tabs()).toEqual(["Uncommitted2", "vs main3", "Commits1 ahead"]);
    expect(control('[aria-label="Copy branch feature/split"]').textContent).toBe("feature/split");
    all('[role="tab"]')[1].click();
    expect(diff.mode()).toBe("branch");
    expect(view()?.tab).toBe("changes");
  });

  it("returns focus to the file a phone stepped to when it steps back", async () => {
    const { view } = await open(true, { start: { tab: "commits", sha: OWN.sha, path: null } });
    control('[role="listbox"][aria-label^="Files in commit"] [data-key="src/a.ts"]').click();
    control('[aria-label="Next file"]').click();
    expect(view()?.path).toBe("src/b.ts");
    escape();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: null });
    expect(document.activeElement).toBe(
      control('[role="listbox"][aria-label^="Files in commit"] [data-key="src/b.ts"]'),
    );
  });

  it("names the commit and steps between its files at the deepest level", async () => {
    const { view } = await open(true, {
      start: { tab: "commits", sha: OWN.sha, path: "src/a.ts" },
    });
    expect(all('[role="tablist"]')).toHaveLength(0);
    expect(control('[aria-label="Back to aaa1111"]')).not.toBeNull();
    control('[aria-label="Next file"]').click();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: "src/b.ts" });
    escape();
    expect(view()).toEqual({ tab: "commits", sha: OWN.sha, path: null });
  });

  it("steps mobile commit GitStepper in Smart order and switches cleanly to Path order", async () => {
    const { view } = await open(true, {
      start: { tab: "commits", sha: MIXED.sha, path: null },
    });
    const orderRows = () =>
      all('[role="listbox"][aria-label^="Files in commit"] [role="option"]').map(
        (el) => el.dataset.key,
      );
    expect(orderRows()).toEqual(["src/core.ts", "AGENTS.md", "src/core.test.ts"]);

    control('[role="listbox"][aria-label^="Files in commit"] [data-key="src/core.ts"]').click();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("1 / 3");
    control('[aria-label="Next file"]').click();
    expect(view()?.path).toBe("AGENTS.md");
    control('[aria-label="Next file"]').click();
    expect(view()?.path).toBe("src/core.test.ts");

    escape();
    const pathRadio = all('[role="radio"]').find((el) => el.textContent === "Path")!;
    pathRadio.click();
    expect(orderRows()).toEqual(["AGENTS.md", "src/core.test.ts", "src/core.ts"]);

    control('[role="listbox"][aria-label^="Files in commit"] [data-key="AGENTS.md"]').click();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("1 / 3");
    control('[aria-label="Next file"]').click();
    expect(view()?.path).toBe("src/core.test.ts");
    control('[aria-label="Next file"]').click();
    expect(view()?.path).toBe("src/core.ts");
  });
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

        expect(before.isConnected).toBe(false);
        expect(document.activeElement).toBe(control(selector));
      },
    );
  }
});
