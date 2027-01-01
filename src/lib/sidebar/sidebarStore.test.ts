import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonRpcError } from "@ren/client/internal/daemon-client";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import type { RenDaemonClient } from "../daemon/client";
import { fakePluginClient } from "../../test/fakePluginClient";
import { actionFailure, dismissActionFailure } from "../actionFailure";
import type { PluginRpcClient } from "../daemon/pluginSubscription";
import {
  DEFAULT_SIDEBAR_STATE,
  normalizeSidebarState,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { addSidebarFolder, setThreadPinned } from "./sidebar";
import { createSidebarStore } from "./sidebarStore";
import type { UsageReportEntry } from "../usage/usageReconcile";
import { moveUsageReport, toggleUsageHidden, toggleUsagePin } from "../usage/usageSidebar";
import { must } from "../../test/assert";

const UI_KEY = "ren.sidebar.ui.v1";
const STATE_KEY = "ren.sidebar.state.v1";
const settle = () => new Promise((r) => setTimeout(r, 0));
const rejection = () =>
  new DaemonRpcError({ requestId: "r1", error: "sidebar.json must contain a JSON object." });

function fakeHost(initial: Partial<SidebarState> = {}) {
  const host = {
    state: { ...DEFAULT_SIDEBAR_STATE, rev: 3, ...initial } as SidebarState,
    saves: [] as SidebarState[],
    before: async () => {},
  };
  const plugin = fakePluginClient(async (_plugin, _method, input) => {
    const next = input as SidebarState;
    host.saves.push(next);
    await host.before();
    if (next.rev !== host.state.rev) return { saved: false, state: host.state };
    host.state = { ...next, rev: next.rev + 1 };
    return { saved: true, state: host.state };
  });
  return Object.assign(host, {
    plugin,
    sync: () => {
      plugin.push(host.state);
      flush();
    },
  });
}

function mount(initial: PluginRpcClient | null) {
  const [client, rawSetClient] = createSignal(initial);
  const result = createRoot((dispose) => ({
    store: createSidebarStore(client),
    setClient: (next: PluginRpcClient | null) => {
      rawSetClient(next);
      flush();
    },
    dispose,
  }));
  flush();
  return result;
}

describe("createSidebarStore", () => {
  let storage: Map<string, string>;
  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    });
    dismissActionFailure();
  });
  afterEach(() => {
    dismissActionFailure();
    vi.unstubAllGlobals();
  });

  it("replays peer defaults against the latest peer revision without accessing the browser cache", async () => {
    const host = fakeHost({
      folders: [{ id: "work", name: "Work" }],
      agentFolders: { t1: "work" },
      pinnedIds: ["t2"],
      recentDestinations: [{ kind: "worktree", projectId: "recent" }],
      usageHidden: ["hidden"],
    });
    const [channels, setChannels] = createSignal<ReturnType<typeof fakePeer>[]>([]);
    const { store, dispose } = createRoot((dispose) => ({
      store: fakeHostRegistry(
        fakeDaemon({ hostPool: fakeHostPool({ connectedChannels: channels }) }),
      ).sidebar,
      dispose,
    }));
    flush();
    const read = vi.spyOn(localStorage, "getItem");
    const write = vi.spyOn(localStorage, "setItem");
    setChannels([fakePeer("peer", { admin: host.plugin.client } as RenDaemonClient)]);
    flush();
    expect(store.peer("peer")).toBeNull();
    host.sync();
    const peer = store.peer("peer")!;
    const concurrent = { ...host.state, rev: 4, unreadIds: ["new"] };
    host.state = concurrent;
    peer.setDefaultProject("p");
    peer.setProjectLocation("p", "main");
    await settle();
    expect(host.saves.map((s) => s.rev)).toEqual([3, 4]);
    expect(host.state).toEqual({
      ...concurrent,
      rev: 5,
      defaultProjectId: "p",
      projectLocationDefaults: { p: "main" },
    });
    expect(store.state().defaultProjectId).toBeUndefined();
    setChannels([]);
    flush();
    expect(host.plugin.subs[0]?.released).toBe(true);
    peer.setDefaultProject("orphan");
    flush();
    expect(peer.state().defaultProjectId).toBe("p");
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    dispose();
  });

  it("shows the cached sidebar until the host answers, then follows its changes and caches them", () => {
    storage.set(
      STATE_KEY,
      JSON.stringify({ ...DEFAULT_SIDEBAR_STATE, rev: 9, pinnedIds: ["cached"] }),
    );
    const host = fakeHost({ pinnedIds: ["a1"] });
    const { store, setClient, dispose } = mount(null);
    expect([store.state().pinnedIds, store.initialSettled()]).toEqual([["cached"], false]);

    setClient(host.plugin.client);
    host.sync();
    expect([store.state().pinnedIds, store.initialSettled()]).toEqual([["a1"], true]);
    const shown = store.state();
    host.sync();
    expect(store.state()).toBe(shown);

    host.plugin.push({ ...host.state, rev: 4, pinnedIds: ["a1", "a2"] });
    host.plugin.push({ ...host.state, rev: 3, pinnedIds: [] });
    flush();
    expect(store.state().pinnedIds).toEqual(["a1", "a2"]);
    expect(JSON.parse(storage.get(STATE_KEY)!)).toMatchObject({ rev: 4, pinnedIds: ["a1", "a2"] });
    dispose();
    expect(must(host.plugin.subs[0]).released).toBe(true);
  });

  it("settles on the cached sidebar when the host can't serve it", async () => {
    const { client, fail } = fakePluginClient();
    const { store, dispose } = mount(client);
    fail("Request failed: Plugin is not available: ren-sidebar");
    await settle();
    expect(store.initialSettled()).toBe(true);
    dispose();
  });

  it("keeps a change made while the connection is down and saves it once the host is back", async () => {
    const host = fakeHost();
    const { store, dispose } = mount(host.plugin.client);
    host.sync();
    host.before = async () => {
      throw new Error("Not connected");
    };
    store.setThreadPinned("a1", true);
    await settle();
    expect([host.saves.length, store.state().pinnedIds, actionFailure()]).toEqual([
      1,
      ["a1"],
      null,
    ]);
    host.before = async () => {};
    host.sync();
    await settle();
    expect([host.saves.length, host.state.pinnedIds, store.state().rev]).toEqual([2, ["a1"], 4]);
    dispose();
  });

  it("drops only the change the host rejects, reports it, and still saves edits queued behind it", async () => {
    const host = fakeHost();
    const { store, dispose } = mount(host.plugin.client);
    host.sync();
    let reject!: (err: Error) => void;
    host.before = () =>
      new Promise((_, r) => {
        reject = r;
      });
    store.setThreadPinned("a1", true);
    await settle();
    store.setThreadPinned("b1", true);
    host.before = async () => {};
    reject(rejection());
    await settle();
    expect(host.saves.map((state) => state.pinnedIds)).toEqual([["a1"], ["b1"]]);
    expect([store.state().pinnedIds, actionFailure()]).toEqual([
      ["b1"],
      "Couldn't save that change. Try again.",
    ]);
    dispose();
  });

  it("prunes folder collapse only after a confirmed removal and preserves rejected edits", async () => {
    storage.set(
      UI_KEY,
      JSON.stringify({
        collapsedFolders: { work: true, gone: true },
        collapsedSections: { inbox: true },
      }),
    );
    const host = fakeHost({ folders: [{ id: "work", name: "Work" }] });
    const { store, setClient, dispose } = mount(null);
    expect(store.collapsedFolders()).toEqual({ work: true, gone: true });
    setClient(host.plugin.client);
    host.sync();
    expect(store.collapsedFolders()).toEqual({ work: true });
    host.before = async () => {
      throw rejection();
    };
    store.deleteFolder("work");
    expect(store.collapsedFolders()).toEqual({ work: true });
    await settle();
    expect(store.collapsedFolders()).toEqual({ work: true });
    host.plugin.push({ ...host.state, rev: 4, folders: [] });
    flush();
    expect(store.collapsedFolders()).toEqual({});
    expect(JSON.parse(storage.get(UI_KEY)!)).toEqual({
      collapsedFolders: {},
      collapsedSections: { inbox: true },
    });
    dispose();
  });

  it("uses only stored collapse flags and keeps same-turn edits and unrelated preferences", () => {
    storage.set(
      UI_KEY,
      JSON.stringify({
        collapsedFolders: { a: true, b: null },
        collapsedSections: { folders: "false", pinned: false },
        other: "keep",
      }),
    );
    const { store, dispose } = mount(null);
    expect(store.collapsedSections()).toEqual({ pinned: false });
    expect(store.collapsedFolders()).toEqual({ a: true });
    store.toggleSectionCollapsed("folders");
    store.toggleFolderCollapsed("a");
    store.toggleFolderCollapsed("a");
    store.expandFolder("a");
    flush();
    expect(JSON.parse(storage.get(UI_KEY)!)).toEqual({
      collapsedFolders: { a: false },
      collapsedSections: { folders: false, pinned: false },
      other: "keep",
    });
    dispose();
  });

  it("keeps section and folder collapse side by side, starting from values saved before sections collapsed", () => {
    storage.set(UI_KEY, JSON.stringify({ collapsedFolders: { work: true } }));
    const { store, dispose } = mount(null);
    expect([store.collapsedSections(), store.collapsedFolders()]).toEqual([{}, { work: true }]);
    store.toggleSectionCollapsed("folders");
    store.toggleSectionCollapsed("inbox");
    store.toggleFolderCollapsed("home");
    dispose();

    const { store: reloaded, dispose: disposeReloaded } = mount(null);
    expect(reloaded.collapsedSections()).toEqual({ folders: true, inbox: true });
    expect(reloaded.collapsedFolders()).toEqual({ work: true, home: true });
    reloaded.expandSection("pinned");
    flush();
    expect(reloaded.collapsedSections()).toEqual({ folders: true, inbox: true });
    reloaded.expandFolder("home");
    flush();
    expect(reloaded.collapsedSections()).toEqual({ folders: false, inbox: true });
    expect(reloaded.collapsedFolders()).toEqual({ work: true, home: false });
    expect(JSON.parse(storage.get(UI_KEY)!)).toEqual({
      collapsedFolders: { work: true, home: false },
      collapsedSections: { folders: false, inbox: true },
    });
    disposeReloaded();
  });

  it("replays a change over the newer state when the host refuses a stale save, and tracks explicit API key unpins", async () => {
    const host = fakeHost({ usagePins: ["claude:1/window/weekly"] });
    const { store, dispose } = mount(host.plugin.client);
    host.sync();
    host.state = { ...host.state, rev: 4, usageHidden: ["codex:1"] };
    toggleUsageHidden(store, "claude:1/window/weekly");
    await settle();
    expect(host.saves.map((state) => state.rev)).toEqual([3, 4]);
    expect(host.state.usageHidden).toEqual(["codex:1", "claude:1/window/weekly"]);

    const defaults = ["claude:1/window/weekly", "antigravity:1/api-key"];
    toggleUsagePin(store, "antigravity:1/api-key", defaults);
    await settle();
    expect(host.state.usageUnpinned).toEqual(["antigravity:1/api-key"]);
    toggleUsagePin(store, "antigravity:1/api-key", defaults);
    await settle();
    expect("usageUnpinned" in host.state).toBe(false);
    dispose();
  });

  it("captures fixed target state so same-target conflicts never undo hide/pin or double-move reorder", async () => {
    const reports = [
      {
        id: "r1",
        sourceId: "claude",
        sourceLabel: "Claude",
        report: { status: "available", windows: [] },
      },
      {
        id: "r2",
        sourceId: "codex",
        sourceLabel: "Codex",
        report: { status: "available", windows: [] },
      },
      {
        id: "r3",
        sourceId: "gemini",
        sourceLabel: "Gemini",
        report: { status: "available", windows: [] },
      },
    ] as unknown as UsageReportEntry[];
    const defaults = ["claude:1/window/weekly", "antigravity:1/api-key"];
    const host = fakeHost({
      usagePins: ["claude:1/window/weekly"],
      usageOrder: ["r1", "r2", "r3"],
    });
    const conflict = (patch: Partial<SidebarState>) => {
      host.state = { ...host.state, ...patch, rev: host.state.rev + 1 };
    };
    const { store, dispose } = mount(host.plugin.client);
    host.sync();

    conflict({ usageHidden: ["codex:1"] });
    toggleUsageHidden(store, "codex:1");
    await settle();
    expect(host.state.usageHidden).toEqual(["codex:1"]);

    conflict({ usageUnpinned: ["antigravity:1/api-key"] });
    toggleUsagePin(store, "antigravity:1/api-key", defaults);
    await settle();
    expect(host.state.usageUnpinned).toEqual(["antigravity:1/api-key"]);

    conflict({
      usageHidden: ["antigravity:1/api-key", "other:1"],
      usageUnpinned: ["antigravity:1/api-key"],
    });
    toggleUsagePin(store, "antigravity:1/api-key", defaults, true, "antigravity:1/api-key");
    await settle();
    expect(host.state.usageHidden).toEqual(["other:1"]);
    expect("usageUnpinned" in host.state).toBe(false);
    expect(host.state.usagePins).toContain("antigravity:1/api-key");

    conflict({ usageOrder: ["r2", "r1", "r3"] });
    moveUsageReport(store, "r2", -1, reports);
    await settle();
    expect(host.state.usageOrder).toEqual(["r2", "r1", "r3"]);

    conflict({ usageOrder: ["r2", "r3", "r1"] });
    moveUsageReport(store, "r3", -1, reports);
    await settle();
    expect(host.state.usageOrder).toEqual(["r2", "r3", "r1"]);
    dispose();
  });

  it("preserves unrelated concurrent usage reorders when replaying after a conflict", async () => {
    const reports = [
      {
        id: "r1",
        sourceId: "claude",
        sourceLabel: "Claude",
        report: { status: "available", windows: [] },
      },
      {
        id: "r2",
        sourceId: "codex",
        sourceLabel: "Codex",
        report: { status: "available", windows: [] },
      },
      {
        id: "r3",
        sourceId: "gemini",
        sourceLabel: "Gemini",
        report: { status: "available", windows: [] },
      },
      {
        id: "r4",
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        report: { status: "available", windows: [] },
      },
    ] as unknown as UsageReportEntry[];
    const host = fakeHost({ usageOrder: ["r1", "r2", "r3", "r4"] });
    const { store, dispose } = mount(host.plugin.client);
    host.sync();

    host.state = { ...host.state, rev: host.state.rev + 1, usageOrder: ["r1", "r2", "r4", "r3"] };
    moveUsageReport(store, "r2", -1, reports);
    await settle();
    expect(host.state.usageOrder).toEqual(["r2", "r1", "r4", "r3"]);
    dispose();
  });

  it("preserves anchored folder reorders across concurrent folder deletions and insertions", async () => {
    const folders = [
      { id: "f1", name: "Alpha" },
      { id: "f2", name: "Beta" },
      { id: "f3", name: "Gamma" },
      { id: "f4", name: "Delta" },
    ];
    const host = fakeHost({ folders });
    const { store, dispose } = mount(host.plugin.client);
    host.sync();

    host.state = { ...host.state, rev: 4, folders: folders.filter((f) => f.id !== "f1") };
    store.moveFolder("f3", 1);
    await settle();
    expect(host.saves.map((s) => s.rev)).toEqual([3, 4]);
    expect(host.state.folders.map((f) => f.id)).toEqual(["f3", "f2", "f4"]);

    host.state = {
      ...host.state,
      rev: 6,
      folders: [
        { id: "f1", name: "Alpha" },
        { id: "f2", name: "Beta" },
        { id: "f3", name: "Gamma" },
        { id: "f4", name: "Delta" },
      ],
    };
    host.sync();

    host.state = { ...host.state, rev: 7, folders: folders.filter((f) => f.id !== "f1") };
    store.moveFolder("f2", 2);
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f3", "f2", "f4"]);

    host.state = {
      ...host.state,
      rev: 9,
      folders: [...host.state.folders, { id: "f5", name: "Epsilon" }],
    };
    store.moveFolder("f4", 0);
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f4", "f3", "f2", "f5"]);
    dispose();
  });

  it("handles deleted anchors, deleted targets, and duplicate replays deterministically", async () => {
    const folders = [
      { id: "f1", name: "Alpha" },
      { id: "f2", name: "Beta" },
      { id: "f3", name: "Gamma" },
      { id: "f4", name: "Delta" },
    ];
    const host = fakeHost({ folders });
    const { store, dispose } = mount(host.plugin.client);
    host.sync();

    host.state = {
      ...host.state,
      rev: host.state.rev + 1,
      folders: folders.filter((f) => f.id !== "f2"),
    };
    store.moveFolder("f4", 1);
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f1", "f4", "f3"]);

    host.state = { ...host.state, rev: host.state.rev + 1, folders };
    host.sync();
    host.state = {
      ...host.state,
      rev: host.state.rev + 1,
      folders: folders.filter((f) => f.id !== "f1" && f.id !== "f2"),
    };
    store.moveFolder("f4", 1);
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f3", "f4"]);

    host.state = { ...host.state, rev: host.state.rev + 1, folders };
    host.sync();
    host.state = {
      ...host.state,
      rev: host.state.rev + 1,
      folders: folders.filter((f) => f.id !== "f3"),
    };
    store.moveFolder("f3", 0);
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f1", "f2", "f4"]);

    host.state = { ...host.state, rev: host.state.rev + 1, folders };
    host.sync();
    host.state = {
      ...host.state,
      rev: host.state.rev + 1,
      folders: [must(folders[0]), must(folders[2]), must(folders[1]), must(folders[3])],
    };
    store.moveFolder("f3", 1);
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f1", "f3", "f2", "f4"]);

    host.state = {
      ...host.state,
      rev: host.state.rev + 1,
      folders: [
        { id: "f1", name: "Alpha" },
        { id: "f2", name: "Beta" },
      ],
      pinnedIds: ["t1"],
      agentFolders: { t1: "f1" },
    };
    host.sync();
    host.state = {
      ...host.state,
      rev: host.state.rev + 1,
      folders: [{ id: "f1", name: "Alpha" }],
      pinnedIds: ["t1"],
      agentFolders: { t1: "f1" },
    };
    store.renameFolder("f2", "Ghost");
    store.moveThreadToFolder("t1", "f2");
    store.moveAndUnpinThread("t1", "f2");
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f1"]);
    expect(host.state.agentFolders["t1"]).toBe("f1");
    expect(host.state.pinnedIds).toEqual(["t1"]);

    host.state = {
      ...host.state,
      rev: host.state.rev + 1,
      folders: [
        { id: "f1", name: "Alpha" },
        { id: "f-new", name: "Created" },
      ],
      pinnedIds: ["t2"],
    };
    const createdId = store.createFolder("Created", { id: "f-new", moveThreadId: "t2" });
    await settle();
    expect(createdId).toBe("f-new");
    expect(host.state.folders.map((f) => f.id)).toEqual(["f1", "f-new"]);
    expect([host.state.agentFolders["t2"], host.state.pinnedIds]).toEqual(["f-new", []]);
    dispose();
  });

  it("exhausts conflict retries, rolls back optimistic state with an error notice, and recovers on the next edit", async () => {
    const host = fakeHost({
      folders: [
        { id: "f1", name: "Alpha" },
        { id: "f2", name: "Beta" },
      ],
    });
    const { store, dispose } = mount(host.plugin.client);
    host.sync();

    let forceConflict = true;
    host.before = async () => {
      if (forceConflict) host.state = { ...host.state, rev: host.state.rev + 1 };
    };
    store.moveFolder("f2", 0);
    await settle();
    expect(host.saves.map((s) => s.rev)).toEqual([3, 4, 5, 6, 7]);
    expect(store.state().folders.map((f) => f.id)).toEqual(["f1", "f2"]);
    expect(actionFailure()).toBe("Couldn't save that change. Try again.");

    dismissActionFailure();
    forceConflict = false;
    store.moveFolder("f2", 0);
    await settle();
    expect(host.state.folders.map((f) => f.id)).toEqual(["f2", "f1"]);
    expect(actionFailure()).toBeNull();
    dispose();
  });

  it("exposes typed intent methods without a public mutate escape hatch", async () => {
    const host = fakeHost({
      folders: [{ id: "f1", name: "Work" }],
      pinnedIds: ["t1"],
      agentFolders: { t1: "f1" },
    });
    const { store, dispose } = mount(host.plugin.client);
    host.sync();

    expect("mutate" in store).toBe(false);
    store.setSortMode("name");
    store.setThreadUnread("t1", true);
    store.landDetachedThread("t1");
    store.setProjectDefault("p1", { kind: "profile", profileId: "fast" });
    store.recordHarnessPref("claude", {
      modelId: "opus",
      thinkingOptionId: "high",
      modeId: "auto",
    });
    store.recordNewThreadChoice({
      location: { kind: "workspace", workspaceId: "w1", projectId: "p1", label: "ren" },
      threadId: "t2",
      folderId: "f1",
      harness: "codex",
    });
    store.moveAndUnpinThread("t2", null);
    store.deleteFolder("f1");
    await settle();

    expect(host.state).toMatchObject({
      sortMode: "name",
      unreadIds: ["t1"],
      pinnedIds: [],
      agentFolders: {},
      folders: [],
      projectDefaults: { p1: { kind: "profile", profileId: "fast" } },
      lastProvider: "codex",
      providerPrefs: {
        claude: { modelId: "opus", thinkingOptionId: "high", modeId: "auto" },
      },
      recentDestinations: [{ kind: "workspace", workspaceId: "w1", projectId: "p1", label: "ren" }],
    });
    dispose();
  });

  it("replays disjoint local intents across repeated concurrent rev conflicts and converges localStorage after reconnect", async () => {
    const base = addSidebarFolder(
      addSidebarFolder({ ...DEFAULT_SIDEBAR_STATE, rev: 2 }, "Alpha", "f-a").state,
      "Beta",
      "f-b",
    ).state;
    const host = fakeHost(base);
    let pendingConflicts = 3;
    host.before = async () => {
      if (pendingConflicts <= 0) return;
      const idx = 3 - pendingConflicts;
      pendingConflicts--;
      let next = setThreadPinned(host.state, "remote-t", true);
      next = addSidebarFolder(next, `Remote ${idx}`, `rf-${idx}`).state;
      host.state = normalizeSidebarState({ ...next, rev: host.state.rev + 1 });
    };

    const { store, setClient, dispose } = mount(host.plugin.client);
    try {
      host.sync();
      store.setThreadPinned("local-t", true);
      store.createFolder("Local Work", { id: "lf-1" });
      store.moveThreadToFolder("local-t", "lf-1");
      store.moveFolder("f-b", 0);
      await settle();
      await settle();

      expect(host.state.pinnedIds).toEqual(expect.arrayContaining(["local-t", "remote-t"]));
      expect(host.state.agentFolders["local-t"]).toBe("lf-1");
      const folderOrder = host.state.folders.map((f) => f.id);
      const idxB = folderOrder.indexOf("f-b");
      const idxA = folderOrder.indexOf("f-a");
      expect(idxB).toBeGreaterThanOrEqual(0);
      expect(idxA).toBeGreaterThanOrEqual(0);
      expect(idxB).toBeLessThan(idxA);

      setClient(null);
      setClient(host.plugin.client);
      host.sync();
      await settle();
      expect(store.state()).toEqual(host.state);
      expect(normalizeSidebarState(JSON.parse(storage.get(STATE_KEY)!))).toEqual(host.state);
    } finally {
      dispose();
    }
  });
});
