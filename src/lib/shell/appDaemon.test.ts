import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { flush, createEffect, createRenderEffect, createRoot } from "solid-js";
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectory, Thread, Location } from "../daemon/domain";
import { DaemonRpcError } from "../daemon/client";
import { createNewThreadStore } from "../threads/newThreadStore";
import { createOptimisticStore } from "../composer/optimistic";
import { createClaudeKeyStore } from "../usage/apiKeyStore";
import { fakeKeyHost } from "../../test/fakeKeyHost";
import { actionFailure, dismissActionFailure } from "../actionFailure";
import { createAppDaemon } from "./appDaemon";
import { getThreadStatusKind } from "../daemon/threads";
import { toHostKey } from "../daemon/hostRef";
import { senderLookup } from "../threads/senderLookup";
import { resolveModelBrand } from "../harnesses/models";
import { createThreadRouter } from "../threads/router";
import { createThreadAttention } from "../threads/threadAttention";
import { createThreadNavigation } from "../threads/threadNavigation";
import { setThreadUnread } from "../sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { makeLocation, makeThread } from "../../test/builders";
import { must } from "../../test/assert";

type Observer<T> = {
  snapshot: (snap: T) => void;
  update: (msg: unknown) => void;
  error?: (err: unknown) => void;
};
interface FakeSub<T> {
  ready: Promise<T>;
  subscribe: (observer: Observer<T>) => () => void;
  release: ReturnType<typeof vi.fn<() => Promise<void>>>;
  emitSnapshot: (snap: T) => void;
  emitUpdate: (msg: unknown) => void;
  emitError: (err: unknown) => void;
}

function createFakeSub<T>(initial?: T): FakeSub<T> {
  let snapshot: T | undefined = initial;
  const observers = new Set<Observer<T>>();
  const buffered: unknown[] = [];
  let resolveReady!: (value: T) => void;
  let rejectReady!: (err: unknown) => void;
  const ready = new Promise<T>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  void ready.catch(() => {});
  if (initial !== undefined) resolveReady(initial);
  const release = vi.fn(async () => {
    observers.clear();
  });
  return {
    ready,
    subscribe(observer) {
      observers.add(observer);
      if (snapshot !== undefined) {
        observer.snapshot(snapshot);
        for (const msg of buffered) observer.update(msg);
      }
      return () => {
        observers.delete(observer);
      };
    },
    release,
    emitSnapshot(next) {
      snapshot = next;
      buffered.length = 0;
      resolveReady(next);
      for (const observer of observers) observer.snapshot(next);
    },
    emitUpdate(msg) {
      if (observers.size === 0) buffered.push(msg);
      for (const observer of observers) observer.update(msg);
    },
    emitError(err) {
      rejectReady(err);
      for (const observer of observers) observer.error?.(err);
      observers.clear();
    },
  };
}

const mockState = vi.hoisted(() => ({
  statusHandlers: new Set<(state: Record<string, unknown>) => void>(),
  statusHandler: null as ((state: Record<string, unknown>) => void) | null,
  agentSubs: [] as FakeSub<{ entries: Array<{ agent: Thread }> }>[],
  workspaceSubs: [] as FakeSub<{ entries: Location[] }>[],
  eventSubs: new Map<string, FakeSub<Record<string, unknown>>[]>(),
  deferInitialSnapshots: false,
  initialAgents: [] as Thread[],
  initialWorkspaces: [] as Location[],
  listCommands: vi.fn(),
  configGetCount: 0,
  projectsListCount: 0,
  hosts: null as HostDirectory | null,
  listAgents: vi.fn<() => Promise<{ entries: Array<{ agent: Thread }> }>>(),
  attentionHandlers: new Set<(event: unknown) => void>(),
  messageHandlers: new Map<string, (msg: { payload: unknown }) => void>(),
  threadRpcs: {
    rewindAgent: vi.fn(),
    buildAgentForkContext: vi.fn(),
    refreshAgent: vi.fn(),
    fetchAgent: vi.fn(),
    fetchAgents: vi.fn(),
    detachAgent: vi.fn(),
    updateAgent: vi.fn(),
    archiveAgent: vi.fn(),
    addProject: vi.fn(),
    cloneGithubProject: vi.fn(),
    setWorkspaceBaseBranch: vi.fn(),
    runWorkspaceSetup: vi.fn(),
    getBranchSuggestions: vi.fn(),
    clearAgentAttention: vi.fn(),
    inspectWorkspaceRecovery: vi.fn(),
    restoreWorkspace: vi.fn(),
    importAgent: vi.fn(),
    setAgentModel: vi.fn(),
    setAgentThinkingOption: vi.fn(),
    setAgentMode: vi.fn(),
    setAgentOptions: vi.fn(),
    applyAgentConfig: vi.fn(),
    switchAgentProvider: vi.fn(),
  },
  invokePluginRpc: vi.fn(),
  createWorkspace: vi.fn(),
  createAgent: vi.fn(),
  projects: [] as unknown[] | Promise<unknown[]>,
  agentProfiles: [] as unknown[] | Promise<unknown[]>,
  harnessConfig: undefined as Record<string, unknown> | undefined,
  diagnostic: vi.fn(),
  clientConfigs: [] as Array<{ url: string; clientId?: string; connectTimeoutMs?: number }>,
  ensureConnected: vi.fn(),
  connectImpl: null as (() => Promise<void>) | null,
  closeCalls: 0,
  snapshot: vi.fn<(...args: unknown[]) => Promise<{ entries: unknown[] }>>(async () => ({
    entries: [],
  })),
}));

vi.mock("@ren/client/internal/daemon-client", () => ({
  AgentProviderSwitchError: class extends Error {},
  DaemonRpcError: class extends Error {
    constructor(input: { error: string }) {
      super(input.error);
    }
  },
  DaemonClient: class {
    url: string;
    constructor(config: { url: string; clientId?: string; connectTimeoutMs?: number }) {
      this.url = config.url;
      mockState.clientConfigs.push(config);
    }
    getLastServerInfoMessage = () =>
      mockState.hosts
        ? { serverId: mockState.hosts.self.serverId, features: { connectedHosts: true } }
        : null;
    openHostRoute = async () => "route-1";
    getFrameCodecs = () => [];
    getClosedMessage = () => undefined;
    setReconnectEnabled = () => {};
    ensureConnected = mockState.ensureConnected;
    connect = async () => {
      if (mockState.connectImpl) await mockState.connectImpl();
    };
    close = async () => {
      mockState.closeCalls += 1;
    };
    rewindAgent = mockState.threadRpcs.rewindAgent;
    buildAgentForkContext = mockState.threadRpcs.buildAgentForkContext;
    refreshAgent = mockState.threadRpcs.refreshAgent;
    fetchAgent = mockState.threadRpcs.fetchAgent;
    fetchAgents = mockState.threadRpcs.fetchAgents;
    detachAgent = mockState.threadRpcs.detachAgent;
    updateAgent = mockState.threadRpcs.updateAgent;
    archiveAgent = mockState.threadRpcs.archiveAgent;
    addProject = mockState.threadRpcs.addProject;
    cloneGithubProject = mockState.threadRpcs.cloneGithubProject;
    setWorkspaceBaseBranch = mockState.threadRpcs.setWorkspaceBaseBranch;
    runWorkspaceSetup = mockState.threadRpcs.runWorkspaceSetup;
    getBranchSuggestions = mockState.threadRpcs.getBranchSuggestions;
    clearAgentAttention = mockState.threadRpcs.clearAgentAttention;
    inspectWorkspaceRecovery = mockState.threadRpcs.inspectWorkspaceRecovery;
    restoreWorkspace = mockState.threadRpcs.restoreWorkspace;
    importAgent = mockState.threadRpcs.importAgent;
    setAgentModel = mockState.threadRpcs.setAgentModel;
    setAgentThinkingOption = mockState.threadRpcs.setAgentThinkingOption;
    setAgentMode = mockState.threadRpcs.setAgentMode;
    setAgentOptions = mockState.threadRpcs.setAgentOptions;
    applyAgentConfig = mockState.threadRpcs.applyAgentConfig;
    switchAgentProvider = mockState.threadRpcs.switchAgentProvider;
    listCommands = mockState.listCommands;
    invokePluginRpc = mockState.invokePluginRpc;
    onAgentAttentionRequired = (h: (e: unknown) => void) => {
      mockState.attentionHandlers.add(h);
      return () => mockState.attentionHandlers.delete(h);
    };
    on = (type: string, h: (msg: { payload: unknown }) => void) => {
      mockState.messageHandlers.set(type, h);
      return () => mockState.messageHandlers.delete(type);
    };
    subscribeConnectionStatus = (h: (s: Record<string, unknown>) => void) => {
      mockState.statusHandlers.add(h);
      mockState.statusHandler = (state) => {
        for (const handler of mockState.statusHandlers) handler(state);
      };
      return () => {
        mockState.statusHandlers.delete(h);
        if (mockState.statusHandlers.size === 0) mockState.statusHandler = null;
      };
    };
    observeAgents = () => {
      const sub = createFakeSub<{ entries: Array<{ agent: Thread }> }>(
        mockState.deferInitialSnapshots
          ? undefined
          : { entries: mockState.initialAgents.map((agent) => ({ agent })) },
      );
      mockState.agentSubs.push(sub);
      return sub;
    };
    observeWorkspaces = () => {
      const sub = createFakeSub<{ entries: Location[] }>(
        mockState.deferInitialSnapshots ? undefined : { entries: mockState.initialWorkspaces },
      );
      mockState.workspaceSubs.push(sub);
      return sub;
    };
  },
}));
vi.mock("@ren/client/api", () => ({
  createRenApi: () => ({
    agents: { ref: () => ({}), list: () => mockState.listAgents() },
    ...(mockState.hosts ? { hosts: { observe: () => createFakeSub(mockState.hosts!) } } : {}),
    providers: {
      snapshot: (...args: unknown[]) => mockState.snapshot(...args),
      listModels: async () => ({ models: [] }),
      listModes: async () => ({ modes: [] }),
      listControls: async () => ({ controls: [] }),
      subscribe: () => () => {},
      waitForReady: async () => {},
      diagnostic: (...args: unknown[]) => mockState.diagnostic(...args),
    },
    observeEvents: (events: string[]) => {
      const sub = createFakeSub<Record<string, unknown>>({});
      for (const key of events) {
        const list = mockState.eventSubs.get(key) ?? [];
        list.push(sub);
        mockState.eventSubs.set(key, list);
      }
      return sub;
    },
    projects: {
      list: async () => {
        mockState.projectsListCount++;
        return { projects: await mockState.projects };
      },
    },
    workspaces: {
      create: mockState.createWorkspace,
      list: async () => ({ entries: mockState.initialWorkspaces }),
      ref: (id: string) => ({
        agents: { create: (opts: unknown) => mockState.createAgent(id, opts) },
      }),
    },
    config: {
      get: async () => {
        mockState.configGetCount++;
        const providers = mockState.harnessConfig;
        return {
          config: {
            agentProfiles: await mockState.agentProfiles,
            ...(providers ? { providers } : {}),
          },
        };
      },
    },
    dispose: async () => {},
  }),
}));

function mountDaemon(options: Parameters<typeof createAppDaemon>[0]) {
  return createRoot((dispose) => {
    onTestFinished(dispose);
    return createAppDaemon(options);
  });
}
const connected = async (
  opts: Parameters<typeof createAppDaemon>[0] = { reconcileSelectedId: (id) => id },
) => {
  const store = mountDaemon(opts);
  await store.connect();
  return store;
};
const reconnect = () => {
  mockState.statusHandler?.({ status: "disconnected", nextRetryAt: Date.now() + 500 });
  flush();
  mockState.statusHandler?.({ status: "connected" });
  flush();
};

describe("createDaemonStore", () => {
  beforeEach(() => {
    mockState.statusHandlers.clear();
    mockState.statusHandler = null;
    mockState.agentSubs = [];
    mockState.workspaceSubs = [];
    mockState.eventSubs.clear();
    mockState.attentionHandlers.clear();
    mockState.messageHandlers.clear();
    mockState.deferInitialSnapshots = false;
    mockState.initialAgents = [];
    mockState.initialWorkspaces = [];
    mockState.configGetCount = 0;
    mockState.projectsListCount = 0;
    mockState.hosts = null;
    mockState.listAgents.mockReset().mockRejectedValue(new Error("offline"));
    mockState.projects = [];
    mockState.agentProfiles = [];
    mockState.harnessConfig = undefined;
    mockState.clientConfigs = [];
    mockState.ensureConnected.mockReset();
    mockState.connectImpl = null;
    mockState.closeCalls = 0;
    mockState.diagnostic.mockReset().mockResolvedValue({ diagnostic: "Status: Ready" });
    mockState.createWorkspace
      .mockReset()
      .mockResolvedValue({ id: "ws-new", current: () => makeLocation("ws-new") });
    mockState.createAgent
      .mockReset()
      .mockResolvedValue({ id: "a-new", current: () => makeThread("a-new") });
    for (const rpc of Object.values(mockState.threadRpcs)) rpc.mockReset().mockResolvedValue(null);
    vi.stubGlobal("window", { location: { protocol: "http:", host: "localhost" } });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("retains listed and updated sender models after removal and during a fresh connection", async () => {
    mockState.initialAgents = [makeThread("listed", { model: "opus" })];
    mockState.harnessConfig = { "codex-work": { extends: "codex", label: "Work" } };
    const store = mountDaemon({ reconcileSelectedId: (id) => id });
    await store.connect();
    const sub = must(mockState.agentSubs[0]);
    sub.emitUpdate({
      type: "agent_update",
      payload: { kind: "upsert", agent: makeThread("added", { model: "sonnet" }) },
    });
    flush();
    for (const agentId of ["listed", "added"]) {
      sub.emitUpdate({ type: "agent_update", payload: { kind: "remove", agentId } });
      flush();
    }
    mockState.initialAgents = [];
    mockState.harnessConfig = {};
    const reconnecting = store.connect();
    flush();
    expect(resolveModelBrand("private", "codex-work")).toBe("openai");
    await reconnecting;
    expect(resolveModelBrand("private", "codex-work")).toBe("generic");
    expect(store.threads()).toEqual([]);
    expect(senderLookup.peek(store.getClient(), "listed", [])?.model).toBe("opus");
    expect(senderLookup.peek(store.getClient(), "added", [])?.model).toBe("sonnet");
    store.dispose();
  });

  it("populates workspaces before reconciling selection, applies live deltas, and keeps/recreates subscriptions across reconnects", async () => {
    mockState.initialWorkspaces = [makeLocation("ws-1")];
    mockState.initialAgents = [makeThread("a1", { workspaceId: "ws-1" })];
    let workspacesAtReconcile = -1;
    const store = mountDaemon({
      reconcileSelectedId: () => {
        workspacesAtReconcile = store.locations().length;
        return store.threads()[0]?.id ?? null;
      },
    });
    await store.connect();
    expect([store.initialLoaded(), workspacesAtReconcile, store.selectedId()]).toEqual([
      true,
      1,
      "a1",
    ]);
    must(mockState.agentSubs[0]).emitUpdate({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: makeThread("a2", { updatedAt: "2026-12-14T11:00:00.000Z" }),
      },
    });
    flush();
    must(mockState.agentSubs[0]).emitUpdate({
      type: "agent_update",
      payload: { kind: "remove", agentId: "a1" },
    });
    flush();
    expect([store.threads().map((a) => a.id), store.selectedId()]).toEqual([["a2"], "a2"]);
    expect(mockState.eventSubs.get("agent_attention_required")).toBeUndefined();

    reconnect();
    flush();
    expect([
      mockState.agentSubs.length,
      mockState.workspaceSubs.length,
      mockState.projectsListCount,
    ]).toEqual([1, 1, 2]);
    must(mockState.agentSubs[0]).emitError(new Error("timeout"));
    flush();
    reconnect();
    flush();
    expect(mockState.agentSubs).toHaveLength(2);
    store.dispose();
  });

  it("shows what a plugin reports, until the connection closes", async () => {
    dismissActionFailure();
    const store = await connected();
    const [sub] = mockState.eventSubs.get("plugin.notification")!;
    must(sub).emitUpdate({
      type: "plugin.notification",
      payload: {
        pluginId: "setup",
        notificationId: "n1",
        title: "Setup failed",
        body: "ws-1: exit code 1\nLog: /tmp/setup.log",
        shouldNotify: false,
      },
    });
    flush();
    expect(actionFailure()).toBe("Setup failed. ws-1: exit code 1");
    dismissActionFailure();
    store.dispose();
    flush();
    await vi.waitFor(() => expect(must(sub).release).toHaveBeenCalledOnce());
  });

  it("announces a thread list only when a snapshot arrives, never for updates or local patches", async () => {
    mockState.initialAgents = [
      makeThread("a1", { requiresAttention: true, attentionReason: "finished" }),
    ];
    const listed: string[][] = [];
    const store = await connected({
      reconcileSelectedId: (id) => id,
      onThreadsListed: (threads) => listed.push(threads.map((a) => `${a.id}:${a.updatedAt}`)),
    });
    expect(listed).toEqual([["a1:2026-12-14T10:00:00.000Z"]]);
    must(mockState.agentSubs[0]).emitUpdate({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: makeThread("a1", { updatedAt: "2026-12-14T11:00:00.000Z" }),
      },
    });
    flush();
    store.patchThreadStatus("a1", "running");
    await store.clearThreadAttention("a1");
    expect(listed).toHaveLength(1);
    must(mockState.agentSubs[0]).emitSnapshot({
      entries: [{ agent: makeThread("a1", { updatedAt: "2026-12-14T12:00:00.000Z" }) }],
    });
    flush();
    expect(listed.slice(1)).toEqual([["a1:2026-12-14T12:00:00.000Z"]]);
    store.dispose();
  });

  it("keeps invalid/archived/proto URL threads out of selection until snapshot proves liveness", async () => {
    const boot = async (requestedId: string) => {
      const saved = new Map([["ren.selectedAgent.v1", "last-used"]]);
      vi.stubGlobal("localStorage", {
        getItem: (k: string) => saved.get(k) ?? null,
        setItem: (k: string, v: string) => saved.set(k, v),
        removeItem: (k: string) => saved.delete(k),
      });
      const location = {
        protocol: "http:",
        host: "localhost",
        pathname: "/",
        search: `?thread=${requestedId}`,
        hash: "",
      };
      const history = {
        state: null as unknown,
        replaceState: vi.fn((state: unknown, _t: string, url: string) => {
          history.state = state;
          location.search = new URL(url, "http://localhost").search;
        }),
      };
      const { replaceState } = history;
      vi.stubGlobal("window", {
        location,
        history,
        addEventListener: () => {},
        removeEventListener: () => {},
      });
      mockState.agentSubs = [];
      mockState.workspaceSubs = [];
      mockState.deferInitialSnapshots = true;
      const ctx = createRoot((dispose) => {
        const isLive = (id: string | null) =>
          newThread.visibleThreads().some((a) => a.id === id && !a.archivedAt);
        const store = createAppDaemon({ reconcileSelectedId: (id) => (isLive(id) ? id : null) });
        const selections: (string | null)[] = [];
        createRenderEffect(
          () => (store.initialLoaded() ? store.selectedId() : undefined),
          (id) => {
            if (id !== undefined) selections.push(id);
          },
        );
        const optimistic = createOptimisticStore();
        const sidebarState = () => DEFAULT_SIDEBAR_STATE;
        const newThread = createNewThreadStore({
          daemon: store,
          sidebar: {
            state: sidebarState,
            moveThreadToFolder: () => {},
            setThreadPinned: () => {},
            setThreadUnread: () => {},
            setProjectDefault: () => {},
            recordNewThreadChoice: () => {},
            expandFolder: () => {},
            expandSection: () => {},
          },
          optimistic,
          hostRegistry: fakeHostRegistry(store),
        });
        createThreadRouter({
          ready: store.initialLoaded,
          currentThreadId: () => (newThread.newThreadOpen() ? null : store.selectedId()),
          isSelectable: isLive,
          fallbackId: () => {
            const id = store.selectedId();
            return id && isLive(id) ? id : null;
          },
          showThread: store.setSelectedId,
          showDraft: (opts) => {
            if (opts?.clearSelection) store.setSelectedId(null);
            newThread.openDraft("", undefined, { focus: false });
          },
        });
        return {
          store,
          newThread,
          selections,
          dispose: () => {
            store.dispose();
            optimistic.dispose();
            dispose();
          },
        };
      });
      await ctx.store.connect();
      const before = ctx.store.selectedId();
      must(mockState.workspaceSubs[0]).emitSnapshot({ entries: [] });
      flush();
      must(mockState.agentSubs[0]).emitSnapshot({
        entries: [
          { agent: makeThread("last-used") },
          { agent: makeThread("linked") },
          { agent: makeThread("archived", { archivedAt: "2026-12-14T11:00:00.000Z" }) },
        ],
      });
      flush();
      expect(ctx.selections).toEqual([requestedId === "linked" ? "linked" : null]);
      const out = {
        before,
        after: ctx.store.selectedId(),
        draftOpen: ctx.newThread.newThreadOpen(),
        saved: saved.get("ren.selectedAgent.v1"),
        urls: replaceState.mock.calls.map((c) => c[2]),
      };
      ctx.dispose();
      return out;
    };
    flush();
    for (const id of ["constructor", "__proto__", "toString", "gone", "archived"]) {
      expect(await boot(id)).toEqual({
        before: "last-used",
        after: null,
        draftOpen: true,
        saved: undefined,
        urls: ["/"],
      });
    }
    expect(await boot("linked")).toEqual({
      before: "last-used",
      after: "linked",
      draftOpen: false,
      saved: "linked",
      urls: [],
    });
  });

  it("recovers boot timeout, folds pre-boot deltas, and surfaces DaemonRpcError without disconnecting", async () => {
    mockState.deferInitialSnapshots = true;
    const store = await connected({ reconcileSelectedId: () => store.threads()[0]?.id ?? null });
    must(mockState.workspaceSubs[0]).emitSnapshot({ entries: [makeLocation("ws-1")] });
    flush();
    must(mockState.agentSubs[0]).emitError(new Error("timeout"));
    flush();
    reconnect();
    flush();
    must(mockState.agentSubs[1]).emitSnapshot({
      entries: [{ agent: makeThread("a1", { workspaceId: "ws-1" }) }],
    });
    flush();
    expect(store.initialLoaded()).toBe(false);
    must(mockState.workspaceSubs[0]).emitSnapshot({ entries: [makeLocation("ws-1")] });
    flush();
    expect([store.initialLoaded(), store.selectedId()]).toEqual([true, "a1"]);
    store.dispose();

    mockState.agentSubs = [];
    mockState.workspaceSubs = [];
    const rpcFail = await connected();
    must(mockState.agentSubs[0]).emitError(
      new DaemonRpcError({ requestId: "req-1", error: "Subscription denied" }),
    );
    flush();
    expect([rpcFail.initialLoaded(), rpcFail.connState(), rpcFail.error()]).toEqual([
      false,
      "error",
      "Subscription denied",
    ]);
    rpcFail.dispose();
  });

  it("keeps primary boot unverified until a failed list recovers automatically", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.stubGlobal("window", Object.assign(new EventTarget(), { location: window.location }));
    mockState.projects = Promise.reject(new Error("temporarily unavailable"));
    const store = await connected();
    expect(store.initialLoaded()).toBe(true);
    expect(store.getHostContext(null)).toMatchObject({ loaded: false, projectsFailed: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mockState.projectsListCount).toBe(4);
    expect(store.getHostContext(null)).toMatchObject({ loaded: false, projectsFailed: true });
    mockState.projects = [{ projectId: "ren" }];
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    flush();
    expect(store.getHostContext(null)).toMatchObject({
      loaded: true,
      projectsFailed: false,
      projects: [{ projectId: "ren" }],
    });
    store.dispose();
  });

  it("applies live project updates, recreates failed project subs, keeps added projects ahead of stale refresh, and ignores old-epoch adds", async () => {
    mockState.projects = [{ projectId: "p_ren", projectDisplayName: "ren" }];
    const store = await connected();
    const subs = () => mockState.eventSubs.get("project.update") ?? [];
    must(subs()[0]).emitUpdate({
      type: "project.update",
      payload: { kind: "upsert", project: { projectId: "p_lab" } },
    });
    flush();
    must(subs()[0]).emitUpdate({
      type: "project.update",
      payload: { kind: "remove", projectId: "p_ren" },
    });
    flush();
    expect([store.projects().map((p) => p.projectId), mockState.projectsListCount]).toEqual([
      ["p_lab"],
      1,
    ]);

    must(subs()[0]).emitError(new Error("timeout"));
    flush();
    reconnect();
    flush();
    await vi.waitFor(() => expect(subs()).toHaveLength(2));

    let finishAdd!: (r: unknown) => void;
    mockState.threadRpcs.addProject.mockReturnValueOnce(new Promise((res) => (finishAdd = res)));
    const adding = store.projectsHost.addProject("~/new");
    mockState.projects = [{ projectId: "p1" }];
    await store.connect();
    finishAdd({
      project: { projectId: "p2", projectDisplayName: "new", projectKind: "git" },
      error: null,
    });
    await adding;
    await new Promise((r) => setTimeout(r, 0));
    expect(store.projects().map((p) => p.projectId)).toEqual(["p1"]);
    store.dispose();
  });

  it("routes provider subagents, usage reports, dictation events, and commands", async () => {
    const store = await connected();
    const client = store.getClient()!;
    const seenSubs: unknown[] = [];
    const seenTimelines: unknown[] = [];
    const subHandle = client.subscribeHarnessSubagents(
      (e) => seenSubs.push(e),
      (r) => seenTimelines.push(r),
    );
    await vi.waitFor(() =>
      expect(mockState.eventSubs.get("agent.provider_subagents.update")).toHaveLength(1),
    );
    const providerSub = mockState.eventSubs.get("agent.provider_subagents.update")![0];
    must(providerSub).emitUpdate({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "s1",
          parentAgentId: "a1",
          provider: "claude",
          model: "claude-haiku-4-5",
          title: "Explore",
          description: "Audit",
          subtitle: "Explore · High",
          status: "running",
          createdAt: "2026-12-14T06:00:00.000Z",
        },
      },
    });
    flush();
    must(providerSub).emitUpdate({
      type: "agent.provider_subagents.update",
      payload: { kind: "timeline", parentAgentId: "a1", subagentId: "s1", seq: 4 },
    });
    flush();
    const row = {
      item: { type: "assistant_message", text: "Hi" },
      timestamp: "2026-12-14T06:00:00.000Z",
      epoch: "e1",
      seqStart: 4,
      seq: 5,
    };
    must(providerSub).emitUpdate({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "timeline",
        parentAgentId: "a1",
        subagentId: "s1",
        provider: "claude",
        ...row,
      },
    });
    flush();
    expect(seenSubs[0]).toMatchObject({
      subagent: {
        harnessId: "claude",
        model: "claude-haiku-4-5",
        title: "Audit",
        subtitle: "Explore, High",
      },
    });
    expect(seenTimelines).toEqual([
      { parentThreadId: "a1", subagentId: "s1" },
      { parentThreadId: "a1", subagentId: "s1", row },
    ]);
    subHandle.release();
    flush();
    await vi.waitFor(() => expect(must(providerSub).release).toHaveBeenCalledOnce());

    const onPartial = vi.fn();
    const onError = vi.fn();
    const offDict = client.subscribeDictationEvents({ onPartial, onError });
    mockState.messageHandlers.get("dictation_stream_partial")?.({
      payload: { dictationId: "d1", text: "hi" },
    });
    mockState.messageHandlers.get("dictation_stream_error")?.({
      payload: { dictationId: "d1", error: "Off", retryable: false },
    });
    expect([onPartial.mock.calls.length, onError.mock.calls.length]).toEqual([1, 1]);
    offDict();
    expect(mockState.messageHandlers.size).toBe(0);

    mockState.listCommands.mockResolvedValue({
      commands: [{ name: "plan", description: "", argumentHint: "" }],
      error: null,
    });
    await client.listSkills({ threadId: "a1", harnessId: "claude" });
    expect(mockState.listCommands).toHaveBeenLastCalledWith({ agentId: "a1" });
    await client.listSkills({ harnessId: "codex", model: "astra", cwd: "/ren" });
    expect(mockState.listCommands).toHaveBeenLastCalledWith({
      draftConfig: { provider: "codex", model: "astra", cwd: "/ren" },
    });
    store.dispose();
  });

  it("handles auto-read suppression, permission/error pass-through, stale-echo masking, and clear failures", async () => {
    const T1 = "2026-12-16T10:00:00.000Z";
    const T2 = "2026-12-16T10:05:00.000Z";
    const attention = (
      reason: "finished" | "permission" | "error",
      ts: string,
    ): Partial<Thread> => ({
      status: reason === "error" ? "error" : "idle",
      requiresAttention: true,
      attentionReason: reason,
      attentionTimestamp: ts,
    });
    mockState.initialAgents = [
      makeThread("a1", { status: "running" }),
      makeThread("a2", { updatedAt: "2026-12-14T11:00:00.000Z" }),
    ];
    const eligible = { value: true };
    const seen: boolean[] = [];
    const { store, dispose } = createRoot((d) => {
      const created = createAppDaemon({
        reconcileSelectedId: (id) => id,
        canAutoClearAttention: () => eligible.value,
      });
      createEffect(
        () => Boolean(created.threads().find((a) => a.id === "a1")?.requiresAttention),
        (value) => {
          seen.push(value);
        },
      );
      return { store: created, dispose: d };
    });
    await store.connect();
    const finish = (patch: Partial<Thread>) =>
      must(mockState.agentSubs[0]).emitUpdate({
        type: "agent_update",
        payload: { kind: "upsert", agent: makeThread("a1", patch) },
      });
    flush();
    const a1 = () => store.threads().find((a) => a.id === "a1")!;

    let resolveClear!: () => void;
    let rejectClear!: (err: unknown) => void;
    mockState.threadRpcs.clearAgentAttention.mockReturnValueOnce(
      new Promise<void>((res, rej) => {
        resolveClear = res;
        rejectClear = rej;
      }),
    );
    finish(attention("finished", T1));
    flush();
    expect(seen.some(Boolean)).toBe(false);
    eligible.value = false;
    finish(attention("finished", T1));
    flush();
    expect(a1().requiresAttention).toBe(false);
    finish(attention("finished", T2));
    flush();
    expect(a1()).toMatchObject({ requiresAttention: true, attentionTimestamp: T2 });
    finish({ ...attention("finished", T1), title: "Echo" });
    flush();
    expect(a1()).toMatchObject({ title: "Echo", requiresAttention: true, attentionTimestamp: T2 });
    rejectClear(new Error("offline"));
    await Promise.resolve();
    await Promise.resolve();
    resolveClear();

    finish(attention("permission", T1));
    flush();
    expect(a1()).toMatchObject({ requiresAttention: true, attentionReason: "permission" });
    mockState.threadRpcs.clearAgentAttention.mockReturnValueOnce(
      new Promise<void>((res) => (resolveClear = res)),
    );
    const manual = store.clearThreadAttention("a1");
    flush();
    expect(a1().requiresAttention).toBe(false);
    finish(attention("permission", T1));
    flush();
    expect(a1().requiresAttention).toBe(false);
    resolveClear();
    await manual;

    eligible.value = true;
    mockState.threadRpcs.clearAgentAttention.mockClear();
    for (const reason of ["permission", "error"] as const) {
      finish(attention(reason, T2));
      flush();
      expect(a1()).toMatchObject({ requiresAttention: true, attentionReason: reason });
      expect(mockState.threadRpcs.clearAgentAttention).not.toHaveBeenCalled();
    }
    store.dispose();
    dispose();
  });

  it("preserves masked finished attention across selecting and leaving a waiting thread until waitingOn drops to zero", async () => {
    const waiting = makeThread("w1", {
      status: "idle",
      waitingOn: 1,
      requiresAttention: true,
      attentionReason: "finished",
      attentionTimestamp: "2026-12-14T10:01:00.000Z",
    });
    const other = makeThread("a2", { status: "idle" });
    mockState.initialAgents = [other, waiting];

    const location = {
      protocol: "http:",
      host: "localhost",
      pathname: "/",
      search: "",
      hash: "",
    };
    const history = {
      state: null as unknown,
      pushState: vi.fn((state: unknown, _t: string, url: string) => {
        history.state = state;
        location.search = new URL(url, "http://localhost").search;
      }),
      replaceState: vi.fn((state: unknown, _t: string, url: string) => {
        history.state = state;
        location.search = new URL(url, "http://localhost").search;
      }),
    };
    const visibilityState: DocumentVisibilityState = "visible";
    const doc = Object.assign(new EventTarget(), {
      visibilityState,
      hasFocus: () => true,
    });
    const win = Object.assign(new EventTarget(), {
      location,
      history,
      matchMedia: () => ({ matches: false }),
    });
    vi.stubGlobal("window", win);
    let sidebarState: SidebarState = { ...DEFAULT_SIDEBAR_STATE, unreadIds: ["w1"] };

    const { store, nav, dispose } = createRoot((d) => {
      const created = createAppDaemon({});
      const attention = createThreadAttention({
        doc,
        win,
        hasBooted: () => true,
        selectedId: created.selectedId,
        selectedThread: () => created.threads().find((t) => t.id === created.selectedId()) ?? null,
        findThread: (id) => created.threads().find((t) => t.id === id) ?? null,
        newThreadOpen: () => false,
        readyTimelineThreadId: created.selectedId,
        timelineAtBottom: () => true,
        clearThreadAttention: created.clearThreadAttention,
        sidebar: {
          state: () => sidebarState,
          setThreadUnread: (id, unread) => {
            sidebarState = setThreadUnread(sidebarState, id, unread);
          },
        },
      });
      const navigation = createThreadNavigation({
        daemon: created,
        sidebar: {
          initialSettled: () => true,
          expandFolder: () => {},
          expandSection: () => {},
          collapsedFolders: () => ({}),
          collapsedSections: () => ({ pinned: false, inbox: false, folders: false }),
        },
        newThread: {
          visibleThreads: created.threads,
          visibleLocations: created.locations,
          effectiveSidebarState: () => sidebarState,
          sentThreadId: () => null,
          newThreadOpen: () => false,
          closeDraft: () => {},
          openDraft: () => {},
          openInboxDraft: () => {},
          focusComposer: () => 0,
          folderId: () => null,
          startForkDraft: () => {},
          selectLocation: () => {},
        },
        workingThreadIds: () => new Set(),
        hasBooted: () => true,
        markThreadRead: attention.markThreadRead,
        closeMobileLeftSidebar: () => {},
        refreshCatalog: () => {},
      });
      created.bindSelection(navigation.reconcileSelectedId, attention.canAutoClearNow);
      return { store: created, nav: navigation, dispose: d };
    });

    await store.connect();
    flush();
    const w1 = () => store.threads().find((t) => t.id === "w1")!;

    nav.selectThread("w1");
    flush();
    expect(store.selectedId()).toBe("w1");
    expect(sidebarState.unreadIds).toEqual([]);
    expect(mockState.threadRpcs.clearAgentAttention).not.toHaveBeenCalled();
    expect(w1()).toMatchObject({
      requiresAttention: true,
      attentionReason: "finished",
      waitingOn: 1,
    });
    expect(getThreadStatusKind(w1())).toBe("waiting");

    await store.clearThreadAttention("w1");
    expect(mockState.threadRpcs.clearAgentAttention).not.toHaveBeenCalled();
    expect(w1().requiresAttention).toBe(true);

    nav.selectThread("a2");
    flush();
    expect(store.selectedId()).toBe("a2");

    must(mockState.agentSubs[0]).emitUpdate({
      type: "agent_update",
      payload: { kind: "upsert", agent: { ...waiting, waitingOn: 0 } },
    });
    flush();
    expect(mockState.threadRpcs.clearAgentAttention).not.toHaveBeenCalled();
    expect(w1()).toMatchObject({
      requiresAttention: true,
      attentionReason: "finished",
      waitingOn: 0,
    });
    expect(getThreadStatusKind(w1())).toBe("finished");

    nav.selectThread("w1");
    flush();
    expect(mockState.threadRpcs.clearAgentAttention).toHaveBeenCalledExactlyOnceWith("w1");
    expect(w1()).toMatchObject({ requiresAttention: false, attentionReason: null });
    expect(getThreadStatusKind(w1())).toBe("idle");

    store.dispose();
    dispose();
  });

  it("handles thread RPCs (listAll, detach, refresh, rewind, fork, PR checkout, base branch, setup)", async () => {
    const rpcs = mockState.threadRpcs;
    mockState.initialWorkspaces = [makeLocation("ws-1", { baseBranch: "refs/heads/main" })];
    mockState.initialAgents = [
      makeThread("a1", {
        labels: { "ren.parent-agent-id": "a0", "ren.parent-server-id": "s0", team: "web" },
      }),
    ];
    const store = await connected();

    rpcs.fetchAgents
      .mockResolvedValueOnce({
        entries: [{ agent: makeThread("a1") }],
        pageInfo: { hasMore: true, nextCursor: "c1" },
      })
      .mockResolvedValueOnce({
        entries: [{ agent: makeThread("a2") }],
        pageInfo: { hasMore: false, nextCursor: null },
      });
    expect((await store.listAllThreads()).map((a) => a.id)).toEqual(["a1", "a2"]);

    await store.detachThread("a1");
    expect(rpcs.detachAgent).toHaveBeenLastCalledWith("a1");
    expect(must(store.threads()[0]).labels).toEqual({ team: "web" });

    rpcs.refreshAgent.mockResolvedValueOnce({ historyDiverged: true });
    rpcs.fetchAgent.mockResolvedValueOnce({ agent: makeThread("a1", { title: "Diverged" }) });
    expect(await store.refreshThread("a1")).toEqual({ historyDiverged: true });

    await store.rewindThread("a1", "m1", "both");
    rpcs.buildAgentForkContext.mockResolvedValueOnce({ attachment: null });
    await expect(store.buildForkContext("a1")).rejects.toThrow("history didn't load");

    const onLocationCreated = vi.fn();
    await store.createThread({
      location: { kind: "worktree", projectId: "p1" },
      worktreeOptions: { mode: "checkout-pr", prNumber: 42 },
      rawThreadId: "a-new",
      harnessModel: "claude/opus",
      clientMessageId: "m1",
      onLocationCreated,
    });
    expect(onLocationCreated).toHaveBeenCalledWith("ws-new");
    expect(mockState.createWorkspace).toHaveBeenCalledWith({
      source: {
        kind: "worktree",
        projectId: "p1",
        action: "checkout",
        checkoutSource: { kind: "change_request", number: 42 },
      },
    });

    await expect(store.getClient()!.projects.setWorktreeBaseBranch("ws-1", "  ")).rejects.toThrow(
      "required",
    );
    rpcs.runWorkspaceSetup.mockResolvedValueOnce({ started: false, error: null });
    await expect(store.getClient()!.runWorktreeSetup("ws-1")).rejects.toThrow("Setup didn't start");
    store.dispose();
  });

  it("keeps live profile changes ahead of stale fetch, translates profile errors, and releases old subs", async () => {
    let resolveStale!: (p: unknown[]) => void;
    mockState.agentProfiles = new Promise((r) => (resolveStale = r));
    const providers = {
      "claude-work": {
        extends: "claude",
        label: "Work",
        env: { CLAUDE_CONFIG_DIR: "/home/sam/.claude-work" },
      },
    };
    mockState.harnessConfig = providers;
    const store = mountDaemon({ reconcileSelectedId: (id) => id });
    const connecting = store.connect();
    flush();
    await vi.waitFor(() =>
      expect(mockState.eventSubs.get("status.daemon_config_changed")).toHaveLength(1),
    );
    const configSub = mockState.eventSubs.get("status.daemon_config_changed")![0];
    must(configSub).emitUpdate({
      type: "status",
      payload: {
        status: "daemon_config_changed",
        config: {
          agentProfiles: [{ id: "neon", name: "Neon", provider: "antigravity", model: "g" }],
          providers,
        },
      },
    });
    flush();
    resolveStale([{ id: "stale" }]);
    await connecting;
    expect(store.profiles.list().map((p) => p.id)).toEqual(["neon"]);

    const oldAgents = mockState.agentSubs[0];
    await store.connect();
    expect([store.clientEpoch(), must(oldAgents).release.mock.calls.length]).toEqual([2, 1]);
    store.dispose();

    mockState.agentProfiles = Promise.reject(new Error("provider config offline"));
    const failed = await connected();
    expect([failed.profiles.loaded(), failed.profiles.error()]).toEqual([
      false,
      "harness config offline",
    ]);
    failed.dispose();
  });

  it("loads API keys in a store mounted before the first connection, once per connection", async () => {
    const host = fakeKeyHost("claude", { key: "sk-ant-KEY1234", mode: "subscription" });
    mockState.invokePluginRpc.mockReset().mockImplementation(host.admin.invokePluginRpc);
    const { store, keys, dispose } = createRoot((dispose) => {
      const store = createAppDaemon({ reconcileSelectedId: (id) => id });
      const keys = createClaudeKeyStore({
        client: store.getClient,
        connected: () => store.connState() === "connected",
        listThreads: async () => [],
        threads: () => [],
        reports: () => [],
        refreshThread: async () => {},
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
      return { store, keys, dispose };
    });
    await store.connect();
    await vi.waitFor(() => expect(keys.view()?.hint).toBe("…1234"));
    await store.connect();
    expect(mockState.invokePluginRpc).toHaveBeenCalledTimes(2);
    store.dispose();
    dispose();
    await store.connect();
    expect(mockState.invokePluginRpc).toHaveBeenCalledTimes(2);
    store.dispose();
  });

  it("tells its readers about each connection, swaps without a gap on reconnect, and clears on disposal", async () => {
    const { store, seen, dispose } = createRoot((dispose) => {
      const store = createAppDaemon({ reconcileSelectedId: (id) => id });
      const seen: unknown[][] = [];
      createEffect(
        () => [
          store.getClient(),
          store.getClientForHost(null),
          store.getClientForThread("a1"),
          store.getHostContext(null).client,
        ],
        (value) => {
          seen.push([...value]);
        },
      );
      return { store, seen, dispose };
    });
    flush();
    const live = () => [
      store.getClient(),
      store.getClientForHost(null),
      store.getClientForThread("a1"),
      store.getClientForHost(null),
    ];
    const none = [null, null, null, null];
    const distinct = () =>
      seen.filter(
        (clients, i) => i === 0 || clients.some((client, j) => client !== must(seen[i - 1])[j]),
      );
    await store.connect();
    const first = live();
    await store.connect();
    const second = live();
    expect(second[0]).not.toBe(first[0]);
    store.dispose();
    flush();
    const states = distinct();
    expect(states).toHaveLength(4);
    [none, first, second, none].forEach((clients, i) =>
      clients.forEach((client, j) => expect(must(states[i])[j]).toBe(client)),
    );
    dispose();
  });

  it("drops the old connection when a new one can't be opened", async () => {
    const store = await connected();
    vi.stubGlobal("window", {
      get location() {
        throw new Error("no page");
      },
    });
    await store.connect();
    expect([store.getClient(), store.connState(), store.error()]).toEqual([
      null,
      "error",
      "no page",
    ]);
    store.dispose();
  });

  it("configures a tighter browser connectTimeoutMs, keeps post-boot retries in reconnecting, and verifies active connections", async () => {
    const store = await connected();
    expect(mockState.clientConfigs[0]?.connectTimeoutMs).toBe(8_000);

    store.verifyConnection();
    expect(mockState.ensureConnected).toHaveBeenCalledWith({ verify: true });

    let finishRetry!: () => void;
    mockState.connectImpl = () =>
      new Promise<void>((resolve) => {
        finishRetry = resolve;
      });
    const retrying = store.connect();
    flush();
    expect(store.connState()).toBe("reconnecting");
    mockState.statusHandler?.({ status: "connecting", attempt: 0 });
    flush();
    expect(store.connState()).toBe("reconnecting");
    expect(mockState.clientConfigs).toHaveLength(2);
    expect(mockState.clientConfigs[1]?.clientId).not.toBe(mockState.clientConfigs[0]?.clientId);
    finishRetry();
    await retrying;
    expect(store.connState()).toBe("connected");
    expect(mockState.closeCalls).toBe(1);
    store.dispose();
  });

  it("keeps commands run inside an effect from following the connection", async () => {
    const { store, runs, dispose } = createRoot((dispose) => {
      const store = createAppDaemon({ reconcileSelectedId: (id) => id });
      const runs = vi.fn(() => void store.refreshThreads());
      createEffect(() => undefined, runs);
      return { store, runs, dispose };
    });
    await store.connect();
    store.dispose();
    flush();
    expect(runs).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("forwards full arguments through provider snapshot and diagnostic wrappers", async () => {
    mockState.snapshot.mockClear();
    mockState.diagnostic.mockClear();
    const store = await connected();
    const client = store.getClient()!;
    await client.harnesses.snapshot({ cwd: "/repo", requestId: "req-1" });
    await client.harnesses.diagnostic("claude", { requestId: "req-2" });
    expect(mockState.snapshot).toHaveBeenCalledWith({ cwd: "/repo", requestId: "req-1" });
    expect(mockState.diagnostic).toHaveBeenCalledWith("claude", { requestId: "req-2" });
    store.dispose();
  });

  it("keeps a selected remote thread until a renewed peer snapshot confirms its absence", async () => {
    vi.useFakeTimers();
    mockState.deferInitialSnapshots = true;
    mockState.hosts = {
      self: { serverId: "srv_mac", label: "Mac" },
      hosts: [
        {
          serverId: "srv_linux",
          enabled: true,
          status: "online",
          label: "Linux",
        } as HostDirectory["hosts"][number],
      ],
    };
    const { store, dispose } = createRoot((dispose) => ({
      store: createAppDaemon({ reconcileSelectedId: () => "primary" }),
      dispose,
    }));
    flush();
    try {
      store.setSelectedId("srv_linux:a");
      await store.connect();
      await vi.advanceTimersByTimeAsync(0);
      must(mockState.agentSubs[0]).emitSnapshot({ entries: [] });
      flush();
      for (const sub of mockState.workspaceSubs) sub.emitSnapshot({ entries: [] });
      flush();
      must(mockState.agentSubs[1]).emitError(new Error("timeout"));
      flush();
      expect(store.initialLoaded()).toBe(true);
      expect(store.selectedId()).toBe("srv_linux:a");
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockState.agentSubs).toHaveLength(3);
      expect(mockState.workspaceSubs).toHaveLength(2);
      expect(store.selectedId()).toBe("srv_linux:a");
      must(mockState.agentSubs[2]).emitSnapshot({ entries: [] });
      flush();
      expect(store.selectedId()).toBe("primary");
    } finally {
      store.dispose();
      dispose();
      vi.useRealTimers();
    }
  });

  it("never sends an offline host's thread to this host", async () => {
    mockState.initialAgents = [makeThread("a1")];
    mockState.hosts = { self: { serverId: "srv_mac", label: "Mac" }, hosts: [] };
    const store = await connected();
    expect([
      store.getClientForHost("srv_off"),
      store.getClientForThread("srv_off:a1"),
      store.getHostContext("srv_off").client,
    ]).toEqual([null, null, null]);
    await expect(store.renameThread("srv_off:a1", "Renamed")).rejects.toThrow("Host is offline.");
    expect(mockState.threadRpcs.updateAgent).not.toHaveBeenCalled();
    await expect(store.restoreWorktree({ id: "srv_off:ws", lastThreadId: null })).rejects.toThrow(
      "Host is offline.",
    );
    expect(mockState.threadRpcs.inspectWorkspaceRecovery).not.toHaveBeenCalled();
    expect(mockState.threadRpcs.restoreWorkspace).not.toHaveBeenCalled();
    expect(store.getClientForHost("srv_mac")).toBe(store.getClientForHost(null));
    expect(store.getClientForThread("srv_mac:a1")).toBe(store.getClient());
    await store.renameThread("srv_mac:a1", "Primary");
    expect(mockState.threadRpcs.updateAgent).toHaveBeenCalledWith("a1", { name: "Primary" });
    store.patchLocalThread("srv_off:a1", { title: "Wrong host" });
    expect(store.primaryThreads()[0]?.title).toBe("Primary");
    store.dispose();
  });

  describe.each([
    { host: "primary", serverId: null, url: "ws://localhost/ws" },
    { host: "peer", serverId: "srv_linux", url: "ws://routed-host/ws" },
  ])("threads and locations on the $host host", ({ serverId, url }) => {
    const T1 = "2026-12-16T10:00:00.000Z";
    const T2 = "2026-12-16T10:05:00.000Z";
    const key = (id: string) => toHostKey(serverId, id);
    const otherKey = (id: string) => toHostKey(serverId ? null : "srv_linux", id);
    const waitForUpdates = () => new Promise((r) => setTimeout(r, 0));
    const lastCall = (rpc: ReturnType<typeof vi.fn>) => [
      (rpc.mock.contexts.at(-1) as { url: string }).url,
      ...rpc.mock.calls.at(-1)!,
    ];
    const boot = async (opts?: Parameters<typeof createAppDaemon>[0]) => {
      mockState.hosts = {
        self: { serverId: "srv_mac", label: "Mac" },
        hosts: [
          {
            registrationId: "reg_1",
            serverId: "srv_linux",
            label: "Linux",
            source: { id: "manual", key: "k1" },
            metadata: {},
            enabled: true,
            status: "online",
            targetDescription: "",
            lastOnlineAt: null,
            nextRetryAt: null,
            error: null,
          },
        ],
      };
      const store = await connected(opts);
      await vi.waitFor(() =>
        expect(store.hostPool.getChannel("srv_linux")?.listsSettled()).toBe(true),
      );
      return {
        store,
        thread: (id: string) => store.threads().find((a) => a.id === id),
        location: (id: string) => store.locations().find((w) => w.id === id),
        push: (agent: Thread) =>
          must(mockState.agentSubs[serverId ? 1 : 0]).emitUpdate({
            type: "agent_update",
            payload: { kind: "upsert", agent },
          }),
        pushLocation: (workspace: Location) =>
          must(mockState.workspaceSubs[serverId ? 1 : 0]).emitUpdate({
            type: "workspace_update",
            payload: { kind: "upsert", workspace },
          }),
      };
    };
    const holdLists = () => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      mockState.listAgents.mockImplementation(async () => {
        const entries = mockState.initialAgents.map((agent) => ({ agent }));
        await held;
        return { entries };
      });
      return release;
    };

    const recordBaseBranch = (location: (id: string) => Location | undefined) => {
      const seen: (string | null | undefined)[] = [];
      const stopRecording = createRoot((dispose) => {
        createEffect(
          () => location(key("ws-1"))?.baseBranch,
          (baseBranch) => {
            if (seen.at(-1) !== baseBranch) seen.push(baseBranch);
          },
        );
        return dispose;
      });
      flush();
      return { seen, stopRecording };
    };

    beforeEach(() => {
      mockState.initialWorkspaces = [
        makeLocation("ws-1", { baseBranch: "main" }),
        makeLocation("ws-2"),
      ];
      mockState.initialAgents = [makeThread("a1"), makeThread("a2")];
    });

    it("restores worktrees using raw IDs and refreshes the owning catalog even without a thread", async () => {
      const { store, thread, location } = await boot();
      const { inspectWorkspaceRecovery, restoreWorkspace, fetchAgents } = mockState.threadRpcs;
      inspectWorkspaceRecovery.mockResolvedValue({ kind: "recoverable" });
      const agent = makeThread("restored", { workspaceId: "ws" });
      fetchAgents
        .mockResolvedValueOnce({ entries: [{ agent }], pageInfo: { hasMore: false } })
        .mockResolvedValueOnce({ entries: [], pageInfo: { hasMore: false } });
      mockState.initialWorkspaces.push(makeLocation("ws"));
      mockState.listAgents.mockResolvedValue({ entries: [{ agent }] });
      expect(await store.restoreWorktree({ id: key("ws"), lastThreadId: "restored" })).toBe(
        key("restored"),
      );
      expect(lastCall(inspectWorkspaceRecovery)).toEqual([url, "ws"]);
      expect(lastCall(restoreWorkspace)).toEqual([url, "ws"]);
      expect(lastCall(fetchAgents)).toEqual([
        url,
        { filter: { workspaceId: "ws" }, page: { limit: 200 } },
      ]);
      expect(thread(key("restored"))?.workspaceId).toBe(key("ws"));
      expect(location(key("ws"))).toBeDefined();
      mockState.initialWorkspaces.push(makeLocation("empty"));
      expect(await store.restoreWorktree({ id: key("empty"), lastThreadId: null })).toBeNull();
      expect(location(key("empty"))).toBeDefined();
      expect(thread(otherKey("restored"))).toBeUndefined();
      expect(location(otherKey("ws"))).toBeUndefined();
      expect(location(otherKey("empty"))).toBeUndefined();
      store.dispose();
    });

    it("rejects another host's workspace and preview keys before dispatch", async () => {
      const { store } = await boot();
      for (const locationId of [
        otherKey("ws-1"),
        ...(serverId ? ["srv_mac:ws-1"] : []),
        key("pending-ws-preview"),
      ]) {
        await expect(
          store.createThread({
            location: { kind: "workspace", workspaceId: locationId },
            hostId: serverId ?? "srv_mac",
            rawThreadId: "new",
            harnessModel: "claude/opus",
            clientMessageId: "m1",
            onLocationCreated: vi.fn(),
          }),
        ).rejects.toThrow(/location/i);
      }
      expect(mockState.createAgent).not.toHaveBeenCalled();
      store.dispose();
    });

    it("translates the initial prompt for the selected host", async () => {
      const { store } = await boot();
      const prompt = "[@home](thread://a1) [@peer](thread://srv_linux:a2) `[@code](thread://a1)`";
      mockState.createAgent.mockResolvedValueOnce({ id: "new", current: () => null });
      await store.createThread({
        location: { kind: "workspace", workspaceId: key("ws-1") },
        rawThreadId: "new",
        harnessModel: "claude/opus",
        clientMessageId: "m1",
        prompt,
        onLocationCreated: vi.fn(),
      });
      expect(mockState.createAgent).toHaveBeenCalledWith(
        "ws-1",
        expect.objectContaining({
          prompt: serverId
            ? "[@home](thread://srv_mac:a1) [@peer](thread://a2) `[@code](thread://a1)`"
            : prompt,
        }),
      );
      store.dispose();
    });

    it("creates a directory on its own host and scopes the returned workspace", async () => {
      const { store } = await boot();
      mockState.createWorkspace.mockResolvedValueOnce({ id: "directory", current: () => null });
      mockState.createAgent.mockResolvedValueOnce({ id: "new", current: () => null });
      const onLocationCreated = vi.fn();
      await store.createThread({
        location: {
          kind: "directory",
          directoryPath: "/repo",
          ...(serverId ? { serverId } : {}),
        },
        rawThreadId: "new",
        harnessModel: "claude/opus",
        clientMessageId: "m1",
        onLocationCreated,
      });
      expect(mockState.createWorkspace).toHaveBeenCalledWith({
        source: { kind: "directory", path: "/repo" },
      });
      expect(onLocationCreated).toHaveBeenCalledWith(key("directory"));
      expect(mockState.createAgent).toHaveBeenCalledWith(
        "directory",
        expect.objectContaining({ agentId: "new", clientMessageId: "m1" }),
      );
      store.dispose();
    });

    it("lists a new thread's location before the thread, without waiting for a refresh", async () => {
      const { store, thread, location } = await boot();
      mockState.createWorkspace.mockResolvedValueOnce({
        id: "ws-new",
        current: () => makeLocation("ws-new", { baseBranch: "main" }),
      });
      mockState.createAgent.mockResolvedValueOnce({
        id: "a-new",
        current: () => makeThread("a-new", { workspaceId: "ws-new" }),
      });
      const seen: [boolean, boolean][] = [];
      const stop = createRoot((dispose) => {
        createEffect(
          () => [Boolean(location(key("ws-new"))), Boolean(thread(key("a-new")))] as const,
          ([loc, agent]) => {
            seen.push([loc, agent]);
          },
        );
        return dispose;
      });
      flush();
      const listedOnCreate: boolean[] = [];
      holdLists();
      await store.createThread({
        location: { kind: "worktree", projectId: "p1" },
        rawThreadId: "a-new",
        harnessModel: "claude/opus",
        clientMessageId: "m1",
        ...(serverId ? { hostId: serverId } : {}),
        onLocationCreated: () =>
          queueMicrotask(() => listedOnCreate.push(Boolean(location(key("ws-new"))))),
      });
      expect(listedOnCreate).toEqual([true]);
      expect(location(key("ws-new"))?.baseBranch).toBe("main");
      expect(location(otherKey("ws-new"))).toBeUndefined();
      expect(thread(key("a-new"))?.workspaceId).toBe(key("ws-new"));
      expect(seen).toEqual([
        [false, false],
        [true, false],
        [true, true],
      ]);
      stop();
      store.dispose();
    });

    it("replaces only the thread or location that changed", async () => {
      const { store, thread, location, push, pushLocation } = await boot();
      const before = {
        a1: thread(key("a1")),
        a2: thread(key("a2")),
        other: thread(otherKey("a1")),
        ws1: location(key("ws-1")),
        ws2: location(key("ws-2")),
      };
      push(makeThread("a1", { title: "Pushed" }));
      flush();
      pushLocation(makeLocation("ws-1", { name: "pushed" }));
      flush();
      expect([thread(key("a1"))?.title, location(key("ws-1"))?.name]).toEqual(["Pushed", "pushed"]);
      const client = store.getClientForThread(key("a1"));
      expect(client).not.toBeNull();
      expect(store.getClientForThread(key("a2"))).toBe(client);
      expect(client === store.getClient()).toBe(!serverId);
      await store.renameThread(key("a1"), "Renamed");
      expect(lastCall(mockState.threadRpcs.updateAgent)).toEqual([url, "a1", { name: "Renamed" }]);
      expect(thread(key("a1"))?.title).toBe("Renamed");
      expect(thread(key("a2"))).toBe(before.a2);
      expect(thread(otherKey("a1"))).toBe(before.other);
      expect(location(key("ws-2"))).toBe(before.ws2);
      store.dispose();
    });

    it("keeps the same objects for whatever a refresh or a new snapshot returns unchanged", async () => {
      const { store, thread, location } = await boot();
      const objects = () => [thread(key("a2")), location(key("ws-2"))];
      const [a2, ws2] = objects();
      const agents = () => [makeThread("a1", { title: "Server" }), makeThread("a2")];
      mockState.listAgents.mockImplementation(async () => ({
        entries: agents().map((agent) => ({ agent })),
      }));
      mockState.initialWorkspaces = [
        makeLocation("ws-1", { name: "server" }),
        makeLocation("ws-2"),
      ];
      await store.refreshThreads();
      await waitForUpdates();
      expect([thread(key("a1"))?.title, location(key("ws-1"))?.name]).toEqual(["Server", "server"]);
      expect(objects()[0]).toBe(a2);
      expect(objects()[1]).toBe(ws2);
      must(mockState.agentSubs[serverId ? 1 : 0]).emitSnapshot({
        entries: agents().map((agent) => ({ agent })),
      });
      flush();
      must(mockState.workspaceSubs[serverId ? 1 : 0]).emitSnapshot({
        entries: [makeLocation("ws-2")],
      });
      flush();
      expect(objects()[0]).toBe(a2);
      expect(objects()[1]).toBe(ws2);
      store.dispose();
    });

    it("keeps a local rename when an older refresh answers late", async () => {
      const { store, thread } = await boot();
      const release = holdLists();
      const refreshing = store.refreshThreads();
      await store.renameThread(key("a1"), "Renamed");
      mockState.initialAgents = [makeThread("a1", { title: "Renamed" }), makeThread("a3")];
      release();
      await refreshing;
      expect(thread(key("a1"))?.title).toBe("Renamed");
      await waitForUpdates();
      expect([thread(key("a1"))?.title, thread(key("a3"))?.title]).toEqual(["Renamed", "a3"]);
      store.dispose();
    });

    it("keeps a local archive when an older refresh answers late", async () => {
      const { store, thread } = await boot();
      const release = holdLists();
      const refreshing = store.refreshThreads();
      await store.archiveThread(key("a2"));
      expect(lastCall(mockState.threadRpcs.archiveAgent)).toEqual([url, "a2"]);
      mockState.initialAgents = [makeThread("a1"), makeThread("a3")];
      release();
      await refreshing;
      expect(thread(key("a2"))).toBeUndefined();
      await waitForUpdates();
      expect([thread(key("a2")), thread(key("a3"))?.title]).toEqual([undefined, "a3"]);
      store.dispose();
    });

    it("never shows the old base branch again when an older refresh answers late", async () => {
      const { store, location } = await boot();
      const { seen, stopRecording } = recordBaseBranch(location);
      const release = holdLists();
      const refreshing = store.refreshThreads();
      mockState.threadRpcs.setWorkspaceBaseBranch.mockResolvedValueOnce({ baseRef: "develop" });
      mockState.initialWorkspaces = [
        makeLocation("ws-1", { baseBranch: "develop" }),
        makeLocation("ws-2"),
      ];
      await store
        .getClientForHost(serverId)!
        .projects.setWorktreeBaseBranch(key("ws-1"), "develop");
      release();
      await refreshing;
      await waitForUpdates();
      expect(seen).toEqual(["main", "develop"]);
      stopRecording();
      store.dispose();
    });

    describe("when the connection is replaced before the host answers", () => {
      const replaceConnection = async (
        rpc: ReturnType<typeof vi.fn>,
        answer: unknown,
        act: (store: ReturnType<typeof createAppDaemon>) => Promise<unknown>,
      ) => {
        const host = await boot();
        let settle!: () => void;
        rpc.mockReturnValueOnce(new Promise((r) => (settle = () => r(answer))));
        const pending = act(host.store);
        expect(rpc).toHaveBeenCalledOnce();
        mockState.initialAgents = [makeThread("a1", { title: "New snapshot" }), makeThread("a2")];
        mockState.initialWorkspaces = [makeLocation("ws-1", { baseBranch: "release" })];
        await host.store.connect();
        await vi.waitFor(() =>
          expect(host.store.hostPool.getChannel("srv_linux")?.listsSettled()).toBe(true),
        );
        expect([host.thread(key("a1"))?.title, host.location(key("ws-1"))?.baseBranch]).toEqual([
          "New snapshot",
          "release",
        ]);
        const { seen, stopRecording } = recordBaseBranch(host.location);
        const before = host.thread(key("a1"));
        settle();
        await pending;
        await waitForUpdates();
        stopRecording();
        return { ...host, seen, before };
      };

      it("ignores a rename", async () => {
        const { store, thread } = await replaceConnection(
          mockState.threadRpcs.updateAgent,
          null,
          (s) => s.renameThread(key("a1"), "Renamed"),
        );
        expect(thread(key("a1"))?.title).toBe("New snapshot");
        store.dispose();
      });

      it("ignores an archive", async () => {
        const { store, thread } = await replaceConnection(
          mockState.threadRpcs.archiveAgent,
          null,
          (s) => s.archiveThread(key("a2")),
        );
        expect(thread(key("a2"))?.title).toBe("a2");
        store.dispose();
      });

      type Store = ReturnType<typeof createAppDaemon>;
      const stale = makeThread("a1", { title: "Stale" });
      const { threadRpcs, createAgent } = mockState;
      it.each<[string, ReturnType<typeof vi.fn>, unknown, (store: Store) => Promise<unknown>]>([
        ["a detach", threadRpcs.detachAgent, null, (s) => s.detachThread(key("a1"))],
        [
          "a label change",
          threadRpcs.updateAgent,
          null,
          (s) => s.updateThreadLabels(key("a1"), { late: "yes" }),
        ],
        [
          "a model change",
          threadRpcs.setAgentModel,
          null,
          (s) => s.getClient()!.setThreadModel(key("a1"), "late"),
        ],
        [
          "a reasoning change",
          threadRpcs.setAgentThinkingOption,
          null,
          (s) => s.getClient()!.setThreadReasoning(key("a1"), "late"),
        ],
        [
          "a permissions change",
          threadRpcs.setAgentMode,
          null,
          (s) => s.getClient()!.setThreadPermissions(key("a1"), "late"),
        ],
        [
          "an options change",
          threadRpcs.setAgentOptions,
          null,
          (s) => s.getClient()!.setThreadOptions(key("a1"), { late: true }, "claude"),
        ],
        [
          "a profile change",
          threadRpcs.applyAgentConfig,
          null,
          (s) => s.getClient()!.applyThreadConfig(key("a1"), { modelId: "late" }, "claude"),
        ],
        [
          "a harness switch",
          threadRpcs.switchAgentProvider,
          { agent: stale },
          (s) => s.getClient()!.switchThreadHarness(key("a1"), {} as never),
        ],
        [
          "a resume",
          threadRpcs.fetchAgent,
          { agent: stale },
          (s) => s.resumeThread({ id: key("a1") }),
        ],
        [
          "a new thread",
          createAgent,
          { id: "a1", current: () => stale },
          (s) =>
            s.createThread({
              location: { kind: "workspace", workspaceId: key("ws-1") },
              rawThreadId: "a1",
              harnessModel: "claude/m",
              clientMessageId: "m1",
              onLocationCreated: vi.fn(),
            }),
        ],
      ])("ignores %s", async (_, rpc, answer, act) => {
        const { store, thread, before } = await replaceConnection(rpc, answer, act);
        expect(thread(key("a1"))).toBe(before);
        store.dispose();
      });

      it
        .runIf(!serverId)
        .each<[string, ReturnType<typeof vi.fn>, unknown, (store: Store) => Promise<unknown>]>([
          ["an import", threadRpcs.importAgent, stale, (s) => s.importSession({} as never)],
          [
            "a worktree restore",
            threadRpcs.inspectWorkspaceRecovery,
            { kind: "unavailable", reason: "workspace_not_archived" },
            (s) => s.restoreWorktree({ id: "ws-1", lastThreadId: "a1" }),
          ],
        ])("ignores %s", async (_, rpc, answer, act) => {
        threadRpcs.fetchAgents.mockResolvedValue({
          entries: [{ agent: stale }],
          pageInfo: { hasMore: false },
        });
        const { store, thread, before } = await replaceConnection(rpc, answer, act);
        expect(thread(key("a1"))).toBe(before);
        store.dispose();
      });

      it("ignores a base branch change", async () => {
        const { store, seen } = await replaceConnection(
          mockState.threadRpcs.setWorkspaceBaseBranch,
          { baseRef: "develop" },
          (s) =>
            s.getClientForHost(serverId)!.projects.setWorktreeBaseBranch(key("ws-1"), "develop"),
        );
        expect(seen).toEqual(["release"]);
        store.dispose();
      });
    });

    it("strips finished attention before the list shows it and masks echoes until something newer finishes", async () => {
      const finished = (attentionTimestamp: string) =>
        makeThread("a1", {
          requiresAttention: true,
          attentionReason: "finished",
          attentionTimestamp,
        });
      let eligible = true;
      let settle!: () => void;
      const { store, thread, push } = await boot({
        reconcileSelectedId: (id) => id,
        canAutoClearAttention: (a) => eligible && a.id === key("a1"),
      });
      mockState.threadRpcs.clearAgentAttention.mockReturnValueOnce(
        new Promise<void>((r) => (settle = r)),
      );
      push(finished(T1));
      flush();
      expect(thread(key("a1"))?.requiresAttention).toBe(false);
      expect(lastCall(mockState.threadRpcs.clearAgentAttention)).toEqual([url, "a1"]);
      eligible = false;
      push(finished(T1));
      flush();
      expect(thread(key("a1"))?.requiresAttention).toBe(false);
      mockState.listAgents.mockResolvedValue({ entries: [{ agent: finished(T1) }] });
      await store.refreshThreads();
      await waitForUpdates();
      expect(thread(key("a1"))?.requiresAttention).toBe(false);
      push(finished(T2));
      flush();
      expect(thread(key("a1"))).toMatchObject({ requiresAttention: true, attentionTimestamp: T2 });
      settle();
      store.dispose();
    });
  });
});
