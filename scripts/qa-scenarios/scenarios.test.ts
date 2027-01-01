import { describe, expect, it } from "vitest";
import { PRESET_NAMES } from "../sandbox/types.ts";
import {
  assertOpacityTransitions,
  assertSwitchFrames,
  type OpacitySample,
} from "./threadSwitchStability.ts";
import { assertDomLeakBounds } from "./domLeakCycle.ts";
import { formatQaScenarioList, getQaScenario, QA_SCENARIO_NAMES, QA_SCENARIOS } from "./index.ts";

describe("qa-scenarios registry", () => {
  it("registers valid, unique kebab-case scenarios backed by known sandbox presets", () => {
    expect(QA_SCENARIOS.length).toBeGreaterThanOrEqual(3);
    expect(new Set(QA_SCENARIO_NAMES).size).toBe(QA_SCENARIOS.length);

    const validPresets = new Set<string>(PRESET_NAMES);
    for (const scenario of QA_SCENARIOS) {
      expect(scenario.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(scenario.name).not.toBe("list");
      expect(scenario.description.trim().length).toBeGreaterThan(0);
      expect(validPresets.has(scenario.preset), scenario.name).toBe(true);
      expect(typeof scenario.run).toBe("function");
      expect(getQaScenario(scenario.name)).toBe(scenario);
    }
  });

  it("includes the core named scenarios and returns undefined for unknown names", () => {
    expect(QA_SCENARIO_NAMES).toEqual(
      expect.arrayContaining([
        "multi-host-provenance",
        "host-settings-isolation",
        "layout-stability",
        "sidebar-and-keyboard-flow",
        "timeline-scroll-and-stream",
        "thread-switch-stability",
        "timeline-preload",
        "tool-stream-stability",
        "composer-draft-mention-queue",
        "offline-reconnect-recovery",
        "dom-leak-cycle",
        "locale-overflow",
        "ui-monkey-chaos",
      ]),
    );
    expect(getQaScenario("missing-scenario")).toBeUndefined();
  });

  it("formats a readable list containing every registered scenario and its default preset", () => {
    const output = formatQaScenarioList();
    for (const scenario of QA_SCENARIOS) {
      expect(output).toContain(scenario.name);
      expect(output).toContain(`[preset: ${scenario.preset}]`);
      expect(output).toContain(scenario.description);
    }
  });
});

describe("dom-leak-cycle bounds", () => {
  it("passes when DOM node counts plateau with zero lingering overlays", () => {
    expect(() =>
      assertDomLeakBounds(
        { nodeCount: 640, lingeringOverlays: [] },
        [
          { nodeCount: 642, lingeringOverlays: [] },
          { nodeCount: 640, lingeringOverlays: [] },
          { nodeCount: 644, lingeringOverlays: [] },
        ],
        25,
      ),
    ).not.toThrow();
  });

  it("fails when DOM node count grows past the bounded delta", () => {
    expect(() =>
      assertDomLeakBounds(
        { nodeCount: 640, lingeringOverlays: [] },
        Array.from({ length: 10 }, (_, idx) => ({
          nodeCount: 640 + (idx + 1) * 4,
          lingeringOverlays: [],
        })),
        25,
      ),
    ).toThrow(/DOM node count grew by 40 across 10 cycles/);
  });

  it("fails when DOM node count climbs steadily every cycle even under the absolute cap", () => {
    expect(() =>
      assertDomLeakBounds(
        { nodeCount: 640, lingeringOverlays: [] },
        Array.from({ length: 10 }, (_, idx) => ({
          nodeCount: 640 + (idx + 1),
          lingeringOverlays: [],
        })),
        25,
      ),
    ).toThrow(/DOM node count kept climbing without plateauing across 10 cycles/);
  });

  it("passes when an initial bounded bump plateaus across remaining cycles", () => {
    expect(() =>
      assertDomLeakBounds(
        { nodeCount: 640, lingeringOverlays: [] },
        Array.from({ length: 10 }, () => ({
          nodeCount: 644,
          lingeringOverlays: [],
        })),
        25,
      ),
    ).not.toThrow();
  });

  it("fails when an overlay or backdrop lingers after closing", () => {
    expect(() =>
      assertDomLeakBounds(
        { nodeCount: 640, lingeringOverlays: [] },
        [{ nodeCount: 641, lingeringOverlays: ["<div data-dialog-backdrop>"] }],
        25,
      ),
    ).toThrow(/cycle 1 left 1 lingering overlay\(s\): <div data-dialog-backdrop>/);
  });
});

describe("thread switch frames", () => {
  const pinned = {
    phase: "completion",
    thread: "long",
    head: "m20",
    top: 500,
    max: 500,
    resize: false,
  } as const;
  const short = {
    ...pinned,
    phase: "cached",
    thread: "short",
    head: "s1",
    top: 0,
    max: 0,
  } as const;

  it("accepts different thread heights and bottom-pinned growth", () => {
    expect(() =>
      assertSwitchFrames([short, pinned, { ...pinned, top: 640, max: 640, resize: true }]),
    ).not.toThrow();
  });

  it("allows deferred live growth while enforcing the first post-turn frame", () => {
    const live = { ...pinned, phase: "streaming" };
    const growing = { ...live, max: 518, resize: true };
    const settled = { ...pinned, top: 518, max: 518 };
    expect(() => assertSwitchFrames([live, growing, settled])).not.toThrow();
    expect(() => assertSwitchFrames([live, growing, { ...pinned, max: 518 }, settled])).toThrow(
      /off bottom/,
    );
    expect(() => assertSwitchFrames([live, growing, { ...settled, head: "m1" }])).toThrow(
      /changed head/,
    );
    expect(() => assertSwitchFrames([live, { ...live, top: 430 }, live])).toThrow(/snap back/);
  });

  it("rejects a single inherited position or a gap corrected on the next frame", () => {
    expect(() => assertSwitchFrames([short, { ...pinned, top: short.top }, pinned])).toThrow(
      /off bottom/,
    );
    expect(() =>
      assertSwitchFrames([
        pinned,
        { ...pinned, resize: true, max: 650 },
        { ...pinned, top: 650, max: 650 },
      ]),
    ).toThrow(/off bottom/);
  });

  it("rejects a transient prepend or a jump even when pinned", () => {
    expect(() => assertSwitchFrames([pinned, { ...pinned, head: "m1" }, pinned])).toThrow(
      /changed head/,
    );
    expect(() => assertSwitchFrames([pinned, { ...pinned, top: 900, max: 900 }, pinned])).toThrow(
      /snap back/,
    );
  });

  it("rejects stale rows during the fetch hold", () => {
    expect(() => assertSwitchFrames([short, { ...pinned, phase: "held" }, short])).toThrow(
      /stale promotion/,
    );
  });

  it("enforces single-owner CSS opacity and rejects darken-brighten-redarken flickers", () => {
    const sample = (
      phase: string,
      ms: number,
      opacity: number,
      opacityAnimations: OpacitySample["opacityAnimations"] = ["CSSTransition"],
    ): OpacitySample => ({ phase, ms, opacity, opacityAnimations });

    expect(() =>
      assertOpacityTransitions([
        sample("dim-redirect", 0, 1, []),
        sample("dim-redirect", 350, 0.85),
        sample("dim-redirect", 400, 0.92),
        sample("dim-redirect", 520, 1, []),
        sample("mid-leave-land", 0, 1, []),
        sample("mid-leave-land", 700, 0.56),
        sample("mid-leave-land", 785, 0.46),
        sample("mid-leave-land", 850, 0.82),
        sample("mid-leave-land", 960, 1, []),
      ]),
    ).not.toThrow();

    expect(() =>
      assertOpacityTransitions([
        sample("dim-redirect", 375, 0.86),
        sample("dim-redirect", 560, 1),
        sample("dim-redirect", 587, 0.56),
        sample("dim-redirect", 720, 1),
      ]),
    ).toThrow(/reversed darker/);

    expect(() =>
      assertOpacityTransitions([sample("dim-redirect", 375, 0.86, ["CSSTransition", "Animation"])]),
    ).toThrow(/competing opacity animations/);

    expect(() =>
      assertOpacityTransitions([sample("dim-redirect", 375, 0.86, ["Animation"])]),
    ).toThrow(/WAAPI animation targeting opacity/);

    expect(() =>
      assertOpacityTransitions([
        sample("mid-leave-land", 700, 0.56),
        sample("mid-leave-land", 785, 0.46),
        sample("mid-leave-land", 786, 0),
        sample("mid-leave-land", 960, 1),
      ]),
    ).toThrow(/cleared or snapped to black/);

    expect(() =>
      assertOpacityTransitions([
        sample("dim-redirect", 0, 1, []),
        sample("dim-redirect", 350, 0.85),
        sample("dim-redirect", 600, 0.56, []),
      ]),
    ).toThrow(/did not recover/);

    expect(() =>
      assertOpacityTransitions([
        sample("dim-redirect", 0, 1, []),
        sample("dim-redirect", 350, 0.85),
        sample("dim-redirect", 900, 0, []),
        sample("dim-redirect", 1050, 1, []),
      ]),
    ).toThrow(/missed active dim window/);

    expect(() =>
      assertOpacityTransitions([
        sample("leave-redirect", 0, 1, []),
        sample("leave-redirect", 600, 0.56),
        sample("leave-redirect", 750, 1, []),
      ]),
    ).toThrow(/did not enter leaving fade/);

    expect(() =>
      assertOpacityTransitions([
        sample("leave-redirect", 0, 1, []),
        sample("leave-redirect", 785, 0.45),
        sample("leave-redirect", 920, 0, []),
      ]),
    ).toThrow(/did not recover/);
  });
});
