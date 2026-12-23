import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { clearWorkspaceParentLinks } from "./workspace-parent-links.js";
import { createPersistedWorkspaceRecord, FileBackedWorkspaceRegistry } from "./workspace-registry.js";

const CREATED_AT = "2026-01-01T00:00:00.000Z";
let directory: string;
let registry: FileBackedWorkspaceRegistry;

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "workspace-parent-links-"));
  registry = new FileBackedWorkspaceRegistry(
    path.join(directory, "workspaces.json"),
    createTestLogger(),
  );
  await registry.initialize();
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

async function seed(links: { parentWorkspaceId?: string; metadata: Record<string, string> }) {
  const workspace = createPersistedWorkspaceRecord({
    workspaceId: "ws-child",
    projectId: "project",
    cwd: "/repo/child",
    kind: "worktree",
    displayName: "child",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...links,
  });
  await registry.upsert(workspace);
  return workspace;
}

const detached = { workspaceId: "ws-child", agentId: "child", parentWorkspaceId: "ws-parent" };

test("drops the links to the former parent and keeps the rest of the workspace", async () => {
  await seed({
    parentWorkspaceId: "ws-parent",
    metadata: { parentAgentId: "parent", color: "blue" },
  });

  await clearWorkspaceParentLinks(registry, detached);

  const workspace = await registry.get("ws-child");
  expect(workspace?.parentWorkspaceId).toBeUndefined();
  expect(workspace?.metadata).toEqual({ color: "blue" });
  expect(workspace?.cwd).toBe("/repo/child");
});

test("keeps links that do not point at the former parent", async () => {
  const workspace = await seed({
    parentWorkspaceId: "ws-other",
    metadata: { parentAgentId: "child" },
  });

  await clearWorkspaceParentLinks(registry, detached);
  await clearWorkspaceParentLinks(registry, { ...detached, workspaceId: "ws-missing" });

  expect(await registry.get("ws-child")).toEqual(workspace);
});
