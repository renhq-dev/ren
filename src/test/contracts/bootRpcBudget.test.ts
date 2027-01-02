import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyInstructions } from "@ren/protocol/ren/instructions";
import type { Location, Thread } from "../../lib/daemon/domain";
import { setPrimaryHostConfigStore } from "../../lib/daemon/hostConfigStore";
import { makeLocation, makeThread } from "../builders";

type Observer<T> = {
  snapshot: (snap: T) => void;
  update: (msg: unknown) => void;
  error?: (err: unknown) => void;
};

function createFakeSub<T>(initial: T, initialUpdate?: unknown) {
  const observers = new Set<Observer<T>>();
  return {
    ready: Promise.resolve(initial),
    subscribe(observer: Observer<T>) {
      observers.add(observer);
      observer.snapshot(initial);
      if (initialUpdate !== undefined) observer.update(initialUpdate);
      return () => {
        observers.delete(observer);
      };
    },
    release: vi.fn(async () => {
      observers.clear();
    }),
  };
}

interface BootMockState {
  connected: boolean;
  statusHandlers: Set<(state: { status: string }) => void>;
  initialAgents: Thread[];
  initialWorkspaces: Location[];
  observeEventsCalls: string[][];
  configGetCalls: number;
  projectsListCalls: number;
  providersSnapshotCalls: number;
  listRunningSubagentsCalls: number;
  listSubagentsCalls: string[];
  listSubagentsBatchCalls: (readonly string[])[];
}

const mockState: BootMockState = vi.hoisted((): BootMockState => ({
  connected: false,
  statusHandlers: new Set(),
  initialAgents: [],
  initialWorkspaces: [],
  observeEventsCalls: [],
  configGetCalls: 0,
  projectsListCalls: 0,
  providersSnapshotCalls: 0,
  listRunningSubagentsCalls: 0,
  listSubagentsCalls: [],
  listSubagentsBatchCalls: [],
}));

vi.mock("@ren/client/internal/daemon-client", () => ({
  AgentProviderSwitchError: class extends Error {},
  DaemonConnectionError: class extends Error {
    code = "DAEMON_CONNECTION_LOST";
  },
  DaemonRpcError: class extends Error {
    code = "rpc_error";
  },
  HostFeatureUnsupportedError: class extends Error {},
  ProjectRemoveBlockedError: class extends Error {
    blocked: unknown[] = [];
  },
  DaemonClient: class {
    get isConnected() {
      return mockState.connected;
    }
    getLastServerInfoMessage = () => ({
      serverId: "srv_primary",
      homeDir: "/Users/test",
      features: {},
    });
    getFrameCodecs = () => [];
    getClosedMessage = () => undefined;
    setReconnectEnabled = () => {};
    ensureConnected = vi.fn();
    connect = async () => {
      mockState.connected = true;
      for (const listener of mockState.statusHandlers) listener({ status: "connected" });
    };
    close = async () => {
      mockState.connected = false;
    };
    subscribeConnectionStatus = (listener: (state: { status: string }) => void) => {
      mockState.statusHandlers.add(listener);
      return () => {
        mockState.statusHandlers.delete(listener);
      };
    };
    observeWorkspaces = () => createFakeSub({ entries: mockState.initialWorkspaces });
    observeAgents = () =>
      createFakeSub({ entries: mockState.initialAgents.map((agent) => ({ agent })) });
    on = () => () => {};
    supportsRunningProviderSubagents = () => true;
    listRunningProviderSubagents = async () => {
      mockState.listRunningSubagentsCalls += 1;
      return [];
    };
    listProviderSubagents = async (agentId: string) => {
      mockState.listSubagentsCalls.push(agentId);
      return { subagents: [] };
    };
    listProviderSubagentsBatch = async (agentIds: readonly string[]) => {
      mockState.listSubagentsBatchCalls.push(agentIds);
      return [];
    };
    listUsageReports = async () => ({ reports: [] });
    invokePluginRpc = async (_pluginId: string, method: string) => {
      if (method === "get") return emptyInstructions();
      return null;
    };
    observePluginRpc = (pluginId: string) =>
      pluginId === "ren-instructions"
        ? createFakeSub({}, { type: "plugin.rpc.event", payload: { event: emptyInstructions() } })
        : createFakeSub({});
  },
}));

vi.mock("@ren/client/api", () => ({
  createRenApi: () => ({
    agents: {
      ref: () => ({
        timeline: { refetch: vi.fn(), subscribe: () => () => {} },
        queue: { list: vi.fn(), withdraw: vi.fn(), promote: vi.fn(), subscribe: () => () => {} },
        backgroundWork: { stop: vi.fn(), list: vi.fn(), subscribe: () => () => {} },
      }),
    },
    providers: {
      snapshot: async () => {
        mockState.providersSnapshotCalls += 1;
        return {
          entries: [
            {
              provider: "claude",
              label: "Claude Code",
              status: "ready",
              enabled: true,
              defaultModeId: "ask",
              models: [{ id: "claude-opus", label: "Opus" }],
              modes: [{ id: "ask", label: "Ask" }],
            },
          ],
        };
      },
      listModels: async () => ({ models: [] }),
      listModes: async () => ({ modes: [] }),
      listControls: async () => ({ controls: [] }),
      refresh: async () => {},
      subscribe: () => () => {},
      waitForReady: async () => {},
    },
    observeEvents: (events: string[]) => {
      mockState.observeEventsCalls.push([...events]);
      return createFakeSub({ subscriptionId: `sub-${mockState.observeEventsCalls.length}` });
    },
    projects: {
      list: async () => {
        mockState.projectsListCalls += 1;
        return {
          projects: [
            {
              projectId: "p1",
              projectDisplayName: "ren",
              projectRootPath: "/ren",
              projectKind: "git",
            },
          ],
        };
      },
    },
    config: {
      get: async () => {
        mockState.configGetCalls += 1;
        return {
          config: {
            appendSystemPrompt: "Be brief.",
            providers: {},
            agentProfiles: [],
            features: { dictation: { enabled: true } },
            ren: {
              threadTitles: { enabled: true },
              visuals: { enabled: true },
              mainCheckoutAutoUpdate: { enabled: true },
              promptPredictions: { enabled: true, model: "claude/haiku" },
            },
            metadataGeneration: { providers: [{ provider: "claude", model: "haiku" }] },
          },
        };
      },
      patch: async () => ({ config: {} }),
    },
    dispose: async () => {},
  }),
}));

const { createCoreRuntime } = await import("../../lib/shell/coreRuntime");
const { createWorkspaceRuntime } = await import("../../lib/shell/workspaceRuntime");

describe("cold-boot wire-RPC budget", () => {
  const storage = new Map<string, string>();
  let dispose = () => {};

  beforeEach(() => {
    storage.clear();
    mockState.connected = false;
    mockState.statusHandlers.clear();
    mockState.initialWorkspaces = [makeLocation("ws-1", { projectId: "p1" })];
    mockState.initialAgents = [
      makeThread("t1", { workspaceId: "ws-1" }),
      makeThread("t2", { workspaceId: "ws-1" }),
      makeThread("t3", { workspaceId: "ws-1" }),
      makeThread("t4", { workspaceId: "ws-1" }),
      makeThread("t5", { workspaceId: "ws-1" }),
    ];
    mockState.observeEventsCalls = [];
    mockState.configGetCalls = 0;
    mockState.projectsListCalls = 0;
    mockState.providersSnapshotCalls = 0;
    mockState.listRunningSubagentsCalls = 0;
    mockState.listSubagentsCalls = [];
    mockState.listSubagentsBatchCalls = [];

    vi.stubGlobal("window", {
      location: { protocol: "http:", host: "127.0.0.1:5174", search: "?draft=1" },
      history: { state: null },
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    vi.stubGlobal("document", {
      title: "",
      visibilityState: "visible",
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });

  afterEach(() => {
    dispose();
    dispose = () => {};
    setPrimaryHostConfigStore(null);
    flush();
  });

  it("bounds cold-boot RPC counts to exact single-shot reads and one coalesced event subscription", async () => {
    const core = createRoot((d) => {
      dispose = d;
      const runtime = createCoreRuntime();
      createWorkspaceRuntime(runtime);
      return runtime;
    });
    flush();

    await vi.waitFor(() => {
      expect(core.daemon.connState()).toBe("connected");
      expect(core.daemon.initialLoaded()).toBe(true);
      expect(core.harnessCatalog.loaded()).toBe(true);
      expect(core.pluginFeatures.instructions.isLive()).toBe(true);
      expect(mockState.listRunningSubagentsCalls).toBe(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();

    expect({
      setSubscription: mockState.observeEventsCalls.length,
      configGet: mockState.configGetCalls,
      projectsList: mockState.projectsListCalls,
      providersSnapshot: mockState.providersSnapshotCalls,
      listRunningHarnessSubagents: mockState.listRunningSubagentsCalls,
      listHarnessSubagents: mockState.listSubagentsCalls.length,
    }).toEqual({
      setSubscription: 1,
      configGet: 1,
      projectsList: 1,
      providersSnapshot: 1,
      listRunningHarnessSubagents: 1,
      listHarnessSubagents: 0,
    });
    expect(mockState.observeEventsCalls[0]).toEqual([
      "agent.provider_subagents.update",
      "plugin.notification",
      "project.update",
      "providers_snapshot_update",
      "status.daemon_config_changed",
      "status.usage_report_changed",
    ]);
  });
});
