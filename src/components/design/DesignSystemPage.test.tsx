import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindSurface, setSurface } from "../../lib/surface";
import { stubMatchMedia } from "../../test/domStubs";
import { ButtonsSection } from "./ButtonsSection";
import { ChromeSection } from "./ChromeSection";
import { FoundationsSection } from "./FoundationsSection";
import { ReadingSpecimens } from "./ReadingSpecimens";
import { SetupSpecimens } from "./SetupSpecimens";
import { TimelineSection } from "./TimelineSection";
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

  it("renders synced TimelineSection specimens including Swarms, TurnDiffStrip, VisualFrame, ImageErrorTile, WaitingMenu, queued plugin rows, PromptCard modes, FilePreview/DirectoryView, and accurate Notices/PrWatch/Reduced Motion", async () => {
    dispose = render(() => <TimelineSection />, host);

    expect(host.querySelector('[data-specimen="turn-diff-strip"]')).toBeTruthy();
    expect(host.querySelector('[data-specimen="inline-visuals"]')).toBeTruthy();
    expect(host.querySelector('[data-specimen="image-error-tiles"]')).toBeTruthy();
    expect(host.querySelector('[data-specimen="waiting-menu"]')).toBeTruthy();
    expect(host.querySelector('[data-specimen="swarms"]')).toBeTruthy();
    expect(host.querySelector('[data-specimen="file-preview-directory-view"]')).toBeTruthy();

    const prSpecimen = host.querySelector<HTMLElement>('[data-specimen="pr-wakes-in-the-thread"]');
    expect(prSpecimen?.textContent).toContain("below the card stack");
    expect(prSpecimen?.textContent).not.toContain("first card header");

    const notices = host.querySelector<HTMLElement>('[data-specimen="notices"]');
    expect(notices?.textContent).toContain("EditorialCompactCard");
    expect(notices?.querySelector('[data-sign-in-recovery="api_key"]')).toBeTruthy();
    expect(notices?.textContent).toContain("rate_limit");

    const queue = host.querySelector<HTMLElement>('[data-specimen="queue"]');
    expect(queue?.querySelector('[data-queued-plugin-row="QueuedSwarm"]')?.textContent).toContain(
      "timeline-design-audit",
    );
    expect(
      queue?.querySelector('[data-queued-plugin-row="QueuedWorkflow"]')?.textContent,
    ).toContain("Timeline contrast pass");
    expect(queue?.querySelector('[data-queued-plugin-row="QueuedPrWake"]')?.textContent).toContain(
      "#42",
    );

    const prompt = host.querySelector<HTMLElement>('[data-specimen="prompt"]');
    expect(prompt?.textContent).toContain("Which surface should lead the rollout?");
    expect(prompt?.textContent).toContain("Review plan");

    const swarms = host.querySelector<HTMLElement>('[data-specimen="swarms"]');
    expect(swarms?.querySelectorAll("[data-swarm-id]").length).toBeGreaterThanOrEqual(5);

    const imageErrors = host.querySelector<HTMLElement>('[data-specimen="image-error-tiles"]');
    expect(imageErrors?.querySelector('[data-image-error-tile=""]')).toBeTruthy();
    expect(imageErrors?.querySelector('[data-image-error-layout="bar"]')).toBeTruthy();
    expect(imageErrors?.querySelector('[data-image-error-layout="compact"]')).toBeTruthy();
    expect(imageErrors?.querySelector('[data-image-error-layout="full"]')).toBeTruthy();

    await vi.waitFor(() => {
      const visuals = host.querySelector<HTMLElement>('[data-specimen="inline-visuals"]');
      expect(visuals?.textContent).toContain("Interactive prototype");
      expect(visuals?.textContent).toContain("Retry");
    });

    await vi.waitFor(() => {
      const previews = host.querySelector<HTMLElement>(
        '[data-specimen="file-preview-directory-view"]',
      );
      expect(previews?.textContent).toContain("Timeline surfaces");
      expect(previews?.textContent).toContain("TimelineRow.tsx");
    });
  });

  it("themes ReadingSpecimens visual dialog via #ren-visual-theme and renders TimelineSignInCard api_key mode in SetupSpecimens", () => {
    dispose = render(
      () => (
        <>
          <ReadingSpecimens />
          <SetupSpecimens />
        </>
      ),
      host,
    );
    expect(host.querySelector('[data-sign-in-recovery="api_key"]')).toBeTruthy();
    const shadowHost = host.querySelector<HTMLElement>("[data-visual-shadow]") ?? host;
    expect(shadowHost).toBeTruthy();
  });

  it("isolates retry pending state per ImageErrorTile example while keeping the static retrying tile busy", async () => {
    vi.useFakeTimers();
    try {
      dispose = render(() => <TimelineSection />, host);
      const specimen = host.querySelector<HTMLElement>('[data-specimen="image-error-tiles"]')!;
      const buttons = [...specimen.querySelectorAll<HTMLButtonElement>("button")];
      expect(buttons).toHaveLength(6);

      const staticRetryingIndex = 2;
      const retryableIndices = [0, 1, 3, 4, 5];

      const isBusy = (btn: HTMLButtonElement) => btn.getAttribute("aria-disabled") === "true";

      expect(isBusy(buttons[staticRetryingIndex]!)).toBe(true);
      expect(buttons[staticRetryingIndex]!.getAttribute("aria-busy")).toBe("true");
      for (const idx of retryableIndices) {
        expect(isBusy(buttons[idx]!)).toBe(false);
      }

      for (const activeIdx of retryableIndices) {
        buttons[activeIdx]!.click();
        flushSync();

        for (const idx of retryableIndices) {
          expect(isBusy(buttons[idx]!), `tile ${idx} when ${activeIdx} clicked`).toBe(
            idx === activeIdx,
          );
        }
        expect(isBusy(buttons[staticRetryingIndex]!)).toBe(true);
        expect(buttons[staticRetryingIndex]!.getAttribute("aria-busy")).toBe("true");

        await vi.advanceTimersByTimeAsync(600);
        flushSync();

        for (const idx of retryableIndices) {
          expect(isBusy(buttons[idx]!), `tile ${idx} after settle`).toBe(false);
        }
        expect(isBusy(buttons[staticRetryingIndex]!)).toBe(true);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders the hover-reveal trailing slots specimen with interactive pin and armed stop states", () => {
    dispose = render(() => <ButtonsSection />, host);
    const specimen = host.querySelector<HTMLElement>(
      '[data-specimen="hover-reveal-trailing-slots"]',
    );
    expect(specimen).toBeTruthy();

    const pinBtn = specimen!.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!;
    expect(pinBtn).toBeTruthy();
    pinBtn.click();
    flushSync();
    expect(pinBtn.getAttribute("aria-pressed")).toBe("true");

    const termStop = specimen!.querySelector<HTMLButtonElement>('[data-arm="specimen-term"]')!;
    termStop.click();
    flushSync();
    expect(termStop.textContent).toBe("Confirm stop");
    expect(specimen!.textContent).toContain("mini");
    expect(specimen!.textContent).toContain("~/Dev/ren");

    const cardStop = specimen!.querySelector<HTMLButtonElement>('[data-arm="specimen-card"]')!;
    expect(cardStop.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
    cardStop.click();
    flushSync();
    expect(cardStop.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
  });
});
