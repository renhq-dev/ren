import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import { describe, expect, it } from "vitest";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "../i18n/messages.ts";
import type { LocationKind } from "../locations/location";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import {
  buildQuickSwitcherItems,
  searchQuickSwitcher,
  type QuickSwitcherItem,
  type QuickSwitcherTerminal,
} from "./quickSwitcher";
import { claimsQuickSwitcherFocus, defersQuickSwitcherClose } from "./appOverlays";
import { buildSidebarSections } from "../sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import type { TerminalInfo } from "../terminals/terminalProtocol";
import { makeLocation, makeProject, makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const at = (m: number) => `2026-12-14T10:${String(m).padStart(2, "0")}:00.000Z`;
const makeTerminal = (
  id: string,
  label: string,
  overrides: Partial<TerminalInfo> = {},
  kind: LocationKind = label === "main" ? "main" : "worktree",
): QuickSwitcherTerminal => ({
  terminal: { id, name: id, cwd: `/Users/me/${id}`, ...overrides },
  location: { label, kind },
});
const build = ({
  agents = [] as RenAgent[],
  workspaces = [] as RenWorkspace[],
  projects = [] as RenProject[],
  state = {},
  terminals = [] as QuickSwitcherTerminal[],
  hasRightSidebarContent = false,
  hasGit = false,
  keyHostLabelFor,
}: {
  agents?: RenAgent[];
  workspaces?: RenWorkspace[];
  projects?: RenProject[];
  state?: Partial<SidebarState>;
  terminals?: QuickSwitcherTerminal[];
  hasRightSidebarContent?: boolean;
  hasGit?: boolean;
  keyHostLabelFor?: (key: string) => string | null;
}): QuickSwitcherItem[] =>
  buildQuickSwitcherItems({
    sections: buildSidebarSections(agents, workspaces, { ...DEFAULT_SIDEBAR_STATE, ...state }),
    threadFolders: state.agentFolders ?? {},
    catalog: buildNewThreadCatalog(projects, workspaces, agents),
    terminals,
    hasRightSidebarContent,
    hasGit,
    keyHostLabelFor,
  });
const find = (items: readonly QuickSwitcherItem[], key: string) =>
  items.find((item) => item.key === key);
const titles = (items: readonly QuickSwitcherItem[], query: string) =>
  searchQuickSwitcher(items, query).flatMap((g) => g.items.map((i) => i.title));

describe("quickSwitcher", () => {
  it("indexes primary subagents by host for remote parents and remote switcher anchors", () => {
    const agents = [
      makeThread("mini:parent", { title: "Animation" }),
      makeThread("local", { title: "Local" }),
      makeThread("child", {
        title: "Profile",
        labels: { "ren.parent-agent-id": "parent", "ren.parent-server-id": "mini" },
      }),
      makeThread("same", { title: "Review", labels: { "ren.parent-agent-id": "local" } }),
    ];
    const items = (currentThreadId: string, offline = false) =>
      buildQuickSwitcherItems({
        sections: buildSidebarSections(
          offline ? agents.slice(1) : agents,
          [],
          DEFAULT_SIDEBAR_STATE,
          { isParentHostUnavailable: () => offline },
        ),
        currentThreadId,
        primaryHostLabel: "MBP",
        keyHostLabelFor: (key) => (key.startsWith("mini:") ? "mini" : null),
        threadFolders: {},
        catalog: buildNewThreadCatalog([], [], agents),
        terminals: [],
        hasRightSidebarContent: false,
        hasGit: false,
      });
    const local = items("local");
    expect(titles(local, "mbp")).toEqual(["Profile"]);
    expect(find(local, "thread:mini:parent")).toMatchObject({ hostLabel: "mini" });
    expect(find(local, "thread:same")).not.toHaveProperty("hostLabel");
    const remote = items("mini:parent");
    expect(titles(remote, "mbp").sort()).toEqual(["Profile", "Review"]);
    expect(find(remote, "thread:local")).not.toHaveProperty("hostLabel");
    expect(searchQuickSwitcher(remote, "", "mini:parent")[0]?.items[0]).toMatchObject({
      threadId: "child",
      hostLabel: "MBP",
    });
    const offline = items("local", true);
    expect(titles(offline, "mbp profile")).toEqual(["Profile"]);
    expect(titles(offline, "")).not.toContain("Profile");
    expect(titles(offline, "")).toContain("Local");
  });

  it("disambiguates colliding threads on the same host with short IDs, skips host-distinct pairs, and keeps keys unique", () => {
    const items = build({
      agents: [
        makeThread("aaaa1111-0000-4000-8000-000000000001", { title: "Review", workspaceId: "w" }),
        makeThread("bbbb2222-0000-4000-8000-000000000002", { title: "Review", workspaceId: "w" }),
        makeThread("srv_gpu:cccc3333-0000-4000-8000-000000000003", {
          title: "Review",
          workspaceId: "w",
        }),
      ],
      workspaces: [makeLocation("w")],
      projects: [makeProject("same")],
      state: { folders: [{ id: "same", name: "same" }] },
      keyHostLabelFor: (k) => (k.startsWith("srv_gpu:") ? "GPU Box" : null),
    });
    const short = (id: string) => {
      const it = find(items, `thread:${id}`);
      return it?.kind === "thread" ? it.shortId : undefined;
    };
    expect([
      short("aaaa1111-0000-4000-8000-000000000001"),
      short("srv_gpu:cccc3333-0000-4000-8000-000000000003"),
    ]).toEqual(["aaaa1111-0000", null]);
    expect(
      searchQuickSwitcher(items, "bbbb2222-0000").flatMap((g) => g.items.map((i) => i.key)),
    ).toEqual(["thread:bbbb2222-0000-4000-8000-000000000002"]);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it("gates actions by capability, lists folders/projects/terminals/hosts, and matches synonyms and remote paths", () => {
    const remoteCatalog = buildNewThreadCatalog(
      [],
      [makeLocation("srv_gpu:w", { projectRootPath: "/home/dev/repo" })],
      [],
      "srv_gpu",
    );
    const items = buildQuickSwitcherItems({
      sections: buildSidebarSections(
        [
          makeThread("a", {
            title: "Fix login",
            workspaceId: "w",
            requiresAttention: true,
            attentionReason: "permission",
          }),
          makeThread("srv_gpu:r", { title: "GPU job" }),
        ],
        [makeLocation("w")],
        {
          ...DEFAULT_SIDEBAR_STATE,
          folders: [{ id: "f", name: "Auth" }],
          agentFolders: { a: "f" },
        },
      ),
      threadFolders: { a: "f" },
      catalog: buildNewThreadCatalog(
        [
          makeProject("ren"),
          makeProject("notes", { projectKind: "directory" }),
          makeProject("ghost", { projectKind: "directory", projectRootPath: "" }),
        ],
        [makeLocation("w")],
        [],
      ),
      remoteCatalogs: [{ serverId: "srv_gpu", hostLabel: "GPU Box", catalog: remoteCatalog }],
      keyHostLabelFor: (k) => (k.startsWith("srv_gpu:") ? "GPU Box" : null),
      terminals: [makeTerminal("t1", "main", { title: "pnpm dev" })],
      hasRightSidebarContent: true,
      hasGit: true,
      hasWhatsNew: true,
    });
    expect(find(items, "project:ghost")).toBeUndefined();
    expect(find(items, "project:notes")).toMatchObject({ location: { kind: "directory" } });
    expect(find(items, "terminal:t1")).toMatchObject({ title: "pnpm dev", locationKind: "main" });
    expect(find(items, "thread:srv_gpu:r")).toMatchObject({ hostLabel: "GPU Box" });
    expect(titles(items, "gpu box")).toEqual(expect.arrayContaining(["GPU job", "ren"]));
    expect(titles(items, "git")[0]).toBe("Git changes");
    expect(titles(items, "cron")[0]).toBe("Schedules");
    expect(titles(items, "changelog")[0]).toBe("What's new");
    expect(titles(items, "release notes")[0]).toBe("What's new");
    expect(find(items, "action:openWhatsNew")).toMatchObject({
      kind: "action",
      action: "openWhatsNew",
      title: "What's new",
    });
    expect(titles(items, "upgrade")[0]).toBe("Check for updates");
    expect(find(items, "action:checkForUpdates")).toMatchObject({
      kind: "action",
      action: "checkForUpdates",
      title: "Check for updates",
    });
    expect(find(items, "action:focusComposer")).toMatchObject({ title: "Focus composer" });
    expect(find(items, "action:focusRightSidebar")).toMatchObject({ title: "Focus right sidebar" });
    expect(titles(items, "details")).toContain("Focus right sidebar");
    expect(titles(items, "inspector")).toContain("Focus right sidebar");
    expect(titles(items, "unread")[0]).toContain("finished or needs input");
    expect(titles(items, "~/repo")).toContain("ren");
    expect(items.filter(defersQuickSwitcherClose).map((i) => i.key)).toEqual([
      "thread:srv_gpu:r",
      "thread:a",
      "project:ren",
      "project:notes",
      "project:srv_gpu:ren",
      "action:newThread",
      "action:nextAttention",
    ]);
    expect(items.filter(claimsQuickSwitcherFocus).map((i) => i.key)).toEqual([
      "folder:f",
      "action:focusThreads",
      "action:focusTimeline",
      "action:focusComposer",
      "action:focusRightSidebar",
    ]);

    const macItems = buildQuickSwitcherItems({
      sections: buildSidebarSections([], [], DEFAULT_SIDEBAR_STATE),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], []),
      terminals: [],
      hasRightSidebarContent: true,
      hasGit: false,
      mac: true,
    });
    const linuxItems = buildQuickSwitcherItems({
      sections: buildSidebarSections([], [], DEFAULT_SIDEBAR_STATE),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], []),
      terminals: [],
      hasRightSidebarContent: true,
      hasGit: false,
      mac: false,
    });
    const shortcutOf = (list: readonly QuickSwitcherItem[], key: string) => {
      const it = find(list, key);
      return it?.kind === "action" ? it.shortcut : null;
    };
    expect(shortcutOf(macItems, "action:newThread")).toEqual(["⌘", "N"]);
    expect(shortcutOf(linuxItems, "action:newThread")).toEqual(["Ctrl", "Shift", "O"]);
    expect(shortcutOf(linuxItems, "action:toggleRightSidebar")).toEqual(["Ctrl", "Alt", "B"]);
    expect(shortcutOf(linuxItems, "action:openTerminals")).toEqual(["Ctrl", "`"]);
    expect(shortcutOf(linuxItems, "action:openSettings")).toEqual(["Ctrl", ","]);
    expect(shortcutOf(linuxItems, "action:focusComposer")).toEqual(["Ctrl", "/"]);

    const disabledComposerItems = buildQuickSwitcherItems({
      sections: buildSidebarSections([], [], DEFAULT_SIDEBAR_STATE),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], []),
      terminals: [],
      hasRightSidebarContent: false,
      canToggleRightSidebar: true,
      hasGit: false,
      canFocusComposer: false,
    });
    expect(find(disabledComposerItems, "action:focusComposer")).toBeUndefined();
    expect(find(disabledComposerItems, "action:focusRightSidebar")).toBeUndefined();
    expect(find(disabledComposerItems, "action:openWhatsNew")).toBeUndefined();
    expect(find(disabledComposerItems, "action:toggleRightSidebar")).toBeDefined();
  });

  it("finds a pinned thread and its subagents by the folder it came from", () => {
    const items = build({
      agents: [
        makeThread("pinned", { title: "Fix login" }),
        makeThread("sub", { title: "Login review", labels: { "ren.parent-agent-id": "pinned" } }),
        makeThread("loose", { title: "Loose pin" }),
        makeThread("stale", { title: "Stale pin" }),
      ],
      state: {
        folders: [{ id: "f", name: "Auth" }],
        agentFolders: { pinned: "f", stale: "gone" },
        pinnedIds: ["pinned", "loose", "stale"],
      },
    });
    expect(titles(items, "auth").sort()).toEqual(["Auth", "Fix login", "Login review"]);
  });

  it("adds compact phone tiebreakers only when visible titles collide, preferring branch, parent, or location", () => {
    const items = build({
      agents: [
        makeThread("t-branch-a", { title: "Review", workspaceId: "wa" }),
        makeThread("t-branch-b", { title: "Review", workspaceId: "wb" }),
        makeThread("t-unique", { title: "Unique task", workspaceId: "wa" }),
        makeThread("t-parent", { title: "Deploy", workspaceId: "wa" }),
        makeThread("t-sub", {
          title: "Deploy",
          workspaceId: "wa",
          labels: { "ren.parent-agent-id": "t-parent" },
        }),
        makeThread("t-alpha", { title: "Release", workspaceId: "w-alpha" }),
        makeThread("t-beta", { title: "Release", workspaceId: "w-beta" }),
        makeThread("srv_gpu:t-remote", { title: "Unique task", workspaceId: "wa" }),
      ],
      workspaces: [
        makeLocation("wa", { projectDisplayName: "ren", branch: "feat-auth" }),
        makeLocation("wb", { projectDisplayName: "ren", branch: "feat-billing" }),
        makeLocation("w-alpha", { projectDisplayName: "alpha", branch: "main" }),
        makeLocation("w-beta", { projectDisplayName: "beta", branch: "main" }),
      ],
      keyHostLabelFor: (k) => (k.startsWith("srv_gpu:") ? "GPU Box" : null),
    });

    const compactOf = (query: string) =>
      Object.fromEntries(
        searchQuickSwitcher(items, query)
          .flatMap((g) => g.items)
          .filter((i) => i.kind === "thread")
          .map((i) => [i.threadId, i.compactDetail ?? null]),
      );

    expect(compactOf("review")).toEqual({
      "t-branch-a": "feat-auth",
      "t-branch-b": "feat-billing",
    });
    expect(compactOf("unique task")).toEqual({
      "t-unique": null,
      "srv_gpu:t-remote": null,
    });
    expect(compactOf("deploy")).toEqual({
      "t-parent": "feat-auth",
      "t-sub": "Deploy",
    });
    expect(compactOf("release")).toEqual({
      "t-alpha": "alpha",
      "t-beta": "beta",
    });
    expect(compactOf("feat-auth")["t-branch-a"]).toBeNull();

    const longPrefix = build({
      agents: [
        makeThread("t-long-a", { title: "Contrast", workspaceId: "wla" }),
        makeThread("t-long-b", { title: "Contrast", workspaceId: "wlb" }),
        makeThread("aaaa1111-0000-4000-8000-000000000001", { title: "Same", workspaceId: "wsame" }),
        makeThread("bbbb2222-0000-4000-8000-000000000002", { title: "Same", workspaceId: "wsame" }),
      ],
      workspaces: [
        makeLocation("wla", {
          projectDisplayName: "ren",
          branch: "feature/design-system-contrast-buttons",
        }),
        makeLocation("wlb", {
          projectDisplayName: "ren",
          branch: "feature/design-system-contrast-tables",
        }),
        makeLocation("wsame", {
          projectDisplayName: "ren",
          branch: "main",
        }),
      ],
      terminals: [
        makeTerminal("term-alpha-1", "ren", { title: "pnpm dev" }),
        makeTerminal("term-beta-2", "ren", { title: "pnpm dev" }),
      ],
    });
    const compactMap = (query: string, currentId: string | null = null) =>
      Object.fromEntries(
        searchQuickSwitcher(longPrefix, query, currentId)
          .flatMap((g) => g.items)
          .map((i) => [i.key, i.compactDetail ?? null]),
      );

    expect(compactMap("contrast")).toEqual({
      "thread:t-long-a": "…buttons",
      "thread:t-long-b": "…tables",
    });
    expect(compactMap("same")).toEqual({
      "thread:aaaa1111-0000-4000-8000-000000000001": "aaaa1111-0000",
      "thread:bbbb2222-0000-4000-8000-000000000002": "bbbb2222-0000",
    });
    expect(
      compactMap("", "aaaa1111-0000-4000-8000-000000000001")[
        "thread:bbbb2222-0000-4000-8000-000000000002"
      ],
    ).toBeNull();
    expect(compactMap("pnpm dev")).toEqual({
      "terminal:term-alpha-1": "term-al",
      "terminal:term-beta-2": "term-be",
    });

    const repeatedSuffixes = build({
      agents: [
        makeThread("1111aaaa-0000-4000-8000-000000000001", { title: "Matrix", workspaceId: "m1" }),
        makeThread("2222bbbb-0000-4000-8000-000000000002", { title: "Matrix", workspaceId: "m2" }),
        makeThread("3333cccc-0000-4000-8000-000000000003", { title: "Matrix", workspaceId: "m3" }),
        makeThread("4444dddd-0000-4000-8000-000000000004", { title: "Matrix", workspaceId: "m4" }),
        makeThread("5555eeee-0000-4000-8000-000000000005", { title: "Slash", workspaceId: "s1" }),
        makeThread("6666ffff-0000-4000-8000-000000000006", { title: "Slash", workspaceId: "s2" }),
      ],
      workspaces: [
        makeLocation("m1", { branch: "feature/design-system-contrast-buttons" }),
        makeLocation("m2", { branch: "feature/design-system-contrast-tables" }),
        makeLocation("m3", { branch: "feature/design-system-spacing-buttons" }),
        makeLocation("m4", { branch: "feature/design-system-spacing-tables" }),
        makeLocation("s1", { branch: "feature/design-system-contrast-buttons" }),
        makeLocation("s2", { branch: "feature/design-system-contrast/buttons" }),
      ],
    });
    const repeatedMap = (query: string) =>
      Object.fromEntries(
        searchQuickSwitcher(repeatedSuffixes, query)
          .flatMap((g) => g.items)
          .map((i) => [i.key, i.compactDetail ?? null]),
      );
    expect(repeatedMap("matrix")).toEqual({
      "thread:1111aaaa-0000-4000-8000-000000000001": "1111aaaa-0000",
      "thread:2222bbbb-0000-4000-8000-000000000002": "2222bbbb-0000",
      "thread:3333cccc-0000-4000-8000-000000000003": "3333cccc-0000",
      "thread:4444dddd-0000-4000-8000-000000000004": "4444dddd-0000",
    });
    expect(repeatedMap("slash")).toEqual({
      "thread:5555eeee-0000-4000-8000-000000000005": "5555eeee-0000",
      "thread:6666ffff-0000-4000-8000-000000000006": "6666ffff-0000",
    });
  });

  it("ranks match tiers, requires all words, breaks ties deterministically, and caps empty suggestions", () => {
    const ranked = build({
      agents: ["Unrendered", "Fix ren build", "Rename files", "Ren", "Raw env"].map((title, i) =>
        makeThread(`t${i}`, { title }),
      ),
    });
    expect(titles(ranked, "ren")).toEqual([
      "Ren",
      "Rename files",
      "Fix ren build",
      "Unrendered",
      "Raw env",
    ]);
    expect(titles(ranked, "ren zebra")).toEqual([]);

    const ties = build({
      agents: [
        makeThread("z", { title: "Fix same" }),
        makeThread("y", { title: "Fix same" }),
        makeThread("x", { title: "Fix later", updatedAt: at(5) }),
      ],
    });
    expect(
      searchQuickSwitcher(ties.toReversed(), "fix").flatMap((g) => g.items.map((i) => i.key)),
    ).toEqual(["thread:x", "thread:y", "thread:z"]);

    const many = build({ agents: Array.from({ length: 12 }, (_, i) => makeThread(`t${i}`)) });
    expect(must(searchQuickSwitcher(many, "")[0]).items).toHaveLength(6);
  });

  it("exposes nextAttention action when a child subagent needs input", () => {
    const items = build({
      agents: [
        makeThread("root", { title: "Parent thread" }),
        makeThread("sub", {
          title: "Child subagent",
          labels: { "ren.parent-agent-id": "root" },
          requiresAttention: true,
          attentionReason: "permission",
        }),
      ],
    });
    expect(find(items, "action:nextAttention")).toMatchObject({
      kind: "action",
      action: "nextAttention",
    });
  });

  it("surfaces subagents in the active thread tree on empty query and includes harness subagents in search", () => {
    const root = makeThread("root", { title: "Auth overhaul", updatedAt: at(10) });
    const child = makeThread("child", {
      title: "Fix auth",
      labels: { "ren.parent-agent-id": "root" },
      updatedAt: at(11),
    });
    const other = makeThread("other", { title: "Other work", updatedAt: at(9) });
    const items = buildQuickSwitcherItems({
      sections: buildSidebarSections([root, child, other], [], DEFAULT_SIDEBAR_STATE),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], [root, child, other]),
      harnessSubagentsFor: (id) =>
        id === "root"
          ? [
              {
                id: "h1",
                title: "Explore oauth",
                subtitle: null,
                status: "completed",
                cwd: null,
                provider: "claude",
                model: null,
                createdAt: at(12),
              },
            ]
          : [],
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });

    const suggested = searchQuickSwitcher(items, "", "root");
    expect(must(suggested[0]).id).toBe("thread-tree:root");
    expect(must(suggested[0]).label).toBe("In Auth overhaul");
    expect(suggested.map((group) => group.id)).toEqual(["thread-tree:root", "threads", "actions"]);
    expect(must(suggested[0]).items.map((item) => item.title)).toEqual([
      "Fix auth",
      "Explore oauth",
    ]);

    const fromChild = searchQuickSwitcher(items, "", "child");
    expect(fromChild[0]?.items.map((item) => item.title)).toEqual([
      "Auth overhaul",
      "Explore oauth",
    ]);
    expect(fromChild[1]?.items.map((item) => item.title)).toEqual(["Other work"]);

    const renamedItems = buildQuickSwitcherItems({
      sections: buildSidebarSections(
        [{ ...root, title: "Renamed root" }, child, other],
        [],
        DEFAULT_SIDEBAR_STATE,
      ),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], [{ ...root, title: "Renamed root" }, child, other]),
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });
    expect(must(searchQuickSwitcher(renamedItems, "", "root")[0]).id).toBe("thread-tree:root");
    expect(must(searchQuickSwitcher(items, "explore", "root")[0]).id).toBe("results");

    expect(titles(items, "explore")).toEqual(["Explore oauth"]);
  });

  it("disambiguates harness siblings by child ID without marking the same ID under another parent", () => {
    const root = makeThread("root", { title: "Review", updatedAt: at(10) });
    const child = makeThread("child", {
      title: "Audit",
      labels: { "ren.parent-agent-id": "root" },
    });
    const sub = {
      id: "aaaa1111-sub",
      title: "Explore",
      subtitle: null,
      status: "running",
      cwd: null,
      provider: "claude",
      model: null,
      createdAt: at(12),
    } as const;
    const items = buildQuickSwitcherItems({
      sections: buildSidebarSections([root, child], [], DEFAULT_SIDEBAR_STATE),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], [root, child]),
      harnessSubagentsFor: (id) =>
        id === "root"
          ? [{ ...sub, id: "bbbb2222-sub", createdAt: at(11) }, sub]
          : [{ ...sub, title: "Check" }],
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });
    expect(items.slice(0, 5).map((item) => item.key)).toEqual([
      "thread:root",
      "thread:child",
      "harness:root:aaaa1111-sub",
      "harness:root:bbbb2222-sub",
      "harness:child:aaaa1111-sub",
    ]);
    expect(find(items, "harness:child:aaaa1111-sub")).toMatchObject({
      rootThreadId: "root",
      shortId: null,
    });

    for (const groups of [
      searchQuickSwitcher(items, "", "root"),
      searchQuickSwitcher(items, "explore", "root"),
    ]) {
      const matches = must(groups[0])
        .items.filter((item) => item.kind === "harnessSubagent")
        .filter((item) => item.parentThreadId === "root");
      expect(matches).toHaveLength(2);
      expect(must(matches[0]).shortId).toBeTruthy();
      expect(must(matches[1]).shortId).toBeTruthy();
      expect(must(matches[0]).shortId).not.toBe(must(matches[1]).shortId);
      expect(must(matches[0]).compactDetail).toBe(must(matches[0]).shortId);
      expect(must(matches[1]).compactDetail).toBe(must(matches[1]).shortId);
    }
  });

  it("retains canonical English keyword matches under en-XA and keeps group IDs stable", () => {
    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    const root = makeThread("root", { title: "Auth overhaul", updatedAt: at(10) });
    const child = makeThread("child", {
      title: "Fix auth",
      labels: { "ren.parent-agent-id": "root" },
      requiresAttention: true,
      attentionReason: "permission",
      updatedAt: at(11),
    });
    const other = makeThread("other", { title: "Other work", updatedAt: at(9) });
    const sharedInput = {
      sections: buildSidebarSections([root, child, other], [], {
        ...DEFAULT_SIDEBAR_STATE,
        folders: [{ id: "f1", name: "Work" }],
        agentFolders: { other: "f1" },
      }),
      threadFolders: { other: "f1" },
      catalog: buildNewThreadCatalog([], [], [root, child, other]),
      harnessSubagentsFor: (id: string) =>
        id === "root"
          ? [
              {
                id: "h1",
                title: "Explore oauth",
                subtitle: null,
                status: "completed" as const,
                cwd: null,
                provider: "claude",
                model: null,
                createdAt: at(12),
              },
            ]
          : [],
      terminals: [makeTerminal("t1", "main", { title: "dev shell" })],
      hasRightSidebarContent: true,
      hasGit: true,
    };

    const enItems = buildQuickSwitcherItems(sharedInput);
    const pseudoItems = buildQuickSwitcherItems({ ...sharedInput, translator: pseudo });

    const enSuggested = searchQuickSwitcher(enItems, "", "root");
    const pseudoSuggested = searchQuickSwitcher(pseudoItems, "", "root", pseudo);
    expect(pseudoSuggested.map((g) => g.id)).toEqual(enSuggested.map((g) => g.id));
    expect(pseudoSuggested.map((g) => g.label)).not.toEqual(enSuggested.map((g) => g.label));

    const pseudoResults = searchQuickSwitcher(pseudoItems, "settings", "root", pseudo);
    expect(must(pseudoResults[0]).id).toBe("results");
    expect(must(pseudoResults[0]).label).not.toBe("Results");

    const matchKeys = (query: string) =>
      searchQuickSwitcher(pseudoItems, query, "root", pseudo).flatMap((g) =>
        g.items.map((item) => item.key),
      );

    expect(matchKeys("Settings")).toContain("action:openSettings");
    expect(matchKeys("Profile")).toContain("action:openSettings");
    expect(matchKeys("Schedules")).toContain("action:openSchedules");
    expect(matchKeys("Cron")).toContain("action:openSchedules");
    expect(matchKeys("Details")).toContain("action:focusRightSidebar");
    expect(matchKeys("Inspector")).toContain("action:focusRightSidebar");
    expect(matchKeys("Git")).toContain("action:openGitChanges");
    expect(matchKeys("Terminal")).toEqual(
      expect.arrayContaining(["terminal:t1", "action:openTerminals"]),
    );
    expect(matchKeys("Subagent")).toEqual(
      expect.arrayContaining(["thread:child", "harness:root:h1"]),
    );
    expect(matchKeys("Subagent of Auth overhaul")).toContain("thread:child");
    expect(matchKeys(pseudo.t("switcher.keyword.subagent"))).toEqual(
      expect.arrayContaining(["thread:child", "harness:root:h1"]),
    );

    const enActions = enItems.filter((item) => item.kind === "action");
    expect(enActions.length).toBe(14);
    for (const actionItem of enActions) {
      expect(matchKeys(actionItem.title)).toContain(actionItem.key);
    }

    expect(find(pseudoItems, "action:openSettings")?.title).not.toBe("Settings");
    expect(find(pseudoItems, "thread:child")?.detail).toBe(
      pseudo.t("switcher.item.subagentOf", { thread: "Auth overhaul" }),
    );
    expect(find(pseudoItems, "folder:f1")?.detail).not.toBe("1 thread");
  });

  it("avoids surrogate-pair splicing, preserves UTF-16 compact prefixes, respects astral word boundaries, and orders subagents deterministically", () => {
    const isWellFormedUtf16 = (text: string) => {
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = text.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            i++;
            continue;
          }
          return false;
        }
        if (code >= 0xdc00 && code <= 0xdfff) return false;
      }
      return true;
    };

    const emojiItems = build({ agents: [makeThread("t-emoji", { title: "😀🤁" })] });
    expect(searchQuickSwitcher(emojiItems, "🔁")).toEqual([]);

    const astralBoundaryItems = build({
      agents: [
        makeThread("t-astral-mid", { title: "𠮷ren", updatedAt: at(5) }),
        makeThread("t-word", { title: "fix ren", updatedAt: at(0) }),
      ],
    });
    expect(
      searchQuickSwitcher(astralBoundaryItems, "ren").flatMap((g) => g.items.map((i) => i.key)),
    ).toEqual(["thread:t-word", "thread:t-astral-mid"]);

    const compactItems = build({
      agents: [
        makeThread("t-a", { title: "Same", workspaceId: "wa" }),
        makeThread("t-b", { title: "Same", workspaceId: "wb" }),
      ],
      workspaces: [
        makeLocation("wa", { branch: "aaaaaaaaaaaaaaaaaaaa😀😀😀😀😀😀" }),
        makeLocation("wb", { branch: "aaaaaaaaaaaaaaaaaaaa😀😀😀😀😀😁" }),
      ],
    });
    const compactResults = searchQuickSwitcher(compactItems, "same").flatMap((g) => g.items);
    expect(compactResults).toHaveLength(2);
    for (const item of compactResults) {
      expect(item.compactDetail).toBeTruthy();
      expect(isWellFormedUtf16(item.compactDetail!)).toBe(true);
    }

    const root = makeThread("root", { title: "Root" });
    const harnessItems = buildQuickSwitcherItems({
      sections: buildSidebarSections([root], [], DEFAULT_SIDEBAR_STATE),
      threadFolders: {},
      catalog: buildNewThreadCatalog([], [], [root]),
      harnessSubagentsFor: (id) =>
        id === "root"
          ? [
              {
                id: "s-b",
                title: "Beta",
                subtitle: null,
                status: "running",
                cwd: null,
                provider: "claude",
                model: null,
                createdAt: at(0),
              },
              {
                id: "s-a",
                title: "Alpha",
                subtitle: null,
                status: "running",
                cwd: null,
                provider: "claude",
                model: null,
                createdAt: at(0),
              },
            ]
          : [],
      terminals: [],
      hasRightSidebarContent: false,
      hasGit: false,
    });
    expect(
      searchQuickSwitcher(harnessItems.toReversed(), "", "root")[0]?.items.map((i) => i.key),
    ).toEqual(searchQuickSwitcher(harnessItems, "", "root")[0]?.items.map((i) => i.key));
  });
});
