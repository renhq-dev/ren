import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalPath, resolveLayout, stateDirOf } from "../server/layout.ts";
import { field, readJsonFileSync } from "../server/json.ts";
import { guardInstallation } from "../server/installation.ts";
import { syncApp } from "../server/up.ts";
import { watchCommands } from "./command-group.ts";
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

function runGit(args: string[], commands: ReturnType<typeof watchCommands>): Promise<string> {
  const existingSignal = commands.interrupted();
  if (existingSignal) return Promise.reject(new InterruptedError(existingSignal));
  return new Promise((resolve, reject) => {
    const child = commands.start("git", args);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (code, sig) => {
      const activeSignal = commands.interrupted() ?? sig;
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

async function requireMain(commands: ReturnType<typeof watchCommands>): Promise<string> {
  await runGit(["fetch", "--quiet", "origin", "main"], commands);
  const [statusRes, headRes, originRes] = await Promise.allSettled([
    runGit(["status", "--porcelain"], commands),
    runGit(["rev-parse", "HEAD"], commands),
    runGit(["rev-parse", "origin/main"], commands),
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

async function resolveDeployLayout(
  cwd: string,
  stateDir: string,
  env: NodeJS.ProcessEnv,
  commands: ReturnType<typeof watchCommands>,
) {
  const localLayout = resolveLayout(path.join(cwd, "server/cli.ts"), env);
  const ownerFile = path.join(stateDir, "owner.json");
  if (!existsSync(ownerFile)) return localLayout;
  const owner = readJsonFileSync(ownerFile);
  const kind = field(owner, "kind");
  const ownerRoot = field(owner, "root").trim();
  if (kind !== "checkout" || !ownerRoot || canonicalPath(ownerRoot) === canonicalPath(cwd)) {
    return localLayout;
  }
  const ownerEntry = path.join(ownerRoot, "server/cli.ts");
  if (!existsSync(ownerEntry)) return localLayout;
  try {
    const [cwdCommon, ownerCommon] = await Promise.all([
      runGit(["rev-parse", "--git-common-dir"], commands),
      runGit(["-C", ownerRoot, "rev-parse", "--git-common-dir"], commands),
    ]);
    if (
      cwdCommon &&
      ownerCommon &&
      canonicalPath(path.resolve(cwd, cwdCommon)) ===
        canonicalPath(path.resolve(ownerRoot, ownerCommon))
    ) {
      return resolveLayout(ownerEntry, env);
    }
  } catch (error) {
    if (error instanceof InterruptedError) throw error;
  }
  return localLayout;
}

export async function runDeploy(
  options: DeployOptions = {},
): Promise<{ head: string; signal: string | null }> {
  const cwd = options.cwd ?? ROOT;
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => console.log(line));
  const err = options.err ?? ((line: string) => console.error(line));

  const commands = watchCommands(cwd, env);
  const { interrupted } = commands;

  let work = "";
  let head = "";
  try {
    head = await requireMain(commands);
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

    const afterHead = await requireMain(commands);
    if (afterHead !== head) {
      throw new Error("deploy: HEAD moved during the build");
    }
    const sigBeforePublish = interrupted();
    if (sigBeforePublish) return { head, signal: sigBeforePublish };

    const stateDir = stateDirOf(env);
    const layout = await resolveDeployLayout(cwd, stateDir, env, commands);
    const sigBeforeGuard = interrupted();
    if (sigBeforeGuard) return { head, signal: sigBeforeGuard };
    await guardInstallation({ env, layout });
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
    try {
      if (work) await fsp.rm(work, { recursive: true, force: true });
    } finally {
      commands.dispose();
    }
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
