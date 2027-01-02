import type { Thread, Project, Location } from "../daemon/domain";
import { describe, expect, it, vi } from "vitest";
import {
  buildProjectList,
  buildWorktreeList,
  compactPathTail,
  describeLocationRows,
  describeProjectPill,
  describeWorktreePill,
  formatAheadBehind,
  isMainCheckoutSelected,
  isProjectChoiceSelected,
  formatLocationKindLabel,
  newThreadLocationKind,
  parseRepoRemote,
  pickBrowseProject,
  pathBasename,
  projectLocationKind,
  resolveThreadLocation,
  resolveLocationKind,
} from "./location";
import { formatHomePath } from "../links";
import { createTranslator } from "../i18n/messages.ts";
import { setLocale } from "../i18n/runtime";
import { buildNewThreadCatalog } from "./locationCatalog";

const makeWorkspace = (overrides: Partial<Location>): Location => ({
  id: "wks_1",
  projectId: "prj_1",
  projectDisplayName: "repo",
  projectRootPath: "/Users/dev/Developer/repo",
  workspaceDirectory: "/Users/dev/Developer/repo",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "repo",
  status: "done",
  statusEnteredAt: null,
  activityAt: null,
  archivingAt: null,
  gitRuntime: null,
  ...overrides,
});

it("uses the saved checkout for project picks without changing the explicit New worktree action", () => {
  const catalog = buildNewThreadCatalog([], [makeWorkspace({ workspaceKind: "checkout" })], []);
  const list = buildWorktreeList(catalog, "prj_1")!;
  expect(buildProjectList(catalog, "", { prj_1: "main" }).active[0]?.location).toEqual(
    list.main.location,
  );
  expect(list.newWorktree.location.kind).toBe("worktree");
  const peer = buildNewThreadCatalog([], [makeWorkspace({ id: "peer:feature" })], [], "peer");
  expect(buildProjectList(peer, "", { prj_1: "main" }).active[0]?.location).toMatchObject({
    kind: "directory",
    serverId: "peer",
    directoryPath: "/Users/dev/Developer/repo",
  });
  expect(buildWorktreeList(peer, "prj_1")!.newWorktree.location).toMatchObject({
    kind: "worktree",
    serverId: "peer",
  });
});

it("disambiguates identical project IDs across hosts and finds peer worktrees", () => {
  const local = buildNewThreadCatalog([], [makeWorkspace({})], []);
  const peer = buildNewThreadCatalog(
    [],
    [makeWorkspace({ id: "gpu:w", branch: "feature" })],
    [],
    "gpu",
  );
  const lists = (q: string) => [local, peer].map((catalog) => buildProjectList(catalog, q));
  const preferred = { hostId: "gpu", projectId: "prj_1" };
  expect(pickBrowseProject(lists("repo"), [])?.hostId).toBeNull();
  const remote = pickBrowseProject(lists("repo"), [preferred])!;
  expect(remote.hostId).toBe("gpu");
  expect(pickBrowseProject(lists("feature"), [])).toEqual(remote);
  expect(
    isProjectChoiceSelected(
      remote,
      { kind: "workspace", workspaceId: "wks_1", projectId: "prj_1" },
      peer,
    ),
  ).toBe(false);
});

describe("pathBasename", () => {
  it("names a path's last part, and stays empty for a root so labels use their fallback", () => {
    expect(["/a/b", "/a/b/", "b", "/", ""].map(pathBasename)).toEqual(["b", "b", "b", "", ""]);
  });
});

describe("location resolver & remote parsing", () => {
  it("normalizes home paths, compacts worktree tails, and parses GitHub/GitLab remotes only", () => {
    expect(formatHomePath("/Users/dev/Developer/ren")).toBe("~/Developer/ren");
    expect(formatHomePath("/home/dev/.ren-daemon/worktrees/w1/slug")).toBe(
      "~/.ren-daemon/worktrees/w1/slug",
    );
    expect(compactPathTail("~/.ren-daemon/worktrees/a1b2c3d4/tearful-stingray")).toBe(
      "…/tearful-stingray",
    );
    expect(parseRepoRemote("git@github.com:acme/app.git")).toEqual({
      host: "github",
      slug: "acme/app",
      url: "https://github.com/acme/app",
    });
    expect(parseRepoRemote("git@github.com:acme/app.GIT")).toEqual({
      host: "github",
      slug: "acme/app",
      url: "https://github.com/acme/app",
    });
    expect(parseRepoRemote("https://gitlab.com/org/platform/api.git")).toEqual({
      host: "gitlab",
      slug: "org/platform/api",
      url: "https://gitlab.com/org/platform/api",
    });
    expect(parseRepoRemote("ssh://git@gitlab.com:2222/org/repo.git")?.host).toBe("gitlab");
    for (const bad of [
      "https://github.com/a/b/tree",
      "https://gitlab.com/repo.git",
      "git@bitbucket.org:org/repo.git",
      "/Users/dev/ren",
      null,
    ]) {
      expect(parseRepoRemote(bad)).toBeNull();
    }
  });

  it("resolves worktree, main checkout, directory, and missing-workspace metadata", () => {
    const wt = makeWorkspace({
      projectDisplayName: "acme-app",
      projectRootPath: "/Users/dev/Developer/acme-app",
      workspaceDirectory: "/Users/dev/.ren-daemon/worktrees/x/quail",
      worktreeSlug: "quail",
      branch: "dev/radar",
      diffStat: { additions: 12, deletions: 4 },
      gitRuntime: {
        currentBranch: "dev/radar",
        remoteUrl: "git@github.com:acme/acme-app.git",
        isDirty: true,
        aheadBehind: { ahead: 2, behind: 5 },
      },
    });
    expect(
      resolveThreadLocation({ cwd: "/Users/dev/.ren-daemon/worktrees/x/quail/packages/app" }, wt),
    ).toMatchObject({
      repoSlug: "acme/acme-app",
      kind: "worktree",
      pathLabel: "…/app",
      isDirty: true,
      aheadCount: 2,
      behindCount: 5,
    });
    const onDefaultBranch = makeWorkspace({
      workspaceKind: "local_checkout",
      branch: "main",
      gitRuntime: {
        currentBranch: "main",
        isDirty: false,
        aheadBehind: null,
        aheadOfOrigin: 1,
        behindOfOrigin: 3,
      },
    });
    expect(
      resolveThreadLocation({ cwd: "/Users/dev/Developer/acme-app" }, onDefaultBranch),
    ).toMatchObject({ aheadCount: 1, behindCount: 3 });
    expect(resolveThreadLocation({ cwd: "/Users/dev/Desktop/scratch" }, null)).toMatchObject({
      repoLabel: null,
      kind: "directory",
      pathLabel: "~/Desktop/scratch",
      isGit: false,
    });
    expect(resolveLocationKind({ workspaceKind: "local_checkout" })).toBe("main");
    expect(resolveLocationKind(null)).toBe("directory");
    expect([projectLocationKind(true), projectLocationKind(false)]).toEqual(["main", "directory"]);
  });
});

describe("location lists, pills, and Details rows", () => {
  const project = (id: string, kind: "git" | "non_git" = "git") =>
    ({
      projectId: id,
      projectDisplayName: id,
      projectRootPath: `/Users/h/Developer/${id}`,
      projectKind: kind,
    }) as Project;
  const ws = (id: string, projectId: string, overrides: Partial<Location> = {}) =>
    makeWorkspace({
      id,
      projectId,
      projectDisplayName: projectId,
      projectRootPath: `/Users/h/Developer/${projectId}`,
      workspaceDirectory: `/Users/h/.ren-daemon/worktrees/a1b2/${id}`,
      worktreeSlug: id,
      branch: id,
      baseBranch: "refs/remotes/origin/main",
      ...overrides,
    });

  const entries = [
    ws("stacked", "ren"),
    ws("config-main", "toolkit", {
      workspaceKind: "local_checkout",
      workspaceDirectory: "/Users/h/Developer/toolkit",
      worktreeSlug: undefined,
      branch: "main",
      baseBranch: undefined,
    }),
    ws("notes-root", "notes", {
      projectKind: "non_git",
      workspaceKind: "directory",
      workspaceDirectory: "/Users/h/Developer/notes",
      branch: null,
      name: "journal",
    }),
  ];
  const agents = entries.map(
    (w) =>
      ({
        id: `a-${w.id}`,
        workspaceId: w.id,
        labels: {},
        createdAt: "2026-12-15T09:00:00Z",
        updatedAt: "2026-12-15T09:00:00Z",
      }) as Thread,
  );
  const catalog = buildNewThreadCatalog(
    [project("ren"), project("toolkit"), project("notes", "non_git"), project("dotfiles")],
    entries,
    agents,
  );

  it("reports how stale the main checkout is", () => {
    const mainFor = (gitRuntime: Location["gitRuntime"]) => {
      const root = ws("root", "ren", {
        workspaceKind: "local_checkout",
        workspaceDirectory: "/Users/h/Developer/ren",
        worktreeSlug: undefined,
        branch: "main",
        baseBranch: undefined,
        gitRuntime,
      });
      return buildWorktreeList(buildNewThreadCatalog([project("ren")], [root], []), "ren")!.main;
    };
    const stale = mainFor({
      currentBranch: "main",
      isDirty: true,
      aheadBehind: null,
      aheadOfOrigin: 0,
      behindOfOrigin: 5,
    });
    expect(stale).toMatchObject({ aside: "main", behindCount: 5, isDirty: true });
    const fresh = mainFor({
      currentBranch: "main",
      isDirty: false,
      aheadBehind: null,
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
    });
    expect(fresh).toMatchObject({ aside: "main", behindCount: 0, isDirty: false });
  });

  it("builds project/worktree lists, searches them, resolves pills, and checks selection", () => {
    const list = buildProjectList(catalog, "");
    expect([list.active.map((p) => p.label), list.dormant.map((p) => p.label)]).toEqual([
      ["notes", "ren", "toolkit"],
      ["dotfiles"],
    ]);
    expect(buildProjectList(catalog, "journal").active.map((p) => p.label)).toEqual(["notes"]);

    const renWt = buildWorktreeList(catalog, "ren")!;
    expect([renWt.newWorktree.title, renWt.main.title, renWt.existing.map((c) => c.title)]).toEqual(
      ["New worktree", "Main checkout", ["stacked"]],
    );
    expect(buildWorktreeList(catalog, "notes")).toBeNull();
    expect(
      isMainCheckoutSelected(renWt.main, {
        kind: "directory",
        projectId: "ren",
        directoryPath: "/Users/h/Developer/ren/",
      }),
    ).toBe(true);
    expect(
      isMainCheckoutSelected(renWt.main, {
        kind: "directory",
        directoryPath: "/Users/h/Developer/ren",
        serverId: "peer",
      }),
    ).toBe(false);

    expect(
      describeProjectPill(
        { kind: "directory", projectId: "notes", directoryPath: "/Users/h/Developer/notes/drafts" },
        catalog,
      ).label,
    ).toBe("drafts");
    expect(
      isProjectChoiceSelected(
        list.active.find((p) => p.projectId === "notes")!,
        { kind: "workspace", workspaceId: "notes-root" },
        catalog,
      ),
    ).toBe(true);
    const worktree = { kind: "worktree", projectId: "ren" } as const;
    expect(describeWorktreePill(worktree, catalog, null, "main").tooltip).toMatch(/^[A-Z].*main$/);
    expect(describeWorktreePill(worktree, catalog, null, null).tooltip).toBe("");
    expect(
      describeWorktreePill(
        { kind: "worktree", projectId: "ren" },
        catalog,
        { mode: "checkout-pr", prNumber: 412 },
        "main",
      ).label,
    ).toBe("PR #412");
    expect(newThreadLocationKind({ kind: "workspace", workspaceId: "config-main" }, catalog)).toBe(
      "main",
    );
  });

  it("formats Details rows for worktree, main, planned, and directory", () => {
    const row = (kind: "worktree" | "main" | "directory", rawCwd: string, extra = {}) =>
      describeLocationRows({
        kind,
        rawCwd,
        pathLabel: "x",
        rootPath: "/Users/h/code/project",
        repoLabel: "project",
        repoUrl: null,
        ...extra,
      });
    expect(
      row("worktree", "/Users/h/.ren-daemon/worktrees/x/p", { pathLabel: "p" }).location,
    ).toEqual({
      kind: "worktree",
      label: "p",
      path: "/Users/h/.ren-daemon/worktrees/x/p",
      tooltip: "~/.ren-daemon/worktrees/x/p",
    });
    expect(row("main", "/Users/h/code/project/").location).toMatchObject({
      kind: "main",
      label: "Main checkout",
    });
    expect(row("worktree", "", { pathLabel: "New worktree" }).location?.path).toBe("");
    expect(row("directory", "/Users/h/code/project")).toEqual({
      project: { path: "/Users/h/code/project", tooltip: "~/code/project" },
      location: null,
    });
  });

  it("supports explicit translator snapshots and reactive location kind labels", async () => {
    const custom = createTranslator({
      locale: "ja",
      catalog: {
        "locations.git.ahead": "{count} 先行",
        "locations.git.behind": "{count} 遅れ",
        "locations.git.aheadBehind": "{ahead}・{behind}",
        "locations.kind.main": "メインチェックアウト",
      },
    });
    expect(formatAheadBehind({ ahead: 2, behind: 1 }, custom)).toBe("2 先行・1 遅れ");
    expect(
      describeLocationRows(
        {
          kind: "main",
          rawCwd: "/Users/h/code/project",
          pathLabel: "project",
          rootPath: "/Users/h/code/project",
          repoLabel: "project",
          repoUrl: null,
        },
        custom,
      ).location?.label,
    ).toBe("メインチェックアウト");

    await setLocale("en-XA", "en");
    try {
      expect(formatLocationKindLabel("main")).not.toBe("Main checkout");
    } finally {
      await setLocale("en", "en");
    }
    expect(formatLocationKindLabel("main")).toBe("Main checkout");
  });

  it("reuses WeakMap search indexes across repeated queries without re-lowercasing the corpus", () => {
    const projects = Array.from({ length: 30 }, (_, i) => project(`Project-${i}`));
    const worktrees = projects.map((p, i) => ws(`wt-${i}`, p.projectId));
    const bigCatalog = buildNewThreadCatalog(projects, worktrees, []);
    expect(buildProjectList(bigCatalog, "project-15").active).toHaveLength(1);
    const spy = vi.spyOn(String.prototype, "toLowerCase");
    try {
      const result = buildProjectList(bigCatalog, "project-22");
      expect(result.active.map((p) => p.projectId)).toEqual(["Project-22"]);
      expect(spy.mock.calls.length).toBeLessThan(10);
    } finally {
      spy.mockRestore();
    }
  });
});
