import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GIT_PROCESS_POLICY } from "../../../utils/git-process-scheduler.js";
import { createIsolatedGitEnv } from "../../../utils/git-test-env.js";
import { configureGitProcessPolicy, runGitCommand } from "../../../utils/run-git-command.js";
import type {
  AgentManagerEvent,
  ManagedAgent,
  SubscribeOptions,
} from "../../agent/agent-manager.js";
import {
  createMainCheckoutAutoUpdate,
  subscribeMainCheckoutAutoUpdate,
  type MainCheckoutAutoUpdateOptions,
} from "./service.js";

let template: string;
let root: string;
let origin: string;
let writer: string;
let main: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    env: createIsolatedGitEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function publish(file: string, content: string, branch = "main") {
  git(writer, "checkout", "-q", "-B", branch);
  writeFileSync(path.join(writer, file), content);
  git(writer, "add", "-f", ".");
  git(writer, "commit", "-qm", `Change ${file}`);
  git(writer, "push", "-q", "origin", branch);
}

const head = (cwd = main) => git(cwd, "rev-parse", "HEAD");

function useRoot(prefix: string): string {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  origin = path.join(root, "origin.git");
  writer = path.join(root, "writer");
  main = path.join(root, "main");
  return root;
}

beforeAll(() => {
  template = useRoot("ren-main-checkout-template-");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", writer);
  git(writer, "remote", "add", "origin", origin);
  publish("README.md", "one\n");
  git(root, "clone", "-q", origin, main);
  publish("README.md", "two\n");
  publish("next.txt", "next\n");
  git(main, "fetch", "-q");
});

afterAll(() => rmSync(template, { recursive: true, force: true }));

beforeEach(() => {
  cpSync(template, useRoot("ren-main-checkout-"), { recursive: true });
  git(writer, "remote", "set-url", "origin", origin);
  git(main, "remote", "set-url", "origin", origin);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup(overrides: Partial<MainCheckoutAutoUpdateOptions> = {}) {
  const onUpdated = vi.fn();
  const service = createMainCheckoutAutoUpdate({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    isEnabled: () => true,
    listProjects: async () => [{ projectId: "p", rootPath: main, archivedAt: null }],
    resolveDefaultBaseBranch: async () => null,
    listAgents: () => [],
    onUpdated,
    ...overrides,
  });
  return { onUpdated, service, run: () => service.afterFetch(path.join(main, ".git")) };
}

async function runSkipped(overrides: Partial<MainCheckoutAutoUpdateOptions> = {}) {
  const before = head();
  const { run, onUpdated } = setup(overrides);
  const result = await run();
  expect(head()).toBe(before);
  expect(onUpdated).not.toHaveBeenCalled();
  return result;
}

describe("afterFetch", () => {
  it("fast-forwards a clean, idle main checkout and reports the change", async () => {
    const { run, onUpdated } = setup();
    expect(await run()).toEqual({ status: "updated", rootPath: main, behind: 2 });
    expect(head()).toBe(git(main, "rev-parse", "origin/main"));
    expect(readFileSync(path.join(main, "next.txt"), "utf8")).toBe("next\n");
    expect(git(main, "status", "--porcelain")).toBe("");
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(main);
    expect(await run()).toEqual({ status: "skipped", reason: "up-to-date" });
  });

  it("updates a branch with no configured upstream", async () => {
    git(main, "branch", "--unset-upstream");
    expect(await setup().run()).toMatchObject({ status: "updated" });
  });

  it("shares one attempt between concurrent triggers", async () => {
    const { run, onUpdated } = setup();
    const results = await Promise.all([run(), run()]);
    expect(results.map(({ status }) => status)).toEqual(["updated", "updated"]);
    expect(onUpdated).toHaveBeenCalledOnce();
  });

  it("does nothing when turned off, including while an attempt is running", async () => {
    expect(await runSkipped({ isEnabled: () => false })).toEqual({
      status: "skipped",
      reason: "off",
    });
    let enabled = true;
    expect(
      await runSkipped({
        isEnabled: () => enabled,
        listAgents: () => {
          enabled = false;
          return [];
        },
      }),
    ).toEqual({ status: "skipped", reason: "off" });
  });

  it("skips repositories without an active project at their main checkout", async () => {
    const linked = path.join(root, "linked");
    git(main, "worktree", "add", "-q", "-b", "feature", linked);
    expect(await runSkipped({ listProjects: async () => [] })).toEqual({
      status: "skipped",
      reason: "no-project",
    });
    expect(
      await runSkipped({
        listProjects: async () => [{ projectId: "p", rootPath: main, archivedAt: "2026-01-01" }],
      }),
    ).toEqual({ status: "skipped", reason: "no-project" });
    const linkedHead = head(linked);
    expect(
      await runSkipped({
        listProjects: async () => [{ projectId: "p", rootPath: linked, archivedAt: null }],
      }),
    ).toEqual({ status: "skipped", reason: "no-project" });
    expect(head(linked)).toBe(linkedHead);
  });

  it("skips a bare repository", async () => {
    git(main, "config", "core.bare", "true");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "no-work-tree" });
  });

  it("skips a detached HEAD", async () => {
    git(main, "checkout", "-q", "--detach");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "detached" });
  });

  it("skips a branch other than the project's default", async () => {
    git(main, "checkout", "-q", "-b", "feature");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-branch" });
    git(main, "checkout", "-q", "main");
    publish("dev.txt", "dev\n", "develop");
    git(main, "fetch", "-q");
    expect(await runSkipped({ resolveDefaultBaseBranch: async () => "develop" })).toEqual({
      status: "skipped",
      reason: "other-branch",
    });
  });

  it("follows a configured default branch", async () => {
    git(main, "checkout", "-q", "-b", "develop", "--no-track");
    publish("dev.txt", "dev\n", "develop");
    git(main, "fetch", "-q");
    expect(await setup({ resolveDefaultBaseBranch: async () => "develop" }).run()).toMatchObject({
      status: "updated",
      behind: 3,
    });
  });

  it("skips the only branch of a clone that never learned the remote's default", async () => {
    publish("topic.txt", "one\n", "topic");
    const topic = path.join(root, "topic");
    git(root, "clone", "-q", "--single-branch", "--branch", "topic", origin, topic);
    publish("topic.txt", "two\n", "topic");
    git(topic, "fetch", "-q");
    const before = head(topic);
    const { service } = setup({
      listProjects: async () => [{ projectId: "p", rootPath: topic, archivedAt: null }],
    });
    expect(await service.afterFetch(path.join(topic, ".git"))).toEqual({
      status: "skipped",
      reason: "other-branch",
    });
    expect(head(topic)).toBe(before);
  });

  it("skips when the checkout changes branch during the checks", async () => {
    expect(
      await runSkipped({
        listAgents: () => {
          git(main, "checkout", "-q", "-b", "pinned");
          return [];
        },
      }),
    ).toEqual({ status: "skipped", reason: "other-branch" });
  });

  it("rechecks everything after waiting for other Git commands", async () => {
    configureGitProcessPolicy({ maxProcessConcurrency: 1, maxProcessesPerSecond: 1_000 });
    try {
      const nested = path.join(main, "packages", "app");
      mkdirSync(nested, { recursive: true });
      let activeAgents: Array<{ cwd: string; lifecycle: "running" }> = [];
      for (const [reason, change, cleanup] of [
        [
          "dirty",
          () => writeFileSync(path.join(main, "scratch.txt"), "mine\n"),
          () => rmSync(path.join(main, "scratch.txt"), { force: true }),
        ],
        [
          "other-upstream",
          () => git(main, "config", "branch.main.merge", "refs/heads/release"),
          () => git(main, "config", "branch.main.merge", "refs/heads/main"),
        ],
        [
          "git-operation",
          () => writeFileSync(path.join(main, ".git", "index.lock"), "lock\n"),
          () => rmSync(path.join(main, ".git", "index.lock"), { force: true }),
        ],
        [
          "busy",
          () => {
            activeAgents = [{ cwd: nested, lifecycle: "running" }];
          },
          () => {
            activeAgents = [];
          },
        ],
        [
          "other-branch",
          () => git(main, "checkout", "-q", "-b", "pinned"),
          () => git(main, "checkout", "-q", "main"),
        ],
      ] as const) {
        let checks = 0;
        expect(
          await runSkipped({
            listAgents: () => {
              if ((checks += 1) === 1) change();
              return activeAgents;
            },
          }),
        ).toEqual({ status: "skipped", reason });
        cleanup();
      }
    } finally {
      configureGitProcessPolicy(DEFAULT_GIT_PROCESS_POLICY);
    }
  });

  it("merges without joining the shared queue", async () => {
    configureGitProcessPolicy({ maxProcessConcurrency: 1, maxProcessesPerSecond: 1_000 });
    try {
      let blocker: Promise<unknown> | undefined;
      let isBlocked = true;
      const { run } = setup({
        listAgents: () => {
          blocker ??= runGitCommand(["-c", "alias.wait=!sleep 6", "wait"], { cwd: main }).finally(
            () => (isBlocked = false),
          );
          return [];
        },
      });
      expect(await run()).toMatchObject({ status: "updated" });
      expect(isBlocked).toBe(true);
      await blocker;
    } finally {
      configureGitProcessPolicy(DEFAULT_GIT_PROCESS_POLICY);
    }
  });

  it("ignores merge options configured for the branch", async () => {
    git(main, "config", "branch.main.mergeOptions", "--squash");
    expect(await setup().run()).toMatchObject({ status: "updated" });
    expect(head()).toBe(git(main, "rev-parse", "origin/main"));
    expect(git(main, "status", "--porcelain")).toBe("");
  });

  it("skips a branch that tracks another upstream", async () => {
    git(main, "config", "--add", "branch.main.merge", "refs/heads/release");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-upstream" });
    git(main, "config", "--replace-all", "branch.main.merge", "refs/heads/release");
    git(main, "config", "--add", "branch.main.merge", "refs/heads/main");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-upstream" });
    git(main, "config", "--unset-all", "branch.main.merge");
    git(main, "config", "branch.main.merge", "refs/heads/main");
    git(main, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/default");
    git(
      main,
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/heads/release:refs/remotes/origin/main",
    );
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-upstream" });
    git(main, "branch", "--unset-upstream");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-upstream" });
    git(
      main,
      "config",
      "--replace-all",
      "remote.origin.fetch",
      "+refs/heads/*:refs/remotes/origin/*",
    );
    git(main, "config", "branch.main.merge", "refs/heads/release");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-upstream" });
    git(main, "config", "branch.main.merge", "refs/heads/main");
    git(main, "remote", "add", "fork", origin);
    git(main, "fetch", "-q", "fork");
    git(main, "branch", "-q", "--set-upstream-to=fork/main");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-upstream" });
  });

  it("skips a branch that fetches leave out, but not one beside it", async () => {
    git(main, "config", "--add", "remote.origin.fetch", "^refs/heads/m*");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "other-upstream" });
    git(main, "config", "--replace-all", "remote.origin.fetch", "^refs/heads/*/main", "^\\^");
    expect(await setup().run()).toMatchObject({ status: "updated" });
  });

  it("skips ambiguous, excluded, source-only wildcard, and malformed refspecs", async () => {
    const configFile = path.join(main, ".git", "config");
    const writeConfig = (remotes: readonly string[], fetches: readonly string[]) => {
      const lines = [
        "[core]",
        "\trepositoryformatversion = 0",
        "\tfilemode = true",
        "\tbare = false",
        '[remote "origin"]',
        `\turl = ${origin}`,
        ...fetches.map((spec) => `\tfetch = ${spec}`),
        '[branch "main"]',
        ...remotes.map((remote) => `\tremote = ${remote}`),
        "\tmerge = refs/heads/main",
        "",
      ];
      writeFileSync(configFile, lines.join("\n"));
    };

    const invalidCases: ReadonlyArray<readonly [string, readonly string[], readonly string[]]> = [
      ["multiple branch remotes", ["origin", "fork"], ["+refs/heads/*:refs/remotes/origin/*"]],
      [
        "ambiguous destination refspec",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/heads/other:refs/remotes/origin/main"],
      ],
      [
        "exact negative refspec",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/main"],
      ],
      [
        "wildcard negative refspec",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/*"],
      ],
      [
        "negative refspec with colon",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/a:b"],
      ],
      [
        "negative refspec with multiple wildcards",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/*/*"],
      ],
      ["bare negative caret", ["origin"], ["+refs/heads/*:refs/remotes/origin/*", "^"]],
      [
        "extra colon in refspec alongside valid wildcard",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/heads/main:refs/remotes/origin/main:extra"],
      ],
      [
        "extra colon on other ref alongside valid wildcard",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/heads/other:refs/remotes/origin/main:extra"],
      ],
      [
        "asymmetric wildcard destination alongside valid wildcard",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/heads/main:refs/remotes/origin/*"],
      ],
      [
        "multi-wildcard destination alongside valid wildcard",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/heads/*:refs/remotes/origin/*/*"],
      ],
      [
        "source-only wildcard",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", "+refs/heads/*"],
      ],
      [
        "empty source before colon",
        ["origin"],
        ["+refs/heads/*:refs/remotes/origin/*", ":refs/remotes/origin/main"],
      ],
      ["empty fetch refspec entry", ["origin"], ["", "+refs/heads/*:refs/remotes/origin/*"]],
      ["tags-only refspec", ["origin"], ["+refs/tags/*:refs/tags/*"]],
      ["source-only non-wildcard refspec", ["origin"], ["refs/heads/main"]],
    ];

    const before = head();
    const { run, onUpdated } = setup();
    for (const [label, remotes, fetches] of invalidCases) {
      writeConfig(remotes, fetches);
      expect(await run(), label).toEqual({ status: "skipped", reason: "other-upstream" });
    }
    expect(head()).toBe(before);
    expect(onUpdated).not.toHaveBeenCalled();

    writeConfig(
      ["origin"],
      ["refs/heads/main:refs/remotes/origin/main", "^refs/heads/unrelated/*"],
    );
    expect(await run()).toMatchObject({ status: "updated", behind: 2 });
  });

  it("skips local commits", async () => {
    writeFileSync(path.join(main, "local.txt"), "local\n");
    git(main, "add", ".");
    git(main, "commit", "-qm", "Local");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "ahead" });
  });

  it.each([
    ["modified", "README.md"],
    ["untracked", "scratch.txt"],
  ])("skips a checkout with %s files", async (_kind, file) => {
    writeFileSync(path.join(main, file), "mine\n");
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "dirty" });
    expect(readFileSync(path.join(main, file), "utf8")).toBe("mine\n");
  });

  it.each([
    "index.lock",
    "MERGE_HEAD",
    "REBASE_HEAD",
    "REVERT_HEAD",
    "CHERRY_PICK_HEAD",
    "BISECT_LOG",
    "rebase-merge/",
    "rebase-apply/",
    "sequencer/",
    "lane-setup-running",
  ])("skips while %s marks a Git operation", async (marker) => {
    const target = path.join(main, ".git", marker);
    if (marker.endsWith("/")) mkdirSync(target);
    else writeFileSync(target, `${head()}\n`);
    expect(await runSkipped()).toEqual({ status: "skipped", reason: "git-operation" });
  });

  it("waits for agents in the main checkout but not for those in linked worktrees", async () => {
    const nested = path.join(main, "packages", "app");
    const linked = path.join(main, ".git", "trees", "linked");
    mkdirSync(nested, { recursive: true });
    git(main, "worktree", "add", "-q", "-b", "feature", linked);
    expect(await runSkipped({ listAgents: () => [{ cwd: main, lifecycle: "running" }] })).toEqual({
      status: "skipped",
      reason: "busy",
    });
    expect(
      await runSkipped({ listAgents: () => [{ cwd: nested, lifecycle: "initializing" }] }),
    ).toEqual({ status: "skipped", reason: "busy" });
    const { run } = setup({
      listAgents: () => [
        { cwd: linked, lifecycle: "running" },
        { cwd: root, lifecycle: "running" },
        { cwd: main, lifecycle: "idle" },
        { cwd: nested, lifecycle: "closed" },
      ],
    });
    expect(await run()).toMatchObject({ status: "updated" });
  });

  it("fails without touching an ignored file the update would overwrite", async () => {
    writeFileSync(path.join(main, ".git", "info", "exclude"), "next.txt\n");
    writeFileSync(path.join(main, "next.txt"), "mine\n");
    const before = head();
    const { run, onUpdated } = setup();
    expect(await run()).toMatchObject({ status: "failed" });
    expect(head()).toBe(before);
    expect(readFileSync(path.join(main, "next.txt"), "utf8")).toBe("mine\n");
    expect(git(main, "status", "--porcelain")).toBe("");
    expect(onUpdated).not.toHaveBeenCalled();
  });
});

describe("beforeThreadStart", () => {
  it("updates the main checkout from its root, not a subdirectory the update could remove", async () => {
    const nested = path.join(main, "packages");
    mkdirSync(nested);
    const before = head();
    const { service } = setup();
    await service.beforeThreadStart(nested);
    expect(head()).toBe(before);
    await service.beforeThreadStart(main);
    expect(head()).toBe(git(main, "rev-parse", "origin/main"));
  });

  it("waits out a merge that is already running when its timeout ends", async () => {
    const hook = path.join(main, ".git", "hooks", "post-merge");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nsleep 7\ntouch "$(git rev-parse --git-dir)/merged"\n', {
      mode: 0o755,
    });
    const { service, onUpdated } = setup();
    await service.beforeThreadStart(main);
    expect(existsSync(path.join(main, ".git", "merged"))).toBe(true);
    expect(onUpdated).toHaveBeenCalledOnce();
  });

  it("waits for a merge that began before updates were turned off", async () => {
    const hooks = path.join(main, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(
      path.join(hooks, "post-merge"),
      '#!/bin/sh\ncd "$(git rev-parse --git-dir)"\ntouch started\nsleep 2\ntouch merged\n',
      { mode: 0o755 },
    );
    let enabled = true;
    const { service, run } = setup({ isEnabled: () => enabled });
    const background = run();
    await vi.waitFor(() => expect(existsSync(path.join(main, ".git", "started"))).toBe(true), {
      timeout: 10_000,
    });
    enabled = false;
    await service.beforeThreadStart(main);
    expect(existsSync(path.join(main, ".git", "merged"))).toBe(true);
    expect(await background).toMatchObject({ status: "updated" });
  });

  it("stops a background attempt it joined from updating once the thread has started", async () => {
    const before = head();
    const base = Promise.withResolvers<string | null>();
    const resolveDefaultBaseBranch = vi.fn(() => base.promise);
    const { service, run } = setup({ resolveDefaultBaseBranch });
    const background = run();
    await vi.waitFor(() => expect(resolveDefaultBaseBranch).toHaveBeenCalled());
    await service.beforeThreadStart(main);
    base.resolve(null);
    expect(await background).toEqual({ status: "skipped", reason: "expired" });
    expect(head()).toBe(before);
    expect(await service.afterFetch(path.join(main, ".git"))).toEqual({
      status: "updated",
      rootPath: main,
      behind: 2,
    });
  });

  it("leaves the main checkout alone when the thread starts in a linked worktree", async () => {
    const linked = path.join(root, "linked");
    git(main, "worktree", "add", "-q", "-b", "feature", linked);
    const before = head();
    await setup().service.beforeThreadStart(linked);
    expect(head()).toBe(before);
  });

  it("resolves when the update fails or the directory isn't a repository", async () => {
    const { service } = setup({
      listProjects: async () => {
        throw new Error("registry unavailable");
      },
    });
    await expect(service.beforeThreadStart(main)).resolves.toBeUndefined();
    await expect(service.beforeThreadStart(root)).resolves.toBeUndefined();
  });
});

describe("afterAgentIdle", () => {
  it("fast-forwards a clean, idle main checkout from a subdirectory", async () => {
    const nested = path.join(main, "packages", "app");
    mkdirSync(nested, { recursive: true });
    const { service, onUpdated } = setup();
    expect(await service.afterAgentIdle(nested)).toEqual({
      status: "updated",
      rootPath: main,
      behind: 2,
    });
    expect(head()).toBe(git(main, "rev-parse", "origin/main"));
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(main);
  });

  it("skips as busy without reading git while another active agent remains, then updates once idle", async () => {
    const nested = path.join(main, "packages", "app");
    mkdirSync(nested, { recursive: true });
    const before = head();
    let agents: Array<{ cwd: string; lifecycle: "running" | "initializing" | "idle" }> = [
      { cwd: main, lifecycle: "running" },
    ];
    const listProjects = vi.fn(async () => [{ projectId: "p", rootPath: main, archivedAt: null }]);
    const { service, onUpdated } = setup({
      listProjects,
      listAgents: () => agents,
    });

    expect(await service.afterAgentIdle(main)).toEqual({ status: "skipped", reason: "busy" });
    expect(listProjects).not.toHaveBeenCalled();
    expect(head()).toBe(before);

    agents = [{ cwd: nested, lifecycle: "initializing" }];
    expect(await service.afterAgentIdle(main)).toEqual({ status: "skipped", reason: "busy" });
    expect(listProjects).not.toHaveBeenCalled();
    expect(head()).toBe(before);

    agents = [{ cwd: main, lifecycle: "idle" }];
    expect(await service.afterAgentIdle(main)).toEqual({
      status: "updated",
      rootPath: main,
      behind: 2,
    });
    expect(listProjects).toHaveBeenCalled();
    expect(head()).toBe(git(main, "rev-parse", "origin/main"));
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(main);
  });

  it("skips linked worktrees and non-git directories without reading project or git state", async () => {
    const linked = path.join(root, "linked");
    const linkedNested = path.join(linked, "sub");
    git(main, "worktree", "add", "-q", "-b", "feature", linked);
    mkdirSync(linkedNested, { recursive: true });
    const before = head();
    const linkedBefore = head(linked);
    const listProjects = vi.fn(async () => [{ projectId: "p", rootPath: main, archivedAt: null }]);
    const listAgents = vi.fn(() => []);
    const { service, onUpdated } = setup({ listProjects, listAgents });

    expect(await service.afterAgentIdle(linked)).toEqual({
      status: "skipped",
      reason: "no-project",
    });
    expect(await service.afterAgentIdle(linkedNested)).toEqual({
      status: "skipped",
      reason: "no-project",
    });
    expect(await service.afterAgentIdle(root)).toEqual({
      status: "skipped",
      reason: "no-project",
    });
    expect(listProjects).not.toHaveBeenCalled();
    expect(listAgents).not.toHaveBeenCalled();
    expect(head()).toBe(before);
    expect(head(linked)).toBe(linkedBefore);
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it("skips immediately when disabled", async () => {
    const before = head();
    const listProjects = vi.fn(async () => [{ projectId: "p", rootPath: main, archivedAt: null }]);
    const listAgents = vi.fn(() => []);
    const { service, onUpdated } = setup({
      isEnabled: () => false,
      listProjects,
      listAgents,
    });

    expect(await service.afterAgentIdle(main)).toEqual({ status: "skipped", reason: "off" });
    expect(listProjects).not.toHaveBeenCalled();
    expect(listAgents).not.toHaveBeenCalled();
    expect(head()).toBe(before);
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it("coalesces with an in-flight update", async () => {
    const { service, onUpdated } = setup();
    const results = await Promise.all([
      service.afterFetch(path.join(main, ".git")),
      service.afterAgentIdle(main),
    ]);
    expect(results).toEqual([
      { status: "updated", rootPath: main, behind: 2 },
      { status: "updated", rootPath: main, behind: 2 },
    ]);
    expect(onUpdated).toHaveBeenCalledOnce();
  });

  it("returns failed when checking active agents throws", async () => {
    const failure = new Error("agent list unavailable");
    const { service, onUpdated } = setup({
      listAgents: () => {
        throw failure;
      },
    });
    expect(await service.afterAgentIdle(main)).toEqual({ status: "failed", error: failure });
    expect(onUpdated).not.toHaveBeenCalled();
  });
});

describe("subscribeMainCheckoutAutoUpdate", () => {
  function setupSubscriber(initialEvents: AgentManagerEvent[] = []) {
    let listener: ((event: AgentManagerEvent) => void) | null = null;
    let receivedOptions: SubscribeOptions | undefined;
    const afterAgentIdle = vi.fn(async () => ({
      status: "skipped" as const,
      reason: "up-to-date" as const,
    }));
    const warn = vi.fn();
    const unsubscribeSpy = vi.fn(() => {
      listener = null;
    });
    const unsubscribe = subscribeMainCheckoutAutoUpdate(
      {
        subscribe(callback, options) {
          listener = callback;
          receivedOptions = options;
          for (const event of initialEvents) callback(event);
          return unsubscribeSpy;
        },
      },
      { afterAgentIdle },
      { warn },
    );
    const emitState = (id: string, lifecycle: ManagedAgent["lifecycle"], cwd = main) => {
      listener?.({
        type: "agent_state",
        agent: { id, lifecycle, cwd } as ManagedAgent,
      });
    };
    const emitRemoved = (agentId: string) => {
      listener?.({ type: "agent_removed", agentId, internal: false });
    };
    return {
      afterAgentIdle,
      warn,
      unsubscribe,
      unsubscribeSpy,
      receivedOptions,
      emitState,
      emitRemoved,
    };
  }

  it("subscribes with includeInternal and triggers on active-to-inactive transitions and removals", () => {
    const h = setupSubscriber();
    expect(h.receivedOptions).toEqual({ includeInternal: true });

    h.emitState("a1", "running", main);
    expect(h.afterAgentIdle).not.toHaveBeenCalled();

    h.emitState("a1", "idle", main);
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(1);
    expect(h.afterAgentIdle).toHaveBeenLastCalledWith(main);

    h.emitState("a1", "idle", main);
    h.emitState("a1", "closed", main);
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(1);

    h.emitState("a2", "initializing", main);
    h.emitState("a2", "error", main);
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(2);

    h.emitState("a3", "running", main);
    h.emitRemoved("a3");
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(3);

    h.unsubscribe();
    expect(h.unsubscribeSpy).toHaveBeenCalledOnce();
  });

  it("triggers when a publishWhenReady agent emits idle without a prior initializing event", () => {
    const h = setupSubscriber();

    h.emitState("imported", "idle", main);
    expect(h.afterAgentIdle).toHaveBeenCalledExactlyOnceWith(main);

    h.emitState("imported", "idle", main);
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(1);

    h.emitState("imported", "closed", main);
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(1);

    h.emitState("imported", "idle", main);
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(2);

    h.emitState("stored-closed", "closed", main);
    expect(h.afterAgentIdle).toHaveBeenCalledTimes(2);
  });

  it("seeds replayed states without firing spurious triggers on subscribe", () => {
    const h = setupSubscriber([
      {
        type: "agent_state",
        agent: { id: "idle-1", lifecycle: "idle", cwd: main } as ManagedAgent,
      },
      {
        type: "agent_state",
        agent: { id: "run-1", lifecycle: "running", cwd: main } as ManagedAgent,
      },
    ]);
    expect(h.afterAgentIdle).not.toHaveBeenCalled();

    h.emitState("idle-1", "idle", main);
    expect(h.afterAgentIdle).not.toHaveBeenCalled();

    h.emitState("run-1", "idle", main);
    expect(h.afterAgentIdle).toHaveBeenCalledExactlyOnceWith(main);
  });
});
