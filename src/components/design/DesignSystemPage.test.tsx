import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindSurface, setSurface } from "../../lib/surface";
import { stubMatchMedia } from "../../test/domStubs";
import { ChromeSection } from "./ChromeSection";
import { FoundationsSection } from "./FoundationsSection";
import { MotionSection } from "./MotionSection";
import { ScenariosSection } from "./ScenariosSection";
import { specimenSettings } from "./Specimen";
import DesignSystemPage from "./DesignSystemPage";

describe("design workbench sections and URL state", () => {
  let host: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    stubMatchMedia(() => false);
    specimenSettings.setWidth("full");
    specimenSettings.setStress(false);
    specimenSettings.setScenario("needs_input");
    specimenSettings.setSpeed("1");
    specimenSettings.setChroma(100);
    specimenSettings.setChromaScope("preview");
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

  it("renders all four cross-surface scenario panes and switches between needs_input, running, and error", () => {
    dispose = render(() => <ScenariosSection />, host);

    const grid = host.querySelector<HTMLElement>("[data-scenario-state]");
    expect(grid?.dataset.scenarioState).toBe("needs_input");
    expect(grid?.getAttribute("data-host-id")).toBe("");
    expect(host.textContent).toContain("Left sidebar");
    expect(host.textContent).toContain("Quick switcher");
    expect(host.textContent).toContain("Right sidebar");
    expect(host.textContent).toContain("Run production build");

    const runningTab = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent?.trim() === "Running",
    );
    expect(runningTab).toBeTruthy();
    runningTab!.click();
    expect(grid?.dataset.scenarioState).toBe("running");
    expect(host.textContent).toContain("Running verification checks");

    const errorTab = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent?.trim() === "Error",
    );
    expect(errorTab).toBeTruthy();
    errorTab!.click();
    expect(grid?.dataset.scenarioState).toBe("error");
    expect(host.textContent).toContain("Verification command failed");
  });

  it("drives Motion playback speed toggle across core motion specimens", () => {
    dispose = render(() => <MotionSection />, host);

    const bar = host.querySelector<HTMLElement>("[data-motion-speed]");
    expect(bar?.dataset.motionSpeed).toBe("1");

    const pucks = [...host.querySelectorAll<HTMLElement>("[data-lane]")];
    expect(pucks.length).toBeGreaterThan(0);

    const durations: number[] = [];
    const active: Array<{
      onfinish: (() => void) | null;
      cancel: () => void;
      currentTime: number;
    }> = [];
    for (const puck of pucks) {
      puck.animate = (
        _keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: number | KeyframeAnimationOptions,
      ) => {
        const duration = typeof options === "number" ? options : Number(options?.duration ?? 0);
        durations.push(duration);
        const anim = { onfinish: null as (() => void) | null, cancel() {}, currentTime: 0 };
        active.push(anim);
        return anim as unknown as Animation;
      };
    }

    const reverse = host.querySelector<HTMLButtonElement>("[data-spring-reverse]");
    expect(reverse).toBeTruthy();
    reverse!.click();
    const normalDurations = durations.splice(0);
    expect(normalDurations).toHaveLength(pucks.length);
    for (const anim of active.splice(0)) anim.onfinish?.();

    const quarter = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent?.trim() === "0.25×",
    );
    expect(quarter).toBeTruthy();
    quarter!.click();
    expect(bar?.dataset.motionSpeed).toBe("0.25");

    reverse!.click();
    const slowDurations = durations.splice(0);
    expect(slowDurations).toEqual(normalDurations.map((d) => d * 4));
    expect(host.querySelector("[data-spring-pad]")).toBeTruthy();
    expect(host.querySelector("[data-flip-list]")).toBeTruthy();
  });

  it("scopes the dev-only OKLCH neutral chroma probe to preview cards and pins reference card tokens", () => {
    const unbind = bindSurface(document, window, null);
    try {
      setSurface("amoled", null);
      dispose = render(() => <FoundationsSection />, host);

      const compare = host.querySelector<HTMLElement>("[data-oklch-chroma]");
      const baseCard = compare?.children[0] as HTMLElement | undefined;
      const tunedCard = compare?.children[1] as HTMLElement | undefined;
      expect(compare?.dataset.oklchChroma).toBe("100");
      expect(baseCard?.style.getPropertyValue("--bg-canvas")).toBe("#161a20");
      expect(tunedCard?.style.getPropertyValue("--bg-canvas")).toBe("#161a20");
      expect(tunedCard?.style.getPropertyValue("--bg-raised")).toBe("#1b1f26");

      const slider = host.querySelector<HTMLInputElement>("#oklch-chroma-slider");
      expect(slider).toBeTruthy();
      slider!.value = "35";
      slider!.dispatchEvent(new Event("input", { bubbles: true }));

      expect(compare?.dataset.oklchChroma).toBe("35");
      expect(document.documentElement.style.getPropertyValue("--bg-canvas")).toBe("");
      expect(baseCard?.style.getPropertyValue("--bg-canvas")).toBe("#161a20");
      expect(tunedCard?.style.getPropertyValue("--bg-canvas")).toMatch(/^#[0-9a-f]{6}$/);
      expect(tunedCard?.style.getPropertyValue("--bg-canvas")).not.toBe("#161a20");
      expect(host.textContent).toContain("Cool slate vs graphite over --bg-raised");
      expect(host.textContent).not.toContain("over --bg-canvas");
      expect(host.textContent).toContain("Base (--bg-raised): primary 14.5:1, muted-raised 6.7:1");
      expect(host.textContent).toContain("(--bg-canvas) muted 5.9:1");
    } finally {
      setSurface("slate", null);
      unbind();
    }
  });

  it("tracks the active surface in the palette specimen title with a stable id and no poetic names", () => {
    const unbind = bindSurface(document, window, null);
    try {
      setSurface("slate", null);
      dispose = render(() => <FoundationsSection />, host);

      const palette = host.querySelector<HTMLElement>('[data-specimen="palette"]');
      expect(palette).toBeTruthy();
      expect(palette?.querySelector("h3")?.textContent).toBe("Slate palette");
      expect(host.textContent).not.toContain("Deep-Ice");
      expect(host.textContent).not.toContain("Arctic");

      setSurface("amoled", null);
      expect(palette?.dataset.specimen).toBe("palette");
      expect(palette?.querySelector("h3")?.textContent).toBe("Black palette");
    } finally {
      setSurface("slate", null);
      unbind();
    }
  });

  it("hydrates DesignSystemPage state from shareable URL query params and derives nav specimen counts", () => {
    history.replaceState(
      null,
      "",
      "/?design&section=scenarios&width=820&stress=1&scenario=error&speed=0.5&chroma=65",
    );
    dispose = render(() => <DesignSystemPage />, host);

    expect(specimenSettings.width()).toBe("820");
    expect(specimenSettings.stress()).toBe(true);
    expect(specimenSettings.scenario()).toBe("error");
    expect(specimenSettings.speed()).toBe("0.5");
    expect(specimenSettings.chroma()).toBe(65);
    const activeNav = host.querySelector<HTMLButtonElement>('[data-nav="scenarios"]');
    expect(activeNav?.getAttribute("aria-current")).toBe("true");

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

  it("matches production srOnly separator spans between detail and shortId in ScenariosSection QuickSwitcher preview", () => {
    dispose = render(() => <ScenariosSection />, host);

    const previewRows = [
      ...host.querySelectorAll<HTMLButtonElement>('button[data-thread-row="true"]'),
    ];
    expect(previewRows).toHaveLength(2);
    for (const row of previewRows) {
      const children = [...row.children];
      const detailIdx = children.findIndex((el) => el.textContent?.includes("ren / "));
      const shortIdIdx = children.findIndex((el) => /^[a-f0-9]{6}$/.test(el.textContent ?? ""));
      expect(detailIdx).toBeGreaterThan(0);
      expect(shortIdIdx).toBe(detailIdx + 2);
      expect(children[detailIdx + 1]?.textContent).toBe(", ");
    }
  });

  it("renders synced ChromeSection specimens (flat stage, LeftSidebar + SortPicker, RightSidebar subagentTree/Instructions/Host/PrWatch/SameWorktree, QuickSwitcher + SwitcherHistory, unresolved Usage)", async () => {
    dispose = render(() => <ChromeSection />, host);

    const stageSpecimen = host.querySelector<HTMLElement>('[data-specimen="stage-bar"]');
    expect(stageSpecimen?.textContent).not.toContain("28px corners");
    const panesOpenTab = [...(stageSpecimen?.querySelectorAll('[role="radio"]') ?? [])].find(
      (btn) => btn.textContent?.trim() === "Panes open",
    ) as HTMLElement | undefined;
    expect(panesOpenTab).toBeTruthy();
    panesOpenTab!.click();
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
    expect(rightSpecimen?.textContent).toContain("Subagent tree");
    expect(rightSpecimen?.textContent).toContain("Same worktree");
    expect(rightSpecimen?.textContent).toContain("Verify a11y contrast");
    await vi.waitFor(() => {
      expect(rightSpecimen?.textContent).toContain("#418");
      expect(rightSpecimen?.textContent).toContain("#412");
    });

    const completedBtn = [...(rightSpecimen?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent?.trim() === "Completed",
    );
    expect(completedBtn?.getAttribute("aria-expanded")).toBe("false");
    completedBtn!.click();
    expect(completedBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(rightSpecimen?.textContent).toContain("Audit token contrast");

    const remoteTab = [...(rightSpecimen?.querySelectorAll('[role="radio"]') ?? [])].find(
      (btn) => btn.textContent?.trim() === "Remote",
    ) as HTMLElement | undefined;
    expect(remoteTab).toBeTruthy();
    remoteTab!.click();
    const rightAside = rightSpecimen?.querySelector("aside");
    expect(rightAside?.textContent).toContain("GPU Box");
    expect(rightAside?.querySelector('[data-host-id="srv_gpu"]')).toBeTruthy();
    expect(rightAside?.textContent).not.toContain("Instructions");

    const switcher = host.querySelector<HTMLElement>("[data-specimen-quick-switcher]");
    expect(switcher?.textContent).toContain("Lint sweep");
    expect(switcher?.textContent).toContain("Git changes");
    const switcherInput = switcher?.querySelector<HTMLInputElement>('input[role="combobox"]');
    expect(switcherInput).toBeTruthy();
    const initialActiveId = switcherInput!.getAttribute("aria-activedescendant");
    switcherInput!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(switcherInput!.getAttribute("aria-activedescendant")).not.toBe(initialActiveId);
    switcherInput!.value = "GPU Box";
    switcherInput!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(switcher?.textContent).toContain("Lint sweep");
    switcherInput!.value = "d4c81e";
    switcherInput!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(switcher?.textContent).toContain("Lint sweep");
    switcherInput!.value = "b71e0a";
    switcherInput!.dispatchEvent(new Event("input", { bubbles: true }));
    switcherInput!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    switcherInput!.value = "";
    switcherInput!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(switcherInput!.getAttribute("aria-activedescendant")).toContain(
      "thread:specimen-qs-neighbor",
    );
    const archivedTab = [...(switcher?.querySelectorAll('[role="tab"]') ?? [])].find(
      (btn) => btn.textContent?.trim() === "Archived",
    ) as HTMLElement | undefined;
    expect(archivedTab).toBeTruthy();
    archivedTab!.click();
    await vi.waitFor(() => {
      expect(switcher?.textContent).toContain("Migrate surface opacity tokens");
      expect(switcher?.textContent).toContain("brawny-tiger");
    });
    const sessionsTab = [...(switcher?.querySelectorAll('[role="tab"]') ?? [])].find(
      (btn) => btn.textContent?.trim() === "Sessions",
    ) as HTMLElement | undefined;
    expect(sessionsTab).toBeTruthy();
    sessionsTab!.click();
    await vi.waitFor(() => {
      expect(switcher?.textContent).toContain("Refactor right sidebar hover glide");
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
});
