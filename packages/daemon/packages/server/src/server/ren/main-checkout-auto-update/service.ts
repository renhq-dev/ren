import { lstat, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import {
  resolveGitDirsFromAncestors,
  resolveGitDirsFromWorktreeRoot,
} from "../../../git-metadata/index.js";
import { withTimeout } from "../../../utils/promise-timeout.js";
import { GitProcessScheduler } from "../../../utils/git-process-scheduler.js";
import { createRunGitCommand, type RunGitCommand } from "../../../utils/run-git-command.js";
import { resolveBaseRefInput } from "../../../utils/worktree-base-ref.js";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import type { ProcessEnvRecord } from "../../ren-env.js";
import type { PersistedProjectRecord } from "../../workspace-registry.js";
import { buildBackgroundFetchEnvOverlay } from "../../workspace-git-fetch.js";

const THREAD_START_TIMEOUT_MS = 5_000;
const FAST_FORWARD_TIMEOUT_MS = 120_000;
const LOCAL_BRANCH_PREFIX = "refs/heads/";
const UNQUEUED_POLICY = { maxProcessConcurrency: 4, maxProcessesPerSecond: 1_000 };

const GIT_OPERATION_MARKERS = [
  "index.lock",
  "MERGE_HEAD",
  "REBASE_HEAD",
  "REVERT_HEAD",
  "CHERRY_PICK_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
  "sequencer",
  "lane-setup-running",
];

type SkipReason =
  | "off"
  | "no-project"
  | "no-work-tree"
  | "detached"
  | "other-branch"
  | "other-upstream"
  | "up-to-date"
  | "ahead"
  | "dirty"
  | "git-operation"
  | "busy"
  | "expired";

export type MainCheckoutUpdate =
  | { status: "updated"; rootPath: string; behind: number }
  | { status: "skipped"; reason: SkipReason }
  | { status: "failed"; error: unknown };

type Project = Pick<PersistedProjectRecord, "projectId" | "rootPath" | "archivedAt">;

export interface MainCheckoutAutoUpdateOptions {
  logger: Pick<Logger, "debug" | "info" | "warn">;
  isEnabled(): boolean;
  listProjects(): Promise<readonly Project[]>;
  resolveDefaultBaseBranch(input: {
    sourceCwd: string;
    projectId: string;
    repoRoot: string;
  }): Promise<string | null>;
  listAgents(): readonly Pick<ManagedAgent, "cwd" | "lifecycle">[];
  onUpdated(rootPath: string): void;
}

export interface MainCheckoutAutoUpdate {
  afterFetch(gitCommonDir: string): Promise<MainCheckoutUpdate>;
  afterAgentIdle(cwd: string): Promise<MainCheckoutUpdate>;
  beforeThreadStart(cwd: string): Promise<void>;
}

interface MainCheckout {
  projectId: string;
  rootPath: string;
  gitDir: string;
}

interface FastForward {
  cwd: string;
  branch: string;
  remoteRef: string;
  behind: number;
}

interface Attempt {
  phase: "checking" | "merging" | "expired";
  result: Promise<MainCheckoutUpdate>;
}

const skipped = (reason: SkipReason): MainCheckoutUpdate => ({ status: "skipped", reason });
const isActiveLifecycle = (lifecycle: ManagedAgent["lifecycle"]): boolean =>
  lifecycle === "running" || lifecycle === "initializing";

async function directoryId(dir: string): Promise<string | null> {
  const stats = await stat(dir).catch(() => null);
  return stats && `${stats.dev}:${stats.ino}`;
}

async function isSameDirectory(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([directoryId(left), directoryId(right)]);
  return a !== null && a === b;
}

function matchesRefPattern(pattern: string, ref: string): boolean | null {
  if (!pattern || pattern.includes(":")) return null;
  if (!pattern.includes("*")) return pattern === ref;
  const parts = pattern.split("*");
  if (parts.length !== 2) return null;
  const prefix = parts[0] ?? "";
  const suffix = parts[1] ?? "";
  if (ref.length < prefix.length + suffix.length) return false;
  return ref.startsWith(prefix) && ref.endsWith(suffix);
}

type FetchSourceResult = { kind: "match"; source: string } | { kind: "none" } | { kind: "invalid" };

function parseFetchSource(refspec: string, ref: string): FetchSourceResult {
  const body = refspec.replace(/^\+/, "");
  if (!body) return { kind: "invalid" };
  const sides = body.split(":");
  if (sides.length > 2) return { kind: "invalid" };
  const source = sides[0] ?? "";
  if (!source) return { kind: "invalid" };
  if (sides.length === 1) {
    return source.includes("*") ? { kind: "invalid" } : { kind: "none" };
  }
  const destination = sides[1] ?? "";
  const srcParts = source.split("*");
  const destParts = destination.split("*");
  if (srcParts.length > 2 || destParts.length > 2 || srcParts.length !== destParts.length) {
    return { kind: "invalid" };
  }
  if (destParts.length === 1) {
    return destination === ref ? { kind: "match", source } : { kind: "none" };
  }
  const prefix = destParts[0] ?? "";
  const suffix = destParts[1] ?? "";
  if (ref.length < prefix.length + suffix.length) return { kind: "none" };
  if (!ref.startsWith(prefix) || !ref.endsWith(suffix)) return { kind: "none" };
  const captured = ref.slice(prefix.length, ref.length - suffix.length);
  return { kind: "match", source: `${srcParts[0] ?? ""}${captured}${srcParts[1] ?? ""}` };
}

function tracksOnly(config: string, head: string, branch: string, remoteRef: string): boolean {
  const entries = config.split("\0").map((entry) => {
    const [key, ...value] = entry.split("\n");
    return { key, value: value.join("\n") };
  });
  const values = (key: string) =>
    entries.filter((entry) => entry.key === key).map(({ value }) => value);
  const refspecs = values("remote.origin.fetch");
  const sources: string[] = [];
  for (const refspec of refspecs) {
    if (refspec.startsWith("^")) {
      const excluded = matchesRefPattern(refspec.slice(1), head);
      if (excluded === null || excluded) return false;
      continue;
    }
    const parsed = parseFetchSource(refspec, remoteRef);
    if (parsed.kind === "invalid") return false;
    if (parsed.kind === "match") sources.push(parsed.source);
  }
  return (
    values(`branch.${branch}.remote`).every((remote) => remote === "origin") &&
    values(`branch.${branch}.merge`).every((ref) => ref === head) &&
    sources.length > 0 &&
    sources.every((source) => source === head)
  );
}

async function hasGitOperation(gitDir: string): Promise<boolean> {
  const found = await Promise.all(
    GIT_OPERATION_MARKERS.map((marker) =>
      lstat(path.join(gitDir, marker)).then(
        () => true,
        (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
      ),
    ),
  );
  return found.includes(true);
}

export function createMainCheckoutAutoUpdate(
  options: MainCheckoutAutoUpdateOptions,
): MainCheckoutAutoUpdate {
  const { logger } = options;
  const backgroundGit = createRunGitCommand("main-checkout-auto-update", {
    priority: "background",
  });
  const foregroundGit = createRunGitCommand("main-checkout-auto-update");
  const inFlight = new Map<string, Attempt>();

  async function findMainCheckout(gitCommonDir: string): Promise<MainCheckout | null> {
    for (const { projectId, rootPath, archivedAt } of await options.listProjects()) {
      if (archivedAt) continue;
      const dirs = await resolveGitDirsFromWorktreeRoot(rootPath);
      if (!dirs || !(await isSameDirectory(dirs.commonDir, gitCommonDir))) continue;
      if (await isSameDirectory(dirs.gitDir, dirs.commonDir)) {
        return { projectId, rootPath, gitDir: dirs.gitDir };
      }
    }
    return null;
  }

  async function hasActiveAgent(gitDir: string): Promise<boolean> {
    for (const { cwd, lifecycle } of options.listAgents()) {
      if (lifecycle !== "running" && lifecycle !== "initializing") continue;
      const dirs = await resolveGitDirsFromAncestors(cwd);
      if (dirs && (await isSameDirectory(dirs.gitDir, gitDir))) return true;
    }
    return false;
  }

  async function findBlocker(gitDir: string, head: string): Promise<SkipReason | null> {
    if (await hasGitOperation(gitDir)) return "git-operation";
    if (await hasActiveAgent(gitDir)) return "busy";
    const checkedOut = await readFile(path.join(gitDir, "HEAD"), "utf8");
    if (checkedOut.trim() !== `ref: ${head}`) return "other-branch";
    return options.isEnabled() ? null : "off";
  }

  async function check(
    gitCommonDir: string,
    git: RunGitCommand,
    env: ProcessEnvRecord,
  ): Promise<FastForward | SkipReason> {
    if (!options.isEnabled()) return "off";
    const checkout = await findMainCheckout(gitCommonDir);
    if (!checkout) return "no-project";
    const { projectId, rootPath: cwd, gitDir } = checkout;
    const read = async (args: string[], acceptExitCodes = [0]) => {
      const envOverlay = { ...env, GIT_OPTIONAL_LOCKS: "0" };
      return (await git(args, { cwd, acceptExitCodes, envOverlay })).stdout.trim();
    };

    if ((await read(["rev-parse", "--is-inside-work-tree"])) !== "true") return "no-work-tree";
    const head = await read(["symbolic-ref", "--quiet", "HEAD"], [0, 1]);
    if (!head.startsWith(LOCAL_BRANCH_PREFIX)) return "detached";
    const branch = head.slice(LOCAL_BRANCH_PREFIX.length);
    const configured = await options.resolveDefaultBaseBranch({
      sourceCwd: cwd,
      projectId,
      repoRoot: cwd,
    });
    const remoteRef = configured
      ? await resolveBaseRefInput(cwd, configured, git)
      : await read(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], [0, 1]);
    if (remoteRef !== `refs/remotes/origin/${branch}`) return "other-branch";

    const counts = await read(["rev-list", "--left-right", "--count", `${head}...${remoteRef}`]);
    const [ahead = 0, behind = 0] = counts.split(/\s+/).map(Number);
    if (ahead > 0) return "ahead";
    if (!(behind > 0)) return "up-to-date";
    if (await read(["status", "--porcelain", "--untracked-files=normal"])) return "dirty";
    const config = await read(["config", "--null", "--list"]);
    if (!tracksOnly(config, head, branch, remoteRef)) return "other-upstream";
    return (await findBlocker(gitDir, head)) ?? { cwd, branch, remoteRef, behind };
  }

  async function fastForward(
    attempt: Attempt,
    gitCommonDir: string,
    sharedGit: RunGitCommand,
  ): Promise<MainCheckoutUpdate> {
    const env = await buildBackgroundFetchEnvOverlay();
    const pending = await check(gitCommonDir, sharedGit, env);
    if (typeof pending === "string") return skipped(pending);

    const git = createRunGitCommand("main-checkout-auto-update", {
      scheduler: new GitProcessScheduler(UNQUEUED_POLICY),
    });
    const ready = await check(gitCommonDir, git, env);
    if (typeof ready === "string") return skipped(ready);
    if (attempt.phase === "expired") return skipped("expired");
    attempt.phase = "merging";
    const { cwd, branch, remoteRef, behind } = ready;
    await git(
      [
        "-c",
        "merge.autoStash=false",
        "-c",
        `branch.${branch}.mergeOptions=`,
        "merge",
        "--ff-only",
        "--no-overwrite-ignore",
        "--quiet",
        remoteRef,
      ],
      { cwd, envOverlay: env, timeout: FAST_FORWARD_TIMEOUT_MS },
    );
    options.onUpdated(cwd);
    return { status: "updated", rootPath: cwd, behind };
  }

  async function run(
    attempt: Attempt,
    gitCommonDir: string,
    git: RunGitCommand,
  ): Promise<MainCheckoutUpdate> {
    try {
      const result = await fastForward(attempt, gitCommonDir, git);
      if (result.status === "updated") {
        logger.info(result, "Fast-forwarded main checkout");
      } else {
        logger.debug({ gitCommonDir, ...result }, "Skipped main checkout fast-forward");
      }
      return result;
    } catch (error) {
      logger.warn({ err: error, gitCommonDir }, "Couldn't fast-forward main checkout");
      return { status: "failed", error };
    }
  }

  function startOrJoin(key: string, gitCommonDir: string, git: RunGitCommand): Attempt {
    const running = inFlight.get(key);
    if (running) return running;
    const attempt: Attempt = { phase: "checking", result: Promise.resolve(skipped("off")) };
    inFlight.set(key, attempt);
    attempt.result = run(attempt, gitCommonDir, git).finally(() => inFlight.delete(key));
    return attempt;
  }

  const keyOf = async (gitCommonDir: string) => (await directoryId(gitCommonDir)) ?? gitCommonDir;

  return {
    afterFetch: async (gitCommonDir) =>
      startOrJoin(await keyOf(gitCommonDir), gitCommonDir, backgroundGit).result,
    async afterAgentIdle(cwd) {
      try {
        if (!options.isEnabled()) return skipped("off");
        const dirs = await resolveGitDirsFromAncestors(cwd);
        if (!dirs || !(await isSameDirectory(dirs.gitDir, dirs.commonDir))) {
          return skipped("no-project");
        }
        if (await hasActiveAgent(dirs.gitDir)) return skipped("busy");
        return await startOrJoin(await keyOf(dirs.commonDir), dirs.commonDir, backgroundGit).result;
      } catch (error) {
        logger.warn({ err: error, cwd }, "Couldn't fast-forward main checkout");
        return { status: "failed", error };
      }
    },
    async beforeThreadStart(cwd) {
      let expired = false;
      let attempt: Attempt | undefined;
      const update = async () => {
        const dirs = await resolveGitDirsFromWorktreeRoot(cwd);
        if (!dirs || !(await isSameDirectory(dirs.gitDir, dirs.commonDir))) return;
        const key = await keyOf(dirs.commonDir);
        if (expired) return;
        attempt = startOrJoin(key, dirs.commonDir, foregroundGit);
        await attempt.result;
      };
      try {
        await withTimeout(update(), THREAD_START_TIMEOUT_MS, "Main checkout update timed out");
      } catch (error) {
        expired = true;
        if (attempt?.phase === "merging") {
          await attempt.result;
          return;
        }
        if (attempt) attempt.phase = "expired";
        logger.warn({ err: error, cwd }, "Starting thread without updating main checkout");
      }
    },
  };
}

export function subscribeMainCheckoutAutoUpdate(
  agentManager: Pick<AgentManager, "subscribe">,
  autoUpdate: Pick<MainCheckoutAutoUpdate, "afterAgentIdle">,
  logger: Pick<Logger, "warn">,
): () => void {
  const agentStateById = new Map<string, { lifecycle: ManagedAgent["lifecycle"]; cwd: string }>();
  const trigger = (cwd: string) => {
    void autoUpdate.afterAgentIdle(cwd).catch((error) => {
      logger.warn({ err: error, cwd }, "Couldn't fast-forward main checkout");
    });
  };
  let replaying = true;
  const unsubscribe = agentManager.subscribe(
    (event) => {
      if (event.type === "agent_removed") {
        const previous = agentStateById.get(event.agentId);
        agentStateById.delete(event.agentId);
        if (!replaying && previous && isActiveLifecycle(previous.lifecycle)) {
          trigger(previous.cwd);
        }
        return;
      }
      if (event.type !== "agent_state") return;
      const { id, lifecycle, cwd } = event.agent;
      const previous = agentStateById.get(id);
      if (isActiveLifecycle(lifecycle)) {
        agentStateById.set(id, { lifecycle, cwd });
        return;
      }
      if (lifecycle === "closed") {
        agentStateById.delete(id);
      } else {
        agentStateById.set(id, { lifecycle, cwd });
      }
      if (replaying) return;
      const wasActive = previous ? isActiveLifecycle(previous.lifecycle) : false;
      const becameIdle = lifecycle === "idle" && previous?.lifecycle !== "idle";
      if (wasActive || becameIdle) {
        trigger(previous && wasActive ? previous.cwd : cwd);
      }
    },
    { includeInternal: true },
  );
  replaying = false;
  return () => {
    unsubscribe();
    agentStateById.clear();
  };
}
