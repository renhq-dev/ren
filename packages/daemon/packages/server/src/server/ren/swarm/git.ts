import { lstatSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SwarmCommit, SwarmMessage } from "@ren/protocol/ren/swarm";
import { createRunGitCommand } from "../../../utils/run-git-command.js";

const runGit = createRunGitCommand("swarm");
async function git(cwd: string, ...args: string[]) {
  const result = await runGit(["--literal-pathspecs", ...args], { cwd, timeout: 120000 });
  if (result.truncated) throw new Error("Git output exceeded the size limit");
  return result.stdout;
}

export async function checkout(cwd: string, expected?: string) {
  const worktree = realpathSync((await git(cwd, "rev-parse", "--show-toplevel")).trimEnd());
  const ref = (await git(worktree, "symbolic-ref", "-q", "HEAD").catch(() => "")).trim();
  if (!ref.startsWith("refs/heads/")) throw new Error("Refusing detached HEAD");
  const branch = ref.slice("refs/heads/".length);
  if (["main", "master", "HEAD"].includes(branch)) throw new Error(`Protected branch: ${branch}`);
  if (expected && branch !== expected)
    throw new Error(`Expected branch ${expected}, found ${branch}`);
  const baseCommit = (await git(worktree, "rev-parse", "--verify", "HEAD")).trim();
  return { worktree, branch, baseCommit };
}

function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

export function normalizePaths(root: string, paths: string[]) {
  const normalized = paths.map((raw) => {
    const file = resolve(root, raw);
    if (file === root || !inside(root, file))
      throw new Error(`Expected a path inside worktree: ${raw}`);
    const parts = relative(root, file).split(sep);
    let parent = root;
    for (const segment of parts.slice(0, -1)) {
      parent = join(parent, segment);
      if (
        lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink() &&
        !inside(root, realpathSync(parent))
      )
        throw new Error(`Parent symlink escapes worktree: ${raw}`);
    }
    return parts.join("/");
  });
  return [...new Set(normalized)];
}

export function mentionsPath(paths: string[]) {
  const names = new Set(paths.flatMap((file) => [file, basename(file)]));
  const escaped = [...names].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(
    `(?<![a-z0-9_./-])(?:${escaped.join("|")})(?![a-z0-9_/-]|\\.[a-z0-9_-])`,
    "i",
  );
  return (message: SwarmMessage) =>
    pattern.test(message.body) ||
    (message.kind === "commit" && message.files.some((file) => names.has(file))) ||
    ((message.kind === "claim" || message.kind === "release") &&
      message.paths.some((file) => names.has(file)));
}

export async function prepareCommit(root: string, branch: string, paths: string[]) {
  const target = await checkout(root, branch);
  if (root !== target.worktree) throw new Error("Worktree changed");
  const [trees, indexed] = await Promise.all([
    git(root, "ls-tree", "-dz", "HEAD", "--", ...paths),
    git(root, "ls-files", "-z", "--", ...paths),
  ]);
  const index = new Set(indexed.split("\0").filter(Boolean));
  const files = new Set(paths);
  if (trees || [...index].some((file) => !files.has(file)))
    throw new Error("Commit paths must be individual files, not directories");
  const stage = paths.filter((file) => {
    const entry = lstatSync(join(root, file), { throwIfNoEntry: false });
    if (entry?.isDirectory()) throw new Error(`Cannot commit a directory: ${file}`);
    return entry || index.has(file);
  });
  return async (message: string): Promise<SwarmCommit> => {
    if (stage.length) await git(root, "add", "-A", "--", ...stage);
    try {
      await git(root, "commit", "--only", "-m", message, "--", ...paths);
    } catch (error) {
      if (stage.length) await git(root, "reset", "-q", "HEAD", "--", ...stage).catch(() => {});
      throw error;
    }
    const [sha, shortSha, subject] = (
      await git(root, "show", "-s", "--format=%H%x00%h%x00%s", "HEAD")
    )
      .trimEnd()
      .split("\0");
    if (!sha || !shortSha || !subject) throw new Error("Missing Git commit details");
    const changed = await git(root, "diff-tree", "--no-commit-id", "--name-only", "-r", "-z", sha);
    return {
      sha,
      shortSha,
      subject,
      files: changed.split("\0").filter(Boolean),
    };
  };
}
