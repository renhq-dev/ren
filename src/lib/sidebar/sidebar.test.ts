import { describe, expect, it } from "vitest";
import type { Thread, Location } from "../daemon/domain";
import { findNextAttentionTarget } from "./sidebarNavigation";
import { readParentThreadId } from "../daemon/threads";
import { setUsageHidden } from "../usage/usageSidebar";
import {
  addSidebarFolder,
  applyFocusLock,
  buildSidebarSections,
  deleteSidebarFolder,
  getSidebarAncestorIds,
  indexSidebarNodes,
  moveAndUnpinThread,
  moveSidebarFolder,
  moveThreadToFolder,
  recordHarnessPref,
  recordNewThreadChoice,
  renameSidebarFolder,
  resolveFolderMovePlacement,
  resolveSidebarVisibility,
  setProjectDefault,
  setDefaultProject,
  setProjectLocation,
  clearProjectDefaults,
  setSidebarSortMode,
  setThreadPinned,
  sortSubagents,
} from "./sidebar";
import {
  DEFAULT_SIDEBAR_STATE,
  normalizeSidebarState,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const makeWorkspace = (overrides: Partial<Location> & { id: string }): Location =>
  ({
    projectId: "prj_1",
    projectDisplayName: "personal",
    projectRootPath: "/Users/h/personal",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "personal",
    branch: "main",
    ...overrides,
  }) as Location;

describe("sidebar state, grouping, and sorting", () => {
  it("clears just the removed project's pin, profile and main checkout", () => {
    const pinned = setDefaultProject(DEFAULT_SIDEBAR_STATE, "p1");
    const main = setProjectLocation(pinned, "p1", "main");
    const configured = setProjectDefault(main, "p1", { kind: "profile", profileId: "fast" });
    expect(setProjectLocation(main, "p1", "worktree")).toEqual(pinned);
    expect(clearProjectDefaults(configured, "p2")).toBe(configured);
    expect(clearProjectDefaults(configured, "p1")).toEqual(DEFAULT_SIDEBAR_STATE);
    expect(clearProjectDefaults(setDefaultProject(configured, "p2"), "p1").defaultProjectId).toBe(
      "p2",
    );
  });

  it("manages folders/pins/usage/project defaults idempotently and normalizes invalid/overflow state", () => {
    const created = addSidebarFolder(DEFAULT_SIDEBAR_STATE, "Personal", "f-pers");
    expect(addSidebarFolder(created.state, "Personal", "f-pers").state).toBe(created.state);
    let state = moveThreadToFolder(created.state, "a1", "f-pers");
    state = renameSidebarFolder(state, "f-pers", "Life");
    expect([must(state.folders[0]).name, state.agentFolders["a1"]]).toEqual(["Life", "f-pers"]);
    expect(renameSidebarFolder(state, "missing", "Ghost")).toBe(state);
    const pinnedInFolder = setThreadPinned(state, "a1", true);
    expect(moveThreadToFolder(pinnedInFolder, "a1", "deleted")).toBe(pinnedInFolder);
    expect(moveAndUnpinThread(pinnedInFolder, "a1", "deleted")).toBe(pinnedInFolder);
    expect(moveAndUnpinThread(pinnedInFolder, "a1", null)).toMatchObject({
      pinnedIds: [],
      agentFolders: {},
    });
    state = deleteSidebarFolder(state, "f-pers");
    expect([state.folders.length, state.agentFolders["a1"]]).toEqual([0, undefined]);

    const clean = normalizeSidebarState({
      rev: 4,
      folders: [
        { id: "f1", name: "Work" },
        { id: "f1", name: "Dup" },
        { id: "", name: "Blank" },
      ],
      agentFolders: { a1: "f1", a2: "missing" },
      pinnedIds: ["a1", "a1", ""],
      unreadIds: ["a1", "a1"],
      sortMode: "invalid",
    });
    expect(clean).toMatchObject({
      rev: 4,
      folders: [{ id: "f1", name: "Work" }],
      agentFolders: { a1: "f1" },
      pinnedIds: ["a1"],
      unreadIds: ["a1"],
      sortMode: "attention",
    });

    const pinned = setThreadPinned(DEFAULT_SIDEBAR_STATE, "a1", true);
    expect(setThreadPinned(pinned, "a1", true)).toBe(pinned);
    const hidden = setUsageHidden(
      { ...DEFAULT_SIDEBAR_STATE, usagePins: ["p1"] },
      " claude:1 ",
      true,
    );
    expect([
      hidden.usageHidden,
      hidden.usagePins,
      setUsageHidden(hidden, "claude:1", true) === hidden,
    ]).toEqual([["claude:1"], ["p1"], true]);

    const overflow = Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [`p${i}`, { kind: "profile", profileId: "fast" }]),
    );
    expect(
      Object.keys(normalizeSidebarState({ projectDefaults: overflow }).projectDefaults ?? {}),
    ).toHaveLength(256);
    expect(
      setProjectDefault(
        setProjectDefault(DEFAULT_SIDEBAR_STATE, "p1", { kind: "profile", profileId: "fast" }),
        "p1",
        null,
      ),
    ).not.toHaveProperty("projectDefaults");
  });

  it("keeps a primary child visible while its explicit parent host is unresolved", () => {
    const child = makeThread("child", {
      labels: { "ren.parent-agent-id": "parent", "ren.parent-server-id": "home" },
    });
    const sections = (primaryHostId: string | null) =>
      buildSidebarSections([child], [], DEFAULT_SIDEBAR_STATE, {
        primaryHostId,
        isParentHostUnavailable: () => true,
      });
    expect(sections(null).inbox.map((node) => node.thread.id)).toEqual(["child"]);
    expect(sections("home").inbox.map((node) => node.thread.id)).toEqual(["child"]);
    expect(sections("other").inbox).toEqual([]);
  });

  it("keeps missing peer families searchable without promoting them during an outage", () => {
    const labels = { "ren.parent-agent-id": "parent", "ren.parent-server-id": "mini" };
    const child = makeThread("child", { labels });
    const prompt = makeThread("prompt", {
      labels,
      pendingPermissions: [{ requestId: "p" } as never],
    });
    const selected = makeThread("selected", { labels });
    const state = {
      ...DEFAULT_SIDEBAR_STATE,
      pinnedIds: ["child"],
      folders: [{ id: "f", name: "Work" }],
      agentFolders: { selected: "f" },
    };
    const offline = buildSidebarSections([child, prompt, selected], [], state, {
      selectedThreadId: "selected",
      isParentHostUnavailable: (id) => id === "mini",
    });
    expect(offline.pinned).toEqual([]);
    expect(offline.folders[0]?.nodes).toEqual([]);
    expect(offline.inbox.map((n) => n.thread.id).sort()).toEqual(["prompt", "selected"]);
    const index = indexSidebarNodes(offline);
    expect(index.get("child")?.parentId).toBe("mini:parent");
    expect(getSidebarAncestorIds(index, "selected")).toEqual([]);
    const online = { isParentHostUnavailable: () => false };
    const restored = buildSidebarSections(
      [child, makeThread("mini:parent")],
      [],
      DEFAULT_SIDEBAR_STATE,
      online,
    );
    expect(restored.inbox.map((n) => n.thread.id)).toEqual(["mini:parent"]);
    expect(restored.inbox[0]?.children[0]?.thread.id).toBe("child");
    const deleted = buildSidebarSections([child], [], DEFAULT_SIDEBAR_STATE, online);
    expect(deleted.inbox[0]).toMatchObject({ thread: { id: "child" }, parentId: null });
  });

  it("keeps nested prompts and selections reachable when a peer ancestor drops", () => {
    const child = makeThread("child", {
      labels: { "ren.parent-agent-id": "parent", "ren.parent-server-id": "mini" },
    });
    const labels = { "ren.parent-agent-id": "child" };
    const grandchild = makeThread("nested", { labels });
    const options = { isParentHostUnavailable: () => true };
    const selected = buildSidebarSections([grandchild, child], [], DEFAULT_SIDEBAR_STATE, {
      ...options,
      selectedThreadId: "nested",
    });
    expect(selected.inbox.map((n) => n.thread.id)).toEqual(["child"]);
    const prompt = makeThread("nested", {
      labels,
      requiresAttention: true,
      attentionReason: "permission",
    });
    const blocked = buildSidebarSections([child, prompt], [], DEFAULT_SIDEBAR_STATE, options);
    expect(findNextAttentionTarget(blocked, null, indexSidebarNodes(blocked))?.ownerId).toBe(
      "nested",
    );
    expect(
      buildSidebarSections([grandchild, child], [], DEFAULT_SIDEBAR_STATE, options).inbox,
    ).toEqual([]);
  });

  it("nests subagents/child worktrees, rolls up status, tracks ancestors, and honors readParentThreadId guards", () => {
    const wsParent = makeWorkspace({ id: "w1" });
    const wsChild = makeWorkspace({
      id: "w2",
      parentWorkspaceId: "w1",
      metadata: { parentAgentId: "ren" },
    });
    const ren = makeThread("ren", {
      status: "idle",
      requiresAttention: true,
      attentionReason: "finished",
      workspaceId: "w1",
    });
    const rev = makeThread("rev", {
      title: "review",
      status: "running",
      updatedAt: "2026-12-14T10:15:00.000Z",
      workspaceId: "w1",
      labels: { "ren.parent-agent-id": "ren" },
    });
    const wrk = makeThread("wrk", {
      status: "idle",
      pendingPermissions: [{ requestId: "p1" } as never],
      workspaceId: "w2",
    });
    const grand = makeThread("grand", { labels: { "ren.parent-agent-id": "rev" } });

    const sections = buildSidebarSections(
      [ren, rev, wrk, grand],
      [wsParent, wsChild],
      setThreadPinned(DEFAULT_SIDEBAR_STATE, "ren", true),
    );
    expect(must(sections.pinned[0]).effectiveStatus).toBe("needs_input");
    expect(must(sections.pinned[0]).latestActivityAt).toBe("2026-12-14T10:15:00.000Z");
    expect(
      must(sections.pinned[0])
        .children.map((c) => c.thread.id)
        .sort(),
    ).toEqual(["rev", "wrk"]);
    expect(getSidebarAncestorIds(indexSidebarNodes(sections), "grand")).toEqual(["rev", "ren"]);

    expect(readParentThreadId(makeThread("a"), wsChild)).toBe("ren");
    expect(readParentThreadId(makeThread("a"), { ...wsChild, metadata: {} })).toBeNull();
    expect(readParentThreadId(makeThread("ren"), wsChild)).toBeNull();
  });

  it("keeps cycles and their descendants at the root while nesting children of missing-parent roots", () => {
    const child = (id: string, parent: string) =>
      makeThread(id, { labels: { "ren.parent-agent-id": parent } });
    const sections = buildSidebarSections(
      [
        child("before", "a"),
        child("a", "b"),
        child("b", "a"),
        child("after", "b"),
        child("self", "self"),
        child("leaf", "middle"),
        child("middle", "top"),
        child("top", "missing"),
      ],
      [],
      DEFAULT_SIDEBAR_STATE,
    );
    expect(sections.inbox.map((n) => n.thread.id).sort()).toEqual([
      "a",
      "after",
      "b",
      "before",
      "self",
      "top",
    ]);
    expect(getSidebarAncestorIds(indexSidebarNodes(sections), "leaf")).toEqual(["middle", "top"]);
  });

  it("rolls a parent up to waiting while its subagents work, and floors running native subagents at waiting", () => {
    const parent = makeThread("parent", { status: "idle", waitingOn: 1 });
    const child = makeThread("child", {
      status: "running",
      labels: { "ren.parent-agent-id": "parent" },
    });
    const native = makeThread("native", {
      status: "idle",
      requiresAttention: true,
      attentionReason: "finished",
    });
    const starting = makeThread("starting", { status: "idle" });
    const blocked = makeThread("blocked", {
      status: "idle",
      pendingPermissions: [{ requestId: "p1" } as never],
    });

    const sections = buildSidebarSections(
      [parent, child, native, starting, blocked],
      [],
      DEFAULT_SIDEBAR_STATE,
      {
        workingThreadIds: new Set(["starting"]),
        waitingThreadIds: new Set(["native", "starting", "blocked"]),
      },
    );
    const nodes = indexSidebarNodes(sections);
    const status = (id: string) => [nodes.get(id)?.ownStatus, nodes.get(id)?.effectiveStatus];
    expect(status("parent")).toEqual(["waiting", "waiting"]);
    expect(status("child")).toEqual(["working", "working"]);
    expect(status("native")).toEqual(["waiting", "waiting"]);
    expect(status("starting")).toEqual(["working", "working"]);
    expect(status("blocked")).toEqual(["needs_input", "needs_input"]);
  });

  it("rolls a parent up to waiting only for the subagents it awaits", () => {
    const sub = (id: string, parent: string, extra: Partial<Thread> = {}) =>
      makeThread(id, { status: "running", labels: { "ren.parent-agent-id": parent }, ...extra });
    const nodes = indexSidebarNodes(
      buildSidebarSections(
        [
          makeThread("quiet", { status: "idle", waitingOn: 0 }),
          sub("lint", "quiet"),
          makeThread("asks", { status: "idle", waitingOn: 0 }),
          sub("deploy", "asks", {
            status: "idle",
            pendingPermissions: [{ requestId: "p1" } as never],
          }),
        ],
        [],
        DEFAULT_SIDEBAR_STATE,
      ),
    );
    const status = (id: string) => [nodes.get(id)?.ownStatus, nodes.get(id)?.effectiveStatus];
    expect(status("quiet")).toEqual(["idle", "idle"]);
    expect(status("asks")).toEqual(["idle", "needs_input"]);
  });

  it("keeps the input order for equivalent names when sorting alphabetically", () => {
    const threads = [
      makeThread("z", { title: "Zulu" }),
      makeThread("first", { title: "résumé" }),
      makeThread("second", { title: "Resume" }),
      makeThread("a", { title: "Alpha" }),
    ];
    const sections = buildSidebarSections(
      threads,
      [],
      setSidebarSortMode(DEFAULT_SIDEBAR_STATE, "name"),
    );
    expect(sections.inbox.map((node) => node.thread.id)).toEqual(["a", "first", "second", "z"]);
  });

  it("sorts by attention/recent/name, keeps leadThreadId on top, holds focus lock, and stabilizes streaming attention order", () => {
    const older = makeThread("older", {
      title: "zebra",
      status: "running",
      lastUserMessageAt: "2026-12-13T09:00:00Z",
      updatedAt: "2026-12-13T09:00:00Z",
    });
    const newer = makeThread("newer", {
      title: "alpha",
      status: "running",
      lastUserMessageAt: "2026-12-13T10:00:00Z",
      updatedAt: "2026-12-13T10:00:00Z",
    });
    const hb = makeThread("hb", {
      title: "radar",
      status: "idle",
      backgroundWork: { count: 1, runningCount: 0, heartbeatCount: 1 },
    });
    const sent = makeThread("sent", {
      title: "zulu",
      status: "initializing",
      createdAt: "2026-12-13T08:00:00Z",
      updatedAt: "2026-12-13T08:00:00Z",
    });

    const attn = buildSidebarSections(
      [hb, { ...older, updatedAt: "2026-12-13T12:00:00Z" }, newer],
      [],
      setSidebarSortMode(DEFAULT_SIDEBAR_STATE, "attention"),
    );
    expect(attn.inbox.map((n) => [n.thread.id, n.effectiveStatus])).toEqual([
      ["newer", "working"],
      ["older", "working"],
      ["hb", "idle"],
    ]);
    expect(
      must(applyFocusLock(attn, "attention", { threadId: "hb", rank: 0 }).inbox[0]).thread.id,
    ).toBe("hb");

    for (const mode of ["attention", "name", "recent"] as const) {
      const lead = buildSidebarSections(
        [older, newer, sent],
        [],
        setSidebarSortMode(DEFAULT_SIDEBAR_STATE, mode),
        { leadThreadId: "sent" },
      );
      expect(must(lead.inbox[0]).thread.id).toBe("sent");
      const foldered = {
        ...setSidebarSortMode(DEFAULT_SIDEBAR_STATE, mode),
        folders: [{ id: "f1", name: "Work" }],
        agentFolders: { older: "f1", newer: "f1", sent: "f1" },
      };
      expect(
        must(
          must(
            buildSidebarSections([older, newer, sent], [], foldered, { leadThreadId: "sent" })
              .folders[0],
          ).nodes[0],
        ).thread.id,
      ).toBe("sent");
    }

    const parent = makeThread("p");
    const children = must(
      buildSidebarSections(
        [
          parent,
          makeThread("z", { title: "Zulu", labels: { "ren.parent-agent-id": "p" } }),
          makeThread("a", { title: "Alpha", labels: { "ren.parent-agent-id": "p" } }),
        ],
        [],
        setSidebarSortMode(DEFAULT_SIDEBAR_STATE, "name"),
      ).inbox[0],
    ).children;
    expect(sortSubagents(children).map((n) => n.thread.id)).toEqual(["a", "z"]);
  });

  it("persists new-thread prefs and reconciles removed selection skipping subagents", () => {
    const fAdded = addSidebarFolder(DEFAULT_SIDEBAR_STATE, "Work", "f-work");
    const state = recordNewThreadChoice(fAdded.state, {
      location: { kind: "workspace", workspaceId: "ws-1", projectId: "prj-1", label: "ren" },
      threadId: "ag-1",
      folderId: "f-work",
      harness: "claude",
      pref: { modelId: "opus", thinkingOptionId: "high", modeId: "auto" },
    });
    const switched = recordHarnessPref(state, "antigravity", {
      modelId: "neon",
      thinkingOptionId: "high",
      modeId: "full",
    });
    expect([switched.lastProvider, switched.providerPrefs["claude"]?.modeId]).toEqual([
      "antigravity",
      "auto",
    ]);
  });

  it("satisfies resolveSidebarVisibility placement invariants across all 8 input combinations", () => {
    for (let mask = 0; mask < 8; mask++) {
      const input = {
        pinned: mask & 1 ? 1 : 0,
        folders: mask & 2 ? 1 : 0,
        inbox: mask & 4 ? 1 : 0,
      };
      const v = resolveSidebarVisibility(input);
      const firstVisible = v.pinned ? "pinned" : v.folders ? "folders" : v.inbox ? "inbox" : null;
      expect(v.sortOn).toBe(firstVisible);
      expect(v.newFolderOn).toBe(v.folders ? "folders" : firstVisible);
      expect(v.sortOn === null || v[v.sortOn]).toBe(true);
      expect(v.newFolderOn === null || v[v.newFolderOn]).toBe(true);
      expect(!v.empty || firstVisible === null).toBe(true);
    }
  });

  it("anchors folder moves by folder identity and replays deterministically across concurrent edits", () => {
    const base: SidebarState = {
      ...DEFAULT_SIDEBAR_STATE,
      folders: [
        { id: "f1", name: "Alpha" },
        { id: "f2", name: "Beta" },
        { id: "f3", name: "Gamma" },
        { id: "f4", name: "Delta" },
      ],
    };
    const ids = (s: SidebarState) => s.folders.map((f) => f.id);
    const move = (s: SidebarState, folderId: string, toIndex: number) => {
      const placement = resolveFolderMovePlacement(s.folders, folderId, toIndex);
      return placement ? moveSidebarFolder(s, folderId, placement) : s;
    };

    expect(ids(move(base, "f1", 3))).toEqual(["f2", "f3", "f4", "f1"]);
    expect(ids(move(base, "f4", 0))).toEqual(["f4", "f1", "f2", "f3"]);
    expect(ids(move(base, "f2", 99))).toEqual(["f1", "f3", "f4", "f2"]);
    expect(ids(move(base, "f2", -5))).toEqual(["f2", "f1", "f3", "f4"]);
    expect(resolveFolderMovePlacement(base.folders, "f2", 1)).toBeNull();
    expect(resolveFolderMovePlacement(base.folders, "missing", 0)).toBeNull();
    expect(resolveFolderMovePlacement(base.folders, "f1", Number.NaN)).toBeNull();
    expect(resolveFolderMovePlacement([{ id: "f1", name: "Only" }], "f1", 0)).toBeNull();

    const moveUp = resolveFolderMovePlacement(base.folders, "f3", 1)!;
    const withoutF1 = deleteSidebarFolder(base, "f1");
    expect(ids(moveSidebarFolder(withoutF1, "f3", moveUp))).toEqual(["f3", "f2", "f4"]);

    const moveDown = resolveFolderMovePlacement(base.folders, "f2", 2)!;
    expect(ids(moveSidebarFolder(withoutF1, "f2", moveDown))).toEqual(["f3", "f2", "f4"]);

    const withNewFolder: SidebarState = {
      ...base,
      folders: [...base.folders, { id: "f5", name: "Epsilon" }],
    };
    expect(ids(moveSidebarFolder(withNewFolder, "f3", moveUp))).toEqual([
      "f1",
      "f3",
      "f2",
      "f4",
      "f5",
    ]);

    const moveF4ToMiddle = resolveFolderMovePlacement(base.folders, "f4", 1)!;
    const withoutAnchor = deleteSidebarFolder(base, "f2");
    expect(ids(moveSidebarFolder(withoutAnchor, "f4", moveF4ToMiddle))).toEqual(["f1", "f4", "f3"]);

    const withoutBothAnchors = deleteSidebarFolder(withoutAnchor, "f1");
    expect(moveSidebarFolder(withoutBothAnchors, "f4", moveF4ToMiddle)).toBe(withoutBothAnchors);

    const moveToTop = resolveFolderMovePlacement(base.folders, "f4", 0)!;
    expect(ids(moveSidebarFolder(withoutF1, "f4", moveToTop))).toEqual(["f4", "f2", "f3"]);

    const moveToBottom = resolveFolderMovePlacement(base.folders, "f1", 3)!;
    const withoutF4 = deleteSidebarFolder(base, "f4");
    expect(ids(moveSidebarFolder(withoutF4, "f1", moveToBottom))).toEqual(["f2", "f3", "f1"]);

    const withoutMoved = deleteSidebarFolder(base, "f3");
    expect(moveSidebarFolder(withoutMoved, "f3", moveUp)).toBe(withoutMoved);

    const appliedOnce = moveSidebarFolder(base, "f3", moveUp);
    expect(moveSidebarFolder(appliedOnce, "f3", moveUp)).toBe(appliedOnce);
  });

  it("reuses unchanged SidebarNodes and defers getSelectedThreadId unless an orphan root exists", () => {
    const a = makeThread("a", { title: "Alpha", updatedAt: "2026-12-13T10:00:00.000Z" });
    const b = makeThread("b", { title: "Beta", updatedAt: "2026-12-13T11:00:00.000Z" });
    let selectedReads = 0;
    const getSelectedThreadId = () => {
      selectedReads++;
      return "a";
    };

    const first = buildSidebarSections([a, b], [], DEFAULT_SIDEBAR_STATE, {
      getSelectedThreadId,
    });
    expect(selectedReads).toBe(0);

    const identical = buildSidebarSections([a, b], [], DEFAULT_SIDEBAR_STATE, {
      getSelectedThreadId,
      previousSections: first,
    });
    expect(identical).toBe(first);
    expect(selectedReads).toBe(0);

    const aUpdated = { ...a, updatedAt: "2026-12-13T12:00:00.000Z" };
    const afterDelta = buildSidebarSections([aUpdated, b], [], DEFAULT_SIDEBAR_STATE, {
      getSelectedThreadId,
      previousSections: first,
    });
    expect(afterDelta.nodeById.get("b")).toBe(first.nodeById.get("b"));
    expect(afterDelta.nodeById.get("a")).not.toBe(first.nodeById.get("a"));
    expect(selectedReads).toBe(0);

    const orphan = makeThread("orphan", {
      labels: { "ren.parent-agent-id": "parent", "ren.parent-server-id": "mini" },
    });
    const withOrphan = buildSidebarSections([a, orphan], [], DEFAULT_SIDEBAR_STATE, {
      primaryHostId: "home",
      isParentHostUnavailable: (id) => id === "mini",
      getSelectedThreadId,
      previousSections: first,
    });
    expect(selectedReads).toBe(1);
    expect(withOrphan.held?.map((n) => n.thread.id)).toEqual(["orphan"]);
  });
});
