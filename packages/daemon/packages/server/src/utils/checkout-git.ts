import {
  resolveBaseRefInput,
  resolveBranchComparisonBaseRef,
  resolveCheckoutBase,
  resolveRepositoryDefaultBranch,
  resolveTrackedBaseRef,
  selectComparisonBaseRefInput,
  type CheckoutBaseBranch,
} from "./worktree-base-ref.js";
import { resolve, dirname, basename } from "path";
import { readSlice } from "@ren/plugin/internal/file-io";
import pLimit from "p-limit";
import {
  open as openFile,
  readFile,
  stat as statFile,
  mkdtemp,
  copyFile,
  utimes,
  realpath,
  rm,
} from "fs/promises";
import { tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { TTLCache } from "@isaacs/ttlcache";
import type { CheckoutCommit, CheckoutCommitFile } from "@ren/protocol/messages";
import type { Logger } from "pino";
import {
  createGitMetadataReader,
  hasGitConfigFileEnvOverride,
  hasLegacyGitRemotesDir,
  parseObjectId,
  readGitConfigSnapshot,
  readRebaseHeadBranch,
  readValidatedRefOid,
  type GitConfigSnapshot,
  type GitMetadataReader,
  type RepoRefsSnapshot,
  type ResolvedHeadState,
  type ValidatedGitDirs,
} from "../git-metadata/index.js";
import type { CheckoutReadSession } from "./checkout-read-session.js";
import {
  areEquivalentPaths,
  getRealpathAwareRelativePathAsync,
  isRealpathInsideRootAsync,
  normalizePathForComparison,
} from "./path.js";
import {
  withManagedGitDiscoveryCeiling,
  resolveManagedWorkspaceScopeAsync,
} from "./managed-workspace.js";
import { parseGitRevParsePath, resolveGitRevParsePath } from "./git-rev-parse-path.js";
import {
  type GitStatusPorcelainV2,
  type GitWorktreeDirtyState,
  readGitStatusPorcelainV2,
  readGitWorktreeDirtyState,
} from "./git-status-v2.js";
import { runGitCommand, runGitWithLiteralPaths, type RunGitCommand } from "./run-git-command.js";
import { runGitRepositoryOperation } from "./git-repository-queue.js";
import {
  isRenOwnedWorktreeCwd,
  readWorktreeRegistration,
  resolveRenWorktreesBaseRoot,
} from "./worktree.js";
import {
  branchNameFromRef,
  findRenWorktreeRootForCwd,
  hasRenWorktreeMetadata,
  type RenWorktreeMetadata,
  readRenWorktreeMetadata,
  rebindRenWorktreeChangeRequestHint,
  setRenWorktreeBaseRef,
  isMainCheckoutRoot,
} from "./worktree-metadata.js";
const READ_ONLY_GIT_ENV = {
  GIT_OPTIONAL_LOCKS: "0",
  LC_ALL: "C",
} as const;

/**
 * Why a git mutation is forcing a workspace snapshot refresh. Shared between the
 * Session shell (which owns the refresh primitive) and the checkout subsystem
 * (which triggers most of these reasons after a write).
 */
export type GitMutationRefreshReason = "rename-branch" | "create-worktree";
const DEFAULT_SHORTSTAT_CACHE_TTL_MS = 15_000;
const SHORTSTAT_CACHE_MAX = 1_000;
let shortstatCacheTtlMs = DEFAULT_SHORTSTAT_CACHE_TTL_MS;
let shortstatCache = createShortstatCache(shortstatCacheTtlMs);
const shortstatInFlight = new Map<string, Promise<CachedShortstatEntry>>();

export interface KnownMergeBase {
  readonly mergeBaseOid: string;
  readonly headOid: string | null;
  readonly comparisonRef: string;
  readonly comparisonBaseOid: string | null;
}

interface CheckoutReadCacheOptions {
  force?: boolean;
  reason?: string;
  /**
   * When known from a fresh `git status --porcelain=v2` read for the same refresh,
   * `false` lets `getCheckoutShortstat` skip `git ls-files --others`.
   */
  hasUntracked?: boolean | Promise<boolean | undefined>;
  /**
   * When known from a fresh `git status --porcelain=v2` read for the same refresh,
   * `false` combined with `mergeBase === headOid` lets `getCheckoutShortstat` skip
   * `git diff --shortstat` and `git ls-files --others` (`null` shortstat).
   */
  isDirty?: boolean | Promise<boolean | undefined>;
}

interface CachedShortstatEntry {
  shortstat: CheckoutShortstat | null;
  mergeBase: KnownMergeBase | null;
}

function createShortstatCache(ttlMs: number) {
  return new TTLCache<string, CachedShortstatEntry>({
    ttl: ttlMs,
    max: SHORTSTAT_CACHE_MAX,
    checkAgeOnGet: true,
  });
}

function getShortstatCacheKey(cwd: string): string {
  return resolve(cwd);
}

export function __resetCheckoutShortstatCacheForTests(): void {
  shortstatCache.clear();
  shortstatCache.cancelTimer();
  shortstatCacheTtlMs = DEFAULT_SHORTSTAT_CACHE_TTL_MS;
  shortstatCache = createShortstatCache(shortstatCacheTtlMs);
  shortstatInFlight.clear();
}

export function __setCheckoutShortstatCacheTtlForTests(ttlMs: number): void {
  shortstatCache.clear();
  shortstatCache.cancelTimer();
  shortstatCacheTtlMs = ttlMs;
  shortstatCache = createShortstatCache(ttlMs);
  shortstatInFlight.clear();
}

function normalizeBranchSuggestionName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  let normalized = trimmed;
  if (normalized.startsWith("refs/heads/")) {
    normalized = normalized.slice("refs/heads/".length);
  } else if (normalized.startsWith("refs/remotes/")) {
    normalized = normalized.slice("refs/remotes/".length);
  }

  if (normalized.startsWith("origin/")) {
    normalized = normalized.slice("origin/".length);
  }

  if (!normalized || normalized === "HEAD" || normalized === "origin") {
    return null;
  }

  return normalized;
}

interface GitRef {
  name: string;
  committerDate: number;
  oid: string;
  upstream?: string;
  upstreamTrack?: string;
}

export interface BranchSuggestion {
  name: string;
  committerDate: number;
  hasLocal: boolean;
  hasRemote: boolean;
  localAhead?: number;
  localBehind?: number;
}

const UPSTREAM_TRACK_RE = /^(?:ahead (\d+)(?:, behind (\d+))?|behind (\d+))$/;

function parseUpstreamTrackAheadBehind(track: string): AheadBehind | null {
  const match = UPSTREAM_TRACK_RE.exec(track);
  if (!match) {
    return null;
  }
  if (match[1] !== undefined) {
    return {
      ahead: Number.parseInt(match[1], 10),
      behind: match[2] !== undefined ? Number.parseInt(match[2], 10) : 0,
    };
  }
  if (match[3] !== undefined) {
    return {
      ahead: 0,
      behind: Number.parseInt(match[3], 10),
    };
  }
  return null;
}

async function streamGitRefs(
  cwd: string,
  refPrefixes: readonly string[],
  includeUpstream: boolean,
  onRef: (ref: GitRef) => void,
): Promise<void> {
  const format = includeUpstream
    ? "%(refname)%00%(committerdate:unix)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)"
    : "%(refname)%00%(committerdate:unix)%00%(objectname)";
  const decoder = new StringDecoder("utf8");
  let pending = "";

  const emitLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line) return;
    const parts = line.split("\0");
    const name = parts[0];
    const dateStr = parts[1];
    const oid = parts[2];
    if (!name || !oid) return;
    if (includeUpstream) {
      onRef({
        name,
        committerDate: Number(dateStr) || 0,
        oid,
        upstream: parts[3] ?? "",
        upstreamTrack: parts[4] ?? "",
      });
    } else {
      onRef({
        name,
        committerDate: Number(dateStr) || 0,
        oid,
      });
    }
  };

  const consumeText = (text: string) => {
    if (!text) return;
    let newlineIndex = text.indexOf("\n");
    if (newlineIndex === -1) {
      pending += text;
      return;
    }
    emitLine(pending + text.slice(0, newlineIndex));
    pending = "";
    let start = newlineIndex + 1;
    while ((newlineIndex = text.indexOf("\n", start)) !== -1) {
      emitLine(text.slice(start, newlineIndex));
      start = newlineIndex + 1;
    }
    if (start < text.length) {
      pending = text.slice(start);
    }
  };

  try {
    const result = await runGitCommand(
      ["for-each-ref", "--sort=-committerdate", `--format=${format}`, ...refPrefixes],
      {
        cwd,
        envOverlay: READ_ONLY_GIT_ENV,
        onStdoutChunk: (chunk) => consumeText(decoder.write(chunk)),
      },
    );
    if (result.truncated) {
      throw new Error("Git ref listing was truncated before completion.");
    }
  } catch (error) {
    if (isNotGitRepositoryError(error)) {
      throw new NotGitRepoError(cwd);
    }
    await requireGitRepo(cwd);
    throw error;
  }

  const tail = pending + decoder.end();
  if (tail) {
    emitLine(tail);
  }
}

interface BranchSuggestionMeta {
  committerDate: number;
  hasLocal: boolean;
  hasRemote: boolean;
  localOid?: string;
  remoteOid?: string;
  originTrack?: string;
}

function sortBranchSuggestions(
  branchNames: string[],
  branchMeta: Map<string, BranchSuggestionMeta>,
  query: string,
): string[] {
  const normalizedQuery = query.trim().toLowerCase();
  const hasQuery = normalizedQuery.length > 0;
  return branchNames.sort((a, b) => {
    if (hasQuery) {
      const aPrefix = a.toLowerCase().startsWith(normalizedQuery);
      const bPrefix = b.toLowerCase().startsWith(normalizedQuery);
      if (aPrefix !== bPrefix) {
        return aPrefix ? -1 : 1;
      }
    }

    const aMeta = branchMeta.get(a);
    const bMeta = branchMeta.get(b);
    const aDate = aMeta?.committerDate ?? 0;
    const bDate = bMeta?.committerDate ?? 0;
    if (aDate !== bDate) {
      return bDate - aDate;
    }

    return a.localeCompare(b);
  });
}

export async function listBranchSuggestions(
  cwd: string,
  options: { query?: string; limit?: number; refMode?: "exact" } = {},
): Promise<BranchSuggestion[]> {
  const requestedLimit = options.limit ?? 50;
  const limit = Math.max(1, Math.min(200, requestedLimit));
  const rawQuery = options.query?.trim().toLowerCase() ?? "";
  const query = normalizeBranchSuggestionName(rawQuery) ?? rawQuery;

  if (options.refMode === "exact") {
    const branches: GitRef[] = [];
    await streamGitRefs(cwd, ["refs/heads/", "refs/remotes/"], false, (ref) => {
      if (!ref.name.endsWith("/HEAD") && ref.name.toLowerCase().includes(rawQuery)) {
        branches.push(ref);
      }
    });
    branches.sort((a, b) => b.committerDate - a.committerDate || a.name.localeCompare(b.name));
    return branches.slice(0, limit).map((ref) => ({
      name: ref.name,
      committerDate: ref.committerDate,
      hasLocal: ref.name.startsWith("refs/heads/"),
      hasRemote: ref.name.startsWith("refs/remotes/"),
    }));
  }

  const branchMeta = new Map<string, BranchSuggestionMeta>();
  await streamGitRefs(cwd, ["refs/heads/", "refs/remotes/origin/"], true, (ref) => {
    if (ref.name.startsWith("refs/heads/")) {
      const normalized = normalizeBranchSuggestionName(ref.name);
      if (!normalized || (query && !normalized.toLowerCase().includes(query))) return;
      const existing = branchMeta.get(normalized);
      const originTrack =
        ref.name === `refs/heads/${normalized}` &&
        ref.upstream === `refs/remotes/origin/${normalized}`
          ? ref.upstreamTrack
          : undefined;
      branchMeta.set(normalized, {
        hasLocal: true,
        hasRemote: existing?.hasRemote ?? false,
        localOid: ref.oid,
        ...(existing?.remoteOid ? { remoteOid: existing.remoteOid } : {}),
        ...(originTrack !== undefined ? { originTrack } : {}),
        committerDate: Math.max(ref.committerDate, existing?.committerDate ?? 0),
      });
    } else if (ref.name.startsWith("refs/remotes/origin/")) {
      const normalized = normalizeBranchSuggestionName(ref.name);
      if (!normalized || (query && !normalized.toLowerCase().includes(query))) return;
      const existing = branchMeta.get(normalized);
      if (!existing) {
        branchMeta.set(normalized, {
          hasLocal: false,
          hasRemote: true,
          remoteOid: ref.oid,
          committerDate: ref.committerDate,
        });
      } else {
        branchMeta.set(normalized, {
          ...existing,
          hasRemote: true,
          remoteOid: ref.oid,
          committerDate: Math.max(ref.committerDate, existing.committerDate),
        });
      }
    }
  });

  const filteredNames = Array.from(branchMeta.keys());
  if (filteredNames.length === 0) {
    return [];
  }

  const ordered = sortBranchSuggestions(filteredNames, branchMeta, query).slice(0, limit);
  const suggestions: BranchSuggestion[] = new Array(ordered.length);
  const fallbackEntries: Array<{ name: string; suggestion: BranchSuggestion }> = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const name = ordered[i]!;
    const meta = branchMeta.get(name);
    const suggestion: BranchSuggestion = {
      name,
      committerDate: meta?.committerDate ?? 0,
      hasLocal: meta?.hasLocal ?? false,
      hasRemote: meta?.hasRemote ?? false,
    };
    suggestions[i] = suggestion;
    if (!suggestion.hasLocal || !suggestion.hasRemote) {
      continue;
    }
    if (meta?.localOid && meta.localOid === meta.remoteOid) {
      suggestion.localAhead = 0;
      suggestion.localBehind = 0;
      continue;
    }
    const parsedTrack =
      meta?.originTrack !== undefined ? parseUpstreamTrackAheadBehind(meta.originTrack) : null;
    if (parsedTrack) {
      suggestion.localAhead = parsedTrack.ahead;
      suggestion.localBehind = parsedTrack.behind;
      continue;
    }

    fallbackEntries.push({ name, suggestion });
  }

  if (fallbackEntries.length > 0) {
    const revListLimit = pLimit(8);
    await revListLimit.map(fallbackEntries, async ({ name, suggestion }) => {
      try {
        const { stdout } = await runGitCommand(
          [
            "rev-list",
            "--left-right",
            "--count",
            `refs/heads/${name}...refs/remotes/origin/${name}`,
          ],
          { cwd, envOverlay: READ_ONLY_GIT_ENV },
        );
        const [localAhead, localBehind] = stdout.trim().split(/\s+/).map(Number);
        if (Number.isFinite(localAhead) && Number.isFinite(localBehind)) {
          suggestion.localAhead = localAhead;
          suggestion.localBehind = localBehind;
        }
      } catch {
        return;
      }
    });
  }
  return suggestions;
}

async function tryResolveMergeBase(cwd: string, baseRef: string): Promise<string | null> {
  try {
    const { stdout } = await runGitCommand(["merge-base", baseRef, "HEAD"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
    const sha = stdout.trim();
    return sha.length > 0 ? sha : null;
  } catch {
    return null;
  }
}

type FileStat = { additions: number; deletions: number; isBinary: boolean } | null;

// Parsed patches need a stable wire format regardless of terminal presentation settings.
// Both `--no-ext-diff` and `--no-textconv` also keep repository config from launching commands.
export function buildGitPatchArgs(command: "diff" | "show", extra: string[]): string[] {
  return [
    "-c",
    "diff.suppressBlankEmpty=false",
    command,
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    ...extra,
  ];
} // 2MB
const TRACKED_DIFF_BATCH_SIZE = 64;

// With -z, a rename has an empty path in the counts field followed by the old
// and new paths as separate NUL fields. Every other path is stored verbatim.
function readNumstatEntry(
  field: string,
  fields: Iterator<string, undefined>,
): { path: string; stat: FileStat } | null {
  const parts = field.split("\t");
  if (parts.length < 3) return null;
  let path = parts.slice(2).join("\t");
  if (!path) {
    fields.next();
    path = fields.next().value ?? "";
    if (!path) return null;
  }
  if (parts[0] === "-" || parts[1] === "-") {
    return { path, stat: { additions: 0, deletions: 0, isBinary: true } };
  }
  const additions = Number.parseInt(parts[0], 10);
  const deletions = Number.parseInt(parts[1], 10);
  const stat =
    Number.isNaN(additions) || Number.isNaN(deletions)
      ? null
      : { additions, deletions, isBinary: false };
  return { path, stat };
}

export class NotGitRepoError extends Error {
  readonly cwd: string;
  readonly code = "NOT_GIT_REPO";

  constructor(cwd: string) {
    super(`Not a git repository: ${cwd}`);
    this.name = "NotGitRepoError";
    this.cwd = cwd;
  }
}

export interface AheadBehind {
  ahead: number;
  behind: number;
}

export interface CheckoutStatus {
  isGit: false;
}

export interface CheckoutStatusGitNonRen {
  isGit: true;
  repoRoot: string;
  mainRepoRoot: string | null;
  currentBranch: string | null;
  isDirty: boolean;
  baseRef: string | null;
  baseRefExact?: string | null;
  comparisonBaseRef?: string | null;
  // What a worktree created from this repository starts from when no base is named.
  defaultBaseRef: string | null;
  baseRefBranch: CheckoutBaseBranch | null;
  aheadBehind: AheadBehind | null;
  // Remote-tracking ref for currentBranch, e.g. "refs/remotes/origin/main". Null when the
  // branch has no upstream or git could not resolve it. aheadOfOrigin/behindOfOrigin are
  // measured against exactly this ref.
  upstreamRef: string | null;
  aheadOfOrigin: number | null;
  behindOfOrigin: number | null;
  upstreamState: UpstreamState;
  // Whether origin is configured. Pull and Push do not need it; see pullRemote and pushRemote.
  hasRemote: boolean;
  // The remote Pull fetches currentBranch from, as git names it: the remote of the branch's
  // configured upstream, or "." when the upstream is a local branch. Null without an upstream.
  pullRemote: string | null;
  // The remote Push sends currentBranch to, resolved as pushCurrentBranch resolves it. Null when
  // Push has nowhere to send the branch.
  pushRemote: string | null;
  firstPushRemote: string | null;
  worktreeRelativeCwd: string | null;
  remoteUrl: string | null;
  isRenOwnedWorktree: false;
}

export interface CheckoutStatusGitRen {
  isGit: true;
  repoRoot: string;
  mainRepoRoot: string;
  currentBranch: string | null;
  isDirty: boolean;
  baseRef: string;
  baseRefExact?: string | null;
  comparisonBaseRef?: string | null;
  defaultBaseRef: string | null;
  baseRefBranch: CheckoutBaseBranch | null;
  aheadBehind: AheadBehind | null;
  upstreamRef: string | null;
  aheadOfOrigin: number | null;
  behindOfOrigin: number | null;
  upstreamState: UpstreamState;
  hasRemote: boolean;
  pullRemote: string | null;
  pushRemote: string | null;
  firstPushRemote: string | null;
  worktreeRelativeCwd: string | null;
  remoteUrl: string | null;
  isRenOwnedWorktree: true;
}

export type CheckoutStatusGit = CheckoutStatusGitNonRen | CheckoutStatusGitRen;

export async function isValidGitBranchName(cwd: string, branchName: string): Promise<boolean> {
  if (branchName.includes("@{") || branchName.includes("\0")) return false;
  const result = await runGitCommand(["check-ref-format", "--branch", branchName], {
    cwd,
    timeout: 30_000,
    acceptExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0;
}

export type CheckoutStatusResult = CheckoutStatus | CheckoutStatusGit;

export interface CheckoutContext {
  renHome?: string;
  worktreesRoot?: string;
  logger?: Pick<Logger, "trace" | "warn">;
  facts?: CheckoutSnapshotFacts | null;
  readSession?: CheckoutReadSession;
  runGitCommand?: RunGitCommand;
  /**
   * When provided on structure-only refreshes, `collectCheckoutSnapshotFacts` and
   * `getCheckoutStatus` skip scanning the working tree (`git status`) and report this
   * caller-preserved dirty state rather than fabricating `false`.
   */
  preservedWorktreeDirty?: boolean;
  /** Consolidated `git config --list -z` snapshot shared across lookups of one refresh. */
  gitConfigSnapshot?: GitConfigSnapshot | null;
  /** Shared instance-scoped Git metadata reader (validated topology cache + direct FS HEAD reads). */
  metadataReader?: GitMetadataReader;
  /** Self-verifying merge-base resolved for `(headOid, comparisonRef, comparisonBaseOid)`. */
  knownMergeBase?: KnownMergeBase | null;
  /** Notifies callers of the merge-base resolved during shortstat or ref-derived calculation. */
  onMergeBaseResolved?: (resolved: KnownMergeBase | null) => void;
  /** Notifies callers of the refreshed comparison-base OID when a ref-derived refresh re-reads it. */
  onComparisonBaseOidResolved?: (comparisonBaseOid: string | null) => void;
  // `git config --get` results shared by the lookups of one snapshot, keyed by config key.
  // Several lookups read the same keys; this keeps each to one process.
  gitConfigReads?: Map<string, Promise<string | null>>;
}

export type CheckoutSnapshotFacts =
  | {
      isGit: false;
    }
  | {
      isGit: true;
      worktreeRoot: string;
      currentBranch: string | null;
      headSha?: string | null;
      /** Commit OID of `refs/heads/<currentBranch>` from `for-each-ref` (distinct from detached rebase `HEAD`). */
      currentBranchHeadOid?: string | null;
      remoteUrl: string | null;
      absoluteGitDir: string | null;
      gitCommonDir: string | null;
      renWorktree: RenWorktreeForCwd;
      storedBaseRef: string | null;
      resolvedBaseRef: string | null;
      defaultBaseRef: string | null;
      baseRefBranch: CheckoutBaseBranch | null;
      mainRepoRoot: string | null;
      comparisonBaseRef: string | null;
      comparisonBaseOid?: string | null;
      hasOriginForCurrentBranch?: boolean;
      worktreeStatus?: GitWorktreeDirtyState | null;
      /**
       * Zero-spawn `stat()` fingerprint of config, packed-refs, and active base refs taken
       * when facts were read, so post-watcher coverage checks detect config/base-ref changes
       * without running a second full refresh when untouched.
       */
      metadataStatStamp?: string;
      branchRemoteName: string | null;
      branchMergeRef: string | null;
      /** Configured remotes this checkout reads from: its upstream's and its base's. */
      fetchRemotes: readonly string[];
      upstreamStatus: UpstreamStatus;
      // Where Push sends the current branch. Null when Push has nowhere to send it.
      pushTarget: PushTarget | null;
    };

function isNotGitRepositoryError(error: unknown): boolean {
  return error instanceof Error && /not a git repository/i.test(error.message);
}

function getRunGitCommand(context?: CheckoutContext): RunGitCommand {
  const baseRunGit = context?.runGitCommand ?? runGitCommand;
  return context?.renHome
    ? withManagedGitDiscoveryCeiling(baseRunGit, context.renHome)
    : baseRunGit;
}

async function requireGitRepo(cwd: string, context?: CheckoutContext): Promise<void> {
  try {
    await getRunGitCommand(context)(["rev-parse", "--git-dir"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
  } catch {
    throw new NotGitRepoError(cwd);
  }
}

async function requireGitWorktreeRoot(cwd: string, context?: CheckoutContext): Promise<string> {
  try {
    const { stdout } = await getRunGitCommand(context)(["rev-parse", "--show-toplevel"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
    const worktreeRoot = parseGitRevParsePath(stdout);
    if (!worktreeRoot) {
      throw new Error("Git returned no worktree root");
    }
    return worktreeRoot;
  } catch {
    throw new NotGitRepoError(cwd);
  }
}

export async function getCurrentBranch(
  cwd: string,
  context?: CheckoutContext,
  knownAbsoluteGitDir?: string | null,
): Promise<string | null> {
  try {
    const { stdout } = await getRunGitCommand(context)(["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
    const branch = stdout.trim();
    if (branch === "HEAD") {
      return await getRebaseHeadBranch(cwd, context, knownAbsoluteGitDir);
    }
    if (branch.startsWith("heads/")) {
      return await readStoredBranchName(cwd, branch, context);
    }
    return branch.length > 0 ? branch : null;
  } catch {
    return null;
  }
}

function getMetadataReader(context?: CheckoutContext): GitMetadataReader {
  if (context?.metadataReader) {
    return context.metadataReader;
  }
  // Ephemeral uncached reader keeps cold topology discovery and HEAD CLI fallback on one code path.
  return createGitMetadataReader({
    renHome: context?.renHome,
    logger: context?.logger,
    maxTopologyEntries: 0,
  });
}

function branchNameFromResolvedHead(head: ResolvedHeadState | null): string | null {
  if (!head) {
    return null;
  }
  if (head.kind === "branch") {
    return head.branch;
  }
  if (head.kind === "detached") {
    return head.rebaseBranch;
  }
  return null;
}

async function getRebaseHeadBranch(
  cwd: string,
  context?: CheckoutContext,
  knownAbsoluteGitDir?: string | null,
): Promise<string | null> {
  if (knownAbsoluteGitDir) {
    return readRebaseHeadBranch(knownAbsoluteGitDir);
  }
  const dirs = await readCheckoutTopology(cwd, context);
  return dirs ? readRebaseHeadBranch(dirs.gitDir) : null;
}

async function readCheckoutTopology(
  cwd: string,
  context?: CheckoutContext,
): Promise<ValidatedGitDirs | null> {
  return getMetadataReader(context).readTopology(cwd, {
    runGit: getRunGitCommand(context),
  });
}

async function getWorktreeRoot(cwd: string, context?: CheckoutContext): Promise<string | null> {
  try {
    const { stdout } = await getRunGitCommand(context)(["rev-parse", "--show-toplevel"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
      logger: context?.logger,
    });
    return parseGitRevParsePath(stdout);
  } catch (error) {
    if (!isNotGitRepositoryError(error)) {
      context?.logger?.warn(
        { err: error, cwd },
        "Git worktree discovery failed; treating directory as non-Git",
      );
    }
    return null;
  }
}

async function getMainRepoRootFromCommonDir({
  cwd,
  commonDir,
  worktreeRoot,
  context,
}: {
  cwd: string;
  commonDir: string | null;
  worktreeRoot: string | null;
  context?: CheckoutContext;
}): Promise<string> {
  if (!commonDir) {
    throw new Error("Not in a git repository");
  }
  const normalized = await realpath(commonDir);

  // Checked first: `git worktree list` names the Git directory, not the working tree, as the main
  // worktree of a repository created with `--separate-git-dir`, even when that directory is
  // itself named `.git`.
  if (worktreeRoot && (await isMainCheckoutRoot(worktreeRoot))) {
    return realpath(worktreeRoot);
  }

  if (basename(normalized) === ".git") {
    return dirname(normalized);
  }

  const session = context?.readSession;
  if (session) {
    return session.readMainCheckout(
      normalizePathForComparison(normalized, process.platform === "win32"),
      async () => {
        const { entries } = await readWorktreeRegistration(
          cwd,
          normalized,
          session,
          getRunGitCommand(context),
        );
        return selectMainCheckout(entries, normalized, context);
      },
    );
  }

  const { stdout: worktreeOut } = await getRunGitCommand(context)(
    ["worktree", "list", "--porcelain"],
    {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    },
  );
  return selectMainCheckout(parseWorktreeList(worktreeOut), normalized, context);
}

async function selectMainCheckout(
  worktrees: readonly Pick<GitWorktreeEntry, "path" | "isBare">[],
  normalized: string,
  context?: CheckoutContext,
): Promise<string> {
  const renPaths = new Set(
    (
      await Promise.all(
        worktrees.map(async (wt) => ((await hasRenWorktreeMetadata(wt.path)) ? wt.path : null)),
      )
    ).filter((p) => p !== null),
  );
  const nonBareNonRen = worktrees.filter(
    (wt) =>
      !wt.isBare &&
      !renPaths.has(wt.path) &&
      !isRenWorktreePath(wt.path, {
        renHome: context?.renHome,
        worktreesRoot: context?.worktreesRoot,
      }),
  );
  const childrenOfBareRepo = nonBareNonRen.filter((wt) => isDescendantPath(wt.path, normalized));
  const mainChild = childrenOfBareRepo.find((wt) => basename(wt.path) === "main");
  return mainChild?.path ?? childrenOfBareRepo[0]?.path ?? nonBareNonRen[0]?.path ?? normalized;
}

export interface GitWorktreeEntry {
  path: string;
  branchRef?: string;
  isBare?: boolean;
}

/** Check whether a path is under ren's worktree root. */
export function isRenWorktreePath(
  p: string,
  options?: { renHome?: string; worktreesRoot?: string },
): boolean {
  if (options?.worktreesRoot || options?.renHome) {
    return isDescendantPath(p, resolveRenWorktreesBaseRoot(options));
  }
  return /[/\\]\.ren-daemon[/\\]worktrees[/\\]/.test(p);
}

/** True when `child` is strictly inside `parent` (handles both `/` and `\`). */
export function isDescendantPath(child: string, parent: string): boolean {
  let c = child.replace(/\\/g, "/").replace(/\/+$/, "");
  let p = parent.replace(/\\/g, "/").replace(/\/+$/, "");
  // Case-insensitive on Windows (drive letter like C: or D:)
  if (/^[A-Za-z]:/.test(c) || /^[A-Za-z]:/.test(p)) {
    c = c.toLowerCase();
    p = p.toLowerCase();
  }
  if (!c.startsWith(p)) return false;
  if (c.length === p.length) return false;
  return c[p.length] === "/";
}

export function parseWorktreeList(output: string): GitWorktreeEntry[] {
  const entries: GitWorktreeEntry[] = [];
  let current: GitWorktreeEntry | null = null;
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.startsWith("worktree ")) {
      if (current) {
        entries.push(current);
      }
      current = { path: trimmed.slice("worktree ".length).trim() };
      continue;
    }
    if (current && trimmed.startsWith("branch ")) {
      current.branchRef = trimmed.slice("branch ".length).trim();
    }
    if (current && trimmed === "bare") {
      current.isBare = true;
    }
  }
  if (current) {
    entries.push(current);
  }
  return entries;
}

export async function localBranchExists(cwd: string, branchName: string): Promise<boolean> {
  return doesGitRefExist(cwd, `refs/heads/${branchName}`);
}

export function renameCurrentBranch(
  cwd: string,
  newName: string,
  context?: CheckoutContext,
): Promise<{ previousBranch: string | null; currentBranch: string | null }> {
  return runGitRepositoryOperation(cwd, () => renameCurrentBranchUnqueued(cwd, newName, context));
}

async function renameCurrentBranchUnqueued(
  cwd: string,
  newName: string,
  context?: CheckoutContext,
): Promise<{ previousBranch: string | null; currentBranch: string | null }> {
  const worktreeRoot = await requireGitWorktreeRoot(cwd, context);

  const previousBranch = await getCurrentBranch(cwd, context);
  if (!previousBranch || previousBranch === "HEAD") {
    throw new Error("Cannot rename branch in detached HEAD state");
  }

  await getRunGitCommand(context)(["branch", "-m", newName], {
    cwd,
    timeout: 120_000,
  });

  const currentBranch = await getCurrentBranch(cwd, context);
  if (currentBranch) {
    await rebindRenWorktreeChangeRequestHint(worktreeRoot, previousBranch, currentBranch);
  }
  return { previousBranch, currentBranch };
}

type RenWorktreeForCwd =
  | { isRenOwnedWorktree: false }
  | { isRenOwnedWorktree: true; worktreeRoot: string };

interface RenWorktreeLookupOptions {
  context?: CheckoutContext;
  knownWorktreeRoot?: string | null;
  knownGitCommonDir?: string | null;
}

async function getRenWorktreeForCwd(
  cwd: string,
  options: RenWorktreeLookupOptions = {},
): Promise<RenWorktreeForCwd> {
  if (await resolveManagedWorkspaceScopeAsync(cwd, options.context?.renHome)) {
    return { isRenOwnedWorktree: false };
  }
  // Fast-path reject: non-worktree paths do not need expensive ownership checks.
  if (!/[\\/]worktrees[\\/]/.test(cwd) && (await findRenWorktreeRootForCwd(cwd)) === null) {
    return { isRenOwnedWorktree: false };
  }

  const ownership = await isRenOwnedWorktreeCwd(cwd, {
    renHome: options.context?.renHome,
    worktreesRoot: options.context?.worktreesRoot,
    knownGitCommonDir: options.knownGitCommonDir,
    readSession: options.context?.readSession,
    runGitCommand: options.context?.runGitCommand,
  });
  if (!ownership.allowed) {
    return { isRenOwnedWorktree: false };
  }

  return {
    isRenOwnedWorktree: true,
    worktreeRoot: options.knownWorktreeRoot ?? (await getWorktreeRoot(cwd, options.context)) ?? cwd,
  };
}

// Worktrees created before baseRef existed only stored the stripped name; it resolves
// local-first, which is the base they were actually cut from.
function storedBaseRefFromMetadata(metadata: RenWorktreeMetadata | null): string | null {
  return metadata?.baseRef ?? metadata?.baseRefName ?? null;
}

async function readRenWorktreeBaseRef(worktreeRoot: string): Promise<string | null> {
  return storedBaseRefFromMetadata(await readRenWorktreeMetadata(worktreeRoot));
}

async function getStoredBaseRefForCwd(
  cwd: string,
  context?: CheckoutContext,
): Promise<string | null> {
  if (context?.facts?.isGit) {
    return context.facts.storedBaseRef;
  }
  const ownership = await getRenWorktreeForCwd(cwd, { context });
  return ownership.isRenOwnedWorktree ? readRenWorktreeBaseRef(ownership.worktreeRoot) : null;
}

export async function setCheckoutBaseBranch(input: {
  cwd: string;
  baseRef: string;
  context?: CheckoutContext;
}): Promise<string> {
  await requireGitRepo(input.cwd);
  const ownership = await getRenWorktreeForCwd(input.cwd, { context: input.context });
  if (!ownership.isRenOwnedWorktree) throw new Error("Workspace is not a ren worktree");
  const candidate = await resolveBaseRefInput(input.cwd, input.baseRef);
  const worktreeRoot = await getWorktreeRoot(input.cwd);
  if (!worktreeRoot) throw new NotGitRepoError(input.cwd);
  await setRenWorktreeBaseRef({ worktreeRoot, baseRef: candidate });
  return candidate;
}

async function getResolvedBaseRefForCwd(
  cwd: string,
  context?: CheckoutContext,
): Promise<string | null> {
  if (context?.facts?.isGit) {
    return context.facts.resolvedBaseRef;
  }
  const { resolvedBaseRef } = await resolveBaseRefForCwd(cwd, context);
  return resolvedBaseRef;
}

interface BaseRefResolution {
  storedBaseRef: string | null;
  /** The base's name: the stored base, or the default branch's name when none is stored. */
  resolvedBaseRef: string | null;
  /** The exact ref the default branch name stands for, when no base is stored. */
  defaultBaseRef: string | null;
}

async function resolveBaseRefForCwd(
  cwd: string,
  context?: CheckoutContext,
): Promise<BaseRefResolution> {
  if (context?.facts?.isGit) {
    return {
      storedBaseRef: context.facts.storedBaseRef,
      resolvedBaseRef: context.facts.resolvedBaseRef,
      defaultBaseRef: context.facts.defaultBaseRef,
    };
  }
  const storedBaseRef = await getStoredBaseRefForCwd(cwd, context);
  if (storedBaseRef) {
    return { storedBaseRef, resolvedBaseRef: storedBaseRef, defaultBaseRef: null };
  }
  const runGit = getRunGitCommand(context);
  const { refsSnapshot, remotes } = await readCheckoutRefs({ cwd, runGit, context });
  const { defaultBaseRef, baseRef } = await resolveCheckoutBase(
    cwd,
    { storedBaseRef: null, currentBranch: null, refsSnapshot, remotes },
    runGit,
  );
  return { storedBaseRef: null, resolvedBaseRef: baseRef, defaultBaseRef };
}

// With no stored base, the base is the default ref the checkout selected, and callers echo it by
// its display name. Resolving that name again can pick another remote, so comparisons and
// updates use the selected ref. Merging into the base and opening a PR target the branch name.
function exactComparisonBaseRef(resolution: BaseRefResolution, baseRef: string): string {
  return selectComparisonBaseRefInput(resolution, baseRef);
}

// Untracked files count whatever `status.showUntrackedFiles` says: archive warns from this before
// it removes a worktree, and a file nobody added yet is still work to lose.
async function isWorkingTreeDirty(cwd: string, context?: CheckoutContext): Promise<boolean> {
  const { stdout } = await getRunGitCommand(context)(
    ["status", "--porcelain", "--untracked-files=normal"],
    {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
      logger: context?.logger,
    },
  );
  return stdout.trim().length > 0;
}

export async function getOriginRemoteUrl(
  cwd: string,
  context?: CheckoutContext,
): Promise<string | null> {
  return getGitConfigValue(cwd, "remote.origin.url", context);
}

export async function hasOriginRemote(cwd: string): Promise<boolean> {
  const url = await getOriginRemoteUrl(cwd);
  return url !== null;
}

async function getGitConfigValue(
  cwd: string,
  key: string,
  context?: CheckoutContext,
): Promise<string | null> {
  if (context?.gitConfigSnapshot) {
    return context.gitConfigSnapshot.get(key);
  }
  const reads = context?.gitConfigReads;
  if (!reads) {
    return readGitConfigValue(cwd, key, context);
  }
  let read = reads.get(key);
  if (!read) {
    read = readGitConfigValue(cwd, key, context);
    reads.set(key, read);
  }
  return read;
}

async function readGitConfigValue(
  cwd: string,
  key: string,
  context?: CheckoutContext,
): Promise<string | null> {
  try {
    const { stdout } = await getRunGitCommand(context)(["config", "--get", key], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
      logger: context?.logger,
    });
    const value = stdout.trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function parseBranchMergeHeadRef(mergeRef: string | null): string | null {
  const prefix = "refs/heads/";
  if (!mergeRef?.startsWith(prefix)) {
    return null;
  }
  const headRef = mergeRef.slice(prefix.length).trim();
  return headRef.length > 0 ? headRef : null;
}

export async function resolveAbsoluteGitDir(
  cwd: string,
  context?: CheckoutContext,
): Promise<string | null> {
  try {
    const { stdout } = await getRunGitCommand(context)(["rev-parse", "--absolute-git-dir"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
    const gitDir = stdout.trim();
    return gitDir.length > 0 ? gitDir : null;
  } catch {
    return null;
  }
}

async function doesGitRefExist(
  cwd: string,
  fullRef: string,
  context?: CheckoutContext,
): Promise<boolean> {
  const result = await getRunGitCommand(context)(["show-ref", "--verify", "--quiet", fullRef], {
    cwd,
    envOverlay: READ_ONLY_GIT_ENV,
    acceptExitCodes: [0, 1],
    logger: context?.logger,
  });
  return result.exitCode === 0;
}

function isQualifiedBranchRef(ref: string): boolean {
  return ref.startsWith("refs/heads/") || ref.startsWith("refs/remotes/");
}

function isExactCommitBaseRef(ref: string): boolean {
  return ref.startsWith("refs/tags/") || /^[0-9a-f]{40,64}$/i.test(ref);
}

async function resolveCommitComparisonRef(
  cwd: string,
  name: string,
  context?: CheckoutContext,
): Promise<string> {
  await getRunGitCommand(context)(["rev-parse", "--verify", `${name}^{commit}`], {
    cwd,
    envOverlay: READ_ONLY_GIT_ENV,
    logger: context?.logger,
  });
  const result = await getRunGitCommand(context)(["rev-parse", "--symbolic-full-name", name], {
    cwd,
    envOverlay: READ_ONLY_GIT_ENV,
    logger: context?.logger,
  });
  return result.stdout.trim() || name;
}

async function resolveBestComparisonBaseRef(
  cwd: string,
  baseRef: string,
  context?: CheckoutContext,
): Promise<string> {
  if (isExactCommitBaseRef(baseRef)) {
    return resolveCommitComparisonRef(cwd, baseRef, context);
  }
  const resolved = await resolveBranchComparisonBaseRef(cwd, baseRef, getRunGitCommand(context));
  if (resolved.comparisonBaseRef !== null) {
    return resolved.comparisonBaseRef;
  }
  if (resolved.needsCommitBaseVerification) {
    return resolveUnmatchedBareBaseRef(cwd, baseRef, context);
  }
  throw new Error(`Base ref not found: ${baseRef}`);
}

// A bare name stands for the remote branch its local branch tracks, as it does when a worktree
// is created, so a fork's `main` tracking `upstream/main` compares against and updates from
// upstream rather than origin. A short `origin/main` names its remote and keeps it.
async function resolveBareBaseTrackedRef(
  cwd: string,
  baseRef: string,
  context?: CheckoutContext,
): Promise<string | null> {
  const branch = branchNameFromRef(baseRef);
  if (branch !== baseRef.trim()) return null;
  const tracked = await resolveTrackedBaseRef(cwd, branch, getRunGitCommand(context));
  return tracked && (await doesGitRefExist(cwd, tracked, context)) ? tracked : null;
}

// A bare name with no local or origin branch resolves the way a new worktree base does, so a
// checkout whose only remote is not origin compares against that remote's branch.
async function resolveUnmatchedBareBaseRef(
  cwd: string,
  baseRef: string,
  context?: CheckoutContext,
): Promise<string> {
  return resolveCommitComparisonRef(
    cwd,
    await resolveBaseRefInput(cwd, baseRef, getRunGitCommand(context)),
    context,
  );
}

async function resolveQualifiedComparisonBaseRef(
  cwd: string,
  baseRef: string,
  context: CheckoutContext,
): Promise<string> {
  const comparison = context.facts?.isGit ? context.facts.comparisonBaseRef : null;
  if (comparison) {
    // Facts collected via `for-each-ref` or commit verification already carry a verified
    // qualified ref; only unqualified caller-supplied refs still need `rev-parse`.
    if (isQualifiedBranchRef(comparison) || isExactCommitBaseRef(comparison)) {
      return comparison;
    }
    return resolveCommitComparisonRef(cwd, comparison, context);
  }
  const ref = await resolveBestComparisonBaseRef(cwd, baseRef, context);
  if (isQualifiedBranchRef(ref) || isExactCommitBaseRef(ref)) {
    return ref;
  }
  return resolveCommitComparisonRef(cwd, ref, context);
}

interface SelectedBaseRef {
  ref: string;
  name: string;
}

async function resolveMostAheadBaseRef(cwd: string, baseRef: string): Promise<SelectedBaseRef> {
  if (isExactCommitBaseRef(baseRef)) {
    const ref = await resolveCommitComparisonRef(cwd, baseRef);
    return { ref, name: ref };
  }
  if (isQualifiedBranchRef(baseRef)) {
    if (await doesGitRefExist(cwd, baseRef)) {
      return { ref: baseRef, name: baseRef };
    }
    throw new Error(`Base ref not found: ${baseRef}`);
  }
  // Keep short names for display only. Git resolves a same-named tag before either branch.
  const name = branchNameFromRef(baseRef);
  const local = { ref: `refs/heads/${name}`, name };
  const origin = { ref: `refs/remotes/origin/${name}`, name: `origin/${name}` };
  const [tracked, hasLocal, hasOrigin] = await Promise.all([
    resolveBareBaseTrackedRef(cwd, baseRef),
    doesGitRefExist(cwd, local.ref),
    doesGitRefExist(cwd, origin.ref),
  ]);
  // Origin keeps the local-vs-origin choice below; another remote is the base the user tracks.
  if (tracked && tracked !== origin.ref) {
    return { ref: tracked, name: tracked };
  }

  if (!hasLocal && !hasOrigin) {
    const ref = await resolveUnmatchedBareBaseRef(cwd, baseRef);
    return { ref, name: ref };
  }
  if (!hasOrigin) return local;
  if (!hasLocal) return origin;

  const { stdout } = await runGitCommand(
    ["rev-list", "--left-right", "--count", `${local.ref}...${origin.ref}`],
    { cwd, envOverlay: READ_ONLY_GIT_ENV },
  );
  const [localOnlyRaw, originOnlyRaw] = stdout.trim().split(/\s+/);
  const localOnly = Number.parseInt(localOnlyRaw ?? "0", 10);
  const originOnly = Number.parseInt(originOnlyRaw ?? "0", 10);
  return originOnly > localOnly ? origin : local;
}

function normalizeObjectId(value: string | null | undefined): string | null {
  return value ? parseObjectId(value) : null;
}

function isSameObjectId(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const normalizedLeft = normalizeObjectId(left);
  const normalizedRight = normalizeObjectId(right);
  return normalizedLeft !== null && normalizedLeft === normalizedRight;
}

function getValidatedGitDirsFromFacts(
  facts: CheckoutSnapshotFacts | null | undefined,
): ValidatedGitDirs | null {
  if (!facts?.isGit || !facts.absoluteGitDir || !facts.gitCommonDir) {
    return null;
  }
  return {
    worktreeRoot: facts.worktreeRoot,
    gitDir: facts.absoluteGitDir,
    commonDir: facts.gitCommonDir,
  };
}

async function readFreshRefOidFromFacts(
  facts: Extract<CheckoutSnapshotFacts, { isGit: true }> | null | undefined,
  ref: string | null | undefined,
): Promise<string | null> {
  const dirs = getValidatedGitDirsFromFacts(facts);
  if (!dirs || !ref?.startsWith("refs/")) {
    return null;
  }
  const result = await readValidatedRefOid(dirs, ref);
  return result.kind === "oid" ? normalizeObjectId(result.oid) : null;
}

function getBranchHeadOidFromFacts(
  facts: Extract<CheckoutSnapshotFacts, { isGit: true }> | null | undefined,
): string | null {
  if (!facts?.isGit) {
    return null;
  }
  return normalizeObjectId(
    facts.currentBranchHeadOid !== undefined ? facts.currentBranchHeadOid : facts.headSha,
  );
}

async function getAheadBehind(
  cwd: string,
  baseRef: string,
  currentBranch: string,
  context?: CheckoutContext,
): Promise<AheadBehind | null> {
  const normalizedBaseRef = branchNameFromRef(baseRef);
  if (
    !normalizedBaseRef ||
    !currentBranch ||
    (!isQualifiedBranchRef(baseRef) && normalizedBaseRef === currentBranch)
  ) {
    return null;
  }
  const comparisonBaseRef =
    context?.facts?.isGit && context.facts.resolvedBaseRef === baseRef
      ? context.facts.comparisonBaseRef
      : await resolveBestComparisonBaseRef(cwd, baseRef, context);
  if (!comparisonBaseRef) {
    return null;
  }
  if (
    context?.facts?.isGit &&
    context.facts.resolvedBaseRef === baseRef &&
    context.facts.comparisonBaseRef === comparisonBaseRef &&
    isSameObjectId(getBranchHeadOidFromFacts(context.facts), context.facts.comparisonBaseOid)
  ) {
    return { ahead: 0, behind: 0 };
  }
  return getAheadBehindForComparisonRef(cwd, comparisonBaseRef, currentBranch, context);
}

// How the current branch relates to its upstream. "none" means no upstream is configured: the
// branch was never pushed. "gone" is git's `[gone]`: an upstream is configured but its
// remote-tracking ref no longer exists, as after the remote branch is deleted and pruned.
// "unknown" means git cannot say: the read failed, or an upstream is configured that this clone
// keeps no remote-tracking ref for, as in a `--single-branch` or `--depth` clone.
export type UpstreamStatus =
  | { state: "tracked"; ref: string; aheadBehind: AheadBehind }
  | { state: "gone"; ref: string }
  | { state: "none" }
  | { state: "unknown" };

export type UpstreamState = UpstreamStatus["state"];

export interface CheckoutUpstreamFields {
  upstreamRef: string | null;
  aheadOfOrigin: number | null;
  behindOfOrigin: number | null;
  upstreamState: UpstreamState;
}

// The status fields that describe the upstream. upstreamRef and the counts stay null unless the
// upstream is tracked, as they were before upstreamState existed.
export function projectUpstreamStatus(status: UpstreamStatus): CheckoutUpstreamFields {
  if (status.state === "tracked") {
    return {
      upstreamRef: status.ref,
      aheadOfOrigin: status.aheadBehind.ahead,
      behindOfOrigin: status.aheadBehind.behind,
      upstreamState: "tracked",
    };
  }
  return {
    upstreamRef: null,
    aheadOfOrigin: null,
    behindOfOrigin: null,
    upstreamState: status.state,
  };
}

// The configured upstream ref, whether or not its remote-tracking ref still exists.
export function configuredUpstreamRef(status: UpstreamStatus): string | null {
  return status.state === "tracked" || status.state === "gone" ? status.ref : null;
}

async function getAheadBehindForComparisonRef(
  cwd: string,
  comparisonRef: string,
  storedBranchName: string,
  context?: CheckoutContext,
): Promise<AheadBehind | null> {
  const { stdout } = await getRunGitCommand(context)(
    ["rev-list", "--left-right", "--count", `${comparisonRef}...refs/heads/${storedBranchName}`],
    { cwd, envOverlay: READ_ONLY_GIT_ENV, logger: context?.logger },
  );
  const [behindRaw, aheadRaw] = stdout.trim().split(/\s+/);
  const behind = Number.parseInt(behindRaw ?? "0", 10);
  const ahead = Number.parseInt(aheadRaw ?? "0", 10);
  if (Number.isNaN(behind) || Number.isNaN(ahead)) {
    return null;
  }
  return { ahead, behind };
}

// The name git stores a branch's settings and ref under. getCurrentBranch returns git's short
// spelling of the branch, which gains a "heads/" prefix when another ref, such as a tag, shares
// the name. That spelling is right for a revision or a refspec and wrong for these lookups.
async function readStoredBranchName(
  cwd: string,
  currentBranch: string,
  context?: CheckoutContext,
): Promise<string> {
  const branchRefPrefix = "refs/heads/";
  if (!currentBranch.startsWith("heads/") && !currentBranch.startsWith(branchRefPrefix)) {
    return currentBranch;
  }
  try {
    const { stdout } = await getRunGitCommand(context)(["symbolic-ref", "--quiet", "HEAD"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
    const headRef = stdout.trim();
    return headRef.startsWith(branchRefPrefix)
      ? headRef.slice(branchRefPrefix.length)
      : currentBranch;
  } catch {
    return currentBranch;
  }
}

// What git reports for a branch's upstream: its remote-tracking ref and how the branch tracks it.
// Both are blank when git resolves no upstream.
interface UpstreamTracking {
  ref: string;
  track: string;
}

function resolveUpstreamStatus(
  tracking: UpstreamTracking | null,
  hasConfiguredUpstream: boolean,
): UpstreamStatus {
  if (!tracking) {
    return { state: "unknown" };
  }
  if (!tracking.ref) {
    return hasConfiguredUpstream ? { state: "unknown" } : { state: "none" };
  }
  if (tracking.track === "gone") {
    return { state: "gone", ref: tracking.ref };
  }
  const ahead = Number.parseInt(tracking.track.match(/ahead (\d+)/)?.[1] ?? "0", 10);
  const behind = Number.parseInt(tracking.track.match(/behind (\d+)/)?.[1] ?? "0", 10);
  return { state: "tracked", ref: tracking.ref, aheadBehind: { ahead, behind } };
}

// The remote git pushes a branch to: branch.<name>.pushRemote, then remote.pushDefault, then the
// branch's own remote, then origin.
async function readGitPushRemote(input: {
  cwd: string;
  storedBranchName: string;
  branchRemoteName: string | null;
  context?: CheckoutContext;
}): Promise<string> {
  const { cwd, storedBranchName, context } = input;
  const [branchPushRemote, pushDefault] = await Promise.all([
    getGitConfigValue(cwd, `branch.${storedBranchName}.pushRemote`, context),
    getGitConfigValue(cwd, "remote.pushDefault", context),
  ]);
  return branchPushRemote ?? pushDefault ?? input.branchRemoteName ?? "origin";
}

function resolveUpstreamFullRef(input: {
  upstreamName: string;
  forEachRefUpstream: UpstreamTracking | null;
  branchRemoteName: string | null;
  branchMergeRef: string | null;
}): string {
  if (input.forEachRefUpstream && input.forEachRefUpstream.ref.length > 0) {
    return input.forEachRefUpstream.ref;
  }
  if (input.branchRemoteName === "." && input.branchMergeRef) {
    return input.branchMergeRef;
  }
  return `refs/remotes/${input.upstreamName}`;
}

function resolveUpstreamStatusFromStatusAndRefs(input: {
  status: GitStatusPorcelainV2 | null;
  forEachRefUpstream: UpstreamTracking | null;
  storedBranchName: string | null;
  hasConfiguredUpstream: boolean;
  branchRemoteName: string | null;
  branchMergeRef: string | null;
}): UpstreamStatus {
  const {
    status,
    forEachRefUpstream,
    storedBranchName,
    hasConfiguredUpstream,
    branchRemoteName,
    branchMergeRef,
  } = input;
  if (!storedBranchName) {
    return { state: "none" };
  }
  if (status && !status.isDetached && !status.isUnborn) {
    if (!status.upstreamName) {
      return hasConfiguredUpstream ? { state: "unknown" } : { state: "none" };
    }
    const fullRef = resolveUpstreamFullRef({
      upstreamName: status.upstreamName,
      forEachRefUpstream,
      branchRemoteName,
      branchMergeRef,
    });
    if (status.upstreamGone) {
      return { state: "gone", ref: fullRef };
    }
    if (status.upstreamAheadBehind) {
      return { state: "tracked", ref: fullRef, aheadBehind: status.upstreamAheadBehind };
    }
    if (forEachRefUpstream) {
      return resolveUpstreamStatus(forEachRefUpstream, hasConfiguredUpstream);
    }
    return { state: "unknown" };
  }
  return resolveUpstreamStatus(forEachRefUpstream, hasConfiguredUpstream);
}

interface HeadStateWithoutStatus {
  branchName: string | null;
  isDetached: boolean;
  headOid: string | null;
}

async function readHeadStateWithoutStatus(
  cwd: string,
  runGit: RunGitCommand,
  topology: ValidatedGitDirs,
  context: CheckoutContext,
): Promise<HeadStateWithoutStatus> {
  const resolved = await getMetadataReader(context).readHead(cwd, topology, { runGit });
  if (resolved === null) {
    return { branchName: null, isDetached: true, headOid: null };
  }
  if (resolved.kind === "branch") {
    return {
      branchName: resolved.branch,
      isDetached: false,
      headOid: resolved.headOid,
    };
  }
  if (resolved.kind === "unborn") {
    return { branchName: null, isDetached: false, headOid: null };
  }
  return {
    branchName: resolved.rebaseBranch,
    isDetached: true,
    headOid: resolved.headOid,
  };
}

async function statStampEntry(filePath: string): Promise<string> {
  try {
    const info = await statFile(filePath);
    return `${info.dev}:${info.ino}:${info.mtimeMs}:${info.size}`;
  } catch {
    return "missing";
  }
}

async function readWatchedRefsStatEntries(
  gitCommonDir: string,
  watchedRefs: ReadonlyArray<string | null | undefined> | undefined,
): Promise<string[]> {
  const paths: string[] = [];
  const seenRefs = new Set<string>();
  for (const ref of watchedRefs ?? []) {
    if (ref && (ref.startsWith("refs/heads/") || ref.startsWith("refs/remotes/"))) {
      if (!seenRefs.has(ref)) {
        seenRefs.add(ref);
        paths.push(resolve(gitCommonDir, ref));
      }
    }
  }
  return Promise.all(paths.map((filePath) => statStampEntry(filePath)));
}

export async function readGitMetadataStatStamp(input: {
  absoluteGitDir: string | null;
  gitCommonDir: string | null;
  watchedRefs?: ReadonlyArray<string | null | undefined>;
}): Promise<string> {
  const { absoluteGitDir, gitCommonDir, watchedRefs } = input;
  if (!gitCommonDir) {
    return "";
  }
  const basePaths = [
    resolve(gitCommonDir, "config"),
    ...(absoluteGitDir ? [resolve(absoluteGitDir, "config.worktree")] : []),
    resolve(gitCommonDir, "packed-refs"),
    resolve(gitCommonDir, "refs", "heads"),
    resolve(gitCommonDir, "refs", "remotes"),
    resolve(gitCommonDir, "refs", "remotes", "origin", "HEAD"),
  ];
  const [baseEntries, refEntries] = await Promise.all([
    Promise.all(basePaths.map((filePath) => statStampEntry(filePath))),
    readWatchedRefsStatEntries(gitCommonDir, watchedRefs),
  ]);
  return [...baseEntries, ...refEntries].join("|");
}

export type CheckoutCoverageState = GitStatusPorcelainV2;

/**
 * Single-spawn probe (`git status --porcelain=v2 --branch --untracked-files=normal`) used to
 * check whether HEAD, branch, upstream, or working-tree dirty state changed between the initial
 * snapshot and watcher subscription setup.
 */
export async function readCheckoutCoverageState(
  cwd: string,
  context?: CheckoutContext,
): Promise<CheckoutCoverageState | null> {
  return readGitStatusPorcelainV2(cwd, getRunGitCommand(context), context?.logger);
}

interface CheckoutInspectionContext {
  worktreeRoot: string;
  currentBranch: string | null;
  remoteUrl: string | null;
  absoluteGitDir: string | null;
  gitCommonDir: string | null;
  renWorktree: RenWorktreeForCwd;
  topology?: ValidatedGitDirs;
  configSnapshot?: GitConfigSnapshot | null;
}

async function readBranchFromValidatedTopology(
  cwd: string,
  topology: ValidatedGitDirs,
  context: CheckoutContext | undefined,
): Promise<string | null> {
  try {
    const head = await getMetadataReader(context).readHead(cwd, topology, {
      runGit: getRunGitCommand(context),
    });
    return branchNameFromResolvedHead(head);
  } catch {
    return null;
  }
}

function loadInspectionConfigSnapshot(input: {
  readonly cwd: string;
  readonly topology: ValidatedGitDirs;
  readonly runGit: RunGitCommand;
  readonly context: CheckoutContext | undefined;
}): Promise<GitConfigSnapshot | null | undefined> {
  if (input.context?.gitConfigSnapshot !== undefined) {
    return Promise.resolve(input.context.gitConfigSnapshot);
  }
  if (input.context?.metadataReader) {
    return input.context.metadataReader.readConfig(input.cwd, input.topology, {
      runGit: input.runGit,
    });
  }
  return Promise.resolve(undefined);
}

async function inspectCheckoutContext(
  cwd: string,
  context: CheckoutContext | undefined,
  options: { includeAbsoluteGitDir: boolean },
): Promise<CheckoutInspectionContext | null> {
  const topology = await readCheckoutTopology(cwd, context);
  if (!topology) {
    return null;
  }
  const managedScope = await resolveManagedWorkspaceScopeAsync(cwd, context?.renHome);
  if (
    managedScope &&
    !(await isRealpathInsideRootAsync(managedScope.managedRoot, topology.worktreeRoot))
  ) {
    return null;
  }

  const runGit = getRunGitCommand(context);
  const [currentBranch, resolvedConfigSnapshot, renWorktree] = await Promise.all([
    readBranchFromValidatedTopology(cwd, topology, context),
    loadInspectionConfigSnapshot({ cwd, topology, runGit, context }),
    getRenWorktreeForCwd(cwd, {
      context,
      knownWorktreeRoot: topology.worktreeRoot,
      knownGitCommonDir: topology.commonDir,
    }),
  ]);

  const remoteUrl = resolvedConfigSnapshot
    ? resolvedConfigSnapshot.get("remote.origin.url")
    : await getOriginRemoteUrl(cwd, context);

  return {
    worktreeRoot: topology.worktreeRoot,
    currentBranch,
    remoteUrl,
    absoluteGitDir: options.includeAbsoluteGitDir ? topology.gitDir : null,
    gitCommonDir: topology.commonDir,
    renWorktree,
    topology,
    ...(resolvedConfigSnapshot !== undefined ? { configSnapshot: resolvedConfigSnapshot } : {}),
  };
}

export async function getCheckoutSnapshotFacts(
  cwd: string,
  context?: CheckoutContext,
): Promise<CheckoutSnapshotFacts> {
  if (context?.facts) {
    return context.facts;
  }
  return collectCheckoutSnapshotFacts(cwd, { ...context, gitConfigReads: new Map() });
}

interface CollectedBranchHead {
  currentBranch: string | null;
  headSha: string | null;
  worktreeStatus: GitWorktreeDirtyState | null;
}

async function resolveCollectedBranchHead(input: {
  cwd: string;
  absoluteGitDir: string | null;
  statusV2: GitStatusPorcelainV2 | null;
  headOnlyState: HeadStateWithoutStatus | null;
  configContext: CheckoutContext;
}): Promise<CollectedBranchHead> {
  const { cwd, absoluteGitDir, statusV2, headOnlyState, configContext } = input;
  if (statusV2) {
    const worktreeStatus: GitWorktreeDirtyState = {
      isDirty: statusV2.isDirty,
      hasUntracked: statusV2.hasUntracked,
      headOid: statusV2.headOid,
    };
    if (statusV2.isUnborn) {
      return { currentBranch: null, headSha: null, worktreeStatus };
    }
    if (statusV2.isDetached) {
      const rebaseBranch = await getRebaseHeadBranch(cwd, configContext, absoluteGitDir);
      return {
        currentBranch: rebaseBranch,
        headSha: statusV2.headOid,
        worktreeStatus,
      };
    }
    return {
      currentBranch: statusV2.branchHead,
      headSha: statusV2.headOid,
      worktreeStatus,
    };
  }
  if (headOnlyState) {
    return {
      currentBranch: headOnlyState.branchName,
      headSha: headOnlyState.headOid,
      worktreeStatus: null,
    };
  }
  const fallbackBranch = await getCurrentBranch(cwd, configContext, absoluteGitDir);
  return {
    currentBranch: fallbackBranch
      ? await readStoredBranchName(cwd, fallbackBranch, configContext)
      : null,
    headSha: null,
    worktreeStatus: null,
  };
}

async function appendWatchedRefStatStamp(
  baseMetadataStampPromise: Promise<string>,
  gitCommonDir: string | null,
  watchedRefs: ReadonlyArray<string | null | undefined>,
): Promise<string> {
  const [baseMetadataStamp, watchedRefEntries] = await Promise.all([
    baseMetadataStampPromise,
    gitCommonDir ? readWatchedRefsStatEntries(gitCommonDir, watchedRefs) : [],
  ]);
  return watchedRefEntries.length > 0
    ? `${baseMetadataStamp}|${watchedRefEntries.join("|")}`
    : baseMetadataStamp;
}

async function readBranchTrackingConfig(input: {
  cwd: string;
  storedBranchName: string | null;
  configContext: CheckoutContext;
}): Promise<{
  branchRemoteName: string | null;
  branchMergeRef: string | null;
}> {
  const { cwd, storedBranchName, configContext } = input;
  if (!storedBranchName) {
    return { branchRemoteName: null, branchMergeRef: null };
  }
  const branchRemoteName = await getGitConfigValue(
    cwd,
    `branch.${storedBranchName}.remote`,
    configContext,
  );
  if (!branchRemoteName) {
    return { branchRemoteName: null, branchMergeRef: null };
  }
  const branchMergeRef = await getGitConfigValue(
    cwd,
    `branch.${storedBranchName}.merge`,
    configContext,
  );
  return { branchRemoteName, branchMergeRef };
}

async function readCheckoutRefs(input: {
  readonly cwd: string;
  readonly runGit: RunGitCommand;
  readonly context?: CheckoutContext;
  readonly topology?: ValidatedGitDirs;
  readonly configSnapshot?: GitConfigSnapshot | null;
  readonly gitCommonDir?: string | null;
  readonly hasLegacyRemotes?: boolean;
}): Promise<{
  readonly refsSnapshot: RepoRefsSnapshot | undefined;
  readonly remotes: readonly string[] | undefined;
}> {
  const { cwd, runGit, context } = input;
  const configSnapshot =
    input.configSnapshot !== undefined ? input.configSnapshot : context?.gitConfigSnapshot;
  let refsSnapshot: RepoRefsSnapshot | null = null;
  if (context?.metadataReader) {
    const topology = input.topology ?? (await readCheckoutTopology(cwd, context));
    if (topology) {
      refsSnapshot = await context.metadataReader.readRefsSnapshot(cwd, topology, {
        runGit,
        config: configSnapshot,
      });
    }
  }
  if (refsSnapshot !== null) {
    return { refsSnapshot, remotes: undefined };
  }
  if (!configSnapshot || hasGitConfigFileEnvOverride(process.env)) {
    return { refsSnapshot: undefined, remotes: undefined };
  }
  const commonDir = input.gitCommonDir ?? input.topology?.commonDir;
  let hasLegacyRemotes = input.hasLegacyRemotes;
  if (hasLegacyRemotes === undefined) {
    hasLegacyRemotes = commonDir ? await hasLegacyGitRemotesDir(commonDir) : true;
  }
  return {
    refsSnapshot: undefined,
    remotes: hasLegacyRemotes ? undefined : configSnapshot.getRemotes(),
  };
}

function resolveFetchRemotes(input: {
  branchRemoteName: string | null;
  branchMergeRef: string | null;
  configuredRemotes: readonly string[];
  baseRemotes: readonly string[];
}): string[] {
  const { branchRemoteName, branchMergeRef, configuredRemotes, baseRemotes } = input;
  const remotes = new Set(baseRemotes);
  // A local-branch upstream is "." and a URL upstream has no tracking refs; neither is configured.
  if (branchRemoteName && branchMergeRef && configuredRemotes.includes(branchRemoteName)) {
    remotes.add(branchRemoteName);
  }
  return [...remotes];
}

async function collectCheckoutSnapshotFacts(
  cwd: string,
  context: CheckoutContext,
): Promise<CheckoutSnapshotFacts> {
  const runGit = getRunGitCommand(context);
  const topology = await readCheckoutTopology(cwd, context);
  if (!topology) {
    return { isGit: false };
  }
  const managedScope = await resolveManagedWorkspaceScopeAsync(cwd, context.renHome);
  if (
    managedScope &&
    !(await isRealpathInsideRootAsync(managedScope.managedRoot, topology.worktreeRoot))
  ) {
    return { isGit: false };
  }

  const includeWorktreeStatus = context.preservedWorktreeDirty === undefined;
  const baseMetadataStampPromise = readGitMetadataStatStamp({
    absoluteGitDir: topology.gitDir,
    gitCommonDir: topology.commonDir,
  });
  const [configSnapshot, statusV2, headOnlyState, renWorktree, mainRepoRoot, hasLegacyRemotes] =
    await Promise.all([
      context.metadataReader
        ? context.metadataReader.readConfig(cwd, topology, { runGit })
        : readGitConfigSnapshot(cwd, runGit, context.logger),
      includeWorktreeStatus ? readGitStatusPorcelainV2(cwd, runGit, context.logger) : null,
      !includeWorktreeStatus ? readHeadStateWithoutStatus(cwd, runGit, topology, context) : null,
      getRenWorktreeForCwd(cwd, {
        context,
        knownWorktreeRoot: topology.worktreeRoot,
        knownGitCommonDir: topology.commonDir,
      }),
      getMainRepoRootFromCommonDir({
        cwd,
        commonDir: topology.commonDir,
        worktreeRoot: topology.worktreeRoot,
        context,
      }).catch(() => null),
      hasLegacyGitRemotesDir(topology.commonDir),
    ]);

  const configContext: CheckoutContext = {
    ...context,
    gitConfigSnapshot: configSnapshot,
  };

  const collectedHead = await resolveCollectedBranchHead({
    cwd,
    absoluteGitDir: topology.gitDir,
    statusV2,
    headOnlyState,
    configContext,
  });
  const { currentBranch } = collectedHead;
  let { headSha } = collectedHead;

  const remoteUrl = configSnapshot
    ? configSnapshot.get("remote.origin.url")
    : await getOriginRemoteUrl(cwd, configContext);

  const renWorktreeMetadata = renWorktree.isRenOwnedWorktree
    ? await readRenWorktreeMetadata(renWorktree.worktreeRoot)
    : null;
  const storedBaseRef = storedBaseRefFromMetadata(renWorktreeMetadata);

  const checkoutRefs = await readCheckoutRefs({
    cwd,
    runGit,
    context,
    topology,
    configSnapshot,
    hasLegacyRemotes,
  });
  const baseResolution = await resolveCheckoutBase(
    cwd,
    {
      storedBaseRef,
      currentBranch,
      refsSnapshot: checkoutRefs.refsSnapshot,
      remotes: checkoutRefs.remotes,
    },
    runGit,
  );

  if (headSha === null && baseResolution.currentBranchHeadOid !== null) {
    headSha = baseResolution.currentBranchHeadOid;
  }

  const { defaultBaseRef, baseRef: resolvedBaseRef, baseRefBranch } = baseResolution;
  const { configuredRemotes, baseRemotes } = baseResolution;

  let comparisonBaseRef = baseResolution.comparisonBaseRef;
  let comparisonBaseOid = baseResolution.comparisonBaseOid;
  if (comparisonBaseRef === null && baseResolution.needsCommitBaseVerification && resolvedBaseRef) {
    comparisonBaseRef = await resolveBestComparisonBaseRef(
      cwd,
      exactComparisonBaseRef({ storedBaseRef, resolvedBaseRef, defaultBaseRef }, resolvedBaseRef),
      configContext,
    ).catch(() => null);
    comparisonBaseOid = null;
  }

  const storedBranchName = currentBranch;
  const { branchRemoteName, branchMergeRef } = await readBranchTrackingConfig({
    cwd,
    storedBranchName,
    configContext,
  });

  const pushTargetPromise = storedBranchName
    ? resolvePushTarget({
        cwd,
        storedBranchName,
        renWorktree,
        context: configContext,
      })
    : null;
  const upstreamStatus = resolveUpstreamStatusFromStatusAndRefs({
    status: statusV2,
    forEachRefUpstream: baseResolution.currentBranchUpstream,
    storedBranchName,
    hasConfiguredUpstream: branchRemoteName !== null && branchMergeRef !== null,
    branchRemoteName,
    branchMergeRef,
  });

  const metadataStatStamp = await appendWatchedRefStatStamp(
    baseMetadataStampPromise,
    topology.commonDir,
    [comparisonBaseRef, defaultBaseRef],
  );

  return {
    isGit: true,
    worktreeRoot: topology.worktreeRoot,
    currentBranch,
    headSha,
    currentBranchHeadOid: baseResolution.currentBranchHeadOid,
    remoteUrl,
    absoluteGitDir: topology.gitDir,
    gitCommonDir: topology.commonDir,
    renWorktree,
    storedBaseRef,
    resolvedBaseRef,
    defaultBaseRef,
    baseRefBranch,
    mainRepoRoot,
    comparisonBaseRef,
    comparisonBaseOid,
    hasOriginForCurrentBranch: baseResolution.hasOriginForCurrentBranch,
    worktreeStatus: collectedHead.worktreeStatus,
    metadataStatStamp,
    branchRemoteName,
    branchMergeRef,
    fetchRemotes: resolveFetchRemotes({
      branchRemoteName,
      branchMergeRef,
      configuredRemotes,
      baseRemotes,
    }),
    upstreamStatus,
    pushTarget: pushTargetOrNull(await pushTargetPromise),
  };
}

export const PER_FILE_DIFF_MAX_BYTES = 1024 * 1024; // 1MB
export const TOTAL_DIFF_MAX_BYTES = 2 * 1024 * 1024;
const UNTRACKED_BINARY_SNIFF_BYTES = 16 * 1024;

export function isLikelyBinaryBuffer(
  buffer: Uint8Array,
  length = buffer.byteLength,
): boolean {
  const limit = Math.min(length, UNTRACKED_BINARY_SNIFF_BYTES);
  if (limit === 0) {
    return false;
  }

  let suspicious = 0;
  for (let i = 0; i < limit; i += 1) {
    const byte = buffer[i];
    if (byte === 0) {
      return true;
    }
    if (byte < 7 || (byte > 14 && byte < 32) || byte === 127) {
      suspicious += 1;
    }
  }

  return suspicious / limit > 0.3;
}

export function countBufferLines(buffer: Buffer): number {
  if (buffer.length === 0) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = buffer.indexOf(10, pos)) !== -1) {
    count += 1;
    pos += 1;
  }
  return buffer[buffer.length - 1] === 10 ? count : count + 1;
}

export async function isLikelyBinaryFile(absolutePath: string): Promise<boolean> {
  const handle = await openFile(absolutePath, "r");
  try {
    const slice = await readSlice(handle, 0, UNTRACKED_BINARY_SNIFF_BYTES);
    return isLikelyBinaryBuffer(slice, slice.length);
  } finally {
    await handle.close();
  }
}

export async function inspectUntrackedFile(
  cwd: string,
  relativePath: string,
): Promise<{ stat: FileStat; truncated: boolean }> {
  const absolutePath = resolve(cwd, relativePath);
  const metadata = await statFile(absolutePath);

  if (!metadata.isFile()) {
    return { stat: null, truncated: false };
  }

  if (await isLikelyBinaryFile(absolutePath)) {
    return {
      stat: { additions: 0, deletions: 0, isBinary: true },
      truncated: false,
    };
  }

  if (metadata.size > PER_FILE_DIFF_MAX_BYTES) {
    return {
      stat: { additions: 0, deletions: 0, isBinary: false },
      truncated: true,
    };
  }

  return {
    stat: { additions: 0, deletions: 0, isBinary: false },
    truncated: false,
  };
}

export type CheckoutIdentity =
  | { isGit: false }
  | {
      isGit: true;
      gitCommonDir: string | null;
      repoRoot: string;
      mainRepoRoot: string | null;
      currentBranch: string | null;
      remoteUrl: string | null;
      isRenOwnedWorktree: boolean;
    };

/**
 * Computes the POSIX-normalized relative path from `worktreeRoot` to `cwd`, resolving symlinks
 * and Windows case variations asynchronously via `getRealpathAwareRelativePathAsync`. Returns
 * `""` at the root, `"packages/foo"` inside a subdirectory, or `null` when `cwd` is outside
 * `worktreeRoot`.
 */
export async function resolveWorktreeRelativeCwd({
  worktreeRoot,
  cwd,
}: {
  worktreeRoot: string;
  cwd: string;
}): Promise<string | null> {
  const relative = await getRealpathAwareRelativePathAsync({
    root: worktreeRoot,
    candidate: cwd,
  });
  return relative === null ? null : relative.replace(/\\/g, "/");
}

/**
 * What a checkout is, without the state of its files. Reports the same identity fields as
 * `getCheckoutStatus` but never scans the working tree (`status`), compares against a base, or
 * counts commits, so reading many checkouts in the background stays cheap.
 */
export async function getCheckoutIdentity(
  cwd: string,
  context?: CheckoutContext,
): Promise<CheckoutIdentity> {
  const inspected = await inspectCheckoutContext(cwd, context, { includeAbsoluteGitDir: false });
  if (!inspected) {
    return { isGit: false };
  }
  const { worktreeRoot, currentBranch, remoteUrl, renWorktree } = inspected;
  const mainRepoRoot = await getMainRepoRootFromCommonDir({
    cwd,
    commonDir: inspected.gitCommonDir,
    worktreeRoot,
    context,
  }).catch(() => null);
  // `getCheckoutStatus` reports a worktree as ren-owned only when it also resolves a base.
  let hasResolvedBase = false;
  if (renWorktree.isRenOwnedWorktree) {
    const storedBaseRef = storedBaseRefFromMetadata(await readRenWorktreeMetadata(worktreeRoot));
    if (storedBaseRef !== null) {
      hasResolvedBase = true;
    } else {
      const runGit = getRunGitCommand(context);
      const { refsSnapshot, remotes } = await readCheckoutRefs({
        cwd,
        runGit,
        context,
        topology: inspected.topology,
        configSnapshot: inspected.configSnapshot,
        gitCommonDir: inspected.gitCommonDir,
      });
      hasResolvedBase = Boolean(
        await resolveRepositoryDefaultBranch(cwd, runGit, {
          refsSnapshot,
          remotes,
          currentBranch,
        }),
      );
    }
  }
  const isRenOwnedWorktree = renWorktree.isRenOwnedWorktree && hasResolvedBase;
  const isLinkedCheckout = mainRepoRoot !== null && !areEquivalentPaths(mainRepoRoot, worktreeRoot);
  let reportedMainRepoRoot: string | null = null;
  if (isRenOwnedWorktree) {
    reportedMainRepoRoot = mainRepoRoot ?? worktreeRoot;
  } else if (isLinkedCheckout) {
    reportedMainRepoRoot = mainRepoRoot;
  }
  return {
    isGit: true,
    repoRoot: worktreeRoot,
    gitCommonDir: inspected.gitCommonDir,
    mainRepoRoot: reportedMainRepoRoot,
    currentBranch,
    remoteUrl,
    isRenOwnedWorktree,
  };
}

async function resolveCheckoutStatusDirty(
  cwd: string,
  facts: Extract<CheckoutSnapshotFacts, { isGit: true }>,
  context?: CheckoutContext,
): Promise<boolean> {
  if (facts.worktreeStatus !== undefined && facts.worktreeStatus !== null) {
    return facts.worktreeStatus.isDirty;
  }
  if (context?.preservedWorktreeDirty !== undefined) {
    return context.preservedWorktreeDirty;
  }
  return isWorkingTreeDirty(cwd, context);
}

export async function getCheckoutStatus(
  cwd: string,
  context?: CheckoutContext,
): Promise<CheckoutStatusResult> {
  const facts = await getCheckoutSnapshotFacts(cwd, context);
  if (!facts.isGit) {
    return { isGit: false };
  }

  const worktreeRoot = facts.worktreeRoot;
  const currentBranch = facts.currentBranch;
  const remoteUrl = facts.remoteUrl;
  const renWorktree = facts.renWorktree;
  const isDirty = await resolveCheckoutStatusDirty(cwd, facts, context);
  const hasRemote = remoteUrl !== null;
  const baseRef = facts.resolvedBaseRef;
  const mainRepoRoot = facts.mainRepoRoot;
  const factsContext = { ...context, facts };
  // Ref-derived counts skip the current base branch; the diff consumer still needs its ref.
  const comparisonBaseRef = baseRef
    ? await resolveQualifiedComparisonBaseRef(cwd, baseRef, factsContext).catch(() => null)
    : null;
  const aheadBehind =
    baseRef && currentBranch
      ? await getAheadBehind(cwd, baseRef, currentBranch, factsContext)
      : null;
  // The wire carries the display name: clients label the base with it and send it back to
  // request diffs and merges. The exact ref stays in worktree.json and in facts, where the
  // comparisons and actions read it.
  const displayBaseRef = baseRef ? branchNameFromRef(baseRef) : null;
  const upstream = projectUpstreamStatus(facts.upstreamStatus);
  const pushRemote = facts.pushTarget?.remoteName ?? null;
  const remotes = {
    hasRemote,
    pullRemote: resolvePullRemote(facts.branchRemoteName, facts.branchMergeRef),
    pushRemote,
    // COMPAT(checkoutFirstPushRemote): added in v0.17.5, remove after 2027-05-24 once the app
    // floor reads pushRemote. v0.17.4 apps offer a regular checkout's first push only when this
    // is set, and the daemon they shipped with set it when the push went to origin.
    firstPushRemote: pushRemote === PUBLISH_REMOTE ? pushRemote : null,
  };

  const worktreeRelativeCwd = await resolveWorktreeRelativeCwd({ worktreeRoot, cwd });

  if (renWorktree.isRenOwnedWorktree && baseRef) {
    return {
      isGit: true,
      repoRoot: worktreeRoot,
      mainRepoRoot: mainRepoRoot ?? worktreeRoot,
      worktreeRelativeCwd,
      currentBranch,
      isDirty,
      baseRef: displayBaseRef ?? baseRef,
      baseRefExact: baseRef,
      comparisonBaseRef,
      defaultBaseRef: facts.defaultBaseRef,
      baseRefBranch: facts.baseRefBranch,
      aheadBehind,
      ...upstream,
      ...remotes,
      remoteUrl,
      isRenOwnedWorktree: true,
    };
  }

  return {
    isGit: true,
    repoRoot: worktreeRoot,
    mainRepoRoot:
      mainRepoRoot && resolve(mainRepoRoot) !== resolve(worktreeRoot) ? mainRepoRoot : null,
    worktreeRelativeCwd,
    currentBranch,
    isDirty,
    baseRef: displayBaseRef,
    baseRefExact: baseRef,
    comparisonBaseRef,
    defaultBaseRef: facts.defaultBaseRef,
    baseRefBranch: facts.baseRefBranch,
    aheadBehind,
    ...upstream,
    ...remotes,
    remoteUrl,
    isRenOwnedWorktree: false,
  };
}

// Workspace history stays complete; base history is bounded context until the
// commits list supports paging older base commits.
const CHECKOUT_BASE_COMMIT_LIMIT = 10;
// Bytes git emits between fields/records. We split parsed output on these.
const COMMIT_FIELD_SEPARATOR = "\x00";
const COMMIT_RECORD_SEPARATOR = "\x1e";
// Record-separated, NUL-field-separated so arbitrary subject text stays parseable.
// `%x1e`/`%x00` are git placeholders (literal text in the arg, real bytes in the
// output) — passing actual NUL bytes as a process arg is rejected by Node.
const COMMIT_LOG_FORMAT = "%x1e%H%x00%h%x00%an%x00%aI%x00%s";

type CheckoutCommitFileStatus = NonNullable<CheckoutCommitFile["status"]>;

interface ParsedCheckoutCommit {
  sha: string;
  shortSha: string;
  authorName: string;
  authorDate: string;
  subject: string;
  files: CheckoutCommitFile[];
}

interface CheckoutCommitLogInput {
  cwd: string;
  revision: string;
  maxCount?: number;
}

function mapNameStatusLetter(letter: string): CheckoutCommitFileStatus | undefined {
  switch (letter) {
    case "A":
      return "added";
    case "C":
      return "added";
    case "M":
      return "modified";
    case "T":
      return "modified";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return undefined;
  }
}

// Git writes the commit header, raw status records, then numstat records.
// Consume path fields with their record so their contents cannot be mistaken
// for a new commit header or Git's human-readable rename notation.
function parseCheckoutCommitRecords(stdout: string): ParsedCheckoutCommit[] {
  const fields = stdout.split(COMMIT_FIELD_SEPARATOR).values();
  const commits: ParsedCheckoutCommit[] = [];
  const statuses = new Map<string, CheckoutCommitFileStatus>();
  let commit: ParsedCheckoutCommit | undefined;
  for (const field of fields) {
    if (field.startsWith(COMMIT_RECORD_SEPARATOR)) {
      commit = {
        sha: field.slice(1),
        shortSha: fields.next().value ?? "",
        authorName: fields.next().value ?? "",
        authorDate: fields.next().value ?? "",
        subject: fields.next().value ?? "",
        files: [],
      };
      commits.push(commit);
      statuses.clear();
      continue;
    }
    if (!commit || !field) continue;
    // Git separates the header from the first raw record with a newline.
    if (field.startsWith(":") || field.startsWith("\n:")) {
      const letter = field[field.lastIndexOf(" ") + 1];
      if (letter === "R" || letter === "C") fields.next();
      const path = fields.next().value;
      const status = mapNameStatusLetter(letter);
      if (path && status) statuses.set(path, status);
      continue;
    }
    const entry = readNumstatEntry(field, fields);
    if (entry?.stat) {
      const { path, stat } = entry;
      const status = statuses.get(path);
      commit.files.push({
        path,
        additions: stat.additions,
        deletions: stat.deletions,
        ...(status ? { status } : {}),
      });
    }
  }
  return commits;
}

// Returns commits reachable from HEAD that are not reachable from any remote ref.
async function getUnpushedCommitShas(cwd: string, context?: CheckoutContext): Promise<Set<string>> {
  const { stdout } = await runGitCommand(["rev-list", "HEAD", "--not", "--remotes"], {
    cwd,
    envOverlay: READ_ONLY_GIT_ENV,
    logger: context?.logger,
  });
  return new Set(
    stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

async function getCheckoutCommitRecords({
  cwd,
  revision,
  maxCount,
}: CheckoutCommitLogInput): Promise<ParsedCheckoutCommit[]> {
  const args = [
    "log",
    revision,
    "--root",
    "--diff-merges=first-parent",
    // Signature diagnostics would prefix the NUL-delimited commit header.
    "--no-show-signature",
    "--no-relative",
    "-z",
    `--format=${COMMIT_LOG_FORMAT}`,
    "--raw",
    "--numstat",
    "-M",
  ];
  if (maxCount !== undefined) {
    args.splice(2, 0, `--max-count=${maxCount}`);
  }

  const result = await runGitCommand(args, { cwd, envOverlay: READ_ONLY_GIT_ENV });
  if (result.truncated) {
    throw new Error("Commit history exceeded the git output limit");
  }
  return parseCheckoutCommitRecords(result.stdout);
}

export interface CheckoutCommitsResult {
  baseRef: string | null;
  commits: CheckoutCommit[];
}

async function tryResolveCheckoutCommitsBaseRef(
  cwd: string,
  baseRef: string | null,
  currentBranch: string,
): Promise<SelectedBaseRef | null> {
  if (!baseRef) {
    return null;
  }
  const normalizedBaseRef = branchNameFromRef(baseRef);
  if (
    !normalizedBaseRef ||
    (!isQualifiedBranchRef(baseRef) && normalizedBaseRef === currentBranch)
  ) {
    return null;
  }
  try {
    return await resolveMostAheadBaseRef(cwd, baseRef);
  } catch (error) {
    if (isQualifiedBranchRef(baseRef)) {
      throw error;
    }
    return null;
  }
}

export async function listCheckoutCommits({
  cwd,
  context,
}: {
  cwd: string;
  context?: CheckoutContext;
}): Promise<CheckoutCommitsResult> {
  const currentBranch = await getCurrentBranch(cwd);
  if (!currentBranch) {
    return { baseRef: null, commits: [] };
  }

  const { resolvedBaseRef } = await resolveBaseRefForCwd(cwd, context);
  const normalizedBaseRef = resolvedBaseRef ? branchNameFromRef(resolvedBaseRef) : null;
  let comparisonBaseRef = await tryResolveCheckoutCommitsBaseRef(
    cwd,
    resolvedBaseRef,
    currentBranch,
  );
  if (!comparisonBaseRef && normalizedBaseRef && normalizedBaseRef !== currentBranch) {
    // Saved worktree metadata can outlive a renamed or deleted base branch.
    const runGit = getRunGitCommand(context);
    const { refsSnapshot, remotes } = await readCheckoutRefs({ cwd, runGit, context });
    comparisonBaseRef = await tryResolveCheckoutCommitsBaseRef(
      cwd,
      await resolveRepositoryDefaultBranch(cwd, runGit, {
        refsSnapshot,
        remotes,
      }),
      currentBranch,
    );
  }

  let workspaceRecords: ParsedCheckoutCommit[] = [];
  let baseRevision = "HEAD";
  if (comparisonBaseRef) {
    const [records, mergeBase] = await Promise.all([
      getCheckoutCommitRecords({ cwd, revision: `${comparisonBaseRef.ref}..HEAD` }),
      tryResolveMergeBase(cwd, comparisonBaseRef.ref),
    ]);
    workspaceRecords = records;
    baseRevision = mergeBase ?? "";
  }

  const baseRecords = baseRevision
    ? await getCheckoutCommitRecords({
        cwd,
        revision: baseRevision,
        maxCount: CHECKOUT_BASE_COMMIT_LIMIT,
      })
    : [];
  const records = [...workspaceRecords, ...baseRecords];
  if (records.length === 0) {
    return { baseRef: comparisonBaseRef?.name ?? null, commits: [] };
  }

  const unpushedShas = await getUnpushedCommitShas(cwd);
  const workspaceShas = new Set(workspaceRecords.map((record) => record.sha));

  const commits = records.map((record) => ({
    sha: record.sha,
    shortSha: record.shortSha,
    subject: record.subject,
    authorName: record.authorName,
    authorDate: record.authorDate,
    isOnRemote: !unpushedShas.has(record.sha),
    isOnBase: !workspaceShas.has(record.sha),
    files: record.files,
  }));

  return { baseRef: comparisonBaseRef?.name ?? null, commits };
}

export interface CheckoutShortstat {
  additions: number;
  deletions: number;
}

export function parseShortstatCounts(text: string): CheckoutShortstat {
  const trimmed = text.trim();
  if (!trimmed) {
    return { additions: 0, deletions: 0 };
  }

  const addMatch = trimmed.match(/(\d+)\s+insertion/);
  const delMatch = trimmed.match(/(\d+)\s+deletion/);
  return {
    additions: addMatch ? Number.parseInt(addMatch[1]!, 10) : 0,
    deletions: delMatch ? Number.parseInt(delMatch[1]!, 10) : 0,
  };
}

function parseCheckoutShortstat(text: string): CheckoutShortstat | null {
  const counts = parseShortstatCounts(text);
  if (counts.additions === 0 && counts.deletions === 0) {
    return null;
  }
  return counts;
}

export async function computeTrackedWorktreeShortstat(
  cwd: string,
  context?: CheckoutContext,
): Promise<CheckoutShortstat> {
  const runGit = getRunGitCommand(context);
  try {
    const { stdout } = await runGit(["diff", "--shortstat", "HEAD"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
    return parseShortstatCounts(stdout);
  } catch {
    const [staged, unstaged] = await Promise.all([
      runGit(["diff", "--cached", "--shortstat"], {
        cwd,
        envOverlay: READ_ONLY_GIT_ENV,
      }).catch(() => ({ stdout: "" })),
      runGit(["diff", "--shortstat"], {
        cwd,
        envOverlay: READ_ONLY_GIT_ENV,
      }).catch(() => ({ stdout: "" })),
    ]);
    const a = parseShortstatCounts(staged.stdout);
    const b = parseShortstatCounts(unstaged.stdout);
    return {
      additions: a.additions + b.additions,
      deletions: a.deletions + b.deletions,
    };
  }
}

const UNTRACKED_SHORTSTAT_MAX_FILES = 500;

export async function countUntrackedFileLines(
  cwd: string,
  files: readonly string[],
  options?: { maxFiles?: number; maxFileBytes?: number },
): Promise<number> {
  const maxFiles = options?.maxFiles ?? UNTRACKED_SHORTSTAT_MAX_FILES;
  const maxFileBytes = options?.maxFileBytes ?? PER_FILE_DIFF_MAX_BYTES;
  const limit = pLimit(16);
  const counts = await limit.map(files.slice(0, maxFiles), async (file) => {
    const absolutePath = resolve(cwd, file);
    try {
      const metadata = await statFile(absolutePath);
      if (!metadata.isFile() || metadata.size === 0 || metadata.size > maxFileBytes) {
        return 0;
      }
      const buffer = await readFile(absolutePath);
      if (buffer.length === 0 || isLikelyBinaryBuffer(buffer)) return 0;
      return countBufferLines(buffer);
    } catch {
      return 0;
    }
  });
  let additions = 0;
  for (const count of counts) additions += count;
  return additions;
}

async function countUntrackedAdditions(
  cwd: string,
  context?: CheckoutContext,
  throwOnGitError = false,
): Promise<{ additions: number; complete: boolean }> {
  try {
    const { stdout } = await getRunGitCommand(context)(
      ["ls-files", "-z", "--others", "--exclude-standard"],
      {
        cwd,
        envOverlay: READ_ONLY_GIT_ENV,
      },
    );
    const files = stdout.split("\0").filter(Boolean);
    const additions = await countUntrackedFileLines(cwd, files);
    return { additions, complete: true };
  } catch (error) {
    if (throwOnGitError) {
      throw error;
    }
    return { additions: 0, complete: false };
  }
}

function handleShortstatGitError(error: unknown, throwOnGitError = false): null {
  if (throwOnGitError) {
    throw error;
  }
  return null;
}

async function resolveShortstatComparisonOid(
  facts: CheckoutSnapshotFacts | null | undefined,
  comparisonRef: string,
): Promise<string | null> {
  if (!facts?.isGit) {
    return null;
  }
  if (facts.comparisonBaseRef === comparisonRef) {
    return normalizeObjectId(facts.comparisonBaseOid);
  }
  return readFreshRefOidFromFacts(facts, comparisonRef);
}

async function resolveCheckoutMergeBase(input: {
  cwd: string;
  comparisonRef: string;
  facts?: CheckoutSnapshotFacts | null;
  context?: CheckoutContext;
  throwOnGitError?: boolean;
}): Promise<KnownMergeBase | null> {
  const { cwd, comparisonRef, facts, context, throwOnGitError } = input;
  const headOid = facts?.isGit ? normalizeObjectId(facts.headSha) : null;
  const comparisonBaseOid = await resolveShortstatComparisonOid(facts, comparisonRef);

  if (headOid && comparisonBaseOid) {
    if (headOid === comparisonBaseOid) {
      return { mergeBaseOid: headOid, headOid, comparisonRef, comparisonBaseOid };
    }
    const dirs = context?.metadataReader ? getValidatedGitDirsFromFacts(facts) : null;
    if (dirs && context?.metadataReader) {
      try {
        const mergeBaseOid = await context.metadataReader.readMergeBase({
          cwd,
          dirs,
          headOid,
          baseOid: comparisonBaseOid,
          runGit: getRunGitCommand(context),
        });
        return mergeBaseOid ? { mergeBaseOid, headOid, comparisonRef, comparisonBaseOid } : null;
      } catch (error) {
        return handleShortstatGitError(error, throwOnGitError);
      }
    }
  }

  try {
    const result = await getRunGitCommand(context)(["merge-base", "HEAD", comparisonRef], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
      acceptExitCodes: [0, 1],
    });
    if (result.exitCode !== 0) {
      return null;
    }
    const mergeBaseOid = normalizeObjectId(result.stdout.trim());
    return mergeBaseOid ? { mergeBaseOid, headOid, comparisonRef, comparisonBaseOid } : null;
  } catch (error) {
    return handleShortstatGitError(error, throwOnGitError);
  }
}

async function resolveShortstatComparisonRefForCwd(
  cwd: string,
  context?: CheckoutContext,
): Promise<string | null> {
  if (context?.facts?.isGit === false) {
    return null;
  }
  if (!context?.facts?.isGit) {
    try {
      await requireGitRepo(cwd, context);
    } catch {
      return null;
    }
  }

  const facts = context?.facts;
  const localBaseRef = facts?.isGit
    ? facts.resolvedBaseRef
    : await getResolvedBaseRefForCwd(cwd, context);
  const currentBranch = facts?.isGit ? facts.currentBranch : await getCurrentBranch(cwd, context);
  return resolveShortstatComparisonRef({
    cwd,
    currentBranch,
    localBaseRef,
    facts,
    context,
  });
}

async function computeCheckoutShortstatAgainstMergeBase(input: {
  cwd: string;
  mergeBase: string;
  context?: CheckoutContext;
  hasUntracked?: boolean | Promise<boolean | undefined>;
  throwOnGitError?: boolean;
}): Promise<{ shortstat: CheckoutShortstat | null; complete: boolean }> {
  const { cwd, mergeBase, context, hasUntracked, throwOnGitError } = input;
  try {
    const untrackedPromise = (async (): Promise<{ additions: number; complete: boolean }> => {
      const resolvedHasUntracked = hasUntracked !== undefined ? await hasUntracked : undefined;
      if (resolvedHasUntracked === false) {
        return { additions: 0, complete: true };
      }
      return countUntrackedAdditions(cwd, context, throwOnGitError);
    })();

    const [{ stdout }, untracked] = await Promise.all([
      getRunGitCommand(context)(["diff", "--shortstat", mergeBase], {
        cwd,
        envOverlay: READ_ONLY_GIT_ENV,
      }),
      untrackedPromise,
    ]);

    const tracked = parseCheckoutShortstat(stdout);
    let shortstat: CheckoutShortstat | null = null;
    if (tracked) {
      shortstat = {
        additions: tracked.additions + untracked.additions,
        deletions: tracked.deletions,
      };
    } else if (untracked.additions > 0) {
      shortstat = { additions: untracked.additions, deletions: 0 };
    }
    return { shortstat, complete: untracked.complete };
  } catch (error) {
    return { shortstat: handleShortstatGitError(error, throwOnGitError), complete: false };
  }
}

async function isCleanAtMergeBase(
  facts: CheckoutSnapshotFacts | null | undefined,
  mergeBase: string,
  isDirty: boolean | Promise<boolean | undefined> | undefined,
): Promise<boolean> {
  if (isDirty === undefined || !facts?.isGit) {
    return false;
  }
  if (!isSameObjectId(facts.headSha, mergeBase)) {
    return false;
  }
  return (await isDirty) === false;
}

async function getCheckoutShortstatUncached(
  cwd: string,
  context?: CheckoutContext,
  options?: {
    throwOnGitError?: boolean;
    hasUntracked?: boolean | Promise<boolean | undefined>;
    isDirty?: boolean | Promise<boolean | undefined>;
  },
): Promise<CachedShortstatEntry> {
  const comparisonRef = await resolveShortstatComparisonRefForCwd(cwd, context);
  if (!comparisonRef) {
    return { shortstat: null, mergeBase: null };
  }

  const mergeBase = await resolveCheckoutMergeBase({
    cwd,
    comparisonRef,
    facts: context?.facts,
    context,
    throwOnGitError: options?.throwOnGitError,
  });
  if (
    !mergeBase ||
    (await isCleanAtMergeBase(context?.facts, mergeBase.mergeBaseOid, options?.isDirty))
  ) {
    return { shortstat: null, mergeBase };
  }

  const { shortstat, complete } = await computeCheckoutShortstatAgainstMergeBase({
    cwd,
    mergeBase: mergeBase.mergeBaseOid,
    context,
    hasUntracked: options?.hasUntracked,
    throwOnGitError: options?.throwOnGitError,
  });
  return { shortstat, mergeBase: complete ? mergeBase : null };
}

async function resolveShortstatComparisonRef(input: {
  cwd: string;
  currentBranch: string | null;
  localBaseRef: string | null;
  facts?: CheckoutSnapshotFacts | null;
  context?: CheckoutContext;
}): Promise<string | null> {
  const { cwd, currentBranch, localBaseRef, facts, context } = input;
  if (!currentBranch) {
    return null;
  }

  if (localBaseRef && currentBranch !== localBaseRef) {
    try {
      return facts?.isGit && facts.resolvedBaseRef === localBaseRef && facts.comparisonBaseRef
        ? facts.comparisonBaseRef
        : await resolveBestComparisonBaseRef(cwd, localBaseRef, context);
    } catch {
      return null;
    }
  }

  // On the base branch, count against the remote branch Changes compares with.
  const selected = facts?.isGit ? facts.comparisonBaseRef : null;
  if (
    selected &&
    branchNameFromRef(selected) === currentBranch &&
    (selected.startsWith("refs/remotes/") || selected.startsWith("origin/"))
  ) {
    return selected;
  }
  if (facts?.isGit && facts.hasOriginForCurrentBranch !== undefined) {
    return facts.hasOriginForCurrentBranch ? `refs/remotes/origin/${currentBranch}` : null;
  }
  const hasOrigin = await doesGitRefExist(cwd, `refs/remotes/origin/${currentBranch}`, context);
  return hasOrigin ? `origin/${currentBranch}` : null;
}

function getOrLoadCheckoutShortstat(
  cwd: string,
  context?: CheckoutContext,
  options?: CheckoutReadCacheOptions,
): Promise<CheckoutShortstat | null> {
  const cacheKey = getShortstatCacheKey(cwd);
  const onMergeBaseResolved = context?.onMergeBaseResolved;
  if (!options?.force) {
    const cached = shortstatCache.get(cacheKey);
    if (cached !== undefined) {
      onMergeBaseResolved?.(cached.mergeBase);
      return Promise.resolve(cached.shortstat);
    }

    const existing = shortstatInFlight.get(cacheKey);
    if (existing) {
      return existing.then((entry) => {
        onMergeBaseResolved?.(entry.mergeBase);
        return entry.shortstat;
      });
    }
  }

  const load = getCheckoutShortstatUncached(cwd, context, {
    hasUntracked: options?.hasUntracked,
    isDirty: options?.isDirty,
  })
    .then((entry) => {
      shortstatCache.set(cacheKey, entry);
      return entry;
    })
    .finally(() => {
      shortstatInFlight.delete(cacheKey);
    });

  shortstatInFlight.set(cacheKey, load);
  return load.then((entry) => {
    onMergeBaseResolved?.(entry.mergeBase);
    return entry.shortstat;
  });
}

export async function getCheckoutShortstat(
  cwd: string,
  context?: CheckoutContext,
  options?: CheckoutReadCacheOptions,
): Promise<CheckoutShortstat | null> {
  return getOrLoadCheckoutShortstat(cwd, context, options);
}

export interface CheckoutRefDerivedState {
  aheadBehind: AheadBehind | null;
  diffStat: CheckoutShortstat | null;
  upstreamStatus: UpstreamStatus;
}

function normalizeRemoteTrackingRef(ref: string): string {
  return ref.startsWith("refs/remotes/") ? ref.slice("refs/remotes/".length) : ref;
}

function checkoutFactsConfiguredRemoteRef(
  facts: Extract<CheckoutSnapshotFacts, { isGit: true }>,
): string | null {
  const trackedBranch = facts.branchMergeRef?.startsWith("refs/heads/")
    ? facts.branchMergeRef.slice("refs/heads/".length)
    : null;
  return facts.branchRemoteName && facts.branchRemoteName !== "." && trackedBranch
    ? `${facts.branchRemoteName}/${trackedBranch}`
    : null;
}

function getCheckoutRefMovement(
  facts: Extract<CheckoutSnapshotFacts, { isGit: true }>,
  movedRemoteRefs: ReadonlySet<string>,
): {
  baseMoved: boolean;
  comparisonRef: string | null;
  currentBranch: string | null;
  normalizedResolvedBase: string | null;
  upstreamMoved: boolean;
  upstreamRef: string | null;
} {
  const currentBranch = facts.currentBranch;
  const comparisonRef = facts.comparisonBaseRef;
  const normalizedMoves = new Set([...movedRemoteRefs].map(normalizeRemoteTrackingRef));
  const normalizedResolvedBase = facts.resolvedBaseRef
    ? branchNameFromRef(facts.resolvedBaseRef)
    : null;
  const shortstatRemoteRef =
    currentBranch && (!normalizedResolvedBase || normalizedResolvedBase === currentBranch)
      ? `origin/${currentBranch}`
      : null;
  const baseMoved = [facts.storedBaseRef, facts.resolvedBaseRef, comparisonRef, shortstatRemoteRef]
    .filter((ref): ref is string => Boolean(ref))
    .map(normalizeRemoteTrackingRef)
    .some((ref) => normalizedMoves.has(ref));
  const upstreamRef =
    configuredUpstreamRef(facts.upstreamStatus) ?? checkoutFactsConfiguredRemoteRef(facts);
  const upstreamMoved = upstreamRef
    ? normalizedMoves.has(normalizeRemoteTrackingRef(upstreamRef))
    : false;
  return {
    baseMoved,
    comparisonRef,
    currentBranch,
    normalizedResolvedBase,
    upstreamMoved,
    upstreamRef,
  };
}

async function refreshDerivedDiffStat(input: {
  cwd: string;
  currentBranch: string | null;
  freshFacts: Extract<CheckoutSnapshotFacts, { isGit: true }>;
  freshContext: CheckoutContext;
  currentDiffStat: CheckoutShortstat | null;
  previousKnownMergeBase?: KnownMergeBase | null;
}): Promise<{ diffStat: CheckoutShortstat | null; mergeBase: KnownMergeBase | null }> {
  const { cwd, currentBranch, freshFacts, freshContext, currentDiffStat, previousKnownMergeBase } =
    input;
  const shortstatComparisonRef = await resolveShortstatComparisonRef({
    cwd,
    currentBranch,
    localBaseRef: freshFacts.resolvedBaseRef,
    facts: freshFacts,
    context: freshContext,
  });
  if (!shortstatComparisonRef) {
    return { diffStat: null, mergeBase: null };
  }
  const nextMergeBase = await resolveCheckoutMergeBase({
    cwd,
    comparisonRef: shortstatComparisonRef,
    facts: freshFacts,
    context: freshContext,
    throwOnGitError: true,
  });
  if (!nextMergeBase) {
    return { diffStat: null, mergeBase: null };
  }
  const sameComparisonRef =
    previousKnownMergeBase !== null &&
    previousKnownMergeBase !== undefined &&
    previousKnownMergeBase.comparisonRef === shortstatComparisonRef;
  const sameHeadOid =
    sameComparisonRef && isSameObjectId(previousKnownMergeBase.headOid, nextMergeBase.headOid);
  const sameMergeBaseOid =
    sameHeadOid && isSameObjectId(nextMergeBase.mergeBaseOid, previousKnownMergeBase.mergeBaseOid);
  if (sameMergeBaseOid) {
    // Merge-base did not change (e.g. origin/main fast-forward), and neither HEAD nor
    // the working tree moved — preserve existing diffStat without running diff/ls-files.
    return { diffStat: currentDiffStat, mergeBase: nextMergeBase };
  }
  const { shortstat, complete } = await computeCheckoutShortstatAgainstMergeBase({
    cwd,
    mergeBase: nextMergeBase.mergeBaseOid,
    context: freshContext,
    throwOnGitError: true,
  });
  return { diffStat: shortstat, mergeBase: complete ? nextMergeBase : null };
}

async function resolveDerivedUpstreamStatus(input: {
  cwd: string;
  currentBranch: string;
  upstreamRef: string;
  comparisonRef: string | null;
  baseMoved: boolean;
  aheadBehind: AheadBehind | null;
  freshFacts: Extract<CheckoutSnapshotFacts, { isGit: true }>;
  context?: CheckoutContext;
}): Promise<UpstreamStatus> {
  const {
    cwd,
    currentBranch,
    upstreamRef,
    comparisonRef,
    baseMoved,
    aheadBehind,
    freshFacts,
    context,
  } = input;
  const normalizedUpstream = normalizeRemoteTrackingRef(upstreamRef);
  const normalizedComparison = comparisonRef ? normalizeRemoteTrackingRef(comparisonRef) : null;
  // The base count is null on the base branch itself, so it can only stand in for the
  // upstream count when the refresh produced one.
  let upstreamAheadBehind: AheadBehind | null;
  if (baseMoved && aheadBehind && normalizedComparison === normalizedUpstream) {
    upstreamAheadBehind = aheadBehind;
  } else {
    const freshUpstreamOid = await readFreshRefOidFromFacts(freshFacts, upstreamRef);
    upstreamAheadBehind = isSameObjectId(getBranchHeadOidFromFacts(freshFacts), freshUpstreamOid)
      ? { ahead: 0, behind: 0 }
      : await getAheadBehindForComparisonRef(cwd, upstreamRef, currentBranch, context);
  }
  if (!upstreamAheadBehind) {
    return { state: "unknown" };
  }
  return {
    state: "tracked",
    ref: configuredUpstreamRef(freshFacts.upstreamStatus) ?? `refs/remotes/${normalizedUpstream}`,
    aheadBehind: upstreamAheadBehind,
  };
}

async function refreshFactsComparisonBaseOid(
  facts: Extract<CheckoutSnapshotFacts, { isGit: true }>,
  baseMoved: boolean,
): Promise<Extract<CheckoutSnapshotFacts, { isGit: true }>> {
  if (!baseMoved) {
    return facts;
  }
  const comparisonBaseOid = await readFreshRefOidFromFacts(facts, facts.comparisonBaseRef);
  return { ...facts, comparisonBaseOid };
}

export async function getCheckoutRefDerivedState(
  cwd: string,
  facts: Extract<CheckoutSnapshotFacts, { isGit: true }>,
  current: Pick<CheckoutRefDerivedState, "aheadBehind" | "diffStat">,
  movedRemoteRefs: ReadonlySet<string>,
  context?: CheckoutContext,
): Promise<CheckoutRefDerivedState> {
  const {
    baseMoved,
    comparisonRef,
    currentBranch,
    normalizedResolvedBase,
    upstreamMoved,
    upstreamRef,
  } = getCheckoutRefMovement(facts, movedRemoteRefs);

  const freshFacts = await refreshFactsComparisonBaseOid(facts, baseMoved);
  const freshContext: CheckoutContext = { ...context, facts: freshFacts };

  const aheadBehind =
    baseMoved && currentBranch && freshFacts.resolvedBaseRef
      ? await getAheadBehind(cwd, freshFacts.resolvedBaseRef, currentBranch, freshContext)
      : current.aheadBehind;

  let diffStat = current.diffStat;
  let resolvedMergeBase: KnownMergeBase | null = context?.knownMergeBase ?? null;
  const shouldRefreshDiff =
    baseMoved || (upstreamMoved && currentBranch === normalizedResolvedBase);
  if (shouldRefreshDiff) {
    const refreshedDiff = await refreshDerivedDiffStat({
      cwd,
      currentBranch,
      freshFacts,
      freshContext,
      currentDiffStat: current.diffStat,
      previousKnownMergeBase: context?.knownMergeBase,
    });
    diffStat = refreshedDiff.diffStat;
    resolvedMergeBase = refreshedDiff.mergeBase;
  }

  const upstreamStatus =
    upstreamMoved && currentBranch && upstreamRef
      ? await resolveDerivedUpstreamStatus({
          cwd,
          currentBranch,
          upstreamRef,
          comparisonRef,
          baseMoved,
          aheadBehind,
          freshFacts,
          context,
        })
      : freshFacts.upstreamStatus;

  if (baseMoved) {
    context?.onComparisonBaseOidResolved?.(freshFacts.comparisonBaseOid ?? null);
  }
  context?.onMergeBaseResolved?.(resolvedMergeBase);

  return { aheadBehind, diffStat, upstreamStatus };
}

export interface CheckoutWorktreeState {
  isDirty: boolean;
  diffStat: CheckoutShortstat | null;
}

export async function getCheckoutWorktreeState(
  cwd: string,
  context: CheckoutContext,
): Promise<CheckoutWorktreeState> {
  const statusPromise = readGitWorktreeDirtyState(cwd, getRunGitCommand(context), context.logger);
  // Handle rejections on the derived branch passed into getCheckoutShortstat so a failing
  // status command cannot trigger an unhandled rejection while Promise.all awaits both.
  const settledStatusPromise = statusPromise.then(
    (value) => value,
    () => null,
  );
  const expectedHeadSha = context.facts?.isGit ? context.facts.headSha : null;
  const [status, diffStat] = await Promise.all([
    statusPromise,
    getCheckoutShortstat(cwd, context, {
      force: true,
      hasUntracked: settledStatusPromise.then((value) => (value ? value.hasUntracked : undefined)),
      isDirty: settledStatusPromise.then((value) => {
        if (!value) {
          return undefined;
        }
        // If HEAD moved since facts were captured (or status lacked a valid OID), fail closed
        // so the clean-at-base shortcut never skips diffing against stale facts.
        if (!isSameObjectId(value.headOid, expectedHeadSha)) {
          return undefined;
        }
        return value.isDirty;
      }),
    }),
  ]);
  return { isDirty: status.isDirty, diffStat };
}

// Git's working-tree diff ignores files absent from the index, even when they
// exist in the comparison tree. Restore those entries only in a private index.
export async function prepareAllChangesIndexWithUntracked(
  cwd: string,
  baseRef: string,
  prefetchedUntracked?: Promise<string[]>,
) {
  const paths = prefetchedUntracked
    ? await prefetchedUntracked
    : (
        await runGitCommand(["ls-files", "-z", "--others", "--exclude-standard"], {
          cwd,
          envOverlay: READ_ONLY_GIT_ENV,
        })
      ).stdout
        .split("\0")
        .filter(Boolean);
  if (paths.length === 0) return { snapshot: null, untrackedPaths: paths };
  let entries = "";
  for (let start = 0; start < paths.length; start += TRACKED_DIFF_BATCH_SIZE) {
    const result = await runGitWithLiteralPaths(
      ["ls-tree", "-r", "-z", baseRef],
      paths.slice(start, start + TRACKED_DIFF_BATCH_SIZE),
      { cwd, envOverlay: READ_ONLY_GIT_ENV },
    );
    entries += result.stdout;
  }
  if (!entries) return { snapshot: null, untrackedPaths: paths };
  const snapshot = await snapshotComparisonIndex(cwd);
  try {
    await runGitCommand(["update-index", "-z", "--index-info"], {
      cwd,
      input: entries,
      envOverlay: { ...READ_ONLY_GIT_ENV, GIT_INDEX_FILE: snapshot.indexFile },
    });
    return { snapshot, untrackedPaths: null };
  } catch (error) {
    await snapshot.cleanup();
    throw error;
  }
}

export async function prepareAllChangesIndex(cwd: string, baseRef: string) {
  return (await prepareAllChangesIndexWithUntracked(cwd, baseRef)).snapshot;
}

// write-tree rewrites its index. A private snapshot prevents an index read from
// invalidating the observation that requested it.
//
// Git re-reads a file whose stat matches its index entry only when the entry is
// not older than the index file ("racy git"). A fresh copy would be newer than
// every entry, so a same-size edit made in the tick the index was written would
// read as unchanged. The copy takes the source's mtime, read before copying and
// rounded down to the second, so it is never later than the source.
export async function snapshotComparisonIndex(cwd: string) {
  const directory = await mkdtemp(resolve(tmpdir(), "ren-comparison-index-"));
  const indexFile = resolve(directory, "index");
  try {
    const index = await runGitCommand(["rev-parse", "--git-path", "index"], {
      cwd,
      envOverlay: READ_ONLY_GIT_ENV,
    });
    const source = resolveGitRevParsePath(cwd, index.stdout);
    if (!source) throw new Error("Git did not return an index path");
    try {
      const { atime, mtimeMs } = await statFile(source);
      await copyFile(source, indexFile);
      await utimes(indexFile, atime, Math.floor(mtimeMs / 1000));
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      await runGitCommand(["read-tree", "--empty"], {
        cwd,
        envOverlay: { ...READ_ONLY_GIT_ENV, GIT_INDEX_FILE: indexFile },
      });
    }
    return { indexFile, cleanup: () => rm(directory, { recursive: true, force: true }) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

// The remote `git pull` fetches a branch from when the branch has a configured upstream, which
// git names "." when the upstream is a local branch. Checkout status reports it so that clients
// offer Pull for any upstream, not only one on origin.
function resolvePullRemote(
  branchRemoteName: string | null,
  branchMergeRef: string | null,
): string | null {
  return branchMergeRef === null ? null : branchRemoteName;
}

// A branch with no upstream on a remote is published here.
const PUBLISH_REMOTE = "origin";

// Where Push sends the current branch. In a checkout that has origin, in order: the branch's push
// remote with a HEAD push refspec, then its upstream, then origin under the branch's own name,
// which sets the upstream. Without origin, see resolvePushWithoutOrigin. Checkout status reports
// the remote of this target, so the Push offer and the push cannot disagree.
export type PushTarget =
  | { kind: "configured"; remoteName: string; headRef: string }
  | { kind: "upstream"; remoteName: string; headRef: string }
  | { kind: "publish"; remoteName: typeof PUBLISH_REMOTE };

// Push has nowhere to send the branch. The reason is written for the user.
interface PushRefusal {
  kind: "refused";
  reason: string;
}

function pushTargetOrNull(resolved: PushTarget | PushRefusal | null): PushTarget | null {
  return resolved === null || resolved.kind === "refused" ? null : resolved;
}

interface ResolvePushTargetInput {
  cwd: string;
  storedBranchName: string;
  // Known by the caller. Looked up when absent.
  renWorktree?: RenWorktreeForCwd;
  context?: CheckoutContext;
}

async function resolvePushTarget(input: ResolvePushTargetInput): Promise<PushTarget | PushRefusal> {
  const { cwd, storedBranchName, context } = input;
  if ((await getOriginRemoteUrl(cwd, context)) === null) {
    return resolvePushWithoutOrigin(input);
  }
  const configured = await getCurrentBranchConfiguredPushTarget(cwd, storedBranchName, context);
  if (configured) {
    return { kind: "configured", ...configured };
  }
  // In a checkout that has origin, Push has always followed the upstream, whatever the upstream
  // branch is called.
  const upstream = await getCurrentBranchUpstreamPushTarget(cwd, storedBranchName, context);
  if (upstream) {
    return { kind: "upstream", ...upstream };
  }
  return resolvePublish(input);
}

// Without origin, Push follows the upstream only when the upstream branch has the branch's own
// name and plain `git push` would update that same branch. A differently named upstream is often
// a shared base branch, as with `feature` tracking `upstream/main`. Git's own push settings
// (branch.<name>.pushRemote, remote.pushDefault, remote.<name>.push, push.default) can send the
// branch elsewhere, and then the push is left to the user.
async function resolvePushWithoutOrigin(
  input: ResolvePushTargetInput,
): Promise<PushTarget | PushRefusal> {
  const { cwd, storedBranchName, context } = input;
  const renWorktree = input.renWorktree ?? (await getRenWorktreeForCwd(cwd, { context }));
  if (renWorktree.isRenOwnedWorktree) {
    // ren writes this configuration for a PR checkout, so its push reaches the PR's branch.
    const configured = await getCurrentBranchConfiguredPushTarget(cwd, storedBranchName, context);
    if (configured) {
      return { kind: "configured", ...configured };
    }
  }
  const upstream = await getCurrentBranchUpstreamPushTarget(cwd, storedBranchName, context);
  if (!upstream) {
    return { kind: "refused", reason: `Remote '${PUBLISH_REMOTE}' is not configured.` };
  }
  const upstreamName = `${upstream.remoteName}/${upstream.headRef}`;
  if (upstream.headRef !== storedBranchName) {
    return {
      kind: "refused",
      reason: `Push did not send '${storedBranchName}' to '${upstreamName}' because the branch names differ. Push it from a terminal instead.`,
    };
  }
  const gitPushUpdatesUpstream = await doesGitPushUpdateUpstream({
    cwd,
    storedBranchName,
    upstreamRemoteName: upstream.remoteName,
    context,
  });
  if (!gitPushUpdatesUpstream) {
    return {
      kind: "refused",
      reason: `Push did not send '${storedBranchName}' to '${upstreamName}' because Git's push settings do not confirm that destination. Push it from a terminal instead.`,
    };
  }
  return { kind: "upstream", ...upstream };
}

// Whether plain `git push` on this branch updates the branch's upstream. Git resolves its push
// destination from its own settings and reports none when it cannot name a single one. The
// remote is compared by name as well, because two remotes can map onto one remote-tracking ref.
// Matching mode is left to the user: Git then sends the branch only when the remote still has
// it, and the checkout's remote-tracking refs can outlive a branch deleted on the remote.
async function doesGitPushUpdateUpstream(input: {
  cwd: string;
  storedBranchName: string;
  upstreamRemoteName: string;
  context?: CheckoutContext;
}): Promise<boolean> {
  if ((await getGitConfigValue(input.cwd, "push.default", input.context)) === "matching") {
    return false;
  }
  try {
    const { stdout } = await getRunGitCommand(input.context)(
      [
        "for-each-ref",
        "--format=%(push:remotename)%00%(push)%00%(upstream)",
        `refs/heads/${input.storedBranchName}`,
      ],
      { cwd: input.cwd, envOverlay: READ_ONLY_GIT_ENV },
    );
    const [pushRemoteName, pushRef, upstreamRef] = stdout.trim().split("\0");
    return (
      pushRemoteName === input.upstreamRemoteName && Boolean(pushRef) && pushRef === upstreamRef
    );
  } catch {
    return false;
  }
}

// Publishing sends the branch to origin. A regular checkout needs git to push the branch there
// too, so that a fork setup is not published to origin. ren worktrees always publish to origin.
async function resolvePublish(input: ResolvePushTargetInput): Promise<PushTarget | PushRefusal> {
  const { cwd, storedBranchName, context } = input;
  const publish: PushTarget = { kind: "publish", remoteName: PUBLISH_REMOTE };
  const [branchRemoteName, branchMergeRef] = await Promise.all([
    getGitConfigValue(cwd, `branch.${storedBranchName}.remote`, context),
    getGitConfigValue(cwd, `branch.${storedBranchName}.merge`, context),
  ]);
  // A branch with a configured upstream gets here when that upstream is not a remote branch, as
  // when it tracks a local branch. It goes to origin as before.
  if (branchRemoteName !== null && branchMergeRef !== null) {
    return publish;
  }
  const renWorktree = input.renWorktree ?? (await getRenWorktreeForCwd(cwd, { context }));
  if (renWorktree.isRenOwnedWorktree) {
    return publish;
  }
  const gitPushRemote = await readGitPushRemote({
    cwd,
    storedBranchName,
    branchRemoteName,
    context,
  });
  if (gitPushRemote !== PUBLISH_REMOTE) {
    return {
      kind: "refused",
      reason: `Git is set to push this branch to '${gitPushRemote}', so Push did not publish it to '${PUBLISH_REMOTE}'. Push it from a terminal instead.`,
    };
  }
  return publish;
}

async function getCurrentBranchConfiguredPushTarget(
  cwd: string,
  currentBranch: string,
  context?: CheckoutContext,
): Promise<{ remoteName: string; headRef: string } | null> {
  const remoteName = await getGitConfigValue(cwd, `branch.${currentBranch}.pushRemote`, context);
  const pushRefspec = remoteName
    ? await getGitConfigValue(cwd, `remote.${remoteName}.push`, context)
    : null;
  const headRef = parseHeadPushRefspec(pushRefspec);
  if (!remoteName || !headRef) {
    return null;
  }
  const remoteUrl = await getGitConfigValue(cwd, `remote.${remoteName}.url`, context);
  return remoteUrl ? { remoteName, headRef } : null;
}

async function getCurrentBranchUpstreamPushTarget(
  cwd: string,
  currentBranch: string,
  context?: CheckoutContext,
): Promise<{ remoteName: string; headRef: string } | null> {
  const remoteName = await getGitConfigValue(cwd, `branch.${currentBranch}.remote`, context);
  const mergeRef = remoteName
    ? await getGitConfigValue(cwd, `branch.${currentBranch}.merge`, context)
    : null;
  const headRef = parseBranchMergeHeadRef(mergeRef);
  if (!remoteName || !headRef) {
    return null;
  }
  const remoteUrl = await getGitConfigValue(cwd, `remote.${remoteName}.url`, context);
  return remoteUrl ? { remoteName, headRef } : null;
}

function parseHeadPushRefspec(refspec: string | null): string | null {
  const prefix = "HEAD:refs/heads/";
  const normalized = refspec?.trim().replace(/^\+/, "");
  if (!normalized?.startsWith(prefix)) {
    return null;
  }
  const headRef = normalized.slice(prefix.length).trim();
  return headRef.length > 0 ? headRef : null;
}
