import { type ChildProcess, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stateDirOf } from "../server/layout.ts";
import { syncApp } from "../server/up.ts";
import { bin, reportResults, runPlan } from "./run-parallel.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

type TaskStep = [string, string[]];
type TaskMap = Record<string, TaskStep[]>;

interface DeployOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  createTaskMap?: (buildDir: string) => TaskMap;
  log?: (line: string) => void;
  err?: (line: string) => void;
}

class InterruptedError extends Error {
  readonly signal: string;
  constructor(signal: string) {
    super(`interrupted by ${signal}`);
    this.signal = signal;
  }
}

function runGit(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  activeChildren: Set<ChildProcess>,
  interrupted: () => string | null,
): Promise<string> {
  const existingSignal = interrupted();
  if (existingSignal) return Promise.reject(new InterruptedError(existingSignal));
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    activeChildren.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      activeChildren.delete(child);
      reject(error);
    });
    child.once("close", (code, sig) => {
      activeChildren.delete(child);
      const activeSignal = interrupted() ?? sig;
      if (activeSignal) {
        reject(new InterruptedError(activeSignal));
        return;
      }
      if (code !== 0) {
        reject(new Error(stderr.trim() || `git ${args.join(" ")} exited with code ${code}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

async function requireMain(
  cwd: string,
  env: NodeJS.ProcessEnv,
  activeChildren: Set<ChildProcess>,
  interrupted: () => string | null,
): Promise<string> {
  await runGit(["fetch", "--quiet", "origin", "main"], cwd, env, activeChildren, interrupted);
  const [statusRes, headRes, originRes] = await Promise.allSettled([
    runGit(["status", "--porcelain"], cwd, env, activeChildren, interrupted),
    runGit(["rev-parse", "HEAD"], cwd, env, activeChildren, interrupted),
    runGit(["rev-parse", "origin/main"], cwd, env, activeChildren, interrupted),
  ]);
  if (statusRes.status === "rejected") throw statusRes.reason;
  if (headRes.status === "rejected") throw headRes.reason;
  if (originRes.status === "rejected") throw originRes.reason;
  if (statusRes.value || headRes.value !== originRes.value) {
    throw new Error("deploy: checkout must be clean and at origin/main");
  }
  return headRes.value;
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

  const activeChildren = new Set<ChildProcess>();
  let signal = "";
  const forward = (sig: NodeJS.Signals) => {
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

  let work = "";
  let head = "";
  try {
    head = await requireMain(cwd, env, activeChildren, interrupted);
    const sigBeforeWork = interrupted();
    if (sigBeforeWork) return { head, signal: sigBeforeWork };
    work = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-deploy-"));
    const buildDir = path.join(work, "build");
    await fsp.mkdir(buildDir, { recursive: true });

    const taskMap = options.createTaskMap
      ? options.createTaskMap(buildDir)
      : defaultTaskMap(cwd, buildDir);
    const sigBeforePlan = interrupted();
    if (sigBeforePlan) return { head, signal: sigBeforePlan };
    const {
      ok,
      signal: planSignal,
      results,
    } = await runPlan(
      { prereqs: ["build:daemon"], parallel: ["tsc:app", "vite:build"] },
      { taskMap, cwd, env },
    );
    reportResults(results, { log, err });
    const sigAfterPlan = planSignal ?? interrupted();
    if (sigAfterPlan) return { head, signal: sigAfterPlan };
    if (!ok) throw new Error("deploy: build failed");

    const afterHead = await requireMain(cwd, env, activeChildren, interrupted);
    if (afterHead !== head) {
      throw new Error("deploy: HEAD moved during the build");
    }
    const sigBeforePublish = interrupted();
    if (sigBeforePublish) return { head, signal: sigBeforePublish };

    const stateDir = stateDirOf(env);
    await syncApp(buildDir, path.join(stateDir, "app"), stateDir);
    const sigAfterPublish = interrupted();
    if (sigAfterPublish) return { head, signal: sigAfterPublish };

    log(`deployed ${head}`);
    return { head, signal: null };
  } catch (error) {
    if (error instanceof InterruptedError) {
      return { head, signal: error.signal };
    }
    throw error;
  } finally {
    if (work) {
      await fsp.rm(work, { recursive: true, force: true });
    }
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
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
