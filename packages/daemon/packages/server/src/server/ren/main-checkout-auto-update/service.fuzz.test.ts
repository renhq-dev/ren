import type * as FsPromises from "node:fs/promises";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCommandResult, RunGitCommand } from "../../../utils/run-git-command.js";
import type { AgentManagerEvent, ManagedAgent } from "../../agent/agent-manager.js";
import {
  createMainCheckoutAutoUpdate,
  subscribeMainCheckoutAutoUpdate,
  type MainCheckoutUpdate,
} from "./service.js";

function gitOk(stdout = ""): GitCommandResult {
  return {
    stdout,
    stderr: "",
    truncated: false,
    exitCode: 0,
    signal: null,
  };
}

const fakeRunnerState = vi.hoisted(() => ({
  impl: (async () => ({
    stdout: "",
    stderr: "",
    truncated: false,
    exitCode: 0,
    signal: null,
  })) as RunGitCommand,
}));

const fsActivity = vi.hoisted(() => ({
  pending: 0,
  started: 0,
  waiters: [] as Array<() => void>,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const track = <T extends (...args: never[]) => Promise<unknown>>(fn: T): T =>
    ((...args: Parameters<T>) => {
      fsActivity.pending += 1;
      fsActivity.started += 1;
      return fn(...args).finally(() => {
        fsActivity.pending -= 1;
        if (fsActivity.pending === 0) {
          for (const resolve of fsActivity.waiters.splice(0)) resolve();
        }
      });
    }) as T;
  return {
    ...actual,
    lstat: track(actual.lstat),
    open: track(actual.open),
    readFile: track(actual.readFile),
    realpath: track(actual.realpath),
    stat: track(actual.stat),
  };
});

vi.mock("../../../utils/run-git-command.js", () => ({
  createRunGitCommand: () =>
    ((args, options) => fakeRunnerState.impl(args, options)) as RunGitCommand,
}));

vi.mock("../../workspace-git-fetch.js", () => ({
  buildBackgroundFetchEnvOverlay: async () => ({ GIT_TERMINAL_PROMPT: "0" }),
}));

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
] as const;

interface SeededRng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createRng(seed: number): SeededRng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number) => Math.floor(next() * maxExclusive);
  const bool = (probability = 0.5) => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("Empty pick list");
    return item;
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) throw new Error(`Auto-update fuzz invariant failed (${context}): ${detail}`);
}

function encodeGitConfig(entries: ReadonlyArray<readonly [string, string]>): string {
  return entries.map(([key, value]) => `${key}\n${value}\0`).join("");
}

const tempDirs: string[] = [];

async function createFakeCheckout(branch = "main") {
  const root = await mkdtemp(path.join(tmpdir(), "ren-autoupdate-fuzz-"));
  tempDirs.push(root);
  const repoRoot = path.join(root, "repo");
  const gitDir = path.join(repoRoot, ".git");
  const nested = path.join(repoRoot, "packages", "app");
  const linked = path.join(root, "linked");
  const linkedGitDir = path.join(gitDir, "worktrees", "linked");
  await mkdir(nested, { recursive: true });
  await mkdir(linkedGitDir, { recursive: true });
  await mkdir(linked, { recursive: true });
  await writeFile(path.join(gitDir, "HEAD"), `ref: refs/heads/${branch}\n`, "utf8");
  await writeFile(path.join(linked, ".git"), `gitdir: ${linkedGitDir}\n`, "utf8");
  await writeFile(path.join(linkedGitDir, "commondir"), "../..\n", "utf8");
  return { root, repoRoot, gitDir, nested, linked };
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("main checkout auto-update fuzzing", () => {
  it("skips cleanly on ambiguous, excluded, or malformed git tracking/refspec configs across 60 seeded cases", async () => {
    const seed = 0xc0ff_0436;
    const rng = createRng(seed);
    const { repoRoot, gitDir } = await createFakeCheckout("main");
    let currentHead = "refs/heads/main";

    for (let i = 0; i < 60; i++) {
      const branch = rng.pick(["main", "develop", "release/v2"]);
      const head = `refs/heads/${branch}`;
      const remoteRef = `refs/remotes/origin/${branch}`;
      if (head !== currentHead) {
        await writeFile(path.join(gitDir, "HEAD"), `ref: ${head}\n`, "utf8");
        currentHead = head;
      }

      const expectedValid = rng.bool(0.32);
      const entries: Array<[string, string]> = [];

      if (expectedValid) {
        if (rng.bool(0.7)) entries.push([`branch.${branch}.remote`, "origin"]);
        if (rng.bool(0.7)) entries.push([`branch.${branch}.merge`, head]);
        const validSpec = rng.pick([
          "+refs/heads/*:refs/remotes/origin/*",
          `+${head}:${remoteRef}`,
          `${head}:${remoteRef}`,
        ]);
        entries.push(["remote.origin.fetch", validSpec]);
        if (rng.bool(0.35)) {
          entries.push(["remote.origin.fetch", `^refs/heads/unrelated-${i}/*`]);
        }
      } else {
        const defect = rng.int(12);
        switch (defect) {
          case 0:
            entries.push([`branch.${branch}.remote`, "upstream"]);
            entries.push([`branch.${branch}.merge`, head]);
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            break;
          case 1:
            entries.push([`branch.${branch}.remote`, "origin"]);
            entries.push([`branch.${branch}.remote`, "fork"]);
            entries.push([`branch.${branch}.merge`, head]);
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            break;
          case 2:
            entries.push([`branch.${branch}.remote`, "origin"]);
            entries.push([`branch.${branch}.merge`, "refs/heads/other"]);
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            break;
          case 3:
            entries.push([`branch.${branch}.remote`, "origin"]);
            entries.push([`branch.${branch}.merge`, head]);
            entries.push([`branch.${branch}.merge`, "refs/heads/other"]);
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            break;
          case 4:
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            entries.push(["remote.origin.fetch", `+refs/heads/other:${remoteRef}`]);
            break;
          case 5:
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            entries.push(["remote.origin.fetch", `^${head}`]);
            break;
          case 6:
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            entries.push(["remote.origin.fetch", "^refs/heads/*"]);
            break;
          case 7:
            entries.push(["remote.origin.fetch", `+${head}:${remoteRef}:extra`]);
            break;
          case 8:
            entries.push(["remote.origin.fetch", `+${head}:refs/remotes/origin/*`]);
            break;
          case 9:
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            entries.push([
              "remote.origin.fetch",
              rng.pick([
                `+refs/heads/other:${remoteRef}:extra`,
                `+${head}:refs/remotes/origin/*`,
                "+refs/heads/*:refs/remotes/origin/*/*",
                "+refs/heads/*",
                `:${remoteRef}`,
                "^refs/heads/a:b",
                "^refs/heads/*/*",
                "^",
              ]),
            ]);
            break;
          case 10:
            entries.push(["remote.origin.fetch", ""]);
            entries.push(["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
            break;
          default:
            entries.push([
              "remote.origin.fetch",
              rng.pick([
                "",
                head,
                "+refs/heads/*:refs/remotes/origin/*/*",
                "+refs/tags/*:refs/tags/*",
              ]),
            ]);
            break;
        }
      }

      const configText = encodeGitConfig(entries);
      let mergeCalls = 0;

      fakeRunnerState.impl = async (args) => {
        if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree") {
          return gitOk("true\n");
        }
        if (args[0] === "symbolic-ref" && args[2] === "HEAD") {
          return gitOk(`${head}\n`);
        }
        if (args[0] === "symbolic-ref" && args[2] === "refs/remotes/origin/HEAD") {
          return gitOk(`${remoteRef}\n`);
        }
        if (args[0] === "rev-list") {
          return gitOk("0\t2\n");
        }
        if (args[0] === "status") {
          return gitOk();
        }
        if (args[0] === "config") {
          return gitOk(configText);
        }
        if (args.includes("merge")) {
          mergeCalls += 1;
          return gitOk();
        }
        throw new Error(`Unexpected git args: ${args.join(" ")}`);
      };

      const onUpdated = vi.fn();
      const service = createMainCheckoutAutoUpdate({
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
        isEnabled: () => true,
        listProjects: async () => [{ projectId: "p1", rootPath: repoRoot, archivedAt: null }],
        resolveDefaultBaseBranch: async () => null,
        listAgents: () => [],
        onUpdated,
      });

      const result = await service.afterFetch(gitDir);
      const ctx = `[refspec-fuzz seed=${seed} case=${i} valid=${expectedValid}] ${JSON.stringify(entries)}`;

      const expectedResult: MainCheckoutUpdate = expectedValid
        ? { status: "updated", rootPath: repoRoot, behind: 2 }
        : { status: "skipped", reason: "other-upstream" };
      expect(result, ctx).toEqual(expectedResult);
      expect(mergeCalls, ctx).toBe(expectedValid ? 1 : 0);
      expect(onUpdated, ctx).toHaveBeenCalledTimes(expectedValid ? 1 : 0);
    }
  });

  it("prevents overlapping merges and blocks fast-forwards during active agents, git operations, dirty trees, or expired starts", async () => {
    const seeds = Array.from({ length: 3 }, (_, idx) => 0xa070_0001 + idx * 7919);

    for (const seed of seeds) {
      const rng = createRng(seed);
      const { repoRoot, gitDir, nested, linked } = await createFakeCheckout("main");

      let enabled = true;
      let dirty = false;
      let behind = 3;
      let ahead = 0;
      let activeMarker: string | null = null;
      let agents: Array<Pick<ManagedAgent, "cwd" | "lifecycle">> = [];
      let inFlightMerges = 0;
      let maxConcurrentMerges = 0;
      let mergeCount = 0;
      const violations: string[] = [];

      const validConfig = encodeGitConfig([
        ["branch.main.remote", "origin"],
        ["branch.main.merge", "refs/heads/main"],
        ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
      ]);

      const setMarker = async (marker: string | null) => {
        if (activeMarker) {
          await rm(path.join(gitDir, activeMarker), { recursive: true, force: true });
          activeMarker = null;
        }
        if (marker) {
          const target = path.join(gitDir, marker);
          if (marker === "rebase-merge" || marker === "rebase-apply" || marker === "sequencer") {
            await mkdir(target, { recursive: true });
          } else {
            await writeFile(target, "lock\n", "utf8");
          }
          activeMarker = marker;
        }
      };

      const hasMainActiveAgent = () =>
        agents.some(
          (a) =>
            (a.lifecycle === "running" || a.lifecycle === "initializing") &&
            (a.cwd === repoRoot || a.cwd === nested),
        );

      let midCheckInject: "none" | "agent" | "marker" = "none";
      let midCheckFired = false;

      fakeRunnerState.impl = async (args) => {
        if (rng.bool(0.35)) {
          await new Promise((r) => setImmediate(r));
        }
        if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree") {
          return gitOk("true\n");
        }
        if (args[0] === "symbolic-ref" && args[2] === "HEAD") {
          return gitOk("refs/heads/main\n");
        }
        if (args[0] === "symbolic-ref" && args[2] === "refs/remotes/origin/HEAD") {
          return gitOk("refs/remotes/origin/main\n");
        }
        if (args[0] === "rev-list") {
          return gitOk(`${ahead}\t${behind}\n`);
        }
        if (args[0] === "status") {
          if (!midCheckFired && midCheckInject === "agent") {
            midCheckFired = true;
            agents = [...agents, { cwd: nested, lifecycle: "running" }];
          } else if (!midCheckFired && midCheckInject === "marker") {
            midCheckFired = true;
            await setMarker("index.lock");
          }
          return gitOk(dirty ? " M README.md\n" : "");
        }
        if (args[0] === "config") {
          return gitOk(validConfig);
        }
        if (args.includes("merge")) {
          if (hasMainActiveAgent()) violations.push("merged while active agent in main checkout");
          if (activeMarker) violations.push(`merged while git marker ${activeMarker} present`);
          if (dirty) violations.push("merged while worktree dirty");
          if (!enabled) violations.push("merged while disabled");
          inFlightMerges += 1;
          mergeCount += 1;
          if (inFlightMerges > maxConcurrentMerges) maxConcurrentMerges = inFlightMerges;
          await new Promise((r) => setImmediate(r));
          behind = 0;
          inFlightMerges -= 1;
          return gitOk();
        }
        throw new Error(`Unexpected git args: ${args.join(" ")}`);
      };

      const onUpdated = vi.fn();
      const service = createMainCheckoutAutoUpdate({
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
        isEnabled: () => enabled,
        listProjects: async () => [{ projectId: "p1", rootPath: repoRoot, archivedAt: null }],
        resolveDefaultBaseBranch: async () => null,
        listAgents: () => agents,
        onUpdated,
      });

      const listenerBox: { emit: ((event: AgentManagerEvent) => void) | null } = { emit: null };
      const idleCalls: Array<Promise<MainCheckoutUpdate>> = [];
      const unsubscribe = subscribeMainCheckoutAutoUpdate(
        {
          subscribe(cb) {
            listenerBox.emit = cb;
            return () => {
              listenerBox.emit = null;
            };
          },
        },
        {
          afterAgentIdle: (cwd) => {
            const p = service.afterAgentIdle(cwd);
            idleCalls.push(p);
            return p;
          },
        },
        { warn: vi.fn() },
      );

      for (let round = 0; round < 10; round++) {
        enabled = rng.bool(0.85);
        dirty = rng.bool(0.25);
        ahead = rng.bool(0.15) ? 1 : 0;
        behind = rng.bool(0.75) ? 1 + rng.int(4) : 0;
        const initialBehind = behind;

        const nextMarker = rng.bool(0.25) ? rng.pick(GIT_OPERATION_MARKERS) : null;
        await setMarker(nextMarker);

        const mainBusy = rng.bool(0.3);
        const linkedBusy = rng.bool(0.5);
        midCheckFired = false;
        midCheckInject =
          !mainBusy &&
          !nextMarker &&
          !dirty &&
          enabled &&
          ahead === 0 &&
          behind > 0 &&
          rng.bool(0.3)
            ? rng.pick(["agent", "marker"] as const)
            : "none";
        agents = [
          ...(mainBusy
            ? [
                {
                  cwd: rng.pick([repoRoot, nested]),
                  lifecycle: rng.pick(["running", "initializing"] as const),
                },
              ]
            : [{ cwd: repoRoot, lifecycle: "idle" as const }]),
          ...(linkedBusy ? [{ cwd: linked, lifecycle: "running" as const }] : []),
        ];

        const batch: Array<Promise<unknown>> = [
          service.afterFetch(gitDir),
          service.afterAgentIdle(rng.pick([repoRoot, nested, linked])),
          service.afterFetch(gitDir),
        ];

        if (rng.bool(0.4)) {
          batch.push(service.beforeThreadStart(rng.pick([repoRoot, linked])));
        }
        if (rng.bool(0.35)) {
          listenerBox.emit?.({
            type: "agent_state",
            agent: { id: `ag-${round}`, lifecycle: "running", cwd: repoRoot } as ManagedAgent,
          });
          listenerBox.emit?.({
            type: "agent_state",
            agent: { id: `ag-${round}`, lifecycle: "idle", cwd: repoRoot } as ManagedAgent,
          });
        }

        const results = await Promise.all(batch);
        await Promise.all(idleCalls.splice(0));

        const ctx = `[concurrency-fuzz seed=${seed} round=${round} busy=${mainBusy} marker=${activeMarker ?? "none"} dirty=${dirty} enabled=${enabled}]`;
        expect(maxConcurrentMerges, `${ctx} overlapping merges`).toBeLessThanOrEqual(1);
        expect(violations, ctx).toEqual([]);

        if (
          mainBusy ||
          activeMarker ||
          dirty ||
          !enabled ||
          ahead > 0 ||
          initialBehind === 0 ||
          midCheckInject !== "none"
        ) {
          for (const res of results) {
            if (res && typeof res === "object" && "status" in res) {
              assertInvariant(
                (res as MainCheckoutUpdate).status !== "updated",
                ctx,
                `unexpectedly updated: ${JSON.stringify(res)}`,
              );
            }
          }
        }
      }

      unsubscribe();
      expect(onUpdated).toHaveBeenCalledTimes(mergeCount);
      await setMarker(null);
    }
  });

  it("aborts unstarted merge cleanly when beforeThreadStart times out, without overlapping subsequent runs", async () => {
    const { repoRoot, gitDir } = await createFakeCheckout("main");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const validConfig = encodeGitConfig([
      ["branch.main.remote", "origin"],
      ["branch.main.merge", "refs/heads/main"],
      ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
    ]);

    const statusGate = Promise.withResolvers<void>();
    const statusReached = Promise.withResolvers<void>();
    let blockedOnce = false;
    let mergeCalls = 0;

    fakeRunnerState.impl = async (args) => {
      if (args[0] === "rev-parse") {
        return gitOk("true\n");
      }
      if (args[0] === "symbolic-ref" && args[2] === "HEAD") {
        return gitOk("refs/heads/main\n");
      }
      if (args[0] === "symbolic-ref") {
        return gitOk("refs/remotes/origin/main\n");
      }
      if (args[0] === "rev-list") {
        return gitOk("0\t1\n");
      }
      if (args[0] === "status") {
        if (!blockedOnce) {
          blockedOnce = true;
          statusReached.resolve();
          await statusGate.promise;
        }
        return gitOk();
      }
      if (args[0] === "config") {
        return gitOk(validConfig);
      }
      if (args.includes("merge")) {
        mergeCalls += 1;
        return gitOk();
      }
      throw new Error(`Unexpected git args: ${args.join(" ")}`);
    };

    const onUpdated = vi.fn();
    const service = createMainCheckoutAutoUpdate({
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      isEnabled: () => true,
      listProjects: async () => [{ projectId: "p1", rootPath: repoRoot, archivedAt: null }],
      resolveDefaultBaseBranch: async () => null,
      listAgents: () => [],
      onUpdated,
    });

    const fetchRun = service.afterFetch(gitDir);
    await statusReached.promise;

    const startedBefore = fsActivity.started;
    const threadStart = service.beforeThreadStart(repoRoot);
    for (let i = 0; i < 60; i++) {
      if (fsActivity.pending > 0) {
        await new Promise<void>((resolve) => {
          fsActivity.waiters.push(resolve);
        });
      }
      await new Promise((r) => setImmediate(r));
      if (fsActivity.started > startedBefore && fsActivity.pending === 0) break;
    }
    expect(fsActivity.started).toBeGreaterThan(startedBefore);
    await vi.advanceTimersByTimeAsync(5_000);
    await threadStart;

    statusGate.resolve();
    const fetchResult = await fetchRun;

    expect(fetchResult).toEqual({ status: "skipped", reason: "expired" });
    expect(mergeCalls).toBe(0);
    expect(onUpdated).not.toHaveBeenCalled();

    const followup = await service.afterFetch(gitDir);
    expect(followup).toEqual({ status: "updated", rootPath: repoRoot, behind: 1 });
    expect(mergeCalls).toBe(1);
    expect(onUpdated).toHaveBeenCalledTimes(1);
  });
});
