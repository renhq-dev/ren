import { LRUCache } from "lru-cache";
import { z } from "zod";
import {
  isGitHubHost,
  parseGitHubRemoteIdentity,
  parseGitRemoteLocation,
} from "@ren/protocol/git-remote";
import { isExecutableLaunchFailure } from "../executable-resolution/executable-resolution.js";
import { createGitMetadataReader, type GitMetadataReader } from "../git-metadata/index.js";
import { createRunGitCommand, type RunGitCommand } from "../utils/run-git-command.js";
import {
  describeHeadRepository,
  buildForkLocalBranchName,
  buildPullHeadCheckoutRefs,
} from "../utils/change-request-checkout.js";
import { execCommand } from "../utils/spawn.js";
import { resolveSshHostname } from "../utils/ssh-hostname.js";
import {
  type CachedCliPathResolver,
  CLI_AUTH_PROBE_TIMEOUT_MS,
  createForgeCliPathResolver,
  createForgeCliRunner,
  ForgeAuthenticationError,
  ForgeCliMissingError,
  parseCliJsonOutput,
  runWithResolvedCliPath,
  ForgeCommandError,
  type ForgeCommandFailureParams,
} from "./forge-cli-command.js";
import type {
  ForgeReadOptions,
  ForgeService,
  PullRequestCheckoutTarget,
  PullRequestSummary,
} from "./forge-service.js";

const DEFAULT_GITHUB_CACHE_TTL_MS = 30_000;
const GITHUB_CACHE_MAX_ENTRIES = 1024;
const GITHUB_REPO_VIEW_CACHE_MAX_ENTRIES = 512;
const GITHUB_CWD_CACHE_MAX_ENTRIES = 512;
const GITHUB_ENV = {
  GIT_TERMINAL_PROMPT: "0",
} as const;
// Matches the glab/tea adapters' command timeout so a hung `gh` invocation
// (e.g. a stalled network call) fails the same way across every forge.
const GITHUB_COMMAND_TIMEOUT_MS = 30_000;
const REPO_HOST_NULL_TTL_MS = 60_000;
const GIT_ORIGIN_URL_READ_TIMEOUT_MS = 5_000;
const runGitHubOriginUrlGit = createRunGitCommand("forge:github-origin-url");
const runGitHubRemotesGit = createRunGitCommand("forge:github-remotes");

const LabelSchema = z.object({
  name: z.string().optional(),
});

const GitHubPullRequestSummarySchema = z.object({
  number: z.number(),
  title: z.string().catch(""),
  url: z.string().catch(""),
  state: z.string().catch(""),
  body: z.string().nullable().catch(null),
  baseRefName: z.string().catch(""),
  headRefName: z.string().catch(""),
  labels: z.array(LabelSchema).catch([]),
  updatedAt: z.string().catch(""),
});

const GitHubRepositoryListItemSchema = z.object({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  nameWithOwner: z.string(),
  description: z.string().nullable().optional(),
  isPrivate: z.boolean(),
  updatedAt: z.string(),
  sshUrl: z.string(),
  url: z.string(),
});

const GitHubRepositorySearchItemSchema = z.object({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  fullName: z.string(),
  description: z.string().nullable().optional(),
  isPrivate: z.boolean(),
  updatedAt: z.string(),
  url: z.string(),
});

const GitHubDefaultBranchSchema = z.object({
  defaultBranchRef: z.object({ name: z.string() }).nullish(),
});

const GitHubRepoViewSchema = GitHubDefaultBranchSchema.extend({
  owner: z
    .object({
      login: z.string().optional(),
    })
    .nullable()
    .optional(),
  name: z.string().optional(),
  parent: z
    .object({
      owner: z
        .object({
          login: z.string().optional(),
        })
        .nullable()
        .optional(),
      name: z.string().optional(),
    })
    .nullable()
    .optional(),
});

const PullRequestCheckoutTargetSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z
        .object({
          number: z.number(),
          baseRefName: z.string().catch(""),
          headRefName: z.string().catch(""),
          isCrossRepository: z.boolean(),
          headRepositoryOwner: z
            .object({
              login: z.string().catch(""),
            })
            .nullable()
            .optional(),
          headRepository: z
            .object({
              sshUrl: z.string().nullable().optional(),
              url: z.string().nullable().optional(),
            })
            .nullable()
            .optional(),
        })
        .nullable(),
    }),
  }),
});

const PULL_REQUEST_CHECKOUT_TARGET_QUERY = `
query PullRequestCheckoutTarget($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      baseRefName
      headRefName
      isCrossRepository
      headRepositoryOwner {
        login
      }
      headRepository {
        sshUrl
        url
      }
    }
  }
}`;

interface CacheEntry {
  value: unknown;
  expiresAt: number;
  cwd: string;
}

interface GitHubServiceDependencies {
  runner: GitHubCommandRunner;
  resolveGhPath: CachedCliPathResolver;
  now: () => number;
}

export interface GitHubCommandRunnerOptions {
  cwd: string;
  envOverlay?: Record<string, string>;
  executablePath?: string;
}

export interface GitHubCommandResult {
  stdout: string;
  stderr: string;
}

export type GitHubCommandRunner = (
  args: string[],
  options: GitHubCommandRunnerOptions,
) => Promise<GitHubCommandResult>;

export interface GitHubRepositorySummary {
  id: string;
  name: string;
  nameWithOwner: string;
  description: string | null;
  visibility: "public" | "private" | "internal";
  updatedAt: string;
  cloneUrl: string;
}

export interface SearchGitHubRepositoriesOptions {
  cwd: string;
  query: string;
  limit?: number;
}

export interface GitHubService extends ForgeService {
  searchRepositories(options: SearchGitHubRepositoriesOptions): Promise<GitHubRepositorySummary[]>;
}

export class GitHubCliMissingError extends ForgeCliMissingError {
  constructor() {
    super("GitHub CLI (gh) is not installed or not in PATH");
    this.name = "GitHubCliMissingError";
  }
}

export class GitHubAuthenticationError extends ForgeAuthenticationError {
  constructor(params: { stderr: string }) {
    super("GitHub CLI authentication failed", params);
    this.name = "GitHubAuthenticationError";
  }
}

export class GitHubCommandError extends ForgeCommandError {
  constructor(params: ForgeCommandFailureParams) {
    super({ brand: "GitHub", binary: "gh" }, params);
    this.name = "GitHubCommandError";
  }
}

export class GitHubEnterpriseHostProbeError extends Error {
  readonly host: string;
  override readonly cause: Error;

  constructor(params: { host: string; cause: Error }) {
    super(`Unable to verify GitHub Enterprise host ${params.host}`);
    this.name = "GitHubEnterpriseHostProbeError";
    this.host = params.host;
    this.cause = params.cause;
  }
}

interface CreateGitHubServiceOptions {
  ttlMs?: number;
  runner?: GitHubCommandRunner;
  resolveGhPath?: () => Promise<string | null>;
  now?: () => number;
  resolveRepoHost?: (cwd: string) => Promise<string | null>;
  metadataReader?: GitMetadataReader;
}

interface CachedCwdResolution {
  promise: Promise<string | null>;
  expiresAt: number | null;
}

interface InFlightCacheEntry {
  cwd: string;
  promise: Promise<unknown>;
  force: boolean;
}

export function createGitHubService(options: CreateGitHubServiceOptions = {}): GitHubService {
  const ttlMs = options.ttlMs ?? DEFAULT_GITHUB_CACHE_TTL_MS;
  const deps: GitHubServiceDependencies = {
    runner: options.runner ?? runGhCommand,
    resolveGhPath: createForgeCliPathResolver("gh", options.resolveGhPath),
    now: options.now ?? Date.now,
  };
  const metadataReader = options.metadataReader ?? createGitMetadataReader();
  const ownedMetadataReader = options.metadataReader ? null : metadataReader;
  const runGitHubOriginUrlWithTimeout: RunGitCommand = (args, runOptions) =>
    runGitHubOriginUrlGit(args, {
      ...runOptions,
      timeout: runOptions?.timeout ?? GIT_ORIGIN_URL_READ_TIMEOUT_MS,
    });
  // Shared origin remote URL cache so host lookups never re-spawn `git config`
  // for the same cwd or sibling worktrees.
  const originRemoteUrlByCwd = new LRUCache<string, CachedCwdResolution>({
    max: GITHUB_CWD_CACHE_MAX_ENTRIES,
  });
  // Authoritative host resolutions (an Enterprise host or confirmed github.com)
  // stay cached until invalidate() or a remote URL change. Non-authoritative null
  // results (missing remote, transient git failure, or an injected resolver) expire
  // so `gh auth login --hostname` or a newly added remote is picked up without restart.
  const repoHostByCwd = new LRUCache<string, CachedCwdResolution>({
    max: GITHUB_CWD_CACHE_MAX_ENTRIES,
  });
  const cache = new LRUCache<string, CacheEntry>({ max: GITHUB_CACHE_MAX_ENTRIES });
  const inFlight = new Map<string, InFlightCacheEntry>();
  const repoViewByKey = new LRUCache<
    string,
    { value: z.infer<typeof GitHubRepoViewSchema>; expiresAt: number }
  >({ max: GITHUB_REPO_VIEW_CACHE_MAX_ENTRIES });
  const inFlightRepoViewByKey = new Map<
    string,
    { promise: Promise<z.infer<typeof GitHubRepoViewSchema>>; force: boolean }
  >();

  async function cached<T>(params: {
    cwd: string;
    method: string;
    args: unknown;
    readOptions?: ForgeReadOptions;
    load: () => Promise<T>;
  }): Promise<T> {
    if (params.readOptions?.force && !params.readOptions.reason) {
      throw new Error("ForgeService forced read requires a reason");
    }
    if (params.readOptions?.force) {
      clearCwdResponseCaches(params.cwd);
      clearCwdRemoteIdentityCaches(params.cwd);
    }

    const key = buildCacheKey({
      cwd: params.cwd,
      method: params.method,
      args: params.args,
    });
    const cachedEntry = cache.get(key);
    const now = deps.now();
    if (!params.readOptions?.force && cachedEntry && cachedEntry.expiresAt > now) {
      return cachedEntry.value as T;
    }

    const existing = inFlight.get(key);
    if (existing && (!params.readOptions?.force || existing.force)) {
      return existing.promise as Promise<T>;
    }

    const request = params
      .load()
      .then((value) => {
        if (inFlight.get(key)?.promise === request) {
          cache.set(key, {
            value,
            cwd: params.cwd,
            expiresAt: deps.now() + ttlMs,
          });
        }
        return value;
      })
      .finally(() => {
        if (inFlight.get(key)?.promise === request) {
          inFlight.delete(key);
        }
      });
    inFlight.set(key, {
      cwd: params.cwd,
      promise: request,
      force: params.readOptions?.force === true,
    });
    return request;
  }

  async function readOriginRemoteUrl(input: {
    readonly cwd: string;
    readonly force?: boolean;
  }): Promise<string | null> {
    const force = input.force === true;
    const dirs = await metadataReader.readTopology(input.cwd, {
      runGit: runGitHubOriginUrlWithTimeout,
      force,
    });
    if (!dirs) {
      return null;
    }
    const config = await metadataReader.readConfig(input.cwd, dirs, {
      runGit: runGitHubOriginUrlWithTimeout,
      force,
    });
    return config?.get("remote.origin.url") ?? null;
  }

  function readOriginRemoteUrlCached(cwd: string): Promise<string | null> {
    const cachedUrl = originRemoteUrlByCwd.get(cwd);
    if (cachedUrl && (cachedUrl.expiresAt === null || deps.now() < cachedUrl.expiresAt)) {
      return cachedUrl.promise;
    }
    const entry: CachedCwdResolution = {
      promise: readOriginRemoteUrl({ cwd }).then((remoteUrl) => {
        if (originRemoteUrlByCwd.get(cwd) === entry) {
          if (remoteUrl === null) {
            entry.expiresAt = deps.now() + REPO_HOST_NULL_TTL_MS;
          }
        }
        return remoteUrl;
      }),
      expiresAt: null,
    };
    originRemoteUrlByCwd.set(cwd, entry);
    return entry.promise;
  }

  async function resolveRepoHostInternal(
    cwd: string,
  ): Promise<{ host: string | null; authoritative: boolean }> {
    if (options.resolveRepoHost) {
      const host = await options.resolveRepoHost(cwd);
      return { host, authoritative: host !== null };
    }
    const remoteUrl = await readOriginRemoteUrlCached(cwd);
    if (!remoteUrl) {
      return { host: null, authoritative: false };
    }
    return resolveGitHubEnterpriseHostFromRemoteUrl(remoteUrl);
  }

  function resolveRepoHostCached(cwd: string): Promise<string | null> {
    const cachedHost = repoHostByCwd.get(cwd);
    if (cachedHost && (cachedHost.expiresAt === null || deps.now() < cachedHost.expiresAt)) {
      return cachedHost.promise;
    }
    const pending = resolveRepoHostInternal(cwd)
      .then(({ host, authoritative }) => {
        const current = repoHostByCwd.get(cwd);
        if (current?.promise === pending && !authoritative) {
          current.expiresAt = deps.now() + REPO_HOST_NULL_TTL_MS;
        }
        return host;
      })
      .catch((error: unknown) => {
        if (repoHostByCwd.get(cwd)?.promise === pending) {
          repoHostByCwd.delete(cwd);
        }
        throw error;
      });
    repoHostByCwd.set(cwd, {
      promise: pending,
      expiresAt: null,
    });
    return pending;
  }

  async function run(args: string[], runOptions: GitHubCommandRunnerOptions): Promise<string> {
    const initialGhPath = await deps.resolveGhPath();
    if (!initialGhPath) {
      throw new GitHubCliMissingError();
    }
    // Route every gh invocation to the workspace's host. `gh api`/`graphql`
    // otherwise default to github.com regardless of the resolved repository,
    // which silently queries the wrong server on GitHub Enterprise. GH_HOST is
    // safe even for auto-routing subcommands because it matches the repo's host.
    const host = await resolveRepoHostCached(runOptions.cwd);
    const baseOptions: GitHubCommandRunnerOptions = host
      ? { ...runOptions, envOverlay: { ...runOptions.envOverlay, GH_HOST: host } }
      : runOptions;
    try {
      const result = await runWithResolvedCliPath({
        resolvePath: deps.resolveGhPath,
        createMissingError: () => new GitHubCliMissingError(),
        run: (ghPath) => deps.runner(args, { ...baseOptions, executablePath: ghPath }),
      });
      return result.stdout.trim();
    } catch (error) {
      throw githubCliRunner.normalizeError(error, {
        args,
        cwd: runOptions.cwd,
      });
    }
  }

  async function runGhJson<T>(
    args: string[],
    runOptions: GitHubCommandRunnerOptions,
    schema: z.ZodType<T>,
    emptyFallback: string,
  ): Promise<T> {
    const stdout = await run(args, runOptions);
    return parseGitHubJsonOutput(stdout, schema, {
      args,
      cwd: runOptions.cwd,
      emptyFallback,
    });
  }

  async function readRepoViewCached(input: {
    cwd: string;
    force?: boolean;
  }): Promise<z.infer<typeof GitHubRepoViewSchema>> {
    const host = (await resolveRepoHostCached(input.cwd)) ?? "github.com";
    // `gh repo view` follows per-clone `gh repo set-default`, so keep it scoped to `input.cwd`.
    const key = `${host}\ndefault\n${input.cwd}`;
    const now = deps.now();
    const cachedEntry = repoViewByKey.get(key);
    if (!input.force && cachedEntry && cachedEntry.expiresAt > now) {
      return cachedEntry.value;
    }
    const existing = inFlightRepoViewByKey.get(key);
    if (existing && (!input.force || existing.force)) {
      return existing.promise;
    }
    const request = readGitHubRepoView({ cwd: input.cwd, run })
      .then((value) => {
        if (inFlightRepoViewByKey.get(key)?.promise === request) {
          repoViewByKey.set(key, { value, expiresAt: deps.now() + ttlMs });
        }
        return value;
      })
      .finally(() => {
        if (inFlightRepoViewByKey.get(key)?.promise === request) {
          inFlightRepoViewByKey.delete(key);
        }
      });
    inFlightRepoViewByKey.set(key, { promise: request, force: input.force === true });
    return request;
  }

  async function getRepoViewCached(input: {
    cwd: string;
    force?: boolean;
  }): Promise<z.infer<typeof GitHubRepoViewSchema> | null> {
    try {
      return await readRepoViewCached(input);
    } catch (error) {
      if (
        error instanceof GitHubEnterpriseHostProbeError ||
        error instanceof GitHubCliMissingError ||
        isGitHubAuthenticationError(error)
      ) {
        throw error;
      }
      return null;
    }
  }

  function clearCwdResponseCaches(cwd: string): void {
    const cacheKeysToDelete: string[] = [];
    for (const [key, entry] of cache.entries()) {
      if (entry.cwd === cwd) {
        cacheKeysToDelete.push(key);
      }
    }
    for (const key of cacheKeysToDelete) {
      cache.delete(key);
    }
    for (const [key, entry] of inFlight.entries()) {
      if (entry.cwd === cwd) {
        inFlight.delete(key);
      }
    }
    const defaultSuffix = `\ndefault\n${cwd}`;
    const repoViewKeysToDelete: string[] = [];
    for (const key of repoViewByKey.keys()) {
      if (key.endsWith(defaultSuffix)) {
        repoViewKeysToDelete.push(key);
      }
    }
    for (const key of repoViewKeysToDelete) {
      repoViewByKey.delete(key);
    }
    for (const key of inFlightRepoViewByKey.keys()) {
      if (key.endsWith(defaultSuffix)) {
        inFlightRepoViewByKey.delete(key);
      }
    }
  }

  function clearCwdRemoteIdentityCaches(cwd: string): void {
    originRemoteUrlByCwd.delete(cwd);
    repoHostByCwd.delete(cwd);
  }

  return {
    getPullRequest(input) {
      return cached({
        cwd: input.cwd,
        method: "getPullRequest",
        args: { number: input.number },
        readOptions: input,
        load: async () => {
          const item = await runGhJson(
            [
              "pr",
              "view",
              String(input.number),
              "--json",
              "number,title,url,state,body,labels,baseRefName,headRefName,updatedAt",
            ],
            { cwd: input.cwd },
            GitHubPullRequestSummarySchema,
            "{}",
          );
          return toPullRequestSummary(item);
        },
      });
    },

    async getPullRequestHeadRef(input) {
      const pullRequest = await this.getPullRequest(input);
      return pullRequest.headRefName;
    },

    defaultCheckoutRefs({ changeRequestNumber }) {
      return buildPullHeadCheckoutRefs(changeRequestNumber);
    },

    buildPrLocalBranchName({ headRef, checkoutTarget }) {
      return buildForkLocalBranchName({ headRef, ...checkoutTarget });
    },

    supportsCrossRepoCheckoutWithoutRefs: true,

    getPullRequestCheckoutTarget(input) {
      return cached({
        cwd: input.cwd,
        method: "getPullRequestCheckoutTarget",
        args: { number: input.number },
        readOptions: input,
        load: async () => {
          const repo = await getRepoViewCached({ cwd: input.cwd, force: input.force === true });
          const owner = repo?.owner?.login;
          const name = repo?.name;
          if (!owner || !name) {
            throw new Error("Unable to resolve GitHub repository for pull request checkout");
          }

          const parsed = await runGhJson(
            [
              "api",
              "graphql",
              "-f",
              `query=${PULL_REQUEST_CHECKOUT_TARGET_QUERY}`,
              "-F",
              `owner=${owner}`,
              "-F",
              `name=${name}`,
              "-F",
              `number=${input.number}`,
            ],
            { cwd: input.cwd },
            PullRequestCheckoutTargetSchema,
            "{}",
          );
          const remoteNames = await listRemotesForRepository(input.cwd, `${owner}/${name}`);
          return toPullRequestCheckoutTarget(parsed, remoteNames);
        },
      });
    },

    async searchRepositories(input) {
      const limit = input.limit ?? 20;
      const query = input.query.trim();
      if (query.length === 0) {
        const [stdout, cloneProtocol] = await Promise.all([
          run(
            [
              "repo",
              "list",
              "--json",
              "id,name,nameWithOwner,description,isPrivate,updatedAt,sshUrl,url",
              "--limit",
              String(limit),
            ],
            { cwd: input.cwd },
          ),
          resolveConfiguredCloneProtocol(input.cwd, run),
        ]);
        return parseRepositoryList(stdout, cloneProtocol);
      }

      const searchArgs = [
        "search",
        "repos",
        query,
        "--json",
        "id,name,fullName,description,isPrivate,updatedAt,url",
        "--limit",
        String(limit),
      ];
      const hasVisibilityFilter = /(?:^|\s)-?is:(?:public|private|internal)(?=\s|$)/i.test(query);
      // The general search can hit its limit before returning a single private match.
      const [stdout, privateStdout, cloneProtocol] = await Promise.all([
        run([...searchArgs, "--sort", "updated", "--order", "desc"], { cwd: input.cwd }),
        hasVisibilityFilter
          ? "[]"
          : run([...searchArgs, "--visibility=private"], { cwd: input.cwd }),
        resolveConfiguredCloneProtocol(input.cwd, run),
      ]);
      const repositories = parseRepositorySearch(stdout, cloneProtocol);
      const privateMatches = parseRepositorySearch(privateStdout, cloneProtocol);
      const ranked = new Map(
        [
          ...privateMatches,
          ...repositories.filter((repository) => repository.visibility === "private"),
          ...repositories,
        ].map((repository) => [repository.id, repository]),
      );
      return [...ranked.values()].slice(0, limit);
    },

    invalidate(input) {
      clearCwdResponseCaches(input.cwd);
      // Drop the cached remote and host so a changed remote re-resolves GH_HOST
      // instead of reusing a stale one.
      clearCwdRemoteIdentityCaches(input.cwd);
    },

    dispose() {
      cache.clear();
      repoViewByKey.clear();
      originRemoteUrlByCwd.clear();
      repoHostByCwd.clear();
      ownedMetadataReader?.clear();
    },
  };
}

/**
 * Detect whether a self-hosted host is GitHub Enterprise Server by asking the
 * local gh CLI whether it is already authenticated to that exact hostname.
 * Cloud github.com short-circuits via the registry's host match before this runs.
 */
export async function probeGitHubHost(host: string): Promise<boolean> {
  try {
    return await probeGitHubHostAuthentication(host);
  } catch {
    return false;
  }
}

// gh api uses the active login, just like the repository commands it gates.
function githubHostAuthArgs(host: string): string[] {
  return ["api", "--hostname", host, "--silent", "user"];
}

async function probeGitHubHostAuthentication(host: string): Promise<boolean> {
  return runWithResolvedCliPath({
    resolvePath: createForgeCliPathResolver("gh"),
    createMissingError: () => new GitHubCliMissingError(),
    run: async (ghPath) => {
      // Without a login for the host, gh api sends the request anonymously, and a server that
      // answers 200 to every path would pass as GitHub Enterprise.
      if (!(await hasGitHubHostLogin(ghPath, host))) {
        return false;
      }

      const args = githubHostAuthArgs(host);
      try {
        await execCommand(ghPath, args, {
          envOverlay: { ...GITHUB_ENV, GH_PROMPT_DISABLED: "1" },
          timeout: CLI_AUTH_PROBE_TIMEOUT_MS,
          killSignal: "SIGKILL",
        });
        return true;
      } catch (error) {
        if (isExecutableLaunchFailure(error)) {
          throw error;
        }
        const normalized = githubCliRunner.normalizeError(error, {
          args,
          cwd: process.cwd(),
          timeoutMs: CLI_AUTH_PROBE_TIMEOUT_MS,
        });
        if (isGitHubAuthenticationError(normalized)) {
          return false;
        }
        throw new GitHubEnterpriseHostProbeError({ host, cause: normalized });
      }
    },
  });
}

async function hasGitHubHostLogin(ghPath: string, host: string): Promise<boolean> {
  const args = ["auth", "token", "--hostname", host];
  try {
    await execCommand(ghPath, args, {
      envOverlay: { ...GITHUB_ENV, GH_PROMPT_DISABLED: "1" },
      timeout: CLI_AUTH_PROBE_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    return true;
  } catch (error) {
    if (isExecutableLaunchFailure(error)) {
      throw error;
    }
    const stderr = String((error as { stderr?: unknown }).stderr ?? "");
    if (/no oauth token/i.test(stderr)) return false;
    // gh before 2.17 has no `auth token`, so only the API probe below can decide.
    if (/unknown (command|flag)/i.test(stderr)) return true;
    throw new GitHubEnterpriseHostProbeError({
      host,
      cause: githubCliRunner.normalizeError(error, {
        args,
        cwd: process.cwd(),
        timeoutMs: CLI_AUTH_PROBE_TIMEOUT_MS,
      }),
    });
  }
}

const githubCliRunner = createForgeCliRunner({
  binary: "gh",
  envOverlay: GITHUB_ENV,
  timeoutMs: GITHUB_COMMAND_TIMEOUT_MS,
  isAuthFailureText,
  errorClasses: {
    isAlreadyClassified: (candidate) =>
      candidate instanceof GitHubAuthenticationError || candidate instanceof GitHubCliMissingError,
    isCommandError: (candidate): candidate is GitHubCommandError =>
      candidate instanceof GitHubCommandError,
    createAuthError: (stderr) => new GitHubAuthenticationError({ stderr }),
    createMissingError: () => new GitHubCliMissingError(),
    createCommandError: (params) => new GitHubCommandError(params),
  },
});

async function runGhCommand(
  args: string[],
  options: GitHubCommandRunnerOptions,
): Promise<GitHubCommandResult> {
  return githubCliRunner.run(args, options);
}

function buildCacheKey(params: { cwd: string; method: string; args: unknown }): string {
  return `${params.cwd}:${params.method}:${stableStringify(params.args)}`;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
  const sorted: Record<string, unknown> = {};
  for (const [key, entryValue] of entries) {
    sorted[key] = sortJsonValue(entryValue);
  }
  return sorted;
}

function parseGitHubJsonOutput<T>(
  stdout: string,
  schema: z.ZodType<T>,
  context: { args: string[]; cwd: string; emptyFallback: string },
): T {
  return parseCliJsonOutput({
    commandName: "gh",
    args: context.args,
    cwd: context.cwd,
    stdout: stdout || context.emptyFallback,
    schema,
    createCommandError: (params) => new GitHubCommandError(params),
  });
}

function isGitHubAuthenticationError(error: unknown): error is GitHubAuthenticationError {
  return error instanceof GitHubAuthenticationError;
}

function isAuthFailureText(text: string): boolean {
  const normalized = text.toLowerCase();
  return (
    normalized.includes("gh auth login") ||
    normalized.includes("not logged into any github hosts") ||
    normalized.includes("authentication failed") ||
    normalized.includes("authentication required") ||
    normalized.includes("bad credentials") ||
    normalized.includes("http 401")
  );
}

async function listRemotesForRepository(cwd: string, repo: string): Promise<string[]> {
  let stdout: string;
  try {
    ({ stdout } = await runGitHubRemotesGit(["config", "--get-regexp", "^remote\\..+\\.url$"], {
      cwd,
      envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
      timeout: GIT_ORIGIN_URL_READ_TIMEOUT_MS,
      acceptExitCodes: [0, 1],
    }));
  } catch {
    return [];
  }
  const wanted = repo.toLowerCase();
  const remoteNames: string[] = [];
  for (const line of stdout.split("\n")) {
    const [key, url] = line.trim().split(/\s+/u);
    if (!key || !url) continue;
    const location = parseGitRemoteLocation(url);
    const remoteRepo = location ? parseGitHubRemoteIdentity(location.path)?.repo : undefined;
    if (remoteRepo?.toLowerCase() === wanted) {
      remoteNames.push(key.slice("remote.".length, -".url".length));
    }
  }
  return remoteNames;
}

interface GitHubRepoViewOptions {
  cwd: string;
  run: (args: string[], options: GitHubCommandRunnerOptions) => Promise<string>;
}

async function readGitHubRepoView(
  options: GitHubRepoViewOptions,
): Promise<z.infer<typeof GitHubRepoViewSchema>> {
  const args = ["repo", "view", "--json", "owner,name,parent,defaultBranchRef"];
  const stdout = await options.run(args, {
    cwd: options.cwd,
  });
  return parseGitHubJsonOutput(stdout, GitHubRepoViewSchema, {
    args,
    cwd: options.cwd,
    emptyFallback: "{}",
  });
}

type GitHubCloneProtocol = "https" | "ssh";

async function resolveConfiguredCloneProtocol(
  cwd: string,
  run: (args: string[], options: GitHubCommandRunnerOptions) => Promise<string>,
): Promise<GitHubCloneProtocol> {
  try {
    const protocol = (
      await run(["config", "get", "git_protocol", "--host", "github.com"], {
        cwd,
      })
    )
      .trim()
      .toLowerCase();
    return protocol === "ssh" ? "ssh" : "https";
  } catch (error) {
    if (error instanceof GitHubCommandError) {
      return "https";
    }
    throw error;
  }
}

function parseRepositoryList(
  stdout: string,
  cloneProtocol: GitHubCloneProtocol,
): GitHubRepositorySummary[] {
  const parsed = z.array(GitHubRepositoryListItemSchema).parse(JSON.parse(stdout || "[]"));
  return parsed.map((repository) =>
    normalizeRepositorySummary({
      ...repository,
      nameWithOwner: repository.nameWithOwner,
      cloneUrl: cloneProtocol === "ssh" ? repository.sshUrl : repository.url,
    }),
  );
}

function parseRepositorySearch(
  stdout: string,
  cloneProtocol: GitHubCloneProtocol,
): GitHubRepositorySummary[] {
  const parsed = z.array(GitHubRepositorySearchItemSchema).parse(JSON.parse(stdout || "[]"));
  return parsed.map((repository) =>
    normalizeRepositorySummary({
      ...repository,
      nameWithOwner: repository.fullName,
      cloneUrl:
        cloneProtocol === "ssh" ? `git@github.com:${repository.fullName}.git` : repository.url,
    }),
  );
}

function normalizeRepositorySummary(repository: {
  id: string | number;
  name: string;
  nameWithOwner: string;
  description?: string | null;
  isPrivate: boolean;
  updatedAt: string;
  cloneUrl: string;
}): GitHubRepositorySummary {
  const nameWithOwner = repository.nameWithOwner.trim();
  if (!nameWithOwner.includes("/")) {
    throw new Error(`GitHub repository is missing owner identity: ${nameWithOwner}`);
  }
  return {
    id: String(repository.id).trim(),
    name: repository.name.trim(),
    nameWithOwner,
    description: repository.description ?? null,
    // We query isPrivate, not visibility: `gh repo list --json visibility` is unsupported before
    // gh 2.28 (Debian Bookworm ships 2.23), while isPrivate works on every version. The wire schema
    // requires the visibility enum, so old clients still get a value they can parse.
    visibility: repository.isPrivate ? "private" : "public",
    updatedAt: repository.updatedAt,
    cloneUrl: repository.cloneUrl.trim(),
  };
}

// A fork has its own pull request numbers, so the pull request ref is fetched only from the
// remotes that point at the repository it was looked up in. Without such a remote, origin
// and then upstream are tried.
function toPullRequestCheckoutTarget(
  parsed: z.infer<typeof PullRequestCheckoutTargetSchema>,
  repositoryRemoteNames: string[],
): PullRequestCheckoutTarget {
  const pullRequest = parsed.data.repository.pullRequest;
  if (!pullRequest) {
    throw new Error("Pull request not found");
  }
  const remoteNames =
    repositoryRemoteNames.length > 0 ? repositoryRemoteNames : ["origin", "upstream"];
  const headRepository = {
    headOwnerLogin: pullRequest.headRepositoryOwner?.login || null,
    headRepositorySshUrl: pullRequest.headRepository?.sshUrl || null,
    headRepositoryUrl: pullRequest.headRepository?.url || null,
  };
  return {
    number: pullRequest.number,
    baseRefName: pullRequest.baseRefName,
    headRefName: pullRequest.headRefName,
    checkoutRefs: remoteNames.map((remoteName) => ({
      remoteName,
      remoteRef: `refs/pull/${pullRequest.number}/head`,
    })),
    ...headRepository,
    isCrossRepository: pullRequest.isCrossRepository,
    headRefKind: "branch",
    headTrust: pullRequest.isCrossRepository
      ? { trusted: false, headRepository: describeHeadRepository(headRepository) }
      : { trusted: true },
  };
}

function toPullRequestSummary(
  item: z.infer<typeof GitHubPullRequestSummarySchema>,
): PullRequestSummary {
  return {
    number: item.number,
    title: item.title,
    url: item.url,
    state: item.state,
    body: item.body,
    baseRefName: item.baseRefName,
    headRefName: item.headRefName,
    labels: item.labels.map((label) => label.name ?? "").filter((name) => name.length > 0),
    updatedAt: item.updatedAt,
  };
}

async function resolveGitHubEnterpriseHostFromRemoteUrl(
  remoteUrl: string,
): Promise<{ host: string | null; authoritative: boolean }> {
  const location = parseGitRemoteLocation(remoteUrl);
  if (!location) {
    return { host: null, authoritative: false };
  }
  let host = location.host;
  if (!isGitHubHost(host) && (location.transport === "scp" || location.transport === "ssh")) {
    // An SSH alias (Host github-work → HostName ghe.acme.com) must be resolved
    // before probing/routing, or gh would be pointed at the alias name.
    host = (await resolveSshHostname(host)) ?? host;
  }
  // github.com (including via ssh alias) needs no GH_HOST — gh defaults there.
  // Only a self-hosted/Enterprise host must be passed explicitly.
  if (isGitHubHost(host)) {
    return { host: null, authoritative: true };
  }
  if (await probeGitHubHostAuthentication(host)) {
    return { host, authoritative: true };
  }
  // A non-cloud (Enterprise) host that isn't authenticated must NOT resolve to
  // "no host": that would let gh default to github.com and silently query the
  // wrong server for a GHES workspace. Surface the auth gap instead, so read
  // paths (and authState) report unauthenticated rather than hitting github.com.
  throw new GitHubAuthenticationError({
    stderr: `GitHub CLI is not authenticated for host ${host}`,
  });
}
