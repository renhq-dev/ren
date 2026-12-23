import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangesView, LocationDiffFile } from "../../lib/git/locationDiff";
import { fixtureDiff, fixtureFile, fixtureHistory } from "./git.fixtures";
import GitView from "./GitView";
import { stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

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
});
