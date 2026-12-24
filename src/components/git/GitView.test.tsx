import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DIFF_ORDER_STORAGE_KEY,
  setDiffOrderMode,
  syncDiffOrderMode,
} from "../../lib/git/diffOrder";
import type { ChangesView, LocationDiffFile } from "../../lib/git/locationDiff";
import { fixtureDiff, fixtureFile, fixtureHistory } from "./git.fixtures";
import GitView from "./GitView";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  localStorage.removeItem(DIFF_ORDER_STORAGE_KEY);
  syncDiffOrderMode();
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
  return { view, diff };
}

const stageTitle = () => [...host.querySelectorAll("h2")].at(-1)!;

describe("GitView changes pane", () => {
  it("titles a clean comparison by its view", () => {
    const { diff } = mount([], "refs/remotes/origin/main");
    expect(stageTitle().textContent).toBe("Uncommitted");
    expect(host.textContent).toContain("No uncommitted changes");
    host.querySelector<HTMLElement>('[data-git-view="branch"]')!.click();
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
    expect(stageTitle().textContent).toBe("src/a.ts+2−1");
    host.querySelector<HTMLElement>('[data-key="src/new.ts"]')!.click();
    expect(stageTitle().textContent).toBe("src/new.tsRenamed");
    expect(stageTitle().querySelector("[data-tooltip]")!.getAttribute("data-tooltip")).toBe(
      "src/old.ts → src/new.ts",
    );
  });

  it("keeps the diff's own header on a phone, where the dialog header is shared", () => {
    mount([fixtureFile("src/a.ts")], null, true);
    expect(host.querySelectorAll("h2")).toHaveLength(0);
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    host.querySelector<HTMLElement>('[data-key="src/a.ts"]')!.click();
    expect(host.querySelector("h3[data-tooltip]")?.textContent).toBe("src/");
  });

  it("opens in Smart order with Core above Supporting, auto-selects first Core file, and preserves selection when toggling to Path", () => {
    const files = [
      fixtureFile("AGENTS.md"),
      fixtureFile("pnpm-lock.yaml"),
      fixtureFile("src/lib/git/locationDiff.ts"),
      fixtureFile("src/lib/git/locationDiff.test.ts"),
    ];
    mount(files, null);

    const list = host.querySelector<HTMLElement>('[aria-label="Changed files"]')!;
    const topHeader = list.previousElementSibling as HTMLElement;
    expect(topHeader.textContent).toBe("Core1");
    expect(list.querySelector('[aria-haspopup="listbox"]')).toBeNull();

    const groups = [...list.querySelectorAll('[role="group"]')];
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["Core", "Supporting"]);
    expect(groups[1].firstElementChild?.textContent).toBe("Supporting3");
    expect(
      [...list.querySelectorAll<HTMLElement>('[role="option"]')].map((el) => el.dataset.key),
    ).toEqual([
      "src/lib/git/locationDiff.ts",
      "AGENTS.md",
      "pnpm-lock.yaml",
      "src/lib/git/locationDiff.test.ts",
    ]);
    expect(stageTitle().textContent).toBe("src/lib/git/locationDiff.ts+2−1");

    const trigger = topHeader.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
    expect(trigger.getAttribute("aria-label")).toBe("Order files: Smart");
    expect(trigger.getAttribute("data-tooltip")).toBe("Order files");
    expect(trigger.getAttribute("data-tooltip-detail")).toBe("Smart");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    let orderPop = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(orderPop.hasAttribute("data-instant-open")).toBe(true);
    expect(orderPop.hasAttribute("data-motion")).toBe(false);
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    orderPop = document.querySelector<HTMLElement>("[data-popover]")!;
    expect(orderPop.getAttribute("data-motion")).toBe("none");
    expect(orderPop.hasAttribute("data-instant-open")).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector('[role="listbox"][aria-label="Order files"]')).toBeNull();

    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const picker = document.querySelector<HTMLElement>(
      '[role="listbox"][aria-label="Order files"]',
    )!;
    const options = [...picker.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((opt) => [opt.textContent, opt.getAttribute("aria-selected")])).toEqual([
      ["SmartCore files first, tests and generated below", "true"],
      ["PathAlphabetical by file path", "false"],
    ]);

    options[1].click();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-label")).toBe("Order files: Path");
    expect(trigger.getAttribute("data-tooltip-detail")).toBe("Path");
    expect(topHeader.textContent).toBe("Files4");
    expect(localStorage.getItem(DIFF_ORDER_STORAGE_KEY)).toBe("path");
    expect(host.querySelectorAll('[aria-label="Changed files"] [role="group"]')).toHaveLength(0);
    expect(
      [...host.querySelectorAll<HTMLElement>('[aria-label="Changed files"] [role="option"]')].map(
        (el) => el.dataset.key,
      ),
    ).toEqual([
      "AGENTS.md",
      "pnpm-lock.yaml",
      "src/lib/git/locationDiff.test.ts",
      "src/lib/git/locationDiff.ts",
    ]);
    expect(stageTitle().textContent).toBe("src/lib/git/locationDiff.ts+2−1");
    expect(
      host
        .querySelector<HTMLElement>('[data-key="src/lib/git/locationDiff.ts"]')!
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("shows Files header when flat on desktop, hides order trigger for <= 1 file, and keeps mobile list free of order controls", () => {
    mount([fixtureFile("src/a.ts"), fixtureFile("src/b.ts")], null);
    const list = host.querySelector<HTMLElement>('[aria-label="Changed files"]')!;
    expect(list.previousElementSibling?.textContent).toBe("Files2");
    expect(host.querySelector('[aria-haspopup="listbox"]')).not.toBeNull();
    expect(host.querySelectorAll('[aria-label="Changed files"] [role="group"]')).toHaveLength(0);

    unmount();
    mount([fixtureFile("src/only.ts")], null);
    expect(host.querySelector('[aria-haspopup="listbox"]')).toBeNull();
    expect(host.querySelector('[aria-label="Changed files"]')!.previousElementSibling).toBeNull();

    unmount();
    mount([fixtureFile("AGENTS.md"), fixtureFile("src/a.ts")], null, true);
    expect(host.querySelector('[aria-haspopup="listbox"]')).toBeNull();
    const mobileGroups = [...host.querySelectorAll('[aria-label="Changed files"] [role="group"]')];
    expect(mobileGroups.map((g) => g.firstElementChild?.textContent)).toEqual([
      "Core1",
      "Supporting1",
    ]);
  });

  it("navigates continuously across Core and Supporting with keyboard arrows, Home, and End", () => {
    mount([fixtureFile("AGENTS.md"), fixtureFile("src/a.ts"), fixtureFile("src/a.test.ts")], null);
    const list = host.querySelector<HTMLElement>('[aria-label="Changed files"]')!;
    const rows = () => [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    rows()[0].focus();
    expect(rows()[0].dataset.key).toBe("src/a.ts");

    rows()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(rows()[1]);
    expect(rows()[1].dataset.key).toBe("AGENTS.md");
    expect(stageTitle().textContent).toBe("AGENTS.md+2−1");

    rows()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.activeElement).toBe(rows()[2]);
    expect(rows()[2].dataset.key).toBe("src/a.test.ts");

    rows()[2].dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(document.activeElement).toBe(rows()[0]);
    expect(rows()[0].dataset.key).toBe("src/a.ts");
  });

  it("preserves keyboard focus when live diff updates flip between flat and grouped, without stealing focus from Order", () => {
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

    row("src/b.ts").click();
    row("src/b.ts").focus();
    expect(document.activeElement).toBe(row("src/b.ts"));

    setUncommitted([
      fixtureFile("src/a.ts"),
      fixtureFile("src/b.ts"),
      fixtureFile("src/c.ts"),
      fixtureFile("README.md"),
    ]);
    expect(host.querySelectorAll('[aria-label="Changed files"] [role="group"]')).toHaveLength(2);
    expect(document.activeElement).toBe(row("src/b.ts"));

    row("src/b.ts").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(document.activeElement).toBe(row("src/c.ts"));
    expect(stageTitle().textContent).toBe("src/c.ts+2−1");

    setUncommitted([fixtureFile("src/a.ts"), fixtureFile("src/b.ts"), fixtureFile("src/c.ts")]);
    expect(host.querySelectorAll('[aria-label="Changed files"] [role="group"]')).toHaveLength(0);
    expect(document.activeElement).toBe(row("src/c.ts"));

    setUncommitted([
      fixtureFile("src/a.ts"),
      fixtureFile("src/b.ts"),
      fixtureFile("src/c.ts"),
      fixtureFile("README.md"),
    ]);
    const orderTrigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
    orderTrigger.focus();
    orderTrigger.click();
    const pathOption = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="listbox"][aria-label="Order files"] [role="option"]',
      ),
    ].find((el) => el.textContent?.startsWith("Path"))!;
    pathOption.click();
    expect(document.activeElement).toBe(orderTrigger);
  });
});
