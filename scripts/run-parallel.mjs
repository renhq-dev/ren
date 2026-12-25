import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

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

export const TASKS = {
  "build:daemon": [node("scripts/build-daemon.mjs")],
  "tsc:app": [[bin("tsc"), ["--noEmit"]]],
  "tsc:lib": [[bin("tsc"), ["--noEmit", "-p", "src/lib/tsconfig.json"]]],
  "tsc:node": [[bin("tsc"), ["--noEmit", "-p", "tsconfig.node.json"]]],
  "tsc:daemon-ren": [node("scripts/check-daemon-ren-types.mjs")],
  "tsc:daemon-ren-tests": [
    [bin("tsc"), ["--noEmit", "-p", "packages/daemon/tsconfig.ren-tests.json"]],
  ],
  oxfmt: [pkgBin("fmt", ["--check"])],
  oxlint: [pkgBin("lint:oxlint")],
  stylelint: [pkgBin("lint:css")],
  "css-modules": [node("scripts/check-css-modules.mjs")],
  knip: [pkgBin("lint:unused")],
  "vite:build": [[bin("vite"), ["build"]], node("scripts/check-bundle.mjs")],
};

export const GROUPS = {
  "fmt:check": { prereqs: [], parallel: ["oxfmt"] },
  typecheck: {
    prereqs: [],
    parallel: ["tsc:app", "tsc:lib", "tsc:node", "tsc:daemon-ren", "tsc:daemon-ren-tests"],
  },
  lint: { prereqs: [], parallel: ["oxfmt", "oxlint", "stylelint", "css-modules", "knip"] },
  static: {
    prereqs: [],
    parallel: [
      "tsc:app",
      "tsc:lib",
      "tsc:node",
      "tsc:daemon-ren",
      "tsc:daemon-ren-tests",
      "oxfmt",
      "oxlint",
      "stylelint",
      "css-modules",
      "knip",
    ],
  },
  build: { prereqs: ["build:daemon"], parallel: ["tsc:app", "tsc:lib", "vite:build"] },
  verify: {
    prereqs: ["build:daemon"],
    parallel: [
      "tsc:app",
      "tsc:lib",
      "tsc:node",
      "tsc:daemon-ren",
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
  const label = String(name);
  let output = "";
  for (const [cmd, args] of steps) {
    if (options.isInterrupted?.()) {
      return { name: label, code: 1, ms: performance.now() - start, output };
    }
    const result = await runCommand(cmd, args, options);
    output += result.output;
    if (result.code !== 0) {
      return { name: label, code: result.code, ms: performance.now() - start, output };
    }
  }
  return { name: label, code: 0, ms: performance.now() - start, output };
}

export async function runPlan(plan, options = {}) {
  const { taskMap = TASKS, cwd = ROOT, env = process.env } = options;
  const activeChildren = new Set();
  let signal = "";
  const forward = (sig) => {
    if (!signal) signal = sig;
    for (const child of activeChildren) {
      try {
        child.kill(sig);
      } catch {
        continue;
      }
    }
  };
  const interrupted = () => (signal ? signal : null);
  const onSigInt = () => forward("SIGINT");
  const onSigTerm = () => forward("SIGTERM");
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  const taskOptions = { cwd, env, activeChildren, isInterrupted: () => interrupted() !== null };

  try {
    const results = [];
    let aborted = false;
    for (const name of plan.prereqs ?? []) {
      if (interrupted()) {
        aborted = true;
        break;
      }
      const result = await runTask(name, taskMap[name], taskOptions);
      results.push(result);
      if (result.code !== 0 || interrupted()) {
        aborted = true;
        break;
      }
    }
    if (!aborted && !interrupted()) {
      const parallelResults = await Promise.all(
        (plan.parallel ?? []).map((name) => runTask(name, taskMap[name], taskOptions)),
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
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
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
