import { describe, expect, it } from "vitest";
import {
  buildTerminalLocations,
  summarizeTerminalLocation,
  type LocationRecord,
  type LocationSources,
} from "./terminalLocations";
import type { TerminalInfo } from "./terminalProtocol";

const TREE = "/home/me/.ren-daemon/worktrees/x/brawny-tiger";
const OWL = "/home/me/.ren-daemon/worktrees/y/calm-owl";
const ws = (over: Partial<LocationRecord> & Pick<LocationRecord, "id" | "projectId">) =>
  ({
    projectDisplayName: over.projectId,
    workspaceKind: "worktree",
    workspaceDirectory: "",
    branch: null,
    gitRuntime: null,
    archivingAt: null,
    activityAt: null,
    ...over,
  }) as LocationRecord;
const places: LocationSources = {
  scopeCwd: TREE,
  locations: [
    ws({
      id: "wks_tree",
      projectId: "ren",
      workspaceDirectory: TREE,
      worktreeSlug: "brawny-tiger",
      branch: "feature",
      activityAt: "2026-12-15T10:00:00.000Z",
    }),
    ws({
      id: "wks_calm_owl",
      projectId: "notes",
      workspaceDirectory: OWL,
      worktreeSlug: "calm-owl",
      branch: "calm-owl",
      activityAt: "2026-12-16T10:00:00.000Z",
    }),
  ],
  projects: [
    {
      projectId: "ren",
      projectKind: "git",
      projectRootPath: "/home/me/ren",
      projectDisplayName: "ren",
    },
    {
      projectId: "acme",
      projectKind: "git",
      projectRootPath: "/home/me/acme",
      projectDisplayName: "acme",
    },
  ],
};

describe("terminalLocations contract", () => {
  it("classifies worktrees, main checkouts, home, and nested git projects by cwd", () => {
    expect(
      summarizeTerminalLocation(
        { cwd: "/home/me/ren", workspaceId: "wks_calm_owl" } as TerminalInfo,
        places,
        "/home/me",
      )?.label,
    ).toBe("main");
    expect(summarizeTerminalLocation({ cwd: "/home/me/acme" }, places, "/home/me")?.label).toBe(
      "acme / main",
    );
    expect(summarizeTerminalLocation({ cwd: "/home/me/" }, places, "/home/me")).toEqual({
      label: "~",
      kind: "directory",
    });
    expect(summarizeTerminalLocation({ cwd: "/home/me/Downloads" }, places, "/home/me")?.kind).toBe(
      "directory",
    );
    expect(summarizeTerminalLocation({ cwd: "" }, places, "/home/me")).toBeNull();

    const nested: LocationSources = {
      scopeCwd: null,
      locations: [
        ws({
          id: "wks_dev",
          projectId: "dev",
          workspaceKind: "directory",
          workspaceDirectory: "/Users/sam/Developer",
        }),
      ],
      projects: [
        {
          projectId: "ren",
          projectKind: "git",
          projectRootPath: "/Users/sam/Developer/ren",
          projectDisplayName: "ren",
        },
      ],
    };
    expect(
      summarizeTerminalLocation({ cwd: "/Users/sam/Developer/ren/src" }, nested, "/home/me"),
    ).toEqual({ label: "ren / main", kind: "main" });
  });

  it("lists projectless worktrees without a project label", () => {
    const loose: LocationSources = {
      ...places,
      locations: [
        ...places.locations,
        ws({
          id: "wks_loose",
          projectId: null,
          projectDisplayName: null,
          workspaceDirectory: "/home/me/scratch",
          worktreeSlug: "scratch",
          activityAt: "2026-12-17T10:00:00.000Z",
        }),
      ],
    };
    const sections = buildTerminalLocations({
      scope: null,
      locationSources: loose,
      homeDir: "/home/me",
    });
    expect(sections.worktrees.map((w) => [w.label, w.detail])).toEqual([
      ["scratch", null],
      ["calm-owl", "notes"],
      ["brawny-tiger", "ren"],
    ]);
  });

  it("puts the thread's own location first, then other worktrees by recent activity, then Home, each once", () => {
    const sections = buildTerminalLocations({
      scope: { locationId: "wks_tree", cwd: TREE },
      locationSources: places,
      homeDir: "/home/me",
    });
    expect(sections.current).toEqual({
      key: TREE,
      scope: { locationId: "wks_tree", cwd: TREE },
      kind: "worktree",
      label: "brawny-tiger",
      detail: "ren",
      path: "~/.ren-daemon/worktrees/x/brawny-tiger",
    });
    expect(sections.worktrees.map((w) => [w.label, w.detail])).toEqual([["calm-owl", "notes"]]);
    expect(sections.home).toMatchObject({ label: "Home", detail: "~" });

    const filtered = buildTerminalLocations({
      scope: null,
      locationSources: {
        ...places,
        locations: [
          ...places.locations,
          ws({
            id: "wks_gone",
            projectId: "ren",
            workspaceDirectory: "/home/me/w/gone",
            archivingAt: "now",
          }),
        ],
      },
      homeDir: "/home/me",
    });
    expect(filtered.worktrees.map((w) => w.label)).toEqual(["calm-owl", "brawny-tiger"]);
    const atHome = buildTerminalLocations({
      scope: { locationId: null, cwd: "/home/me" },
      locationSources: places,
      homeDir: "/home/me",
    });
    expect([atHome.worktrees.length, atHome.home]).toEqual([2, null]);
    expect(atHome.current).toMatchObject({
      scope: { locationId: null, cwd: "/home/me" },
      kind: "directory",
      label: "Home",
      detail: "~",
    });
    const otherHost = buildTerminalLocations({
      scope: { locationId: "wks_tree", cwd: TREE },
      locationSources: places,
      homeDir: "/home/me",
      hostId: "peer",
    });
    expect([otherHost.current, otherHost.worktrees.length]).toEqual([null, 2]);

    const sub = buildTerminalLocations({
      scope: { locationId: "wks_tree", cwd: `${TREE}/packages/web` },
      locationSources: places,
      homeDir: "/home/me",
    });
    expect(sub.current).toMatchObject({
      scope: { locationId: "wks_tree", cwd: `${TREE}/packages/web` },
      kind: "worktree",
      label: "brawny-tiger",
      detail: "ren",
    });
    expect(
      buildTerminalLocations({
        scope: { locationId: "wks_tree", cwd: "/srv/logs" },
        locationSources: places,
        homeDir: "/home/me",
      }).current,
    ).toMatchObject({
      scope: { locationId: null, cwd: "/srv/logs" },
      kind: "directory",
      label: "logs",
      detail: null,
    });
    expect(
      buildTerminalLocations({
        scope: null,
        locationSources: { locations: [], projects: [] },
        homeDir: "/Users/sam",
      }).home?.scope.cwd,
    ).toBe("/Users/sam");
    expect(
      buildTerminalLocations({
        scope: null,
        locationSources: { locations: [], projects: [] },
        homeDir: null,
        hostId: "peer",
      }),
    ).toEqual({
      current: null,
      worktrees: [],
      home: {
        key: "~",
        scope: { locationId: null, cwd: "~", hostId: "peer" },
        kind: "directory",
        label: "Home",
        detail: "~",
        path: "~",
      },
    });
  });

  it("names the thread's main checkout, its subdirectories, and a remote host's own scope", () => {
    const locate = (cwd: string, hostId?: string) =>
      buildTerminalLocations({
        scope: { locationId: null, cwd, ...(hostId ? { hostId } : {}) },
        locationSources: places,
        homeDir: "/home/me",
        hostId,
      }).current;
    expect(locate("/home/me/ren/")).toMatchObject({
      key: "/home/me/ren",
      kind: "main",
      label: "ren",
      detail: null,
      path: "~/ren",
    });
    expect(locate("/home/me/ren/packages/web")).toMatchObject({
      kind: "main",
      label: "web",
      detail: "ren",
    });
    expect(locate(OWL, "peer")).toMatchObject({
      scope: { locationId: "wks_calm_owl", cwd: OWL, hostId: "peer" },
      label: "calm-owl",
      detail: "notes",
    });
  });

  it("breaks equal activityAt ties deterministically by worktreeLabel then id", () => {
    const sameTime = "2026-12-16T10:00:00.000Z";
    const alphaB = ws({
      id: "wks_b",
      projectId: "ren",
      workspaceDirectory: "/home/me/w/alpha-b",
      worktreeSlug: "alpha",
      activityAt: sameTime,
    });
    const alphaA = ws({
      id: "wks_a",
      projectId: "ren",
      workspaceDirectory: "/home/me/w/alpha-a",
      worktreeSlug: "alpha",
      activityAt: sameTime,
    });
    const beta = ws({
      id: "wks_c",
      projectId: "ren",
      workspaceDirectory: "/home/me/w/beta",
      worktreeSlug: "beta",
      activityAt: sameTime,
    });

    const first = buildTerminalLocations({
      scope: null,
      locationSources: { locations: [beta, alphaB, alphaA], projects: places.projects },
      homeDir: "/home/me",
    });
    const second = buildTerminalLocations({
      scope: null,
      locationSources: { locations: [alphaA, beta, alphaB], projects: places.projects },
      homeDir: "/home/me",
    });

    expect(first.worktrees.map((w) => w.scope.locationId)).toEqual(["wks_a", "wks_b", "wks_c"]);
    expect(second.worktrees.map((w) => w.scope.locationId)).toEqual(["wks_a", "wks_b", "wks_c"]);
  });
});
