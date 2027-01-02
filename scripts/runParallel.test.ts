import type * as ChildProcess from "node:child_process";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { bin, GROUPS, runPlan, TASKS } from "./run-parallel.mjs";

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
    for (const plan of [GROUPS.typecheck, GROUPS.static, GROUPS.verify]) {
      expect(plan.parallel).toEqual(
        expect.arrayContaining(["tsc:app", "tsc:node", "tsc:daemon-ren", "tsc:daemon-plugins"]),
      );
      expect(new Set(plan.parallel).size).toBe(plan.parallel.length);
    }
    expect(GROUPS.verify.parallel).toEqual(
      expect.arrayContaining(["vite:build", "oxlint", "knip", "contracts"]),
    );
    expect(GROUPS["fmt:check"].parallel).toEqual(["oxfmt"]);
  });

  it("runs read-only contract checks in parallel in both static and verify", () => {
    const contracts = [
      ["i18n:check"],
      ["i18n:whats-new:check"],
      ["paseo", "check", "--offline"],
    ] as const;
    for (const plan of [GROUPS.static, GROUPS.verify]) {
      for (const [name] of contracts) expect(plan.parallel).toContain(name);
    }
    expect(GROUPS.static.parallel).toContain("iosPlist");
    expect(GROUPS.verify.parallel).toContain("contracts");
    expect(GROUPS.verify.parallel).not.toContain("iosPlist");
    for (const [name, ...flags] of contracts) {
      const [, script = "", ...args] = pkg.scripts[name].split(/\s+/);
      expect(TASKS[name]).toEqual([
        [process.execPath, [path.resolve(import.meta.dirname, "..", script), ...args, ...flags]],
      ]);
    }
    expect(TASKS.iosPlist).toEqual([
      [bin("vitest"), ["run", "scripts/iosPlist.test.ts", "--no-cache"]],
    ]);
    expect(TASKS.contracts).toEqual([
      [
        bin("vitest"),
        [
          "run",
          "--project",
          "node",
          "--project",
          "scripts",
          "--no-cache",
          "src/test/contracts/",
          "src/styles/cssInvariants.test.ts",
          "src/styles/cssInvariants/",
          "scripts/oxlint-ren.test.ts",
          "scripts/iosPlist.test.ts",
        ],
      ],
    ]);
  });

  it("derives oxfmt, oxlint, stylelint, and knip targets from package.json", () => {
    expect(TASKS.oxfmt[0]?.[1]).toEqual(["--check", ...pkg.scripts.fmt.split(/\s+/).slice(1)]);
    expect(TASKS.oxlint[0]?.[1]).toEqual(pkg.scripts["lint:oxlint"].split(/\s+/).slice(1));
    expect(TASKS.stylelint[0]?.[1]).toEqual(["src/**/*.css"]);
    expect(TASKS.knip[0]?.[1]).toEqual([]);
  });
});
