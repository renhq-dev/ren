import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isRecord } from "@ren/protocol/ren/records";

const execFileAsync = promisify(execFile);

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
  if (!rootRes.ok) return rootRes.timedOut ? { kind: "timed_out", captureMs: elapsed() } : null;

  const [branchRes, headRes, statusRes] = await Promise.all([
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], remainingMs()),
    runGit(cwd, ["rev-parse", "--short=12", "HEAD"], remainingMs()),
    runGit(cwd, ["status", "--porcelain=v1", "-z"], remainingMs()),
  ]);

  let timedOut = branchRes.timedOut || headRes.timedOut || statusRes.timedOut;
  const branch = branchRes.stdout.trim();
  const headSha = headRes.stdout.trim() || null;
  const refs = {
    repoRoot: rootRes.stdout.trim() || null,
    branch: branch === "HEAD" ? "(detached)" : branch || null,
    headSha,
  };
  if (!statusRes.ok) {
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
    timedOut ||= result.timedOut;
    truncated ||= result.bufferExceeded;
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
