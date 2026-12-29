import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGitFixture } from "../../test-utils/git-fixture.js";
import { inspectWorktreeUncommittedChanges } from "../workspace-archive/internal/worktree-inspection.js";

it("archive warnings include unsaved work in ignored nested worktrees", async () => {
  const { dir, git } = await createGitFixture();
  const nested = join(dir, "ignored", "child");
  await writeFile(join(dir, ".git", "info", "exclude"), "ignored/\n");
  await git(["worktree", "add", "--detach", nested]);
  expect(await inspectWorktreeUncommittedChanges(dir)).toEqual([]);

  await writeFile(join(nested, "notes"), "first\nsecond\n");
  expect(await git(["status", "--porcelain"])).toBe("");
  expect(await inspectWorktreeUncommittedChanges(dir)).toMatchObject([
    { code: "worktree.uncommitted_changes", params: { files: 1, additions: 2, deletions: 0 } },
  ]);
});
