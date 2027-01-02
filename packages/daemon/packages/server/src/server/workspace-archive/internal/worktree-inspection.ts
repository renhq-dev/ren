import { access } from "node:fs/promises";
import { join } from "node:path";
import pLimit from "p-limit";

import type { WorkspaceArchiveWarning } from "@ren/protocol/messages";

import {
  computeTrackedWorktreeShortstat,
  countUntrackedFileLines,
} from "../../../utils/checkout-git.js";
import { readWorktreeRisks } from "../../../utils/worktree.js";

const MAX_UNTRACKED_FILES_TO_COUNT = 500;
const MAX_UNTRACKED_FILE_BYTES = 512 * 1024;
const UNCOMMITTED_CHECKOUT_CONCURRENCY = 8;

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

interface ParsedPorcelainStatus {
  files: number;
  untrackedFiles: string[];
}

function parsePorcelainZStatus(stdout: string): ParsedPorcelainStatus {
  if (!stdout) {
    return { files: 0, untrackedFiles: [] };
  }
  const tokens = stdout.split("\0");
  let files = 0;
  const untrackedFiles: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 3) {
      continue;
    }
    const xy = token.slice(0, 2);
    const filePath = token.slice(3);
    files += 1;
    if (xy === "??" && filePath) {
      untrackedFiles.push(filePath);
    }
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      // Porcelain -z appends the original path as the next NUL-delimited token for renames/copies.
      i += 1;
    }
  }

  return { files, untrackedFiles };
}

async function countUncommittedChanges({
  checkoutPath,
  status,
}: {
  checkoutPath: string;
  status: string;
}): Promise<{ files: number; additions: number; deletions: number }> {
  const { files, untrackedFiles } = parsePorcelainZStatus(status);
  if (files === 0) {
    return { files, additions: 0, deletions: 0 };
  }
  const [tracked, untrackedAdditions] = await Promise.all([
    computeTrackedWorktreeShortstat(checkoutPath),
    countUntrackedFileLines(checkoutPath, untrackedFiles, {
      maxFiles: MAX_UNTRACKED_FILES_TO_COUNT,
      maxFileBytes: MAX_UNTRACKED_FILE_BYTES,
    }),
  ]);
  return {
    files,
    additions: tracked.additions + untrackedAdditions,
    deletions: tracked.deletions,
  };
}

export async function inspectWorktreeUncommittedChanges(
  worktreePath: string,
  options?: { signal?: AbortSignal },
): Promise<WorkspaceArchiveWarning[]> {
  if (options?.signal?.aborted) {
    return [];
  }
  if (!(await pathExists(worktreePath))) {
    return [];
  }
  if (!(await pathExists(join(worktreePath, ".git")))) {
    throw new Error("Git could not check the worktree for uncommitted changes.");
  }

  const { changes, submoduleCommits } = await readWorktreeRisks(worktreePath, {
    includeNestedWorktrees: true,
  })
    .then(async ({ statuses, unpushedSubmoduleCommits }) => ({
      changes: await pLimit(UNCOMMITTED_CHECKOUT_CONCURRENCY).map(statuses, countUncommittedChanges),
      submoduleCommits: unpushedSubmoduleCommits,
    }))
    .catch(() => {
      throw new Error("Git could not check the worktree for uncommitted changes.");
    });

  if (options?.signal?.aborted) {
    return [];
  }

  const warnings: WorkspaceArchiveWarning[] = [];
  if (submoduleCommits > 0) {
    warnings.push({
      code: "worktree.unpushed_submodule_commits",
      params: { count: submoduleCommits },
      message:
        submoduleCommits === 1
          ? "1 unpushed commit in a submodule will be deleted."
          : `${submoduleCommits} unpushed commits in submodules will be deleted.`,
    });
  }

  let files = 0;
  let additions = 0;
  let deletions = 0;
  for (const change of changes) {
    files += change.files;
    additions += change.additions;
    deletions += change.deletions;
  }
  if (files === 0) {
    return warnings;
  }

  const message =
    files === 1
      ? "1 file has uncommitted changes that will be deleted."
      : `${files} files have uncommitted changes that will be deleted.`;

  warnings.unshift({
    code: "worktree.uncommitted_changes",
    params: { files, additions, deletions },
    message,
  });
  return warnings;
}
