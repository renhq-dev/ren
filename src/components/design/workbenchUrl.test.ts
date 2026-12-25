import { describe, expect, it } from "vitest";
import {
  buildWorkbenchSearch,
  parseWorkbenchQuery,
  slugifySpecimen,
  speedRate,
  stripWorkbenchSearch,
} from "./workbenchUrl";

describe("design workbench URL params", () => {
  it("parses defaults and explicit workbench params safely", () => {
    expect(parseWorkbenchQuery("?design")).toEqual({
      section: null,
      specimen: null,
      width: "full",
      stress: false,
      scenario: "needs_input",
      speed: "1",
      chroma: 100,
    });

    expect(
      parseWorkbenchQuery(
        "?design&section=motion&specimen=Spring%20tuner&width=820&stress=1&scenario=error&speed=0.25&chroma=45",
      ),
    ).toEqual({
      section: "motion",
      specimen: "spring-tuner",
      width: "820",
      stress: true,
      scenario: "error",
      speed: "0.25",
      chroma: 45,
    });

    expect(parseWorkbenchQuery("?design&section=invalid&width=999&copy=stress&chroma=999")).toEqual(
      {
        section: null,
        specimen: null,
        width: "full",
        stress: true,
        scenario: "needs_input",
        speed: "1",
        chroma: 120,
      },
    );
  });

  it("serializes shareable query strings cleanly and strips workbench params for Back to app", () => {
    expect(
      buildWorkbenchSearch("?design", {
        section: "scenarios",
        scenario: "running",
        width: "390",
        stress: true,
        speed: "0.5",
        chroma: 65,
      }),
    ).toBe("?design&section=scenarios&width=390&stress=1&scenario=running&speed=0.5&chroma=65");

    expect(
      buildWorkbenchSearch("?design&section=motion&stress=1&width=820&speed=0.25&chroma=35", {
        section: "foundations",
        stress: false,
        width: "full",
        speed: "1",
        chroma: 100,
      }),
    ).toBe("?design");

    expect(stripWorkbenchSearch("?design&section=motion&stress=1&ren-shell=macos")).toBe(
      "?ren-shell=macos",
    );
    expect(slugifySpecimen("OKLCH neutral chroma probe")).toBe("oklch-neutral-chroma-probe");
    expect([speedRate("0.25"), speedRate("0.5"), speedRate("1")]).toEqual([0.25, 0.5, 1]);
  });
});
