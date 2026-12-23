import { execFileSync } from "node:child_process";

export function listLinkedWorktrees(cwd: string): string[] {
  return execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" })
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .slice(1)
    .map((line) => line.slice("worktree ".length));
}
