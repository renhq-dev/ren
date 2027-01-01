import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { watchCommands } from "./command-group.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

export const bin = (name) => path.join(ROOT, "node_modules/.bin", name);
const node = (script, ...args) => [process.execPath, [path.join(ROOT, script), ...args]];

const PKG_SCRIPTS = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;

function scriptTokens(name) {
  const raw = PKG_SCRIPTS[name];
  if (!raw) throw new Error(`run-parallel: missing package.json script "${name}"`);
  return [...raw.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3],
  );
}

function pkgBin(name, extraArgs = []) {
  const [cmd, ...args] = scriptTokens(name);
  return [bin(cmd), [...extraArgs, ...args]];
}

const contracts = {
  "i18n:check": [node("scripts/i18n/cli.mjs", "check")],
  "i18n:whats-new:check": [node("scripts/i18n/whats-new.mjs", "check")],
  "feature-map": [node("scripts/feature-map.mjs", "--check")],
  paseo: [node("scripts/paseo.mjs", "check", "--offline")],
  iosPlist: [[bin("vitest"), ["run", "scripts/iosPlist.test.ts", "--no-cache"]]],
};

export const TASKS = {
  ...contracts,
  tooltips: [
    [
      bin("vitest"),
      [
        "run",
        "--project",
        "node",
        "--project",
        "scripts",
        "--no-cache",
        "--maxWorkers",
        "1",
        "scripts/oxlint-ren.test.ts",
        "src/components/shell/TooltipHost.test.ts",
        "src/test/contracts/designSystemRatchets.test.ts",
        "src/test/contracts/i18n.test.ts",
        "src/test/contracts/terminology.test.ts",
        "src/styles/cssInvariants/designSystem.test.ts",
      ],
    ],
  ],
  "build:daemon": [node("scripts/build-daemon.mjs")],
  "tsc:app": [[bin("tsc"), ["--noEmit"]]],
  "tsc:node": [[bin("tsc"), ["--noEmit", "-p", "tsconfig.node.json"]]],
  "tsc:daemon-ren": [node("scripts/check-daemon-ren-types.mjs")],
  oxfmt: [pkgBin("fmt", ["--check"])],
  oxlint: [pkgBin("lint:oxlint")],
  stylelint: [pkgBin("lint:css")],
  "css-modules": [node("scripts/check-css-modules.mjs")],
  knip: [pkgBin("lint:unused")],
  "vite:build": [[bin("vite"), ["build"]], node("scripts/check-bundle.mjs")],
};

const typecheck = ["tsc:app", "tsc:node", "tsc:daemon-ren"];
const lint = ["oxfmt", "oxlint", "stylelint", "css-modules", "knip"];
const checks = [...typecheck, ...lint, ...Object.keys(contracts)];

export const GROUPS = {
  "fmt:check": { prereqs: [], parallel: ["oxfmt"] },
  typecheck: { prereqs: [], parallel: typecheck },
  lint: { prereqs: [], parallel: lint },
  static: { prereqs: [], parallel: checks },
  build: { prereqs: ["build:daemon"], parallel: ["tsc:app", "vite:build"] },
  verify: { prereqs: ["build:daemon"], parallel: [...checks, "tooltips", "vite:build"] },
};

function runCommand(cmd, args, commands) {
  return new Promise((resolve) => {
    const child = commands.start(cmd, args);
    let output = "";
    const append = (chunk) => {
      output += chunk.toString("utf8");
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (error) => {
      resolve({ code: 1, output: `${output}${error.message}\n` });
    });
    child.on("close", (code, signal) => {
      const exitCode = code ?? (signal ? 1 : 0);
      resolve({ code: exitCode, output });
    });
  });
}

async function runTask(name, steps, commands) {
  const start = performance.now();
  const label = String(name);
  let output = "";
  for (const [cmd, args] of steps) {
    if (commands.interrupted()) {
      return { name: label, code: 1, ms: performance.now() - start, output };
    }
    const result = await runCommand(cmd, args, commands);
    output += result.output;
    if (result.code !== 0) {
      return { name: label, code: result.code, ms: performance.now() - start, output };
    }
  }
  return { name: label, code: 0, ms: performance.now() - start, output };
}

export async function runPlan(plan, options = {}) {
  const { taskMap = TASKS, cwd = ROOT, env = process.env } = options;
  const commands = watchCommands(cwd, env);
  const { interrupted } = commands;

  try {
    const results = [];
    let aborted = false;
    for (const name of plan.prereqs ?? []) {
      if (interrupted()) {
        aborted = true;
        break;
      }
      const result = await runTask(name, taskMap[name], commands);
      results.push(result);
      if (result.code !== 0 || interrupted()) {
        aborted = true;
        break;
      }
    }
    if (!aborted && !interrupted()) {
      const parallelResults = await Promise.all(
        (plan.parallel ?? []).map((name) => runTask(name, taskMap[name], commands)),
      );
      results.push(...parallelResults);
    }
    const sig = interrupted();
    return {
      ok: !aborted && !sig && results.every((result) => result.code === 0),
      signal: sig,
      results,
    };
  } finally {
    commands.dispose();
  }
}

export function reportResults(results, io = {}) {
  const { log = (line) => console.log(line), err = (line) => console.error(line) } = io;
  for (const result of results) {
    if (result.code === 0) {
      if (result.name === "vite:build" || result.name === "build:daemon") {
        const lines = result.output
          .split("\n")
          .filter((line) => /^(?:check-bundle:|build-daemon:)/.test(line));
        if (lines.length) log(lines.join("\n"));
      }
      continue;
    }
    err(`\n✗ ${result.name} (${(result.ms / 1000).toFixed(2)}s)`);
    if (result.output.trim()) err(result.output.trimEnd());
  }
}

async function main() {
  const groupName = process.argv[2];
  const plan = groupName && Object.hasOwn(GROUPS, groupName) ? GROUPS[groupName] : null;
  if (!plan) {
    console.error(`run-parallel: expected one of ${Object.keys(GROUPS).join(", ")}`);
    process.exit(1);
  }
  const { ok, signal, results } = await runPlan(plan);
  reportResults(results);
  if (signal) process.exit(signal === "SIGINT" ? 130 : 143);
  if (!ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
