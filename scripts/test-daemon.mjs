import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stopProcessesIn } from "./stop-processes-in.mjs";

const REN = path.resolve(import.meta.dirname, "../packages/daemon");
const FAILS_ON_NPM_12 = [
  "npm plugin installation",
  "installs and updates only pinned npm artifacts when npm is configured",
  "installs a registry npm pin through",
  "reports installed-newer when a registry npm pin",
];
const FAILS_ON_NODE_26 = [
  "decodes widths correctly when Node's buffer pool",
  "reaps a stranded worker on startup",
  "renames an untouched staged deletion back",
];
const FAILS_ON_MACOS = [
  "handles 50 concurrent fast-exiting spawns with strict spawn",
  "reload changes only the extra TCP listeners",
  "retries an occupied extra listener",
  "keeps the provider exit diagnostic when initialization",
];
const NEEDS_CLAUDE = [
  "shutdown closes Claude and its process despite a",
  "config options reach Claude and provider validation",
  "on unreadable transcript",
  "Reload agent still matches ren's turns",
  "resolves the installed Claude Code version",
  "fast mode survives a daemon restart",
  "ren-daemon logs JSON output",
  "Claude sends the current plugin system prompt after refreshing a session",
];
const SKIPPED = [
  ...FAILS_ON_NPM_12,
  ...FAILS_ON_NODE_26,
  ...(process.platform === "darwin" ? FAILS_ON_MACOS : []),
  ...(onPath("claude") ? [] : NEEDS_CLAUDE),
];
function onPath(name) {
  return (process.env.PATH ?? "").split(path.delimiter).some((dir) => {
    const file = path.join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return path.isAbsolute(dir) && statSync(file).isFile();
    } catch {
      return false;
    }
  });
}
const SERVER_UNIT = {
  name: "server+providers",
  dir: "packages/server",
  args: ["--fileParallelism", "--exclude", "**/*.e2e.test.ts"],
};
const PROVIDERS = "src/server/agent/providers";

export const SUITES = [
  { name: "protocol", dir: "packages/protocol" },
  { name: "client", dir: "packages/client" },
  { name: "plugin", dir: "packages/plugin" },
  { name: "plugins", dir: "plugins" },
  {
    name: "server",
    dir: SERVER_UNIT.dir,
    args: [...SERVER_UNIT.args, "--exclude", `${PROVIDERS}/**`],
  },
  {
    name: "providers",
    dir: SERVER_UNIT.dir,
    args: [...SERVER_UNIT.args, PROVIDERS],
  },
  {
    name: "e2e",
    dir: "packages/server",
    args: ["--fileParallelism", "--maxWorkers=4", ".e2e.test.ts"],
  },
  { name: "cli", dir: "packages/cli", args: ["src"] },
];

export const DEFAULT_SUITES = ["protocol", "client", "plugin", "server", "cli"];

function usage() {
  const all = SUITES.map(({ name }) => name).join(", ");
  return [
    "Usage: pnpm run test:daemon [--all | <suite>...] [--shard <i/n>]",
    "  Shard one suite or server and providers together.",
    `  Default (no args): ${DEFAULT_SUITES.join(", ")}`,
    `  All suites (--all): ${all}`,
  ].join("\n");
}

function parseShard(value) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value ?? "");
  if (!match || Number(match[1]) > Number(match[2])) {
    throw new Error(`test-daemon: invalid --shard "${value ?? ""}" (expected <index>/<total>)`);
  }
  return value;
}

export function selectSuites(argv) {
  const args = argv.filter((arg) => arg !== "--");
  if (args.includes("--help") || args.includes("-h"))
    return { help: true, suites: [], shard: null };
  let all = false;
  let shard = null;
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--all") {
      all = true;
    } else if (arg === "--shard") {
      shard = parseShard(args[++i]);
    } else if (arg.startsWith("--shard=")) {
      shard = parseShard(arg.slice("--shard=".length));
    } else {
      rest.push(arg);
    }
  }
  if (all && rest.length) {
    throw new Error("test-daemon: --all cannot be combined with explicit suite names");
  }
  const names = rest.map((arg) => arg.replace(/^@ren\//, ""));
  const validSuites = new Set(SUITES.map(({ name }) => name));
  const unknown = names.filter((name) => !validSuites.has(name));
  if (unknown.length) {
    throw new Error(
      `test-daemon: unknown suite(s): ${unknown.join(", ")} (expected one of: ${[...validSuites].join(", ")}, or --all)`,
    );
  }
  const wanted = new Set(all ? validSuites : names.length ? names : DEFAULT_SUITES);
  if (shard && wanted.size === 2 && wanted.has("server") && wanted.has("providers")) {
    return { help: false, suites: [SERVER_UNIT], shard };
  }
  const suites = SUITES.filter(({ name }) => wanted.has(name));
  if (shard && suites.length !== 1) {
    throw new Error(
      "test-daemon: --shard requires a single suite or server and providers together",
    );
  }
  return { help: false, suites, shard };
}

export function suiteVitestArgs(suite, shard) {
  const args = [...(suite.args ?? [])];
  if (shard) args.push(`--shard=${shard}`);
  return args;
}

export function suiteBatches(suites) {
  const core = suites.filter(({ dir }) => dir !== SERVER_UNIT.dir);
  const server = suites.filter(({ dir }) => dir === SERVER_UNIT.dir);
  const batches = [];
  while (core.length) batches.push(core.splice(0, 2));
  return [...batches, ...server.map((suite) => [suite])];
}

async function main() {
  let selection;
  try {
    selection = selectSuites(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  if (selection.help) {
    console.log(usage());
    return;
  }
  const missingTools = ["lsof", "ps"].filter((name) => !onPath(name));
  if (missingTools.length) {
    console.error(
      `test-daemon: needs ${missingTools.join(" and ")} on PATH to stop what the tests start`,
    );
    process.exit(1);
  }
  const work = mkdtempSync(path.join(realpathSync("/tmp"), "ren-daemon-"));
  const env = {
    NODE_OPTIONS: "--disable-warning=DEP0205",
  };
  for (const name of ["PATH", "LANG", "LC_ALL", "TERM", "SHELL", "USER", "CI"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }

  const failed = [];
  const interruptions = [];
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      interruptions.push(signal);
      stopProcessesIn(work);
    });
  }
  async function runSuite(suite, parallel) {
    const { name, dir } = suite;
    const home = path.join(work, `h-${name}`);
    const tmp = path.join(work, `t-${name}`);
    mkdirSync(home);
    mkdirSync(tmp);
    console.log(`\ntest-daemon: ${name}${selection.shard ? ` (shard ${selection.shard})` : ""}`);
    const cwd = path.join(REN, dir);
    const args = suiteVitestArgs(suite, selection.shard);
    if (parallel) args.push("--maxWorkers=2");
    const filters = ["--testNamePattern", `^(?!.*(?:${SKIPPED.join("|")}))`];
    const status = await new Promise((resolve) => {
      const vitest = spawn(
        path.join(cwd, "node_modules/.bin/vitest"),
        ["run", ...args, ...filters],
        {
          cwd,
          env: { ...env, HOME: home, TMPDIR: tmp },
          stdio: "inherit",
        },
      );
      vitest.once("error", (error) => {
        console.error(error);
        resolve(1);
      });
      vitest.once("exit", resolve);
    });
    if (status !== 0) failed.push(name);
  }
  try {
    for (const batch of suiteBatches(selection.suites)) {
      if (interruptions.length) break;
      await Promise.all(batch.map((suite) => runSuite(suite, batch.length > 1)));
    }
  } finally {
    const stopped = stopProcessesIn(work);
    if (stopped && !interruptions.length)
      console.log(`test-daemon: stopped ${stopped} processes the tests left running`);
    rmSync(work, { recursive: true, force: true });
  }

  if (interruptions.length) {
    console.error(`test-daemon: interrupted by ${interruptions[0]}`);
    process.exitCode = 128 + os.constants.signals[interruptions[0]];
  } else if (failed.length) {
    console.error(`test-daemon: failed in ${failed.join(", ")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
