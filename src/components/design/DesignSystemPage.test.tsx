import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindSurface, setSurface } from "../../lib/surface";
import { stubMatchMedia } from "../../test/domStubs";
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

  it("drives Motion playback speed toggle, live spring tuner sliders, and A/B probes", () => {
    dispose = render(() => <MotionSection />, host);

    const bar = host.querySelector<HTMLElement>("[data-motion-speed]");
    expect(bar?.dataset.motionSpeed).toBe("1");

    const quarter = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent?.trim() === "0.25×",
    );
    expect(quarter).toBeTruthy();
    quarter!.click();
    expect(bar?.dataset.motionSpeed).toBe("0.25");
    expect(bar?.style.getPropertyValue("--motion-slowmo")).toBe("4");

    const stiffnessInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Spring stiffness"]',
    );
    expect(stiffnessInput).toBeTruthy();
    stiffnessInput!.value = "640";
    stiffnessInput!.dispatchEvent(new Event("input", { bubbles: true }));

    const output = host.querySelector<HTMLElement>("[data-tuner-output]");
    expect(output?.textContent).toContain("stiffness: 640");
    expect(output?.textContent).toContain("satisfies SpringPreset");
    expect(host.querySelector("[data-tabs-clip-probe]")).toBeTruthy();

    stiffnessInput!.value = "2000";
    stiffnessInput!.dispatchEvent(new Event("input", { bubbles: true }));
    const massInput = host.querySelector<HTMLInputElement>('input[aria-label="Spring mass"]');
    massInput!.value = "3";
    massInput!.dispatchEvent(new Event("input", { bubbles: true }));
    const snapBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Snap ζ = 1.00",
    );
    snapBtn!.click();
    const dampingInput = host.querySelector<HTMLInputElement>('input[aria-label="Spring damping"]');
    expect(Number(dampingInput!.max)).toBeGreaterThanOrEqual(155);
    expect(dampingInput!.value).toBe("154.9");

    const prodRail = host.querySelector<HTMLElement>('[aria-label="Production tabs rail probe"]')!;
    const prodRadios = [...prodRail.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(prodRadios.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    prodRadios[0].focus();
    prodRadios[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(prodRadios[1].getAttribute("aria-checked")).toBe("true");
    expect(prodRadios.map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1]);
    expect(document.activeElement).toBe(prodRadios[1]);

    const clipRail = host.querySelector<HTMLElement>(
      '[aria-label="Experimental clip-path rail probe"]',
    )!;
    const clipRadios = [...clipRail.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(clipRadios.map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1]);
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
      expect(baseCard?.style.getPropertyValue("--bg-canvas")).toBe("#151a20");
      expect(tunedCard?.style.getPropertyValue("--bg-canvas")).toBe("#151a20");
      expect(tunedCard?.style.getPropertyValue("--bg-raised")).toBe("#1a1f26");

      const slider = host.querySelector<HTMLInputElement>("#oklch-chroma-slider");
      expect(slider).toBeTruthy();
      slider!.value = "35";
      slider!.dispatchEvent(new Event("input", { bubbles: true }));

      expect(compare?.dataset.oklchChroma).toBe("35");
      expect(document.documentElement.style.getPropertyValue("--bg-canvas")).toBe("");
      expect(baseCard?.style.getPropertyValue("--bg-canvas")).toBe("#151a20");
      expect(tunedCard?.style.getPropertyValue("--bg-canvas")).toMatch(/^#[0-9a-f]{6}$/);
      expect(tunedCard?.style.getPropertyValue("--bg-canvas")).not.toBe("#151a20");
      expect(host.textContent).toContain("Cool slate vs graphite over --bg-raised");
      expect(host.textContent).not.toContain("over --bg-canvas");
      expect(host.textContent).toContain("Base (--bg-raised): primary 14.5:1, muted-raised 5.8:1");
      expect(host.textContent).toContain("(--bg-canvas) muted 4.8:1");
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
});
