import type * as ChildProcess from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GROUPS, runPlan, TASKS } from "./run-parallel.mjs";

let active = 0;
let peak = 0;

vi.mock("node:child_process", async (importOriginal) => {
  const { spawn } = await importOriginal<typeof ChildProcess>();
  return {
    spawn(...args: Parameters<typeof spawn>) {
      const child = spawn(...args);
      peak = Math.max(peak, ++active);
      child.once("close", () => active--);
      return child;
    },
  };
});

const nodeEval = (code: string): [string, string[]] => [process.execPath, ["-e", code]];

describe("scripts/run-parallel.mjs", () => {
  it("runs prereqs before parallel tasks and aborts if a prereq fails", async () => {
    const result = await runPlan(
      { prereqs: ["prep"], parallel: ["after"] },
      {
        taskMap: {
          prep: [nodeEval("console.error('prep boom'); process.exit(2)")],
          after: [nodeEval("console.log('should not run')")],
        },
      },
    );
    expect(result.ok).toBe(false);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].name).toBe("prep");
    expect(result.results[0].code).toBe(2);
    expect(result.results[0].output).toContain("prep boom");
  });

  it("runs parallel tasks concurrently and collects every failure", async () => {
    peak = 0;
    const result = await runPlan(
      { prereqs: [], parallel: ["ok", "first-fail", "second-fail"] },
      {
        taskMap: {
          ok: [nodeEval("console.log('ok')")],
          "first-fail": [nodeEval("console.error('bad-1'); process.exit(1)")],
          "second-fail": [nodeEval("console.error('bad-2'); process.exit(3)")],
        },
      },
    );
    expect(result.ok).toBe(false);
    expect(peak).toBe(3);
    expect(result.results.map((r) => [r.name, r.code])).toEqual([
      ["ok", 0],
      ["first-fail", 1],
      ["second-fail", 3],
    ]);
    expect(result.results[1].output).toContain("bad-1");
    expect(result.results[2].output).toContain("bad-2");
  });

  it("stops a multi-step task at its first failing step", async () => {
    const {
      results: [result],
    } = await runPlan(
      { parallel: ["chained"] },
      {
        taskMap: {
          chained: [
            nodeEval("console.log('step-1'); process.exit(1)"),
            nodeEval("console.log('step-2')"),
          ],
        },
      },
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("step-1");
    expect(result.output).not.toContain("step-2");
  });

  it("defines verify with build:daemon prereq and single tsc:app alongside vite:build", () => {
    expect(GROUPS.verify.prereqs).toEqual(["build:daemon"]);
    expect(GROUPS.verify.parallel.filter((name) => name === "tsc:app")).toHaveLength(1);
    expect(GROUPS.verify.parallel).toContain("tsc:node");
    expect(GROUPS.verify.parallel).toContain("tsc:daemon-ren");
    expect(GROUPS.verify.parallel).toContain("tsc:daemon-ren-tests");
    expect(GROUPS.verify.parallel).toContain("vite:build");
    expect(GROUPS.verify.parallel).toContain("oxlint");
    expect(GROUPS.verify.parallel).toContain("knip");
    expect(GROUPS.typecheck.parallel).toContain("tsc:daemon-ren");
    expect(GROUPS.typecheck.parallel).toContain("tsc:daemon-ren-tests");
    expect(GROUPS.static.parallel).toContain("tsc:daemon-ren");
    expect(GROUPS.static.parallel).toContain("tsc:daemon-ren-tests");
    expect(GROUPS["fmt:check"].parallel).toEqual(["oxfmt"]);
  });

  it("derives oxfmt, oxlint, stylelint, and knip targets from package.json", () => {
    const pkg = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(TASKS.oxfmt[0]?.[1]).toEqual([
      "--check",
      ...(pkg.scripts.fmt ?? "").split(/\s+/).slice(1),
    ]);
    expect(TASKS.oxlint[0]?.[1]).toEqual((pkg.scripts["lint:oxlint"] ?? "").split(/\s+/).slice(1));
    expect(TASKS.stylelint[0]?.[1]).toEqual(["src/**/*.css"]);
    expect(TASKS.knip[0]?.[1]).toEqual([]);
  });
});
