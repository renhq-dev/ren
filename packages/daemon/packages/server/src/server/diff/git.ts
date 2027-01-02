import { parseGitRevParsePath } from "../../utils/git-rev-parse-path.js";
import { readGitInputs } from "./inputs.js";
import { Patches } from "./patches.js";
import {
  countBufferLines,
  isLikelyBinaryBuffer,
  isLikelyBinaryFile,
  prepareAllChangesIndex,
  prepareAllChangesIndexWithUntracked,
  PER_FILE_DIFF_MAX_BYTES,
  buildGitPatchArgs,
  snapshotComparisonIndex,
} from "../../utils/checkout-git.js";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import pLimit from "p-limit";
import type { DiffEndpoint, DiffSubscribeRequest } from "@ren/protocol/messages";
import type { DiffEntry, DiffBody } from "@ren/protocol/binary-frames/index";
import {
  runGitCommand,
  type GitCommandOptions,
  type GitCommandResult,
} from "../../utils/run-git-command.js";
import { parseDiff, type DiffLine } from "../utils/diff-highlighter.js";

export type Compare = Omit<DiffSubscribeRequest, "type" | "requestId">;
export interface ComparisonRevisions {
  refs: Map<string, string | null>;
}

export function isMovingRevision(rev: string): boolean {
  return !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(rev);
}

export interface ListedFile {
  entry: DiffEntry;
  identity: string;
  source: { kind: "tracked" } | { kind: "untracked"; size: number };
}
interface WorktreeInput {
  /** Comparison-side mode, or null when the file is added/untracked on this side. */
  oldMode: string | null;
  /** Comparison-side blob, or null when the file is added/untracked on this side. */
  oldBlob: string | null;
  /** A regular file whose bytes readGitInputs blob-hashes. */
  hashed: boolean;
  /** Content Git cannot read as a regular file, such as a symlink target or submodule state. */
  literal: string | null;
}
interface ResolvedComparison {
  baseSha: string;
  headSha: string;
  mergeBaseSha: string;
  comparisonBaseSha: string;
}
export type DiffFileRead = { kind: "ready"; body: DiffBody; bytes: number } | { kind: "too_large" };
export interface Comparison extends Pick<
  ResolvedComparison,
  "baseSha" | "headSha" | "mergeBaseSha"
> {
  files: ListedFile[];
  close(): Promise<void>;
  selectBodies(paths: ReadonlySet<string>): void;
  hasInterpretationChanged(): Promise<boolean>;
  read(
    file: ListedFile,
    budget?: { remainingBytes?: number; maxPatchBytes?: number },
  ): Promise<DiffFileRead>;
}
export class DiffReadError extends Error {
  constructor(
    readonly code: "INVALID_COMPARE" | "NOT_GIT_REPO" | "REF_NOT_FOUND",
    message: string,
  ) {
    super(message);
  }
}
const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const LIST_ATTEMPTS = 3;
const WORKTREE_IO_CONCURRENCY = 16;
function isVanishedPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
export function validateCompare(compare: Compare): void {
  if (compare.head.kind === "empty")
    throw new DiffReadError("INVALID_COMPARE", "The head cannot be empty");
  if (compare.base.kind === "worktree")
    throw new DiffReadError("INVALID_COMPARE", "The working tree cannot be the base");
  if (compare.base.kind === "index" && compare.head.kind !== "worktree")
    throw new DiffReadError("INVALID_COMPARE", "An index base requires a working tree head");
  if (compare.mergeBase && compare.base.kind !== "rev")
    throw new DiffReadError("INVALID_COMPARE", "Merge base requires a revision base");
}
export async function worktreeRoot(cwd: string): Promise<string> {
  const result = await runGitCommand(["rev-parse", "--show-toplevel"], {
    cwd,
    acceptExitCodes: [0, 128],
  });
  if (result.exitCode !== 0) throw new DiffReadError("NOT_GIT_REPO", "Not a git repository");
  const root = parseGitRevParsePath(result.stdout);
  if (root === null) throw new DiffReadError("NOT_GIT_REPO", "Git returned no working tree root");
  return resolve(root);
}
async function resolveEndpoint(
  cwd: string,
  endpoint: DiffEndpoint,
  indexFile: string | null,
  revisions?: ComparisonRevisions,
): Promise<string> {
  if (endpoint.kind === "empty") return EMPTY;
  if (endpoint.kind === "index") {
    if (indexFile === null) throw new Error("Index comparisons require an index snapshot");
    const result = await runGitCommand(["write-tree"], {
      cwd,
      envOverlay: { GIT_INDEX_FILE: indexFile },
    });
    return result.stdout.trim();
  }
  const ref = endpoint.kind === "rev" ? endpoint.rev : "HEAD";
  const result = await runGitCommand(
    ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    {
      cwd,
      acceptExitCodes: [0, 128],
    },
  );
  const sha = result.exitCode === 0 ? result.stdout.trim() : null;
  if (isMovingRevision(ref)) revisions?.refs.set(ref, sha);
  if (sha !== null) return sha;
  if (ref === "HEAD") {
    const unborn = await runGitCommand(["rev-parse", "--verify", "HEAD"], {
      cwd,
      acceptExitCodes: [0, 128],
    });
    if (unborn.exitCode !== 0) return EMPTY;
  }
  throw new DiffReadError("REF_NOT_FOUND", `Revision not found: ${ref}`);
}
function parseStatsFields(
  fields: readonly string[],
  startIndex: number,
): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const stats = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  for (let index = startIndex; index < fields.length - 1; index++) {
    const line = fields[index];
    const tab = line.indexOf("\t");
    const second = line.indexOf("\t", tab + 1);
    const add = line.slice(0, tab);
    const del = line.slice(tab + 1, second);
    let path = line.slice(second + 1);
    if (!path) {
      index++;
      path = fields[++index];
    }
    stats.set(path, {
      additions: Number(add) || 0,
      deletions: Number(del) || 0,
      binary: add === "-",
    });
  }
  return stats;
}

function parseStats(
  text: string,
): Map<string, { additions: number; deletions: number; binary: boolean }> {
  return parseStatsFields(text.split("\0"), 0);
}
export async function listComparison(
  compare: Compare,
  revisions?: ComparisonRevisions,
): Promise<Comparison> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await listComparisonOnce(compare, revisions, attempt === LIST_ATTEMPTS);
    } catch (error) {
      if (attempt >= LIST_ATTEMPTS || !isVanishedPathError(error)) throw error;
    }
  }
}

async function listComparisonOnce(
  compare: Compare,
  revisions: ComparisonRevisions | undefined,
  skipVanished: boolean,
): Promise<Comparison> {
  validateCompare(compare);
  const cwd = compare.cwd;
  let privateIndex: Awaited<ReturnType<typeof prepareAllChangesIndex>> = null;
  let knownUntrackedPaths: string[] | null = null;
  try {
    const needsAllChangesIndex = compare.head.kind === "worktree" && compare.base.kind !== "index";
    const prefetchedUntracked = needsAllChangesIndex
      ? runGitCommand(["ls-files", "-z", "--others", "--exclude-standard"], {
          cwd,
          envOverlay: { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
        }).then((result) => result.stdout.split("\0").filter(Boolean))
      : undefined;
    void prefetchedUntracked?.catch(() => {});
    const configPromise = runGitCommand(["config", "--null", "--list"], {
      cwd,
      envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
    });
    void configPromise.catch(() => {});
    if (compare.base.kind === "index" || compare.head.kind === "index")
      privateIndex = await snapshotComparisonIndex(cwd);
    const indexFile = privateIndex ? privateIndex.indexFile : null;
    const sameHeadRef =
      compare.head.kind === "worktree" &&
      compare.base.kind === "rev" &&
      compare.base.rev === "HEAD";
    const [baseSha, headSha] = sameHeadRef
      ? await resolveEndpoint(cwd, compare.base, indexFile, revisions).then((sha) => [sha, sha] as const)
      : await Promise.all([
          resolveEndpoint(cwd, compare.base, indexFile, revisions),
          resolveEndpoint(cwd, compare.head, indexFile, revisions),
        ]);
    let mergeBaseSha = "";
    let comparisonBaseSha = baseSha;
    if (compare.mergeBase) {
      const headCommit =
        compare.head.kind === "index"
          ? await resolveEndpoint(cwd, { kind: "rev", rev: "HEAD" }, indexFile, revisions)
          : headSha;
      if (headCommit === EMPTY) comparisonBaseSha = EMPTY;
      else if (baseSha !== EMPTY) {
        const result = await runGitCommand(["merge-base", baseSha, headCommit], {
          cwd,
          acceptExitCodes: [0, 1],
        });
        mergeBaseSha = result.stdout.trim();
        if (mergeBaseSha) comparisonBaseSha = mergeBaseSha;
      }
    }
    if (needsAllChangesIndex) {
      const prepared = await prepareAllChangesIndexWithUntracked(
        cwd,
        comparisonBaseSha,
        prefetchedUntracked,
      );
      privateIndex = prepared.snapshot;
      knownUntrackedPaths = prepared.untrackedPaths;
    }
    return await readComparisonList(
      compare,
      { baseSha, headSha, mergeBaseSha, comparisonBaseSha },
      privateIndex,
      knownUntrackedPaths,
      configPromise,
      skipVanished,
    );
  } catch (error) {
    await privateIndex?.cleanup();
    throw error;
  }
}

async function readComparisonList(
  compare: Compare,
  resolved: ResolvedComparison,
  privateIndex: Awaited<ReturnType<typeof prepareAllChangesIndex>>,
  knownUntrackedPaths: string[] | null,
  configPromise: Promise<GitCommandResult>,
  skipVanished: boolean,
): Promise<Comparison> {
  const { baseSha, headSha, mergeBaseSha, comparisonBaseSha } = resolved;
  const cwd = compare.cwd;
  const args = diffArguments(compare, comparisonBaseSha, headSha);
  const options: GitCommandOptions = {
    cwd,
    envOverlay: {
      GIT_OPTIONAL_LOCKS: "0",
      ...(privateIndex ? { GIT_INDEX_FILE: privateIndex.indexFile } : {}),
    },
  };
  const includeBodies = compare.includeBodies !== false;
  const [tracked, untracked] = await Promise.all([
    readTrackedFiles(compare, args, options, includeBodies),
    compare.head.kind === "worktree"
      ? listUntrackedFiles(options, skipVanished, knownUntrackedPaths)
      : null,
  ]);
  let files = tracked.files;
  const worktreeInputs = tracked.worktreeInputs;
  if (untracked) {
    files.push(...untracked.files);
    if (includeBodies) {
      for (const [path, input] of untracked.worktreeInputs) worktreeInputs.set(path, input);
    }
  }
  files.sort((a, b) => a.entry.path.localeCompare(b.entry.path));
  for (const file of files) tracked.interpretationPaths.add(file.entry.path);
  const hashedPaths = includeBodies
    ? new Set([...worktreeInputs].filter(([, input]) => input.hashed).map(([path]) => path))
    : new Set<string>();
  const literalContent = includeBodies
    ? new Map(
        [...worktreeInputs].flatMap(([path, input]) =>
          input.literal === null ? [] : [[path, input.literal] as const],
        ),
      )
    : new Map<string, string>();
  let gitInputs: Awaited<ReturnType<typeof readGitInputs>> | null = null;
  while (!gitInputs) {
    try {
      gitInputs = await readGitInputs({
        paths: [...tracked.interpretationPaths].sort(),
        hashedPaths,
        options,
        literalContent,
        configPromise,
      });
    } catch (error) {
      const vanished = await findVanishedPaths(cwd, hashedPaths);
      if (vanished.size === 0) throw error;
      const kept = files.filter(
        (file) => file.source.kind === "tracked" || !vanished.has(file.entry.path),
      );
      if (!skipVanished || files.length - kept.length < vanished.size)
        throw [...vanished.values()][0];
      files = kept;
      for (const path of vanished.keys()) {
        hashedPaths.delete(path);
        tracked.interpretationPaths.delete(path);
      }
    }
  }
  if (includeBodies) {
    for (const file of files) {
      if (compare.head.kind === "worktree") {
        const input = worktreeInputs.get(file.entry.path);
        if (!input) throw new Error(`Missing worktree identity for ${file.entry.path}`);
        file.identity = JSON.stringify([
          input.oldMode,
          input.oldBlob,
          gitInputs.identities.get(file.entry.path) ?? null,
          gitInputs.identities.get(file.entry.oldPath ?? file.entry.path) ?? null,
        ]);
        continue;
      }
      file.identity += JSON.stringify([
        gitInputs.identities.get(file.entry.path),
        gitInputs.identities.get(file.entry.oldPath ?? file.entry.path),
      ]);
    }
  }
  const patches = new Patches(args, options, files);
  return {
    baseSha,
    headSha,
    mergeBaseSha,
    files,
    selectBodies: (paths) => patches.select(paths),
    hasInterpretationChanged: gitInputs.hasInterpretationChanged,
    close: async () => {
      await privateIndex?.cleanup();
    },
    async read(file, budget = {}) {
      const maxPatchBytes = budget.maxPatchBytes ?? PER_FILE_DIFF_MAX_BYTES;
      const remainingBytes = budget.remainingBytes ?? maxPatchBytes;
      if (file.source.kind === "untracked") {
        if (remainingBytes === 0 || file.source.size > maxPatchBytes) {
          return { kind: "too_large" };
        }
        if (gitInputs.canSynthesizeUntrackedPatch(file.entry.path, file.source.size)) {
          const synthesized = await readUntrackedPatch(
            cwd,
            file.entry.path,
            remainingBytes,
            maxPatchBytes,
            gitInputs.untrackedBigFileThreshold,
          );
          if (synthesized) return synthesized;
        }
      }
      const result =
        file.source.kind === "untracked"
          ? await runGitCommand(
              buildGitPatchArgs("diff", ["--no-index", "--", "/dev/null", file.entry.path]),
              {
                ...options,
                acceptExitCodes: [0, 1],
                maxOutputBytes: maxPatchBytes + 1,
              },
            )
          : await patches.read(file, maxPatchBytes);
      const bytes = Buffer.byteLength(result.stdout);
      if (result.truncated || bytes > remainingBytes || bytes > maxPatchBytes)
        return { kind: "too_large" };
      const sections = parseDiff(result.stdout).filter(
        (candidate) => candidate.path === file.entry.path,
      );
      if (!sections.length)
        return { kind: "ready", body: { path: file.entry.path, hunks: [] }, bytes };
      const hunks = sections.flatMap((section) => section.hunks);
      return { kind: "ready", body: { path: file.entry.path, hunks }, bytes };
    },
  };
}

function untrackedPatchBytes(
  filePath: string,
  contentBytes: number,
  lineCount: number,
  hasTrailingNewline: boolean,
): number {
  const pathBytes = Buffer.byteLength(filePath);
  const headerRange = lineCount === 1 ? "@@ -0,0 +1 @@" : `@@ -0,0 +1,${lineCount} @@`;
  const headerBytes = 83 + pathBytes * 3 + headerRange.length;
  return headerBytes + contentBytes + lineCount + (hasTrailingNewline ? 0 : 29);
}

async function readUntrackedPatch(
  cwd: string,
  filePath: string,
  remainingBytes: number,
  maxPatchBytes: number,
  bigFileThreshold: number | null,
): Promise<DiffFileRead | null> {
  const absolutePath = resolve(cwd, filePath);
  const meta = await lstat(absolutePath);
  const byteLimit = Math.min(remainingBytes, maxPatchBytes);
  if (meta.isSymbolicLink()) {
    const target = await readlink(absolutePath);
    const bytes = untrackedPatchBytes(filePath, Buffer.byteLength(target), 1, false);
    if (bytes > byteLimit) return { kind: "too_large" };
    return {
      kind: "ready",
      body: {
        path: filePath,
        hunks: [
          {
            oldStart: 0,
            oldCount: 0,
            newStart: 1,
            newCount: 1,
            lines: [
              { type: "header", content: "@@ -0,0 +1 @@" },
              { type: "add", content: target },
            ],
          },
        ],
      },
      bytes,
    };
  }
  if (!meta.isFile()) {
    return { kind: "ready", body: { path: filePath, hunks: [] }, bytes: 0 };
  }
  if (bigFileThreshold !== null && meta.size > bigFileThreshold) return null;
  if (meta.size > byteLimit) return { kind: "too_large" };
  const buffer = await readFile(absolutePath);
  if (bigFileThreshold !== null && buffer.length > bigFileThreshold) return null;
  if (buffer.length > byteLimit) return { kind: "too_large" };
  if (buffer.length === 0) {
    return { kind: "ready", body: { path: filePath, hunks: [] }, bytes: 0 };
  }
  if (isLikelyBinaryBuffer(buffer)) {
    const bytes = Buffer.byteLength(`Binary files /dev/null and b/${filePath} differ\n`);
    if (bytes > byteLimit) return { kind: "too_large" };
    return { kind: "ready", body: { path: filePath, hunks: [] }, bytes };
  }
  const hasTrailingNewline = buffer[buffer.length - 1] === 10;
  const lineCount = countBufferLines(buffer);
  const bytes = untrackedPatchBytes(filePath, buffer.length, lineCount, hasTrailingNewline);
  if (bytes > byteLimit) return { kind: "too_large" };
  const text = buffer.toString("utf8");
  const rawLines = hasTrailingNewline ? text.slice(0, -1).split("\n") : text.split("\n");
  const lines: DiffLine[] = [
    {
      type: "header",
      content: lineCount === 1 ? "@@ -0,0 +1 @@" : `@@ -0,0 +1,${lineCount} @@`,
    },
  ];
  for (let i = 0; i < rawLines.length; i += 1) {
    lines.push({ type: "add", content: rawLines[i] });
  }
  return {
    kind: "ready",
    body: {
      path: filePath,
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: lineCount,
          lines,
        },
      ],
    },
    bytes,
  };
}

async function readTrackedFiles(
  compare: Compare,
  args: string[],
  options: GitCommandOptions,
  includeBodies: boolean,
): Promise<{
  files: ListedFile[];
  worktreeInputs: Map<string, WorktreeInput>;
  interpretationPaths: Set<string>;
}> {
  let fields: string[];
  let rawEndIndex: number;
  let stats: Map<string, { additions: number; deletions: number; binary: boolean }>;
  if (!compare.ignoreWhitespace) {
    const combined = await runGitCommand(
      [...args, "--raw", "--numstat", "--no-abbrev", "-z"],
      options,
    );
    if (combined.truncated) throw new Error("Diff entry list exceeded the git output budget");
    fields = combined.stdout.split("\0");
    rawEndIndex = 0;
    while (rawEndIndex < fields.length - 1 && fields[rawEndIndex].startsWith(":")) {
      const code = fields[rawEndIndex].split(" ")[4]?.[0];
      rawEndIndex += code === "R" || code === "C" ? 3 : 2;
    }
    stats = parseStatsFields(fields, rawEndIndex);
  } else {
    const [raw, stat] = await Promise.all([
      runGitCommand([...args.filter((arg) => arg !== "-w"), "--raw", "--no-abbrev", "-z"], options),
      runGitCommand([...args, "--numstat", "-z"], options),
    ]);
    if (raw.truncated || stat.truncated)
      throw new Error("Diff entry list exceeded the git output budget");
    fields = raw.stdout.split("\0");
    rawEndIndex = fields.length - 1;
    stats = parseStats(stat.stdout);
  }
  const files: ListedFile[] = [];
  const worktreeInputs = new Map<string, WorktreeInput>();
  const interpretationPaths = new Set<string>();
  const pendingWorktreeReads: Array<{
    path: string;
    header: string[];
    text: boolean;
    input: WorktreeInput;
  }> = [];
  for (let index = 0; index < rawEndIndex; index++) {
    const header = fields[index].split(" ");
    const code = header[4]?.[0];
    let path = fields[++index];
    let oldPath: string | null = null;
    if (code === "R" || code === "C") {
      oldPath = path;
      path = fields[++index];
    }
    interpretationPaths.add(path);
    if (oldPath !== null) interpretationPaths.add(oldPath);
    const counts = stats.get(path) ??
      (compare.ignoreWhitespace && code === "M"
        ? { additions: 0, deletions: 0, binary: false }
        : null);
    if (!counts) throw new Error(`Missing diff statistics for ${path}`);
    let change: DiffEntry["change"] = "modified";
    if (code === "A") change = "added";
    else if (code === "D") change = "deleted";
    else if (oldPath !== null) change = "renamed";
    let identity = header.join(" ");
    if (compare.head.kind === "worktree") {
      if (includeBodies) {
        const input: WorktreeInput = {
          oldMode: code === "A" ? null : header[0],
          oldBlob: code === "A" ? null : absentBlob(header[2]),
          hashed: false,
          literal: null,
        };
        if (code !== "D") {
          pendingWorktreeReads.push({ path, header, text: !counts.binary, input });
        }
        worktreeInputs.set(path, input);
      }
      identity = "";
    }

    files.push({
      entry: {
        path,
        oldPath,
        change,
        content: counts.binary ? "binary" : "text",
        additions: counts.additions,
        deletions: counts.deletions,
        body: !counts.binary,
      },
      identity,
      source: { kind: "tracked" },
    });
  }
  if (pendingWorktreeReads.length > 0) {
    const limit = pLimit(WORKTREE_IO_CONCURRENCY);
    await limit.map(pendingWorktreeReads, async ({ path, header, text, input }) => {
      const worktree = await readWorktreeContent({ path, header, text, options });
      input.hashed = worktree.hashed;
      input.literal = worktree.literal;
    });
  }
  return { files, worktreeInputs, interpretationPaths };
}

async function readWorktreeContent({
  path,
  header,
  text,
  options,
}: {
  path: string;
  header: string[];
  text: boolean;
  options: GitCommandOptions;
}): Promise<{ hashed: boolean; literal: string | null }> {
  const absolutePath = resolve(options.cwd, path);
  const value = await lstat(absolutePath, { bigint: true });
  if (value.isSymbolicLink())
    return { hashed: false, literal: `symlink:${await readlink(absolutePath)}` };
  if (value.isDirectory() && (header[0] === ":160000" || header[1] === "160000")) {
    return { hashed: false, literal: await readSubmoduleIdentity(path, absolutePath, options) };
  }
  return { hashed: value.isFile() && text, literal: null };
}

// An uninitialized submodule has no `.git`; running git there would discover
// whichever repository sits above it. Its content is the commit the index
// records. Pinning GIT_DIR keeps an initialized submodule's status on its own `.git`.
async function readSubmoduleIdentity(
  path: string,
  submodulePath: string,
  options: GitCommandOptions,
): Promise<string> {
  try {
    await lstat(join(submodulePath, ".git"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const recorded = await runGitCommand(["rev-parse", "--verify", "--quiet", `:0:${path}`], {
      ...options,
      acceptExitCodes: [0, 1],
    });
    return `submodule-uninitialized:${recorded.stdout.trim()}`;
  }
  const status = await runGitCommand(
    ["status", "--porcelain=v2", "--branch", "--untracked-files=normal"],
    { cwd: submodulePath, envOverlay: { GIT_DIR: ".git", GIT_OPTIONAL_LOCKS: "0" } },
  );
  return `submodule:${status.stdout}`;
}

function diffArguments(compare: Compare, baseSha: string, headSha: string): string[] {
  const revisions: string[] = [];
  if (compare.base.kind !== "index") revisions.push(baseSha);
  if (compare.head.kind === "rev") revisions.push(headSha);
  if (compare.head.kind === "index") revisions.unshift("--cached");
  const args = buildGitPatchArgs("diff", ["-M", ...revisions]);
  if (compare.ignoreWhitespace) args.push("-w");
  return args;
}

async function findVanishedPaths(
  cwd: string,
  paths: ReadonlySet<string>,
): Promise<Map<string, unknown>> {
  const vanished = new Map<string, unknown>();
  await Promise.all(
    [...paths].map(async (path) => {
      try {
        await lstat(resolve(cwd, path));
      } catch (error) {
        if (isVanishedPathError(error)) vanished.set(path, error);
      }
    }),
  );
  return vanished;
}

async function listUntrackedFiles(
  options: GitCommandOptions,
  skipVanished: boolean,
  knownPaths: string[] | null,
): Promise<{ files: ListedFile[]; worktreeInputs: Map<string, WorktreeInput> }> {
  const paths =
    knownPaths ??
    (
      await runGitCommand(["ls-files", "--others", "--exclude-standard", "-z"], options)
    ).stdout
      .split("\0")
      .filter(Boolean);
  if (paths.length === 0) return { files: [], worktreeInputs: new Map() };
  const limit = pLimit(WORKTREE_IO_CONCURRENCY);
  const results = await limit.map(paths, async (filePath) => {
    try {
      return await readUntrackedFile(options.cwd, filePath);
    } catch (error) {
      if (!skipVanished || !isVanishedPathError(error)) throw error;
      return null;
    }
  });
  const files: ListedFile[] = [];
  const worktreeInputs = new Map<string, WorktreeInput>();
  for (const listed of results) {
    if (!listed) continue;
    worktreeInputs.set(listed.file.entry.path, listed.input);
    files.push(listed.file);
  }
  return { files, worktreeInputs };
}

async function readUntrackedFile(
  cwd: string,
  path: string,
): Promise<{ file: ListedFile; input: WorktreeInput } | null> {
  const absolutePath = resolve(cwd, path);
  const value = await lstat(absolutePath, { bigint: true });
  if (!value.isFile() && !value.isSymbolicLink()) return null;
  const symlink = value.isSymbolicLink();
  const size = Number(value.size);
  if (symlink) {
    const target = await readlink(absolutePath);
    const additions =
      target.length === 0
        ? 0
        : target.split("\n").length - Number(target.endsWith("\n"));
    return {
      input: {
        oldMode: null,
        oldBlob: null,
        hashed: false,
        literal: `symlink:${target}`,
      },
      file: {
        entry: {
          path,
          oldPath: null,
          change: "added",
          content: "text",
          additions,
          deletions: 0,
          body: true,
        },
        identity: "",
        source: { kind: "untracked", size },
      },
    };
  }
  if (size > PER_FILE_DIFF_MAX_BYTES) {
    const binary = await isLikelyBinaryFile(absolutePath);
    return {
      input: {
        oldMode: null,
        oldBlob: null,
        hashed: false,
        literal: null,
      },
      file: {
        entry: {
          path,
          oldPath: null,
          change: "added",
          content: binary ? "binary" : "text",
          additions: 0,
          deletions: 0,
          body: !binary,
        },
        identity: "",
        source: { kind: "untracked", size },
      },
    };
  }
  const buffer = await readFile(absolutePath);
  const binary = isLikelyBinaryBuffer(buffer);
  const additions = binary ? 0 : countBufferLines(buffer);
  return {
    input: {
      oldMode: null,
      oldBlob: null,
      hashed: !binary,
      literal: null,
    },
    file: {
      entry: {
        path,
        oldPath: null,
        change: "added",
        content: binary ? "binary" : "text",
        additions,
        deletions: 0,
        body: !binary,
      },
      identity: "",
      source: { kind: "untracked", size },
    },
  };
}

function absentBlob(value: string): string | null {
  return /^0+$/.test(value) ? null : value;
}
