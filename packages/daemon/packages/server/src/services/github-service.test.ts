import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GitHubAuthenticationError,
  GitHubCliMissingError,
  GitHubCommandError,
  createGitHubService,
  probeGitHubHost,
  type GitHubCommandRunner,
  type GitHubCommandRunnerOptions,
} from "./github-service.js";
import { isPlatform } from "../test-utils/platform.js";

interface RunnerCall {
  args: string[];
  cwd: string;
  envOverlay?: Record<string, string>;
}

interface TestRunner {
  calls: RunnerCall[];
  runner: GitHubCommandRunner;
  resolveNext: (stdout: string) => void;
}

function createRunner(stdoutByCall: string[]): TestRunner {
  const calls: RunnerCall[] = [];

  return {
    calls,
    runner: async (args: string[], options: GitHubCommandRunnerOptions) => {
      calls.push({ args, cwd: options.cwd, envOverlay: options.envOverlay });
      const stdout = stdoutByCall.shift() ?? "[]";
      return { stdout, stderr: "" };
    },
    resolveNext: () => {},
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

function createDeferredRunner(): TestRunner {
  const calls: RunnerCall[] = [];
  let resolveNext: ((stdout: string) => void) | null = null;

  return {
    calls,
    runner: (args: string[], options: GitHubCommandRunnerOptions) => {
      calls.push({ args, cwd: options.cwd, envOverlay: options.envOverlay });
      return new Promise((resolve) => {
        resolveNext = (stdout: string) => resolve({ stdout, stderr: "" });
      });
    },
    resolveNext: (stdout: string) => {
      if (!resolveNext) {
        throw new Error("No runner call is waiting for resolution.");
      }
      resolveNext(stdout);
    },
  };
}

interface FakeGitHubCliFixture {
  cwd: string;
  logPath: string;
  dispose: () => void;
}

function createFakeGitHubCliFixture(input: {
  remoteUrl: string;
  authStatusSucceeds?: boolean;
  authStatusMode?: "success" | "unauthenticated" | "transient-once";
  hostLogin?: "yes" | "no" | "unsupported";
}): FakeGitHubCliFixture {
  const previousPath = process.env.PATH;
  const previousLog = process.env.GH_TEST_LOG;
  const tempDir = mkdtempSync(join(tmpdir(), "github-service-gh-host-"));
  const repoDir = join(tempDir, "repo");
  const binDir = join(tempDir, "bin");
  const logPath = join(tempDir, "gh.log");
  const authStatusMode =
    input.authStatusMode ?? (input.authStatusSucceeds === true ? "success" : "unauthenticated");
  const authStatusStatePath = join(tempDir, "auth-status-state");
  execFileSync("git", ["init", repoDir], { stdio: "pipe" });
  execFileSync("git", ["-C", repoDir, "remote", "add", "origin", input.remoteUrl], {
    stdio: "pipe",
  });
  mkdirSync(binDir, { recursive: true });
  const ghPath = join(binDir, "gh");
  writeFileSync(
    ghPath,
    `#!/bin/sh
AUTH_STATUS_MODE=${JSON.stringify(authStatusMode)}
AUTH_STATUS_STATE=${JSON.stringify(authStatusStatePath)}
HOST_LOGIN=${JSON.stringify(input.hostLogin ?? "yes")}
printf '%s|%s\\n' "$*" "\${GH_HOST:-}" >> "$GH_TEST_LOG"
if [ "$1" = "--version" ]; then
  echo "gh version test"
  exit 0
fi
if [ "$1" = "auth" ] && [ "$2" = "token" ]; then
  case "$HOST_LOGIN" in
    yes)
      echo "gho_test"
      exit 0
      ;;
    unsupported)
      echo "unknown flag: --hostname" >&2
      exit 1
      ;;
  esac
  echo "no oauth token found for $4" >&2
  exit 1
fi
if [ "$1" = "api" ] && [ "$2" = "--hostname" ] && [ "$5" = "user" ]; then
  case "$AUTH_STATUS_MODE" in
    success)
      exit 0
      ;;
    transient-once)
      if [ ! -f "$AUTH_STATUS_STATE" ]; then
        touch "$AUTH_STATUS_STATE"
        echo "request timed out" >&2
        exit 2
      fi
      exit 0
      ;;
    *)
      echo "gh auth login required" >&2
      exit 1
      ;;
  esac
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  echo '{"number":7,"title":"Add thing","url":"https://github.acme.internal/acme/repo/pull/7","state":"OPEN","baseRefName":"main","headRefName":"feature","labels":[]}'
  exit 0
fi
echo "unexpected gh args: $*" >&2
exit 1
`,
  );
  chmodSync(ghPath, 0o755);
  process.env.PATH = [binDir, previousPath].filter(Boolean).join(delimiter);
  process.env.GH_TEST_LOG = logPath;
  return {
    cwd: repoDir,
    logPath,
    dispose: () => {
      if (previousPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = previousPath;
      }
      if (previousLog === undefined) {
        delete process.env.GH_TEST_LOG;
      } else {
        process.env.GH_TEST_LOG = previousLog;
      }
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

function readFakeGitHubCliLog(logPath: string): string[] {
  return readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean);
}

function pullRequestJson(title: string): string {
  return JSON.stringify({
    number: 123,
    title,
    url: "https://github.com/acme/repo/pull/123",
    state: "OPEN",
    baseRefName: "main",
    headRefName: "feature",
    labels: [{ name: "bug" }],
  });
}

function pullRequestCheckoutTargetJson(): string {
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          number: 526,
          baseRefName: "main",
          headRefName: "main",
          isCrossRepository: true,
          headRepositoryOwner: { login: "therainisme" },
          headRepository: {
            sshUrl: "git@github.com:therainisme/ren.git",
            url: "https://github.com/therainisme/ren",
          },
        },
      },
    },
  });
}

function repoViewJson(): string {
  return JSON.stringify({
    owner: { login: "acme" },
    name: "ren",
    parent: null,
  });
}

describe("ForgeService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("throws instead of classifying a pull request as same-repository when isCrossRepository is missing", async () => {
    const withoutProvenance = JSON.parse(pullRequestCheckoutTargetJson());
    delete withoutProvenance.data.repository.pullRequest.isCrossRepository;
    const runner = createRunner([repoViewJson(), JSON.stringify(withoutProvenance)]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(
      service.getPullRequestCheckoutTarget?.({ cwd: "/repo", number: 526 }),
    ).rejects.toThrow();
  });

  it("throws when isCrossRepository is malformed on a pull request checkout target", async () => {
    const malformed = JSON.parse(pullRequestCheckoutTargetJson());
    malformed.data.repository.pullRequest.isCrossRepository = "yes";
    const runner = createRunner([repoViewJson(), JSON.stringify(malformed)]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(
      service.getPullRequestCheckoutTarget?.({ cwd: "/repo", number: 526 }),
    ).rejects.toThrow();
  });

  it.each([
    ["a same-repository head", { isCrossRepository: false }, { trusted: true }],
    [
      "a deleted fork",
      { isCrossRepository: true, headRepositoryOwner: null, headRepository: null },
      { trusted: false, headRepository: "unknown repository" },
    ],
  ])("declares head trust for %s", async (_name, pullRequest, headTrust) => {
    const response = JSON.parse(pullRequestCheckoutTargetJson());
    Object.assign(response.data.repository.pullRequest, pullRequest);
    const runner = createRunner([repoViewJson(), JSON.stringify(response)]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    const target = await service.getPullRequestCheckoutTarget({ cwd: "/repo", number: 526 });

    expect(target.headTrust).toEqual(headTrust);
  });

  it("loads pull request checkout target details through GraphQL", async () => {
    const runner = createRunner([repoViewJson(), pullRequestCheckoutTargetJson()]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(
      service.getPullRequestCheckoutTarget?.({ cwd: "/repo", number: 526 }),
    ).resolves.toEqual({
      number: 526,
      baseRefName: "main",
      headRefName: "main",
      checkoutRefs: [
        { remoteName: "origin", remoteRef: "refs/pull/526/head" },
        { remoteName: "upstream", remoteRef: "refs/pull/526/head" },
      ],
      headOwnerLogin: "therainisme",
      headRepositorySshUrl: "git@github.com:therainisme/ren.git",
      headRepositoryUrl: "https://github.com/therainisme/ren",
      isCrossRepository: true,
      headRefKind: "branch",
      headTrust: { trusted: false, headRepository: "therainisme/ren" },
    });

    expect(runner.calls).toHaveLength(2);
    expect(runner.calls[0]).toEqual({
      cwd: "/repo",
      args: ["repo", "view", "--json", "owner,name,parent,defaultBranchRef"],
    });
    expect(runner.calls[1]?.cwd).toBe("/repo");
    expect(runner.calls[1]?.args.slice(0, 3)).toEqual(["api", "graphql", "-f"]);
    expect(runner.calls[1]?.args).toContain("owner=acme");
    expect(runner.calls[1]?.args).toContain("name=ren");
    expect(runner.calls[1]?.args).toContain("number=526");
  });

  it("returns cached results for identical calls within the TTL", async () => {
    const runner = createRunner([pullRequestJson("First result")]);
    const service = createGitHubService({
      ttlMs: 1_000,
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    const first = await service.getPullRequest({ cwd: "/repo", number: 123 });
    const second = await service.getPullRequest({ cwd: "/repo", number: 123 });

    expect(first).toEqual(second);
    expect(first.title).toBe("First result");
    expect(runner.calls).toHaveLength(1);
  });

  it("refreshes cached results after the TTL expires", async () => {
    let now = 100;
    const runner = createRunner([
      pullRequestJson("First result"),
      pullRequestJson("Second result"),
    ]);
    const service = createGitHubService({
      ttlMs: 50,
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => now,
    });

    const first = await service.getPullRequest({ cwd: "/repo", number: 123 });
    now = 151;
    const second = await service.getPullRequest({ cwd: "/repo", number: 123 });

    expect(first.title).toBe("First result");
    expect(second.title).toBe("Second result");
    expect(runner.calls).toHaveLength(2);
  });

  it("coalesces concurrent identical calls into one runner invocation", async () => {
    const runner = createDeferredRunner();
    const service = createGitHubService({
      ttlMs: 1_000,
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => null,
      now: () => 100,
    });

    const first = service.getPullRequest({ cwd: "/repo", number: 123 });
    const second = service.getPullRequest({ cwd: "/repo", number: 123 });
    await flushMicrotasks();
    runner.resolveNext(pullRequestJson("Shared result"));

    const shared = {
      number: 123,
      title: "Shared result",
      url: "https://github.com/acme/repo/pull/123",
      state: "OPEN",
      body: null,
      baseRefName: "main",
      headRefName: "feature",
      labels: ["bug"],
      updatedAt: "",
    };
    await expect(Promise.all([first, second])).resolves.toEqual([shared, shared]);
    expect(runner.calls).toHaveLength(1);
  });

  it("invalidates only cache entries matching the requested cwd", async () => {
    const runner = createRunner([
      pullRequestJson("Repo one"),
      pullRequestJson("Repo two"),
      pullRequestJson("Repo one refreshed"),
    ]);
    const service = createGitHubService({
      ttlMs: 1_000,
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await service.getPullRequest({ cwd: "/repo-one", number: 123 });
    await service.getPullRequest({ cwd: "/repo-two", number: 123 });
    service.invalidate({ cwd: "/repo-one" });
    const refreshed = await service.getPullRequest({ cwd: "/repo-one", number: 123 });
    const cached = await service.getPullRequest({ cwd: "/repo-two", number: 123 });

    expect(refreshed.title).toBe("Repo one refreshed");
    expect(cached.title).toBe("Repo two");
    expect(runner.calls).toHaveLength(3);
  });

  it("throws a typed missing-cli error when gh is unavailable", async () => {
    const runner = createRunner([]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => null,
      now: () => 100,
    });

    await expect(service.getPullRequest({ cwd: "/repo", number: 123 })).rejects.toBeInstanceOf(
      GitHubCliMissingError,
    );
    expect(runner.calls).toHaveLength(0);
  });

  it("throws a typed auth error for authentication failures", async () => {
    const service = createGitHubService({
      runner: async () => {
        throw new GitHubCommandError({
          args: ["pr", "view"],
          cwd: "/repo",
          exitCode: 1,
          stderr: "To authenticate, run: gh auth login",
        });
      },
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(service.getPullRequest({ cwd: "/repo", number: 123 })).rejects.toBeInstanceOf(
      GitHubAuthenticationError,
    );
  });

  it("throws a typed command error for non-zero exits", async () => {
    const service = createGitHubService({
      runner: async () => {
        throw new GitHubCommandError({
          args: ["pr", "list"],
          cwd: "/repo",
          exitCode: 2,
          stderr: "GraphQL: unavailable",
        });
      },
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(service.getPullRequest({ cwd: "/repo", number: 123 })).rejects.toMatchObject({
      kind: "command-error",
      exitCode: 2,
      stderr: "GraphQL: unavailable",
    });
  });

  it("throws a typed command error for malformed JSON output", async () => {
    const runner = createRunner(["not-json"]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(service.getPullRequest({ cwd: "/repo", number: 123 })).rejects.toMatchObject({
      kind: "command-error",
      args: [
        "pr",
        "view",
        "123",
        "--json",
        "number,title,url,state,body,labels,baseRefName,headRefName,updatedAt",
      ],
      cwd: "/repo",
      exitCode: null,
      stderr: "gh did not return valid JSON (8 bytes)",
    });
  });

  it("bypasses the warm cache for forced reads", async () => {
    const runner = createRunner([pullRequestJson("First"), pullRequestJson("Forced")]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(service.getPullRequest({ cwd: "/repo", number: 123 })).resolves.toMatchObject({
      title: "First",
    });
    await expect(
      service.getPullRequest({ cwd: "/repo", number: 123, force: true, reason: "test" }),
    ).resolves.toMatchObject({ title: "Forced" });
    expect(runner.calls).toHaveLength(2);
  });

  it("requires a reason for forced reads at runtime", async () => {
    const service = createGitHubService({
      runner: async () => ({ stdout: pullRequestJson("First"), stderr: "" }),
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => 100,
    });

    await expect(
      service.getPullRequest({ cwd: "/repo", number: 123, force: true } as never),
    ).rejects.toThrow("ForgeService forced read requires a reason");
  });

  it("type: force true requires a reason", () => {
    // @ts-expect-error force: true requires reason
    const invalid: ForgeReadOptions = { force: true };
    const valid: ForgeReadOptions = { force: true, reason: "test" };

    expect(invalid.force).toBe(true);
    expect(valid.reason).toBe("test");
  });

  it("routes gh calls to the resolved GitHub Enterprise host via GH_HOST", async () => {
    const runner = createRunner([pullRequestJson("Enterprise")]);
    const service = createGitHubService({
      runner: runner.runner,
      resolveRepoHost: async () => "github.acme.internal",
    });

    await expect(
      service.getPullRequest({ cwd: "/tmp/repo", number: 123 }),
    ).resolves.toMatchObject({ title: "Enterprise" });

    expect(runner.calls[0]?.envOverlay).toMatchObject({ GH_HOST: "github.acme.internal" });
  });

  it.skipIf(isPlatform("win32"))(
    "routes default gh calls to GitHub Enterprise only after host auth succeeds",
    async () => {
      vi.useRealTimers();
      const fixture = createFakeGitHubCliFixture({
        remoteUrl: "https://github.acme.internal/acme/repo.git",
        authStatusSucceeds: true,
      });
      try {
        const service = createGitHubService();

        await expect(
          service.getPullRequest({ cwd: fixture.cwd, number: 7 }),
        ).resolves.toMatchObject({ number: 7 });

        expect(readFakeGitHubCliLog(fixture.logPath)).toEqual(
          expect.arrayContaining([
            "api --hostname github.acme.internal --silent user|",
            "pr view 7 --json number,title,url,state,body,labels,baseRefName,headRefName,updatedAt|github.acme.internal",
          ]),
        );
      } finally {
        fixture.dispose();
      }
    },
  );

  it.skipIf(isPlatform("win32"))(
    "retries GitHub Enterprise host probing after a transient auth-status failure",
    async () => {
      vi.useRealTimers();
      const fixture = createFakeGitHubCliFixture({
        remoteUrl: "https://github.acme.internal/acme/repo.git",
        authStatusMode: "transient-once",
      });
      try {
        const service = createGitHubService();

        await expect(
          service.getPullRequest({ cwd: fixture.cwd, number: 7 }),
        ).rejects.toThrow("Unable to verify GitHub Enterprise host github.acme.internal");

        await expect(
          service.getPullRequest({ cwd: fixture.cwd, number: 7 }),
        ).resolves.toMatchObject({ number: 7 });

        const log = readFakeGitHubCliLog(fixture.logPath);
        expect(
          log.filter((line) => line === "api --hostname github.acme.internal --silent user|"),
        ).toHaveLength(2);
        expect(log).toEqual(
          expect.arrayContaining([
            "pr view 7 --json number,title,url,state,body,labels,baseRefName,headRefName,updatedAt|github.acme.internal",
          ]),
        );
      } finally {
        fixture.dispose();
      }
    },
  );

  it.skipIf(isPlatform("win32"))(
    "fails instead of routing gh calls to github.com for an unauthenticated Enterprise host",
    async () => {
      vi.useRealTimers();
      const fixture = createFakeGitHubCliFixture({
        remoteUrl: "https://github.acme.internal/acme/repo.git",
        authStatusSucceeds: false,
      });
      try {
        const service = createGitHubService();

        // An unauthenticated Enterprise host must fail, not silently proceed
        // against github.com (the default when GH_HOST is unset).
        await expect(
          service.getPullRequest({ cwd: fixture.cwd, number: 7 }),
        ).rejects.toThrow(/authentication failed/i);

        const log = readFakeGitHubCliLog(fixture.logPath);
        // Only the host probe ran. No repository command reached GitHub.
        expect(log.filter((line) => !line.startsWith("--version|"))).toEqual([
          "auth token --hostname github.acme.internal|",
          "api --hostname github.acme.internal --silent user|",
        ]);
      } finally {
        fixture.dispose();
      }
    },
  );

  it.skipIf(isPlatform("win32"))(
    "does not treat a host without a gh login as GitHub Enterprise",
    async () => {
      vi.useRealTimers();
      // Some self-hosted servers answer 200 to any path, including an anonymous /api/v3/user.
      const fixture = createFakeGitHubCliFixture({
        remoteUrl: "https://git.example.test/team/demo.git",
        authStatusSucceeds: true,
        hostLogin: "no",
      });
      try {
        await expect(probeGitHubHost("git.example.test")).resolves.toBe(false);
        const log = readFakeGitHubCliLog(fixture.logPath);
        expect(log.some((line) => line.startsWith("api --hostname "))).toBe(false);
      } finally {
        fixture.dispose();
      }
    },
  );

  it.skipIf(isPlatform("win32"))(
    "keeps probing GitHub Enterprise with a gh that has no auth token command",
    async () => {
      vi.useRealTimers();
      const fixture = createFakeGitHubCliFixture({
        remoteUrl: "https://github.acme.internal/acme/repo.git",
        authStatusSucceeds: true,
        hostLogin: "unsupported",
      });
      try {
        await expect(probeGitHubHost("github.acme.internal")).resolves.toBe(true);
      } finally {
        fixture.dispose();
      }
    },
  );

  it.skipIf(isPlatform("win32"))("does not probe or route github.com through GH_HOST", async () => {
    vi.useRealTimers();
    const fixture = createFakeGitHubCliFixture({
      remoteUrl: "https://github.com/acme/repo.git",
      authStatusSucceeds: false,
    });
    try {
      const service = createGitHubService();

      await expect(
        service.getPullRequest({ cwd: fixture.cwd, number: 7 }),
      ).resolves.toMatchObject({ number: 7 });

      const log = readFakeGitHubCliLog(fixture.logPath);
      expect(log.some((line) => line.startsWith("api --hostname "))).toBe(false);
      expect(log.every((line) => line.endsWith("|"))).toBe(true);
    } finally {
      fixture.dispose();
    }
  });

  it("caches definitive null repo host resolutions", async () => {
    const runner = createRunner([pullRequestJson("One"), pullRequestJson("Two")]);
    let hostResolutions = 0;
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => {
        hostResolutions += 1;
        return null;
      },
    });

    await service.getPullRequest({ cwd: "/repo", number: 1 });
    await service.getPullRequest({ cwd: "/repo", number: 2 });

    expect(hostResolutions).toBe(1);
    expect(runner.calls.every((call) => call.envOverlay?.GH_HOST === undefined)).toBe(true);
  });

  it("re-resolves a null repo host after the TTL expires", async () => {
    const runner = createRunner([pullRequestJson("One"), pullRequestJson("Two")]);
    let hostResolutions = 0;
    let nowMs = 0;
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      now: () => nowMs,
      resolveRepoHost: async () => {
        hostResolutions += 1;
        return hostResolutions === 1 ? null : "ghe.example.com";
      },
    });

    await service.getPullRequest({ cwd: "/repo", number: 1 });
    expect(runner.calls[0]?.envOverlay?.GH_HOST).toBeUndefined();

    nowMs = 60_001;
    await service.getPullRequest({ cwd: "/repo", number: 2 });

    expect(hostResolutions).toBe(2);
    expect(runner.calls[1]?.envOverlay).toMatchObject({ GH_HOST: "ghe.example.com" });
  });

  it("re-resolves the host after invalidation when the remote changes", async () => {
    const runner = createRunner([pullRequestJson("One"), pullRequestJson("Two")]);
    let hostCall = 0;
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => (hostCall++ === 0 ? "host-a.internal" : "host-b.internal"),
    });

    await service.getPullRequest({ cwd: "/repo", number: 1 });
    expect(runner.calls[0]?.envOverlay).toMatchObject({ GH_HOST: "host-a.internal" });

    service.invalidate({ cwd: "/repo" });

    await service.getPullRequest({ cwd: "/repo", number: 1 });
    expect(runner.calls[1]?.envOverlay).toMatchObject({ GH_HOST: "host-b.internal" });
  });
});

it("scopes bare repo view defaults per clone", async () => {
  const repoViewCalls: Array<{ cwd: string; repo: string | null }> = [];
  const graphqlCalls: Array<{ cwd: string; owner: string; name: string }> = [];
  const service = createGitHubService({
    resolveGhPath: async () => "/usr/bin/gh",
    resolveRepoHost: async () => null,
    runner: async (args, options) => {
      if (args[0] === "repo" && args[1] === "view") {
        const explicitRepo = args[2]?.startsWith("--") ? null : (args[2] ?? null);
        repoViewCalls.push({ cwd: options.cwd, repo: explicitRepo });
        // Clone A has gh default set to upstream/widgets; clone B has gh default set to alice/widgets.
        const owner = options.cwd === "/clone-a" ? "upstream" : "alice";
        return {
          stdout: JSON.stringify({ name: "widgets", owner: { login: owner } }),
          stderr: "",
        };
      }
      if (args[0] === "api" && args[1] === "graphql") {
        const ownerArg = args.find((arg) => arg.startsWith("owner=")) ?? "";
        const nameArg = args.find((arg) => arg.startsWith("name=")) ?? "";
        const owner = ownerArg.slice("owner=".length);
        const name = nameArg.slice("name=".length);
        graphqlCalls.push({ cwd: options.cwd, owner, name });
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  number: 42,
                  baseRefName: "main",
                  headRefName: `pr-from-${owner}`,
                  headRepository: {
                    name,
                    url: `https://github.com/${owner}/${name}`,
                    sshUrl: `git@github.com:${owner}/${name}.git`,
                    owner: { login: owner },
                  },
                  headRepositoryOwner: { login: owner },
                  isCrossRepository: false,
                },
              },
            },
          }),
          stderr: "",
        };
      }
      return { stdout: "{}", stderr: "" };
    },
  });

  // Two clones of the same fork (same origin slug) with different gh repo defaults must not collide.
  const targetA = await service.getPullRequestCheckoutTarget({ cwd: "/clone-a", number: 42 });
  const targetB = await service.getPullRequestCheckoutTarget({ cwd: "/clone-b", number: 42 });

  expect(targetA.headOwnerLogin).toBe("upstream");
  expect(targetB.headOwnerLogin).toBe("alice");
  expect(graphqlCalls).toEqual([
    { cwd: "/clone-a", owner: "upstream", name: "widgets" },
    { cwd: "/clone-b", owner: "alice", name: "widgets" },
  ]);

  expect(repoViewCalls.filter((call) => call.repo === null)).toHaveLength(2);
});

it("forwards the resolved gh executablePath to the command runner", async () => {
  const seenExecutablePaths: Array<string | undefined> = [];
  const service = createGitHubService({
    resolveGhPath: async () => "/opt/github-cli/bin/gh",
    resolveRepoHost: async () => null,
    runner: async (_args, options) => {
      seenExecutablePaths.push(options.executablePath);
      return { stdout: pullRequestJson("Second"), stderr: "" };
    },
  });

  await service.getPullRequest({ cwd: "/repo", number: 123 });
  expect(seenExecutablePaths).toEqual(["/opt/github-cli/bin/gh"]);
});

it("re-resolves gh and retries when the previously cached executable disappears", async () => {
  let availablePath = "/first/bin/gh";
  const seenExecutablePaths: Array<string | undefined> = [];
  const service = createGitHubService({
    resolveGhPath: async () => availablePath,
    resolveRepoHost: async () => null,
    runner: async (_args, options) => {
      seenExecutablePaths.push(options.executablePath);
      if (options.executablePath !== availablePath) {
        const error = new Error("spawn ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return { stdout: pullRequestJson("Second"), stderr: "" };
    },
  });

  await service.getPullRequest({ cwd: "/repo", number: 1 });
  availablePath = "/second/bin/gh";
  await expect(service.getPullRequest({ cwd: "/repo", number: 2 })).resolves.toMatchObject({
    title: "Second",
  });

  expect(seenExecutablePaths).toEqual(["/first/bin/gh", "/first/bin/gh", "/second/bin/gh"]);
});
