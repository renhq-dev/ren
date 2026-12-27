import { describe, expect, it } from "vitest";
import type { RenWorkspace } from "@ren/client";
import {
  buildNewThreadCatalog,
  formatLocationLabel,
  isLocationValid,
  isSameOrDescendantPath,
  resolveCreateLocation,
  resolveDefaultLocation,
} from "./locationCatalog";
import { locationKey } from "@ren/protocol/ren/sidebar";
import { makeProject, makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const makeWorkspace = (overrides: Partial<RenWorkspace> & { id: string }): RenWorkspace =>
  ({
    projectId: "prj_1",
    projectDisplayName: "toolkit",
    projectRootPath: "/Users/h/toolkit",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "main",
    branch: "main",
    workspaceDirectory: "/Users/h/toolkit",
    ...overrides,
  }) as RenWorkspace;

describe("locationCatalog", () => {
  it("uses a valid host pin and reuses the root checkout, never a feature worktree", () => {
    const repo = makeProject("prj_1", { projectRootPath: "/Users/h/toolkit", projectKind: "git" });
    const projects = [repo, makeProject("other")];
    const defaults = {
      defaultProjectId: "prj_1",
      projectLocationDefaults: { prj_1: "main" as const },
    };
    const feature = makeWorkspace({ id: "feature", workspaceDirectory: "/feature" });
    const root = makeWorkspace({ id: "root", workspaceKind: "checkout" });
    const local = buildNewThreadCatalog(projects, [feature, root], []);
    expect(resolveDefaultLocation(local, defaults)).toMatchObject({
      kind: "workspace",
      workspaceId: "root",
    });
    expect(resolveDefaultLocation(local, { defaultProjectId: "missing" })).toBeNull();
    expect(
      resolveDefaultLocation(buildNewThreadCatalog([repo], [feature], []), defaults),
    ).toMatchObject({ kind: "directory", directoryPath: repo.projectRootPath });
    expect(
      resolveDefaultLocation(buildNewThreadCatalog(projects, [], [], "remote"), defaults),
    ).toMatchObject({ kind: "directory", directoryPath: repo.projectRootPath, serverId: "remote" });
    const remoteRoot = { ...root, id: "remote:root" };
    expect(
      resolveDefaultLocation(buildNewThreadCatalog([repo], [remoteRoot], [], "remote"), defaults),
    ).toMatchObject({ kind: "workspace", workspaceId: remoteRoot.id });
  });

  it("demotes worktree aliases, nested subpath projects, and dormant projects", () => {
    const projects = [
      makeProject("p-ac", {
        projectDisplayName: "toolkit",
        projectRootPath: "/Users/h/Developer/toolkit",
      }),
      makeProject("p-pd", {
        projectDisplayName: "purple-dugong",
        projectRootPath: "/Users/h/.ren-daemon/worktrees/e5f6a7b8/purple-dugong",
      }),
      makeProject("p-at", {
        projectDisplayName: "agent-titles",
        projectRootPath:
          "/Users/h/.ren-daemon/worktrees/e5f6a7b8/purple-dugong/daemon/agent-titles",
      }),
      makeProject("p-dot", {
        projectDisplayName: "dotfiles",
        projectRootPath: "/Users/h/dotfiles",
      }),
    ];
    const workspaces = [
      makeWorkspace({
        id: "w-ac",
        projectId: "p-ac",
        projectDisplayName: "toolkit",
        projectRootPath: "/Users/h/Developer/toolkit",
        workspaceDirectory: "/Users/h/.ren-daemon/worktrees/e5f6a7b8/purple-dugong",
        branch: "main",
      }),
      makeWorkspace({
        id: "w-pd",
        projectId: "p-pd",
        projectDisplayName: "purple-dugong",
        projectRootPath: "/Users/h/.ren-daemon/worktrees/e5f6a7b8/purple-dugong",
        workspaceDirectory: "/Users/h/.ren-daemon/worktrees/e5f6a7b8/purple-dugong",
        workspaceKind: "directory",
        branch: null,
      }),
      makeWorkspace({
        id: "w-at",
        projectId: "p-at",
        projectDisplayName: "agent-titles",
        projectRootPath:
          "/Users/h/.ren-daemon/worktrees/e5f6a7b8/purple-dugong/daemon/agent-titles",
        workspaceDirectory:
          "/Users/h/.ren-daemon/worktrees/e5f6a7b8/purple-dugong/daemon/agent-titles",
        workspaceKind: "directory",
        branch: null,
      }),
      makeWorkspace({
        id: "w-sub",
        projectId: "p-ac",
        projectDisplayName: "toolkit",
        workspaceDirectory: "/Users/h/.ren-daemon/worktrees/e5f6a7b8/sub-only",
        metadata: { parentAgentId: "ren" },
      }),
    ];
    const agents = [
      makeThread("ren", { workspaceId: "w-ac" }),
      makeThread("at", { workspaceId: "w-at" }),
      makeThread("sub1", { workspaceId: "w-sub", labels: { "ren.parent-agent-id": "ren" } }),
    ];
    const catalog = buildNewThreadCatalog(projects, workspaces, agents);
    expect(catalog.activeGroups.map((g) => g.projectId)).toEqual(["p-ac"]);
    expect(must(catalog.activeGroups[0]).locations.map((w) => w.location.id)).toEqual(["w-ac"]);
    expect(catalog.dormantProjects.map((d) => d.projectId)).toEqual(["p-at", "p-dot", "p-pd"]);
  });

  it("resolves a pinned dormant project even with a sole top-level candidate", () => {
    const catalog = buildNewThreadCatalog(
      [makeProject("prj_1"), makeProject("nested", { projectRootPath: "/worktree/nested" })],
      [makeWorkspace({ id: "peer:tree", workspaceDirectory: "/worktree" })],
      [],
      "peer",
    );
    expect(catalog.onlyProject?.projectId).toBe("prj_1");
    expect(resolveDefaultLocation(catalog, { defaultProjectId: "nested" })).toMatchObject({
      serverId: "peer",
      projectId: "nested",
    });
  });

  it("leaves projectless workspaces out of project groups without crashing", () => {
    const projects = [
      makeProject("p-ac", { projectDisplayName: "toolkit", projectRootPath: "/Users/h/toolkit" }),
    ];
    const workspaces = [
      makeWorkspace({ id: "w-ac", projectId: "p-ac" }),
      makeWorkspace({
        id: "w-loose",
        projectId: null,
        projectDisplayName: null,
        projectRootPath: null,
        projectKind: null,
        workspaceKind: "directory",
        workspaceDirectory: "/Users/h/scratch",
        branch: null,
      }),
    ];
    const agents = [
      makeThread("a", { workspaceId: "w-ac" }),
      makeThread("b", { workspaceId: "w-loose" }),
    ];
    const catalog = buildNewThreadCatalog(projects, workspaces, agents);
    expect(
      catalog.activeGroups.map((g) => [g.projectId, g.locations.map((w) => w.location.id)]),
    ).toEqual([["p-ac", ["w-ac"]]]);
    expect(catalog.locationById.has("w-loose")).toBe(false);
  });

  it("defaults to a location only when the host has one project of its own", () => {
    const git = makeProject("p-git", {
      projectDisplayName: "toolkit",
      projectRootPath: "/Users/h/toolkit",
    });
    const other = makeProject("p-other", {
      projectDisplayName: "other",
      projectRootPath: "/Users/h/other",
    });
    const notes = makeProject("p-notes", {
      projectDisplayName: "notes",
      projectRootPath: "/Users/h/notes",
      projectKind: "non_git",
    });
    const alias = makeProject("p-alias", {
      projectDisplayName: "sort-fix",
      projectRootPath: "/Users/h/.ren-daemon/worktrees/x/sort-fix",
    });
    const checkout = makeWorkspace({
      id: "w-git",
      projectId: "p-git",
      workspaceKind: "local_checkout",
      workspaceDirectory: "/Users/h/toolkit",
    });
    const tree = makeWorkspace({
      id: "w-tree",
      projectId: "p-git",
      workspaceDirectory: "/Users/h/.ren-daemon/worktrees/x/sort-fix",
    });
    const inAlias = makeWorkspace({
      id: "w-alias",
      projectId: "p-alias",
      workspaceKind: "directory",
      workspaceDirectory: "/Users/h/.ren-daemon/worktrees/x/sort-fix",
    });
    const threads = [
      makeThread("a", { workspaceId: "w-git" }),
      makeThread("b", { workspaceId: "w-alias" }),
    ];
    const newToolkit = { kind: "worktree", projectId: "p-git", label: "toolkit" };
    const pick = (...input: Parameters<typeof buildNewThreadCatalog>) =>
      resolveDefaultLocation(buildNewThreadCatalog(...input));

    expect(pick([], [], [])).toBeNull();
    expect(pick([], [checkout], threads)).toBeNull();
    expect(pick([git, other], [checkout], threads)).toBeNull();
    expect(pick([git], [checkout], threads)).toEqual(newToolkit);
    expect(pick([git], [], [], "srv_gpu")).toEqual({ ...newToolkit, serverId: "srv_gpu" });
    expect(pick([git, alias], [checkout, tree, inAlias], threads)).toEqual(newToolkit);
    expect(pick([alias], [{ ...tree, projectId: null }], [])).toEqual({
      kind: "worktree",
      projectId: "p-alias",
      label: "sort-fix",
    });
    const notesRoot = {
      kind: "directory",
      projectId: "p-notes",
      directoryPath: "/Users/h/notes",
      label: "notes",
    };
    expect(pick([notes], [], [])).toEqual(notesRoot);
    expect(pick([notes], [], [], "srv_gpu")).toEqual({ ...notesRoot, serverId: "srv_gpu" });
  });

  it("maps destinations and isolates remote host catalogs", () => {
    expect([
      isSameOrDescendantPath("/a/b/c", "/a/b"),
      isSameOrDescendantPath("/a/bc", "/a/b"),
    ]).toEqual([true, false]);

    const primary = buildNewThreadCatalog(
      [makeProject("p1", { projectDisplayName: "ren", projectRootPath: "/Users/h/ren" })],
      [
        makeWorkspace({
          id: "w-root",
          projectId: "p1",
          projectDisplayName: "ren",
          workspaceKind: "local_checkout",
          workspaceDirectory: "/Users/h/ren/",
        }),
      ],
      [],
    );
    const remote = buildNewThreadCatalog(
      [makeProject("p1", { projectDisplayName: "ren", projectRootPath: "/srv/ren" })],
      [],
      [],
      "srv_linux",
    );

    const localWt = { kind: "worktree" as const, projectId: "p1" };
    const remoteWt = { kind: "worktree" as const, projectId: "p1", serverId: "srv_linux" };
    expect(locationKey(localWt)).not.toBe(locationKey(remoteWt));
    expect([
      isLocationValid(localWt, primary),
      isLocationValid(remoteWt, primary),
      isLocationValid(remoteWt, remote),
    ]).toEqual([true, false, true]);
    expect(resolveCreateLocation(remoteWt)).toEqual({
      mode: "worktree",
      projectId: "p1",
      hostId: "srv_linux",
    });

    expect(formatLocationLabel(null, primary)).toBe("Choose location");
  });
});
