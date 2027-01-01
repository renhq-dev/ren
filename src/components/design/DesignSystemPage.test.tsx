import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindSurface, setSurface } from "../../lib/surface";
import { stubMatchMedia } from "../../test/domStubs";
import { ChromeSection } from "./ChromeSection";
import { FoundationsSection } from "./FoundationsSection";
import { SetupSpecimens } from "./SetupSpecimens";
import { WorkflowSpecimens } from "./WorkflowSpecimens";
import { specimenSettings } from "./Specimen";
import DesignSystemPage from "./DesignSystemPage";

describe("design workbench sections and URL state", () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    stubMatchMedia(() => false);
    specimenSettings.setWidth("full");
    specimenSettings.setStress(false);
    specimenSettings.setFocusedSpecimen(null);
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    host.remove();
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  it("tracks the active surface in the palette specimen title with a stable id and no poetic names", () => {
    const unbind = bindSurface(document, window, null);
    try {
      setSurface("slate", null);
      flushSync();
      dispose = render(() => <FoundationsSection />, host);

      const palette = host.querySelector<HTMLElement>('[data-specimen="palette"]');
      expect(palette).toBeTruthy();
      expect(palette?.querySelector("h3")?.textContent).toBe("Slate palette");
      expect(host.textContent).not.toContain("Deep-Ice");
      expect(host.textContent).not.toContain("Arctic");

      setSurface("amoled", null);
      flushSync();
      expect(palette?.dataset.specimen).toBe("palette");
      expect(palette?.querySelector("h3")?.textContent).toBe("Black palette");
    } finally {
      setSurface("slate", null);
      flushSync();
      unbind();
    }
  });

  it("hydrates DesignSystemPage state from URL query params, strips workbench params for Back to app, and derives nav specimen counts", () => {
    history.replaceState(null, "", "/?design&section=chrome&width=820&stress=1&ren-shell=macos");
    dispose = render(() => <DesignSystemPage />, host);

    expect(specimenSettings.width()).toBe("820");
    expect(specimenSettings.stress()).toBe(true);
    const activeNav = host.querySelector<HTMLButtonElement>('[data-nav="chrome"]');
    expect(activeNav?.getAttribute("aria-current")).toBe("true");
    const backLink = host.querySelector<HTMLAnchorElement>("a");
    expect(backLink?.getAttribute("href")).toBe("/?ren-shell=macos");

    const navItems = [...host.querySelectorAll<HTMLButtonElement>("[data-nav]")];
    expect(navItems.length).toBeGreaterThan(0);
    for (const navItem of navItems) {
      const id = navItem.dataset.nav!;
      const section = host.querySelector<HTMLElement>(`[data-design-section="${id}"]`);
      const renderedCount = section?.querySelectorAll("[data-specimen]").length ?? 0;
      const shownCount = Number(navItem.querySelector("span:last-child")?.textContent?.trim());
      expect(shownCount, `nav count for section "${id}"`).toBe(renderedCount);
      expect(renderedCount).toBeGreaterThan(0);
    }
    const inputsCount = Number(
      host.querySelector<HTMLElement>('[data-nav="inputs"] span:last-child')?.textContent?.trim(),
    );
    expect(inputsCount).toBeGreaterThanOrEqual(10);
  });

  it("mounts only requested sections when ?only= is provided and strips it from Back to app", () => {
    history.replaceState(null, "", "/?design&only=buttons,inputs,unknown&ren-shell=macos");
    dispose = render(() => <DesignSystemPage />, host);

    const mountedSections = [...host.querySelectorAll<HTMLElement>("[data-design-section]")].map(
      (el) => el.dataset.designSection,
    );
    expect(mountedSections).toEqual(["buttons", "inputs"]);
    const navIds = [...host.querySelectorAll<HTMLButtonElement>("[data-nav]")].map(
      (el) => el.dataset.nav,
    );
    expect(navIds).toEqual(["buttons", "inputs"]);
    expect(
      host.querySelector<HTMLButtonElement>('[data-nav="buttons"]')?.getAttribute("aria-current"),
    ).toBe("true");
    expect(host.querySelector<HTMLAnchorElement>("a")?.getAttribute("href")).toBe(
      "/?ren-shell=macos",
    );
  });

  it("selects the requested specimen’s section and falls back to full width for an unknown size", () => {
    history.replaceState(
      null,
      "",
      "/?design&only=buttons,inputs&section=buttons&specimen=select&width=invalid",
    );
    dispose = render(() => <DesignSystemPage />, host);

    expect(specimenSettings.width()).toBe("full");
    expect(host.querySelector('[data-nav="inputs"]')?.getAttribute("aria-current")).toBe("true");
  });

  it("renders frozen workflows with accessible blocked controls on first render", () => {
    dispose = render(() => <WorkflowSpecimens />, host);
    expect(
      host.querySelector(
        '[data-specimen="workflows-offline"] [data-offline] [aria-disabled="true"][data-tooltip]',
      ),
    ).toBeTruthy();
  });

  it("renders synced ChromeSection specimens (flat stage, LeftSidebar + SortPicker, RightSidebar, live QuickSwitcher modal, unresolved Usage)", async () => {
    dispose = render(() => <ChromeSection />, host);

    const stageSpecimen = host.querySelector<HTMLElement>('[data-specimen="stage-bar"]');
    expect(stageSpecimen?.textContent).not.toContain("28px corners");
    const panesOpenTab = [
      ...(stageSpecimen?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
    ].find((btn) => btn.textContent?.trim() === "Panes open");
    expect(panesOpenTab).toBeTruthy();
    panesOpenTab!.click();
    flushSync();
    expect(stageSpecimen?.querySelector("header")).toBeTruthy();
    expect(stageSpecimen?.querySelector("header[data-docked]")).toBeNull();

    const leftSidebar = host.querySelector<HTMLElement>("[data-specimen-left-sidebar]");
    const sortPicker = host.querySelector<HTMLElement>("[data-specimen-sort-picker]");
    expect(leftSidebar?.textContent).toContain("Pinned");
    expect(leftSidebar?.textContent).toContain("Design");
    expect(leftSidebar?.textContent).toContain("Release");
    expect(leftSidebar?.textContent).toContain("Inbox");
    expect(sortPicker?.querySelectorAll('[role="option"]').length).toBe(3);

    const rightSpecimen = host.querySelector<HTMLElement>('[data-specimen="right-sidebar"]');
    expect(rightSpecimen?.textContent).toContain("Mac Studio");
    expect(rightSpecimen?.textContent).toContain("Instructions");
    expect(rightSpecimen?.textContent).toContain("Claude Code");
    expect(rightSpecimen?.textContent).toContain("Opus");
    expect(rightSpecimen?.textContent).toContain("Subagents");
    expect(rightSpecimen?.textContent).toContain("Same worktree");
    expect(rightSpecimen?.textContent).toContain("Verify a11y contrast");
    await vi.waitFor(() => {
      expect(rightSpecimen?.textContent).toContain("#418");
      expect(rightSpecimen?.textContent).toContain("#412");
    });

    const completedBtn = [...(rightSpecimen?.querySelectorAll("button") ?? [])].find((btn) =>
      btn.textContent?.includes("Completed"),
    );
    expect(completedBtn?.getAttribute("aria-expanded")).toBe("false");
    completedBtn!.click();
    flushSync();
    expect(completedBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(rightSpecimen?.textContent).toContain("Map every card radius");

    const remoteTab = [
      ...(rightSpecimen?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
    ].find((btn) => btn.textContent?.trim() === "Remote");
    expect(remoteTab).toBeTruthy();
    remoteTab!.click();
    flushSync();
    const rightAside = rightSpecimen?.querySelector("aside");
    expect(rightAside?.textContent).toContain("GPU Box");
    expect(rightAside?.querySelector('[data-host-id="srv_gpu"]')).toBeTruthy();
    expect(rightAside?.textContent).not.toContain("Instructions");

    const openSwitcherBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Open switcher modal",
    );
    expect(openSwitcherBtn).toBeTruthy();
    openSwitcherBtn!.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"] input[role="combobox"]')).toBeTruthy();
    });
    const switcherDialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await vi.waitFor(() => expect(switcherDialog.textContent).toContain("Lint sweep"));
    expect(switcherDialog.textContent).toContain("Git changes");
    const archivedTab = [...switcherDialog.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (btn) => btn.textContent?.trim() === "Archived",
    );
    expect(archivedTab).toBeTruthy();
    archivedTab!.click();
    await vi.waitFor(() => {
      expect(switcherDialog.textContent).toContain("Migrate surface opacity tokens");
      expect(switcherDialog.textContent).toContain("brawny-tiger");
    });
    const sessionsTab = [...switcherDialog.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (btn) => btn.textContent?.trim() === "Sessions",
    );
    expect(sessionsTab).toBeTruthy();
    sessionsTab!.click();
    await vi.waitFor(() => {
      expect(switcherDialog.textContent).toContain("Refactor right sidebar hover glide");
    });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"] input[role="combobox"]')).toBeNull();
    });

    const usageTrigger = host.querySelector<HTMLButtonElement>('[data-tooltip="Usage details"]');
    expect(usageTrigger).toBeTruthy();
    usageTrigger!.click();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-unresolved-footer]")).toBeTruthy();
    });
    const editBtn = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((btn) => btn.textContent?.trim() === "Edit");
    expect(editBtn).toBeTruthy();
    editBtn!.click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-not-reporting="true"]')).toBeTruthy();
      expect(document.querySelector('[data-not-reporting="true"]')?.textContent).toContain(
        "OpenCode Go",
      );
    });
  });

  it("keeps sibling Updates specimen cards mounted and retains focus when a card enters and exits busy state", async () => {
    vi.useFakeTimers();
    try {
      dispose = render(() => <SetupSpecimens />, host);
      const grid = host.querySelector<HTMLElement>('[data-recovery-specimen="updates"]');
      expect(grid).toBeTruthy();
      const relaunchBtn = grid?.querySelector<HTMLButtonElement>(
        '[data-sidebar-update="native-update-ready"] button:not([aria-label])',
      );
      const cliBtn = grid?.querySelector<HTMLButtonElement>(
        '[data-sidebar-update="release-available"] button:not([aria-label])',
      );
      expect(relaunchBtn).toBeTruthy();
      expect(cliBtn).toBeTruthy();

      relaunchBtn!.click();
      flushSync();
      expect(relaunchBtn!.disabled).toBe(true);
      cliBtn!.focus();
      expect(document.activeElement).toBe(cliBtn);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(cliBtn!.isConnected).toBe(true);
      expect(document.activeElement).toBe(cliBtn);
    } finally {
      vi.useRealTimers();
    }
  });
});
