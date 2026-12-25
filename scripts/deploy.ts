import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { stateDirOf } from "../server/layout.ts";
import { syncApp } from "../server/up.ts";
import { bin, reportResults, runPlan } from "./run-parallel.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const exec = promisify(execFile);

type TaskStep = [string, string[]];
type TaskMap = Record<string, TaskStep[]>;

interface DeployOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  createTaskMap?: (buildDir: string) => TaskMap;
  log?: (line: string) => void;
  err?: (line: string) => void;
}

async function git(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, env });
  return stdout.trim();
}

async function requireMain(cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  await git(["fetch", "--quiet", "origin", "main"], cwd, env);
  const [status, head, originMain] = await Promise.all([
    git(["status", "--porcelain"], cwd, env),
    git(["rev-parse", "HEAD"], cwd, env),
    git(["rev-parse", "origin/main"], cwd, env),
  ]);
  if (status || head !== originMain) {
    throw new Error("deploy: checkout must be clean and at origin/main");
  }
  return head;
}

function defaultTaskMap(root: string, buildDir: string): TaskMap {
  return {
    "build:daemon": [[process.execPath, [path.join(root, "scripts/build-daemon.mjs")]]],
    "tsc:app": [[bin("tsc"), ["--noEmit"]]],
    "vite:build": [
      [bin("vite"), ["build", "--outDir", buildDir]],
      [process.execPath, [path.join(root, "scripts/check-bundle.mjs"), buildDir]],
    ],
  };
}

export async function runDeploy(
  options: DeployOptions = {},
): Promise<{ head: string; signal: string | null }> {
  const cwd = options.cwd ?? ROOT;
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => console.log(line));
  const err = options.err ?? ((line: string) => console.error(line));

  const head = await requireMain(cwd, env);
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-deploy-"));
  const buildDir = path.join(work, "build");
  await fsp.mkdir(buildDir, { recursive: true });

  try {
    const taskMap = options.createTaskMap
      ? options.createTaskMap(buildDir)
      : defaultTaskMap(cwd, buildDir);
    const { ok, signal, results } = await runPlan(
      { prereqs: ["build:daemon"], parallel: ["tsc:app", "vite:build"] },
      { taskMap, cwd, env },
    );
    reportResults(results, { log, err });
    if (signal) return { head, signal };
    if (!ok) throw new Error("deploy: build failed");

    const afterHead = await requireMain(cwd, env);
    if (afterHead !== head) {
      throw new Error("deploy: HEAD moved during the build");
    }

    const stateDir = stateDirOf(env);
    await syncApp(buildDir, path.join(stateDir, "app"), stateDir);
    log(`deployed ${head}`);
    return { head, signal: null };
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runDeploy()
    .then(({ signal }) => {
      if (signal) process.exit(signal === "SIGINT" ? 130 : 143);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
