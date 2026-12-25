import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");

const bin = (name) => path.join(ROOT, "node_modules/.bin", name);
const node = (script, ...args) => [process.execPath, [path.join(ROOT, script), ...args]];

const TASKS = {
  "build:daemon": [node("scripts/build-daemon.mjs")],
  "tsc:app": [[bin("tsc"), ["--noEmit"]]],
  "tsc:node": [[bin("tsc"), ["--noEmit", "-p", "tsconfig.node.json"]]],
  "tsc:daemon-ren-tests": [
    [bin("tsc"), ["--noEmit", "-p", "packages/daemon/tsconfig.ren-tests.json"]],
  ],
  oxfmt: [
    [
      bin("oxfmt"),
      [
        "--check",
        "src",
        "server",
        "scripts",
        "packaging",
        "packages/daemon",
        "vite.config.ts",
        "vitest.config.ts",
      ],
    ],
  ],
  oxlint: [
    [
      bin("oxlint"),
      [
        "--type-aware",
        "--deny-warnings",
        "src",
        "server",
        "scripts",
        "packages/daemon",
        "vite.config.ts",
        "vitest.config.ts",
      ],
    ],
  ],
  stylelint: [[bin("stylelint"), ["src/**/*.css"]]],
  "css-modules": [node("scripts/check-css-modules.mjs")],
  knip: [[bin("knip"), []]],
  "vite:build": [[bin("vite"), ["build"]], node("scripts/check-bundle.mjs")],
};

export const GROUPS = {
  typecheck: { prereqs: [], parallel: ["tsc:app", "tsc:node", "tsc:daemon-ren-tests"] },
  lint: { prereqs: [], parallel: ["oxfmt", "oxlint", "stylelint", "css-modules", "knip"] },
  static: {
    prereqs: [],
    parallel: [
      "tsc:app",
      "tsc:node",
      "tsc:daemon-ren-tests",
      "oxfmt",
      "oxlint",
      "stylelint",
      "css-modules",
      "knip",
    ],
  },
  build: { prereqs: ["build:daemon"], parallel: ["tsc:app", "vite:build"] },
  verify: {
    prereqs: ["build:daemon"],
    parallel: [
      "tsc:app",
      "tsc:node",
      "tsc:daemon-ren-tests",
      "oxfmt",
      "oxlint",
      "stylelint",
      "css-modules",
      "knip",
      "vite:build",
    ],
  },
};

function runCommand(cmd, args, options = {}) {
  const { cwd = ROOT, env = process.env, activeChildren } = options;
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    activeChildren?.add(child);
    let output = "";
    const append = (chunk) => {
      output += chunk.toString("utf8");
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (error) => {
      activeChildren?.delete(child);
      resolve({ code: 1, output: `${output}${error.message}\n` });
    });
    child.on("close", (code, signal) => {
      activeChildren?.delete(child);
      const exitCode = code ?? (signal ? 1 : 0);
      resolve({ code: exitCode, output });
    });
  });
}

export async function runTask(name, steps, options = {}) {
  const start = performance.now();
  let output = "";
  for (const [cmd, args] of steps) {
    const result = await runCommand(cmd, args, options);
    output += result.output;
    if (result.code !== 0) {
      return { name, code: result.code, ms: performance.now() - start, output };
    }
  }
  return { name, code: 0, ms: performance.now() - start, output };
}

export async function runPlan(plan, options = {}) {
  const { taskMap = TASKS, cwd = ROOT, env = process.env } = options;
  const activeChildren = new Set();
  const forward = (signal) => {
    for (const child of activeChildren) {
      try {
        child.kill(signal);
      } catch {
        continue;
      }
    }
  };
  const onSigInt = () => forward("SIGINT");
  const onSigTerm = () => forward("SIGTERM");
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  try {
    const results = [];
    for (const name of plan.prereqs ?? []) {
      const result = await runTask(name, taskMap[name], { cwd, env, activeChildren });
      results.push(result);
      if (result.code !== 0) return { ok: false, results };
    }
    const parallelResults = await Promise.all(
      (plan.parallel ?? []).map((name) =>
        runTask(name, taskMap[name], { cwd, env, activeChildren }),
      ),
    );
    results.push(...parallelResults);
    return { ok: results.every((result) => result.code === 0), results };
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
  }
}

async function main() {
  const groupName = process.argv[2];
  const plan = groupName && Object.hasOwn(GROUPS, groupName) ? GROUPS[groupName] : null;
  if (!plan) {
    console.error(`run-parallel: expected one of ${Object.keys(GROUPS).join(", ")}`);
    process.exit(1);
  }
  const { ok, results } = await runPlan(plan);
  for (const result of results) {
    if (result.code === 0) {
      if (result.name === "vite:build" || result.name === "build:daemon") {
        const lines = result.output
          .split("\n")
          .filter((line) => /^(?:check-bundle:|build-daemon:)/.test(line));
        if (lines.length) console.log(lines.join("\n"));
      }
      continue;
    }
    console.error(`\n✗ ${result.name} (${(result.ms / 1000).toFixed(2)}s)`);
    if (result.output.trim()) console.error(result.output.trimEnd());
  }
  if (!ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
