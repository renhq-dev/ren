import { createMemo, createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeWorktreeSetup,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStore,
} from "../../lib/locations/worktreeSetup";
import { WorktreeSetupBanner } from "./WorktreeSetupBanner";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

function mountBanner(initial: WorktreeSetupSnapshot) {
  const host = document.createElement("div");
  document.body.append(host);
  return createRoot((disposeRoot) => {
    const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>(initial);
    const [expanded, setExpanded] = createSignal(false);
    const dismiss = vi.fn(() => setSnapshot(null));
    const rerun = vi.fn(async () => {});
    const banner = createMemo(() => describeWorktreeSetup(snapshot(), { reran: false }));
    const setup: WorktreeSetupStore = {
      worktreeId: () => "wt-1",
      banner,
      starting: () => false,
      rerunError: () => null,
      expanded: () => expanded() && Boolean(banner()?.commands.length || banner()?.error),
      setExpanded,
      dismiss,
      rerun,
    };
    const disposeRender = render(() => <WorktreeSetupBanner setup={setup} open />, host);
    dispose = () => {
      disposeRender();
      disposeRoot();
    };
    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;
    return { host, button, dismiss, rerun, setSnapshot };
  });
}

describe("WorktreeSetupBanner", () => {
  it("renders blocked as an opaque card with full fork repository and PR number without fabricating commands", () => {
    const { host, button, rerun, dismiss } = mountBanner({
      status: "blocked",
      blockedSource: {
        kind: "change_request",
        forge: "github",
        number: 42,
        headRepository: "contributor/ren",
      },
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "pr-42",
        log: "",
        commands: [],
      },
      error: null,
    });

    const card = host.querySelector('[data-worktree-setup="blocked"]')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("Setup didn't run");
    expect(card.textContent).toContain("contributor/ren #42");
    expect(card.textContent).toContain("Commands from ren.json");
    expect(card.querySelectorAll("li")).toHaveLength(0);

    button("Run setup")!.click();
    expect(rerun).toHaveBeenCalledOnce();
    button("Dismiss")!.click();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("renders failed as an opaque card with exit badge, collapsible log toggle, and rerun/dismiss actions", () => {
    const { host, button, rerun, dismiss } = mountBanner({
      status: "failed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "failed",
            exitCode: 1,
            log: "ERR_PNPM_LOCKFILE",
          },
        ],
      },
      error: null,
    });

    const card = host.querySelector('[data-worktree-setup="failed"]')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("Worktree setup failed");
    expect(card.textContent).toContain("Exit 1");
    expect(card.textContent).toContain("Stopped while running pnpm install.");

    const toggle = button("Show setup log")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    expect(button("Hide setup log")!.getAttribute("aria-expanded")).toBe("true");
    const logRegion = card.querySelector<HTMLElement>('[role="region"][aria-label="Setup log"]')!;
    expect(logRegion).not.toBeNull();
    expect(logRegion.tabIndex).toBe(0);
    expect(card.textContent).toContain("ERR_PNPM_LOCKFILE");

    button("Rerun setup")!.click();
    expect(rerun).toHaveBeenCalledOnce();
    button("Dismiss")!.click();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("keeps running as a quiet Tier C pill without primary setup buttons", () => {
    const { host, button } = mountBanner({
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "running",
            exitCode: null,
            log: "",
          },
        ],
      },
      error: null,
    });

    const pill = host.querySelector('[data-worktree-setup="running"]')!;
    expect(pill).not.toBeNull();
    expect(pill.querySelector('[role="status"]')?.textContent).toContain("Setting up worktree…");
    expect(button("Run setup")).toBeNull();
    expect(button("Rerun setup")).toBeNull();
  });

  it("hands focus to composer or timeline on dismiss when banner owned focus without stealing external focus", async () => {
    const main = document.createElement("main");
    const slot = document.createElement("div");
    const timeline = document.createElement("div");
    timeline.tabIndex = 0;
    timeline.setAttribute("data-timeline-scroll", "");
    const composer = document.createElement("textarea");
    composer.setAttribute("data-composer-input", "");
    const outside = document.createElement("button");
    main.append(slot, timeline, composer, outside);
    document.body.append(main);

    const mountInSlot = () =>
      createRoot((disposeRoot) => {
        const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>({
          status: "failed",
          detail: {
            type: "worktree_setup",
            worktreePath: "/w",
            branchName: "feat/x",
            log: "",
            commands: [],
          },
          error: "boom",
        });
        const [expanded, setExpanded] = createSignal(false);
        const banner = createMemo(() => describeWorktreeSetup(snapshot(), { reran: true }));
        const setup: WorktreeSetupStore = {
          worktreeId: () => "wt-1",
          banner,
          starting: () => false,
          rerunError: () => null,
          expanded: () => expanded(),
          setExpanded,
          dismiss: () => setSnapshot(null),
          rerun: async () => {},
        };
        const disposeRender = render(() => <WorktreeSetupBanner setup={setup} open />, slot);
        dispose = () => {
          disposeRender();
          disposeRoot();
        };
        return {
          setSnapshot,
          dismissBtn: () =>
            [...slot.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Dismiss")!,
        };
      });

    const first = mountInSlot();
    first.dismissBtn().focus();
    first.dismissBtn().click();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(composer);

    dispose?.();
    slot.replaceChildren();
    const second = mountInSlot();
    outside.focus();
    second.setSnapshot(null);
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(outside);
  });

  it("keeps Rerun setup focusable via aria-disabled while starting and hands focus off cleanly on transition or departure", async () => {
    const main = document.createElement("main");
    const slot = document.createElement("div");
    const composer = document.createElement("textarea");
    composer.setAttribute("data-composer-input", "");
    main.append(slot, composer);
    document.body.append(main);

    const controls = createRoot((disposeRoot) => {
      const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>({
        status: "failed",
        detail: {
          type: "worktree_setup",
          worktreePath: "/w",
          branchName: "feat/x",
          log: "",
          commands: [],
        },
        error: "boom",
      });
      const [starting, setStarting] = createSignal(false);
      const [expanded, setExpanded] = createSignal(false);
      const rerun = vi.fn(async () => {
        setStarting(true);
      });
      const banner = createMemo(() => describeWorktreeSetup(snapshot(), { reran: true }));
      const setup: WorktreeSetupStore = {
        worktreeId: () => "wt-1",
        banner,
        starting,
        rerunError: () => null,
        expanded: () => expanded(),
        setExpanded,
        dismiss: () => setSnapshot(null),
        rerun,
      };
      const disposeRender = render(() => <WorktreeSetupBanner setup={setup} open />, slot);
      dispose = () => {
        disposeRender();
        disposeRoot();
      };
      return {
        rerun,
        setStarting,
        setSnapshot,
        rerunBtn: () =>
          [...slot.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === "Rerun setup",
          )!,
      };
    });

    const btn = controls.rerunBtn();
    btn.focus();
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(controls.rerun).toHaveBeenCalledTimes(1);
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(btn);

    btn.click();
    expect(controls.rerun).toHaveBeenCalledTimes(1);

    controls.setStarting(false);
    expect(document.activeElement).toBe(btn);

    controls.setSnapshot({
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "running",
            exitCode: null,
            log: "",
          },
        ],
      },
      error: null,
    });
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const runningLogToggle = slot.querySelector<HTMLButtonElement>(
      'button[aria-label="Show setup log"]',
    )!;
    expect(runningLogToggle).not.toBeNull();
    expect(document.activeElement).toBe(runningLogToggle);

    controls.setSnapshot({
      status: "failed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "failed",
            exitCode: 1,
            log: "ERR",
          },
        ],
      },
      error: null,
    });
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const failedCard = slot.querySelector<HTMLElement>('[data-worktree-setup="failed"]')!;
    expect(failedCard).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(failedCard.contains(document.activeElement)).toBe(true);

    controls.setSnapshot(null);
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(composer);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
});
