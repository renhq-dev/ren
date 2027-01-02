import { createRunGitCommand } from "../../../utils/run-git-command.js";
import { raceAbort } from "../utils.js";

const git = createRunGitCommand("workspace-grounding");

const DEFAULT_WORKSPACE_GROUNDING_TIMEOUT_MS = 1_500;
const MAX_GROUNDING_FILES_PER_BUCKET = 25;
const MAX_GROUNDING_DIFF_STAT_CHARS = 2_000;
const MAX_GROUNDING_DIFF_EXCERPT_CHARS = 3_000;
const GIT_MAX_BUFFER_BYTES = 2 * 1024 * 1024;

export type WorkspaceGrounding =
  | {
      readonly kind: "timed_out";
      readonly captureMs: number;
    }
  | {
      readonly kind: "git_status_unavailable";
      readonly repoRoot: string | null;
      readonly branch: string | null;
      readonly headSha: string | null;
      readonly captureMs: number;
      readonly timedOut: boolean;
    }
  | {
      readonly kind: "git_ready";
      readonly repoRoot: string | null;
      readonly branch: string | null;
      readonly headSha: string | null;
      readonly stagedFiles: readonly string[];
      readonly unstagedFiles: readonly string[];
      readonly untrackedFiles: readonly string[];
      readonly diffStat: string;
      readonly diffExcerpt: string;
      readonly truncated: boolean;
      readonly captureMs: number;
      readonly timedOut: boolean;
    };

export function isWorkspaceGrounded(workspace: WorkspaceGrounding | null | undefined): boolean {
  return workspace?.kind === "git_ready" && !workspace.timedOut;
}

type GitCmdResult =
  | { readonly kind: "ok"; readonly stdout: string }
  | { readonly kind: "timed_out" }
  | { readonly kind: "buffer_exceeded" }
  | { readonly kind: "failed" };

async function runGit(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<GitCmdResult> {
  if (timeoutMs <= 0) return { kind: "timed_out" };
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const result = await raceAbort(
      git([...args], {
        cwd,
        signal,
        timeout: timeoutMs,
        maxOutputBytes: GIT_MAX_BUFFER_BYTES,
        envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
      }),
      signal,
    );
    if (!result) return { kind: "timed_out" };
    return result.truncated ? { kind: "buffer_exceeded" } : { kind: "ok", stdout: result.stdout };
  } catch (error) {
    const timedOut = signal.aborted || (error instanceof Error && /timed out/i.test(error.message));
    return { kind: timedOut ? "timed_out" : "failed" };
  }
}

function parsePorcelainZ(stdout: string): {
  readonly stagedFiles: string[];
  readonly unstagedFiles: string[];
  readonly untrackedFiles: string[];
} {
  const staged = new Set<string>();
  const unstaged = new Set<string>();
  const untracked = new Set<string>();
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens.at(i);
    if (!entry || entry.length < 4) continue;
    const x = entry.charAt(0);
    const y = entry.charAt(1);
    const filePath = entry.slice(3);
    if (!filePath) continue;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      i += 1;
    }
    if (x === "?" && y === "?") {
      untracked.add(filePath);
      continue;
    }
    if (x !== " " && x !== "!") staged.add(filePath);
    if (y !== " " && y !== "!") unstaged.add(filePath);
  }
  return {
    stagedFiles: [...staged].sort(),
    unstagedFiles: [...unstaged].sort(),
    untrackedFiles: [...untracked].sort(),
  };
}

export async function captureWorkspaceGrounding(input: {
  readonly cwd: string;
  readonly timeoutMs?: number;
}): Promise<WorkspaceGrounding | null> {
  const cwd = input.cwd.trim();
  if (!cwd) return null;
  const startedAt = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt));
  const totalBudgetMs = input.timeoutMs ?? DEFAULT_WORKSPACE_GROUNDING_TIMEOUT_MS;
  const remainingMs = () =>
    Math.max(0, Math.floor(totalBudgetMs - (performance.now() - startedAt)));

  const rootRes = await runGit(cwd, ["rev-parse", "--show-toplevel"], remainingMs());
  if (rootRes.kind !== "ok") {
    return rootRes.kind === "timed_out" ? { kind: "timed_out", captureMs: elapsed() } : null;
  }

  const [branchRes, headRes, statusRes] = await Promise.all([
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], remainingMs()),
    runGit(cwd, ["rev-parse", "--short=12", "HEAD"], remainingMs()),
    runGit(cwd, ["status", "--porcelain=v1", "-z"], remainingMs()),
  ]);

  let timedOut =
    branchRes.kind === "timed_out" ||
    headRes.kind === "timed_out" ||
    statusRes.kind === "timed_out";
  const branch = branchRes.kind === "ok" ? branchRes.stdout.trim() : "";
  const headSha = headRes.kind === "ok" ? headRes.stdout.trim() || null : null;
  const refs = {
    repoRoot: rootRes.stdout.trim() || null,
    branch: branch === "HEAD" ? "(detached)" : branch || null,
    headSha,
  };
  if (statusRes.kind !== "ok") {
    return { kind: "git_status_unavailable", ...refs, captureMs: elapsed(), timedOut };
  }

  const { stagedFiles, unstagedFiles, untrackedFiles } = parsePorcelainZ(statusRes.stdout);
  const limitFiles = MAX_GROUNDING_FILES_PER_BUCKET;
  let truncated = [stagedFiles, unstagedFiles, untrackedFiles].some(
    (files) => files.length > limitFiles,
  );
  const capFiles = (files: string[]) =>
    files.length <= limitFiles
      ? files
      : [...files.slice(0, limitFiles), `(+${files.length - limitFiles} more)`];
  const readDiff = async (option: string, limit: number) => {
    const result = await runGit(
      cwd,
      ["diff", headSha ? "HEAD" : "--cached", "--no-color", option],
      remainingMs(),
    );
    if (result.kind !== "ok") {
      if (result.kind === "timed_out") timedOut = true;
      else if (result.kind === "buffer_exceeded") truncated = true;
      return "";
    }
    const text = result.stdout.trim();
    if (text.length <= limit) return text;
    truncated = true;
    return `${text.slice(0, limit - 16)}\n[diff truncated]`;
  };
  const [diffStat, diffExcerpt] =
    (stagedFiles.length || unstagedFiles.length) && remainingMs() > 50
      ? await Promise.all([
          readDiff("--stat", MAX_GROUNDING_DIFF_STAT_CHARS),
          readDiff("--unified=1", MAX_GROUNDING_DIFF_EXCERPT_CHARS),
        ])
      : ["", ""];

  return {
    kind: "git_ready",
    ...refs,
    stagedFiles: capFiles(stagedFiles),
    unstagedFiles: capFiles(unstagedFiles),
    untrackedFiles: capFiles(untrackedFiles),
    diffStat,
    diffExcerpt,
    truncated,
    captureMs: elapsed(),
    timedOut,
  };
}

export function computeWorkspaceFingerprint(workspace: WorkspaceGrounding | null): string {
  if (!workspace) return "none";
  if (workspace.kind === "timed_out") return "git:timeout";
  if (workspace.kind === "git_status_unavailable") {
    return JSON.stringify(["git_status_unavailable", workspace.branch, workspace.headSha]);
  }
  return JSON.stringify([
    "git_ready",
    workspace.branch,
    workspace.headSha,
    workspace.stagedFiles,
    workspace.unstagedFiles,
    workspace.untrackedFiles,
    workspace.diffStat,
    workspace.diffExcerpt,
  ]);
}

export function renderWorkspaceGroundingSection(
  workspace: WorkspaceGrounding,
  includeDiffExcerpt = true,
): string | null {
  if (workspace.kind === "timed_out") {
    return "## Workspace state\nGit inspection timed out.";
  }
  const lines = ["## Workspace state"];
  const refBits = [
    workspace.branch ? `branch ${workspace.branch}` : null,
    workspace.headSha ? `HEAD ${workspace.headSha}` : "unborn HEAD",
  ].filter(Boolean);
  lines.push(`Git: ${refBits.join(" @ ")}`);
  if (workspace.kind === "git_status_unavailable") {
    return [...lines, "Working tree: unavailable (git status failed)"].join("\n");
  }
  if (workspace.stagedFiles.length > 0) {
    lines.push(`Staged: ${workspace.stagedFiles.join(", ")}`);
  }
  if (workspace.unstagedFiles.length > 0) {
    lines.push(`Modified (unstaged): ${workspace.unstagedFiles.join(", ")}`);
  }
  if (workspace.untrackedFiles.length > 0) {
    lines.push(`Untracked: ${workspace.untrackedFiles.join(", ")}`);
  }
  if (
    workspace.stagedFiles.length === 0 &&
    workspace.unstagedFiles.length === 0 &&
    workspace.untrackedFiles.length === 0
  ) {
    lines.push("Working tree: clean");
  }
  if (workspace.diffStat) {
    lines.push("Diff stat:", workspace.diffStat);
  }
  if (includeDiffExcerpt && workspace.diffExcerpt) {
    lines.push("Diff excerpt:", workspace.diffExcerpt);
  }
  return lines.join("\n");
}
