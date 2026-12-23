import { describe, expect, it } from "vitest";
import type { RenAgent, RenWorkspace } from "@ren/client";
import {
  draftWorktreeBase,
  resolveDraftDetails,
  selectRecentProjectThreads,
} from "./newThreadSidebar";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import type { SidebarNode } from "../sidebar/sidebar";
import { makeProject } from "../../test/builders";

const workspace = (id: string, overrides: Partial<RenWorkspace> = {}) =>
  ({
    id,
    projectId: "ren",
    projectDisplayName: "ren",
    projectRootPath: "/Users/h/ren",
    projectKind: "git",
    workspaceKind: "worktree",
    worktreeSlug: "tidy-fox",
    name: "tidy-fox",
    branch: "tidy-fox",
    baseBranch: "refs/remotes/origin/main",
    workspaceDirectory: `/Users/h/.ren-daemon/worktrees/${id}`,
    gitRuntime: {
      currentBranch: "tidy-fox",
      remoteUrl: "git@github.com:acme/ren.git",
      isDirty: true,
    },
    ...overrides,
  }) as RenWorkspace;

const agent = (id: string, workspaceId: string) =>
  ({ id, workspaceId, cwd: "/Users/h/ren", updatedAt: "2026-12-13T10:00:00.000Z" }) as RenAgent;

const catalog = buildNewThreadCatalog(
  [makeProject("ren"), makeProject("notes", { projectKind: "non_git" })],
  [
    workspace("wt1"),
    workspace("main1", {
      workspaceKind: "checkout",
      worktreeSlug: undefined,
      name: "main",
      branch: "main",
      baseBranch: undefined,
      workspaceDirectory: "/Users/h/ren",
      gitRuntime: {
        currentBranch: "main",
        remoteUrl: "git@github.com:acme/ren.git",
        isDirty: false,
      },
    }),
  ],
  [agent("a1", "wt1"), agent("a2", "main1")],
);

describe("resolveDraftDetails", () => {
  it("has no details until a location is chosen", () => {
    expect(resolveDraftDetails(null, catalog, null)).toBeNull();
    expect(
      resolveDraftDetails({ kind: "workspace", workspaceId: "gone" }, catalog, null),
    ).toBeNull();
  });

  it("describes an existing worktree like a thread in it, so its live Git rows load from its folder", () => {
    const draft = resolveDraftDetails({ kind: "workspace", workspaceId: "wt1" }, catalog, null);
    expect(draft?.locationRecord?.id).toBe("wt1");
    expect(draft?.projectId).toBe("ren");
    expect(draft?.projectLabel).toBe("ren");
    expect(draft?.worktreeBase).toBeNull();
    expect(draft?.location).toMatchObject({
      repoLabel: "ren",
      repoUrl: "https://github.com/acme/ren",
      kind: "worktree",
      pathLabel: "tidy-fox",
      branch: "tidy-fox",
      isGit: true,
      isDirty: true,
      rawCwd: "/Users/h/.ren-daemon/worktrees/wt1",
    });
  });

  it("describes the main checkout with its own branch and path", () => {
    const draft = resolveDraftDetails({ kind: "workspace", workspaceId: "main1" }, catalog, null);
    expect(draft?.location).toMatchObject({
      kind: "main",
      branch: "main",
      isGit: true,
      rawCwd: "/Users/h/ren",
    });
  });

  it("shows a new worktree as the project and its base branch, never as a folder that exists", () => {
    const draft = resolveDraftDetails({ kind: "worktree", projectId: "ren" }, catalog, {
      mode: "branch-off",
      baseBranch: "develop",
    });
    expect(draft?.locationRecord).toBeNull();
    expect(draft?.worktreeBase).toEqual({ label: "Base branch", value: "develop" });
    expect(draft?.location).toMatchObject({
      repoLabel: "ren",
      repoUrl: "https://github.com/acme/ren",
      repoHost: "github",
      kind: "worktree",
      pathLabel: "New worktree",
      branch: null,
      isGit: true,
      rawCwd: "",
    });
  });

  it("names the base the way the location picker does", () => {
    expect(draftWorktreeBase(null)).toEqual({ label: "Base branch", value: "Default branch" });
    expect(draftWorktreeBase({ mode: "branch-off", branchName: "fix" })).toEqual({
      label: "Base branch",
      value: "Default branch",
    });
    expect(draftWorktreeBase({ mode: "checkout-branch", branch: "feat/x" })).toEqual({
      label: "Branch",
      value: "feat/x",
    });
    expect(draftWorktreeBase({ mode: "checkout-pr", prNumber: 42 })).toEqual({
      label: "Pull request",
      value: "#42",
    });
  });

  it("shows a directory under its project, and only treats it as git when the project is", () => {
    const plain = resolveDraftDetails(
      { kind: "directory", projectId: "notes", directoryPath: "/Users/h/notes" },
      catalog,
      null,
    );
    expect(plain?.location).toMatchObject({
      repoLabel: "notes",
      kind: "directory",
      isGit: false,
      rawCwd: "/Users/h/notes",
    });
    const loose = resolveDraftDetails(
      { kind: "directory", directoryPath: "/tmp/scratch" },
      catalog,
      null,
    );
    expect(loose?.projectId).toBeNull();
    expect(loose?.location).toMatchObject({
      repoLabel: null,
      kind: "directory",
      isGit: false,
      rawCwd: "/tmp/scratch",
    });
  });
});

describe("selectRecentProjectThreads", () => {
  const node = (id: string, projectId: string | null, at: string, parentId: string | null = null) =>
    ({
      thread: { id } as RenAgent,
      location: projectId ? ({ projectId } as RenWorkspace) : null,
      parentId,
      latestActivityAt: at,
    }) as SidebarNode;

  it("lists the project's latest top-level threads first, capped at five", () => {
    const nodes = [
      node("old", "ren", "2026-12-01T00:00:00Z"),
      node("sub", "ren", "2026-12-09T00:00:00Z", "old"),
      node("other", "notes", "2026-12-09T00:00:00Z"),
      node("loose", null, "2026-12-09T00:00:00Z"),
      ...["a", "b", "c", "d", "e"].map((id, i) => node(id, "ren", `2026-12-0${i + 2}T00:00:00Z`)),
    ];
    expect(selectRecentProjectThreads("ren", nodes).map((n) => n.thread.id)).toEqual([
      "e",
      "d",
      "c",
      "b",
      "a",
    ]);
    expect(selectRecentProjectThreads("ren", nodes, "e").map((n) => n.thread.id)).toEqual([
      "d",
      "c",
      "b",
      "a",
      "old",
    ]);
    expect(selectRecentProjectThreads("notes", nodes).map((n) => n.thread.id)).toEqual(["other"]);
    expect(selectRecentProjectThreads(null, nodes)).toEqual([]);
  });
});
