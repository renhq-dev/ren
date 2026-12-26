import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isRecord } from "@ren/protocol/ren/records";

const execFileAsync = promisify(execFile);

export const DEFAULT_WORKSPACE_GROUNDING_TIMEOUT_MS = 1_500;
export const MAX_GROUNDING_FILES_PER_BUCKET = 25;
export const MAX_GROUNDING_DIFF_STAT_CHARS = 2_000;
export const MAX_GROUNDING_DIFF_EXCERPT_CHARS = 3_000;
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

interface GitCmdResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly timedOut: boolean;
  readonly bufferExceeded: boolean;
}

async function runGit(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<GitCmdResult> {
  if (timeoutMs <= 0) {
    return { ok: false, stdout: "", timedOut: true, bufferExceeded: false };
  }
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      timeout: timeoutMs,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      encoding: "utf8",
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    return { ok: true, stdout, timedOut: false, bufferExceeded: false };
  } catch (error) {
    const record = isRecord(error) ? error : null;
    const code = typeof record?.code === "string" ? record.code : "";
    const message = typeof record?.message === "string" ? record.message : "";
    const timedOut =
      record?.killed === true ||
      record?.signal === "SIGTERM" ||
      code === "ETIMEDOUT" ||
      /timed out/i.test(message);
    const bufferExceeded = code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
    return { ok: false, stdout: "", timedOut, bufferExceeded };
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

function capFileBucket(
  files: readonly string[],
  limit = MAX_GROUNDING_FILES_PER_BUCKET,
): { readonly items: string[]; readonly truncated: boolean } {
  if (files.length <= limit) return { items: [...files], truncated: false };
  return {
    items: [...files.slice(0, limit), `(+${files.length - limit} more)`],
    truncated: true,
  };
}

function clampString(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return { text: trimmed, truncated: false };
  return {
    text: `${trimmed.slice(0, Math.max(0, maxChars - 16))}\n[diff truncated]`,
    truncated: true,
  };
}

export async function captureWorkspaceGrounding(input: {
  readonly cwd: string;
  readonly timeoutMs?: number;
}): Promise<WorkspaceGrounding | null> {
  const cwd = input.cwd.trim();
  if (!cwd) return null;
  const startedAt = performance.now();
  const totalBudgetMs = input.timeoutMs ?? DEFAULT_WORKSPACE_GROUNDING_TIMEOUT_MS;
  const remainingMs = () =>
    Math.max(0, Math.floor(totalBudgetMs - (performance.now() - startedAt)));

  const rootRes = await runGit(cwd, ["rev-parse", "--show-toplevel"], remainingMs());
  if (!rootRes.ok) {
    if (rootRes.timedOut) {
      return {
        kind: "timed_out",
        captureMs: Math.max(0, Math.round(performance.now() - startedAt)),
      };
    }
    return null;
  }

  const repoRoot = rootRes.stdout.trim() || null;
  const [branchRes, headRes, statusRes] = await Promise.all([
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], remainingMs()),
    runGit(cwd, ["rev-parse", "--short=12", "HEAD"], remainingMs()),
    runGit(cwd, ["status", "--porcelain=v1", "-z"], remainingMs()),
  ]);

  let timedOut = branchRes.timedOut || headRes.timedOut || statusRes.timedOut;
  const branchRaw = branchRes.ok ? branchRes.stdout.trim() : "";
  const branch =
    branchRaw && branchRaw !== "HEAD" ? branchRaw : branchRaw === "HEAD" ? "(detached)" : null;
  const headSha = headRes.ok ? headRes.stdout.trim() || null : null;
  const statusAvailable = statusRes.ok && !statusRes.timedOut;

  if (!statusAvailable) {
    return {
      kind: "git_status_unavailable",
      repoRoot,
      branch,
      headSha,
      captureMs: Math.max(0, Math.round(performance.now() - startedAt)),
      timedOut,
    };
  }

  const parsed = parsePorcelainZ(statusRes.stdout);
  let diffStat = "";
  let diffExcerpt = "";
  let truncated = false;

  if ((parsed.stagedFiles.length > 0 || parsed.unstagedFiles.length > 0) && remainingMs() > 50) {
    const statArgs = headSha
      ? ["diff", "HEAD", "--stat", "--no-color"]
      : ["diff", "--cached", "--stat", "--no-color"];
    const patchArgs = headSha
      ? ["diff", "HEAD", "--no-color", "--unified=1"]
      : ["diff", "--cached", "--no-color", "--unified=1"];
    const [statRes, patchRes] = await Promise.all([
      runGit(cwd, statArgs, remainingMs()),
      runGit(cwd, patchArgs, remainingMs()),
    ]);
    if (statRes.timedOut || patchRes.timedOut) timedOut = true;
    if (statRes.ok) {
      const clampedStat = clampString(statRes.stdout, MAX_GROUNDING_DIFF_STAT_CHARS);
      diffStat = clampedStat.text;
      if (clampedStat.truncated) truncated = true;
    } else if (statRes.bufferExceeded) {
      truncated = true;
    }
    if (patchRes.ok) {
      const clampedPatch = clampString(patchRes.stdout, MAX_GROUNDING_DIFF_EXCERPT_CHARS);
      diffExcerpt = clampedPatch.text;
      if (clampedPatch.truncated) truncated = true;
    } else if (patchRes.bufferExceeded) {
      truncated = true;
    }
  }

  const stagedCapped = capFileBucket(parsed.stagedFiles);
  const unstagedCapped = capFileBucket(parsed.unstagedFiles);
  const untrackedCapped = capFileBucket(parsed.untrackedFiles);
  if (stagedCapped.truncated || unstagedCapped.truncated || untrackedCapped.truncated) {
    truncated = true;
  }

  return {
    kind: "git_ready",
    repoRoot,
    branch,
    headSha,
    stagedFiles: stagedCapped.items,
    unstagedFiles: unstagedCapped.items,
    untrackedFiles: untrackedCapped.items,
    diffStat,
    diffExcerpt,
    truncated,
    captureMs: Math.max(0, Math.round(performance.now() - startedAt)),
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
  if (workspace.kind === "git_status_unavailable") {
    const refBits = [
      workspace.branch ? `branch ${workspace.branch}` : null,
      workspace.headSha ? `HEAD ${workspace.headSha}` : "unborn HEAD",
    ].filter(Boolean);
    return [
      "## Workspace state",
      `Git: ${refBits.join(" @ ")}`,
      "Working tree: unavailable (git status failed)",
    ].join("\n");
  }
  const lines = ["## Workspace state"];
  const refBits = [
    workspace.branch ? `branch ${workspace.branch}` : null,
    workspace.headSha ? `HEAD ${workspace.headSha}` : "unborn HEAD",
  ].filter(Boolean);
  lines.push(`Git: ${refBits.join(" @ ")}`);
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
