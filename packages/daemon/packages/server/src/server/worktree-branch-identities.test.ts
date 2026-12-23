import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { readRenWorktreeMetadata, writeRenWorktreeMetadata } from "../utils/worktree-metadata.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { pinWorktreeBranchIdentities } from "./worktree-branch-identities.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "worktree-branch-identities-"));
  execFileSync("git", ["init", "-q", root]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function workspace(
  workspaceId: string,
  overrides: Partial<PersistedWorkspaceRecord>,
): PersistedWorkspaceRecord {
  return {
    ...createPersistedWorkspaceRecord({
      workspaceId,
      projectId: "prj_1",
      cwd: root,
      kind: "worktree",
      displayName: workspaceId,
      branch: "feature/shown",
      worktreeRoot: root,
      isRenOwnedWorktree: true,
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
    }),
    ...overrides,
  };
}

const pin = (records: PersistedWorkspaceRecord[]) =>
  pinWorktreeBranchIdentities({
    workspaceRegistry: { listActive: async () => records },
    logger: createTestLogger(),
  });

test("pins the registry's branch past a worktree that cannot be read", async () => {
  await writeRenWorktreeMetadata(root, { baseRefName: "main" });

  await pin([
    workspace("wks_missing", { worktreeRoot: path.join(root, "missing") }),
    workspace("wks_pinned", {}),
  ]);

  expect((await readRenWorktreeMetadata(root))?.changeRequestLookupTarget).toEqual({
    headRef: "feature/shown",
    localBranchName: "feature/shown",
  });
});

test("leaves a worktree ren does not own alone", async () => {
  await writeRenWorktreeMetadata(root, { baseRefName: "main" });

  await pin([workspace("wks_external", { isRenOwnedWorktree: false })]);

  expect(await readRenWorktreeMetadata(root)).not.toHaveProperty("changeRequestLookupTarget");
});
