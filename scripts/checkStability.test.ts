import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseStabilityArgs, selectStabilitySuites } from "./check-stability.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("check-stability CLI", () => {
  it("parses default options and validates flags", () => {
    expect(parseStabilityArgs([])).toEqual({
      built: false,
      browser: "chrome",
      maxCls: 0,
      settleMs: 800,
    });
    expect(
      parseStabilityArgs([
        "--",
        "--built",
        "--browser",
        "webkit",
        "--max-cls",
        "0.01",
        "--settle-ms",
        "400",
        "--preset",
        "empty",
      ]),
    ).toEqual({
      built: true,
      browser: "webkit",
      maxCls: 0.01,
      settleMs: 400,
      preset: "empty",
    });
    expect(() => parseStabilityArgs(["--browser", "firefox"])).toThrow(/unknown --browser/);
    expect(() => parseStabilityArgs(["--max-cls=-1"])).toThrow(/non-negative finite number/);
    expect(() => parseStabilityArgs(["--settle-ms=-5"])).toThrow(/non-negative integer/);
    expect(() => parseStabilityArgs(["--preset", "bogus"])).toThrow(/unknown --preset/);
  });

  it("selects all stability suites or filters by preset", () => {
    const all = selectStabilitySuites(undefined);
    expect(all.map((suite) => suite.preset)).toEqual(["default", "empty", "swarm", "multi-host"]);
    expect(selectStabilitySuites("swarm").map((suite) => suite.preset)).toEqual(["swarm"]);
  });

  it("wires check:stability into package.json and CI workflow", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.["check:stability"]).toBe("node scripts/check-stability.mjs");
    const workflow = readFileSync(path.join(ROOT, ".github/workflows/check.yml"), "utf8");
    expect(workflow).toContain("pnpm run check:stability -- --built");
  });
});
