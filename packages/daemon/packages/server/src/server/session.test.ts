import { createTerminalManager, type TerminalManager } from "../terminal/terminal-manager.js";
import {
  createWorkspaceRuntimeStore,
  type WorkspaceRuntimeStore,
} from "./workspace-runtime-store/index.js";
import { createAgentMessageDeliveryStub } from "./test-utils/session-stubs.js";
import {
  createMessageReceiptsStub,
  createTestCreationService,
  createTestProjectConfigResources,
} from "./test-utils/session-stubs.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join, parse, resolve as resolvePath } from "path";
import pino from "pino";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { PARENT_AGENT_ID_LABEL } from "@ren/protocol/agent-labels";
import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import type { UsageReportEntry, WorkspaceDescriptorPayload } from "@ren/protocol/messages";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@ren/protocol/binary-frames/index";
import { Session } from "./session.js";
import { createAgentQueueBackend, type AgentQueueBackend } from "./session/agent-queue-source.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
} from "./agent/agent-messages/index.js";
import { createTestMessageReceipts } from "./test-utils/receipt-stores.js";
import {
  terminalCleanupRecordPath,
  terminalWorkerDirectory,
  writeTerminalCleanupRecord,
} from "../terminal/terminal-worker-record.js";
import { OWNER_PERMISSIONS, type DaemonPermission } from "./authorization/index.js";
import type { StoredAgentRecord } from "./agent/agent-storage.js";
import type { AgentManagerEvent } from "./agent/agent-manager.js";
import { AgentBackgroundWorkStore } from "./agent/background-work/index.js";
import type { TimelineHead, TimelineScope } from "./agent/timeline/index.js";
import { DeferredTimelineBackend } from "./agent/timeline/testing.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { deriveProjectKey } from "./project-key.js";
import type { SessionOptions } from "./session.js";
import { SessionOutboundMessageSchema } from "@ren/protocol/messages";
import type { SessionInboundMessage, SessionOutboundMessage } from "./messages.js";
import {
  asSessionInternals as asSessionInternalsHelper,
  asAgentManager,
  asAgentStorage,
  asLiveHeartbeats,
  asScheduleService,
  asCheckoutDiffManager,
  asGitHubService,
  asWorkspaceGitService,
  asDaemonConfigStore,
  findByType,
  createProviderSnapshot,
  createProviderSnapshotManagerStub,
} from "./test-utils/session-stubs.js";
import { isPlatform } from "../test-utils/platform.js";
import {
  GitHubAuthenticationError,
  GitHubCliMissingError,
  GitHubCommandError,
  type GitHubService,
} from "../services/github-service.js";
import type { ForgeService } from "../services/forge-service.js";

interface SessionHandlerInternals {
  interruptAgentIfRunning(agentId: string): Promise<void>;
  handleCheckoutMergeRequest(params: unknown): Promise<unknown>;
  handleCheckoutMergeFromBaseRequest(params: unknown): Promise<unknown>;
  handleCheckoutCommitRequest(params: unknown): Promise<unknown>;
  handleCheckoutForgeSetAutoMergeRequest(params: unknown): Promise<unknown>;
  handleCheckoutPullRequest(params: unknown): Promise<unknown>;
  handleCheckoutPushRequest(params: unknown): Promise<unknown>;
  handleCheckoutRefreshRequest(params: unknown): Promise<unknown>;
  handleCheckoutStatusRequest(params: unknown): Promise<unknown>;
  describeWorkspaceRecord(...args: unknown[]): Promise<WorkspaceDescriptorPayload>;
  describeWorkspaceRecordWithGitData(...args: unknown[]): Promise<WorkspaceDescriptorPayload>;
  handleValidateBranchRequest(params: unknown): Promise<unknown>;
  handleCheckoutSwitchBranchRequest(params: unknown): Promise<unknown>;
  handleBranchSuggestionsRequest(params: unknown): Promise<unknown>;
  handleStashListRequest(params: unknown): Promise<unknown>;
  handleStashSaveRequest(params: unknown): Promise<unknown>;
  handleStashPopRequest(params: unknown): Promise<unknown>;
  createRenWorktree(params: unknown): Promise<unknown>;
}

function asSessionInternals(session: Session): SessionHandlerInternals {
  return asSessionInternalsHelper<SessionHandlerInternals>(session);
}

function createBinaryMessageHandler(
  binaryMessages: Uint8Array[] | undefined,
): ((frame: Uint8Array) => void) | undefined {
  if (!binaryMessages) {
    return undefined;
  }
  return (frame) => {
    binaryMessages.push(frame);
  };
}

test("interruptAgentIfRunning rejects when graceful cancellation is refused", async () => {
  const agentId = "11111111-1111-4111-8111-111111111111";
  const session = createSessionForTest({
    agentManager: {
      getAgent: vi.fn(() => ({ id: agentId, provider: "codex", lifecycle: "running" })),
      hasInFlightRun: vi.fn(() => true),
      cancelAgentRun: vi.fn(async () => ({ status: "refused" as const })),
    },
  });

  await expect(asSessionInternals(session).interruptAgentIfRunning(agentId)).rejects.toThrow(
    "active run cancellation was not acknowledged",
  );
});

test("cancel_agent_request reports refusal only through its response", async () => {
  const agentId = "11111111-1111-4111-8111-111111111111";
  const messages: SessionOutboundMessage[] = [];
  const getAgent = vi
    .fn()
    .mockReturnValueOnce({ id: agentId, provider: "codex", lifecycle: "running" })
    .mockReturnValue(null);
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent,
      hasInFlightRun: vi.fn(() => true),
      cancelAgentRun: vi.fn(async () => ({ status: "refused" as const })),
    },
  });

  await session.handleMessage({
    type: "cancel_agent_request",
    agentId,
    requestId: "cancel-refused",
  });

  expect(messages).toEqual([
    {
      type: "cancel_agent_response",
      payload: {
        requestId: "cancel-refused",
        agentId,
        agent: null,
        error:
          "Cannot stop agent 11111111-1111-4111-8111-111111111111 because its active run cancellation was not acknowledged",
      },
    },
  ]);
});

const checkoutGitMocks = vi.hoisted(() => ({
  getCheckoutStatus: vi.fn(),
  listBranchSuggestions: vi.fn(),
  renameCurrentBranch: vi.fn(),
}));

const gitCommandMocks = vi.hoisted(() => ({
  runGitCommand: vi.fn(),
}));

const renWorktreeServiceMocks = vi.hoisted(() => ({
  createRenWorktree: vi.fn(),
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

vi.mock("../utils/checkout-git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/checkout-git.js")>();
  return {
    ...actual,
    getCheckoutStatus: checkoutGitMocks.getCheckoutStatus,
    listBranchSuggestions: checkoutGitMocks.listBranchSuggestions,
    renameCurrentBranch: checkoutGitMocks.renameCurrentBranch,
  };
});

vi.mock("./ren-worktree-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ren-worktree-service.js")>();
  return {
    ...actual,
    createRenWorktree: renWorktreeServiceMocks.createRenWorktree,
  };
});

vi.mock("../utils/run-git-command.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/run-git-command.js")>();
  return {
    ...actual,
    runGitCommand: gitCommandMocks.runGitCommand,
  };
});

type SessionAgentManagerOption =
  | {
      agentManager?: { [K in keyof SessionOptions["agentManager"]]?: unknown };
      realAgentManager?: never;
    }
  | {
      realAgentManager: SessionOptions["agentManager"];
      agentManager?: never;
    };

type SessionAgentStorageOption =
  | {
      agentStorage?: { [K in keyof SessionOptions["agentStorage"]]?: unknown };
      realAgentStorage?: never;
    }
  | {
      realAgentStorage: SessionOptions["agentStorage"];
      agentStorage?: never;
    };

interface SessionForTestBaseOptions {
  workspaceRuntimeStore?: WorkspaceRuntimeStore;
  sendToSource?: SessionOptions["onMessageToSource"];
  clientId?: string;
  permissions?: readonly DaemonPermission[];
  github?: Partial<ForgeService & GitHubService>;
    workspaceGitService?: {
    getCheckout?: ReturnType<typeof vi.fn>;
    getCheckoutDiff?: ReturnType<typeof vi.fn>;
    getSnapshot?: ReturnType<typeof vi.fn>;
    suggestBranchesForCwd?: ReturnType<typeof vi.fn>;
    resolveRepoRoot?: ReturnType<typeof vi.fn>;
    resolveForge?: ReturnType<typeof vi.fn>;
    getWorkspaceGitMetadata?: ReturnType<typeof vi.fn>;
  };
  workspaceRegistry?: { get: ReturnType<typeof vi.fn> };
  projectRegistry?: Partial<SessionOptions["projectRegistry"]>;
  terminalManager?: SessionOptions["terminalManager"];
  providerSnapshotManager?: ProviderSnapshotManager;
  renHome?: string;
  serverId?: SessionOptions["serverId"];
  daemonVersion?: SessionOptions["daemonVersion"];
  daemonRuntimeConfig?: SessionOptions["daemonRuntimeConfig"];
  messages?: unknown[];
  targetedMessages?: Array<{ source: object; message: SessionOutboundMessage }>;
  binaryMessages?: Uint8Array[];
  clientCapabilities?: SessionOptions["clientCapabilities"];
  pluginRuntime?: SessionOptions["pluginRuntime"];
  filesystem?: SessionOptions["filesystem"];
  agentMessages?: SessionOptions["agentMessages"];
  agentQueue?: AgentQueueBackend;
  messageReceipts?: SessionOptions["messageReceipts"];
}

type SessionForTestOptions = SessionForTestBaseOptions &
  SessionAgentManagerOption &
  SessionAgentStorageOption;

function resolveSessionAgentDeps(options: SessionForTestOptions): {
  agentManager: SessionOptions["agentManager"];
  agentStorage: SessionOptions["agentStorage"];
} {
  return {
    agentManager:
      options.realAgentManager ??
      asAgentManager({
        listAgents: vi.fn(() => []),
        listProviderAvailability: vi.fn(async () => []),
        invalidateProviderAvailability: vi.fn(),
        listProviderSubagentActivity: vi.fn(() => []),
        getAgentBackgroundWorkSummary: () => undefined,
        getAgentWaitingOn: () => 0,
        getAgentWaitingPeers: () => [],
        getAgentSubscribedTo: () => [],
        getAgentLocalWaitingOn: () => 0,
        subscribe: vi.fn(() => () => {}),
        ...options.agentManager,
      }),
    agentStorage:
      options.realAgentStorage ??
      asAgentStorage({
        get: vi.fn().mockResolvedValue(undefined),
        list: vi.fn().mockResolvedValue([]),
        ...options.agentStorage,
      }),
  };
}

function createSessionForTest(options: SessionForTestOptions = {}): Session {
  const logger = pino({ level: "silent" });
  const github = options.github ?? {
    invalidate: vi.fn(),
  };
  const workspaceGitService = {
    getCheckout: vi.fn(),
    getSnapshot: vi.fn(),
    suggestBranchesForCwd: vi.fn(),

    resolveRepoRoot: vi.fn(),
    getWorkspaceGitMetadata: vi.fn(),
    resolveForge: vi.fn().mockResolvedValue({ forge: "github", service: github }),
    // Mirror production: invalidateForge resolves the forge and busts the
    // adapter's cache. The resolved forge here is github, so delegate to it.
    invalidateForge: vi.fn((cwd: string) => github.invalidate({ cwd })),
    ...options.workspaceGitService,
  };
  const messages = options.messages ?? [];

  const sessionOptions: SessionOptions = {
    workspaceRuntimeStore: options.workspaceRuntimeStore ?? createWorkspaceRuntimeStore(),
    messageReceipts: options.messageReceipts ?? createMessageReceiptsStub(),
    agentMessages: options.agentMessages ?? createAgentMessageDeliveryStub(),
    agentQueue: options.agentQueue,
    creationService: createTestCreationService(),
    ...createTestProjectConfigResources(),
    clientId: options.clientId ?? "test-client",
    onMessage: (message) => messages.push(message),
    ...(options.targetedMessages
      ? {
          onMessageToSource: (source: object, message: SessionOutboundMessage) =>
            options.targetedMessages?.push({ source, message }),
        }
      : {
          onMessageToSource: (_source: object, message: SessionOutboundMessage) =>
            messages.push(message),
        }),
    onBinaryMessage: createBinaryMessageHandler(options.binaryMessages),
    clientCapabilities: options.clientCapabilities,
    logger,
    renHome: options.renHome ?? "/tmp/ren-home",
    ...resolveSessionAgentDeps(options),
    projectRegistry: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      getOrCreateActiveByRoot: vi.fn(),
      upsert: vi.fn(),
      archive: vi.fn(),
      remove: vi.fn(),
      initialize: vi.fn(),
      ...options.projectRegistry,
    },
    workspaceRegistry: {
      listActive: async () => [],
      get: vi.fn(),
      list: vi.fn().mockResolvedValue([]),
      listMetadataByIds: async function (ids: readonly string[]) {
        const out = new Map();
        const getWorkspace = this.get as
          | ((id: string) => Promise<{
              workspaceId: string;
              projectId?: string | null;
              background?: boolean;
              archivedAt?: string | null;
            } | null>)
          | undefined;
        for (const id of ids) {
          const ws = await getWorkspace?.(id);
          if (ws) {
            out.set(id, {
              workspaceId: ws.workspaceId,
              projectId: ws.projectId ?? null,
              background: ws.background === true,
              archivedAt: ws.archivedAt ?? null,
            });
          }
        }
        return out;
      },
      listWorkspaceIdsByFilter: async function (filter: {
        projectIds?: readonly string[];
        backgroundOnly?: boolean;
        projectlessOnly?: boolean;
      }) {
        interface WorkspaceStubRow {
          workspaceId: string;
          projectId?: string | null;
          background?: boolean;
        }
        const listAll = this.listAll as (() => Promise<WorkspaceStubRow[]>) | undefined;
        const listActive = this.listActive as (() => Promise<WorkspaceStubRow[]>) | undefined;
        const all = (await listAll?.()) ?? (await listActive?.()) ?? [];
        return all
          .filter((ws) => {
            if (filter.projectIds !== undefined) {
              if (ws.projectId == null || !filter.projectIds.includes(ws.projectId)) return false;
            }
            if (filter.projectlessOnly && ws.projectId != null) return false;
            if (filter.backgroundOnly && !ws.background) return false;
            return true;
          })
          .map((ws) => ws.workspaceId);
      },
      ...options.workspaceRegistry,
    },
    filesystem: options.filesystem,
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({}),
    liveHeartbeats: asLiveHeartbeats(),
    github: asGitHubService(github),
    workspaceGitService: asWorkspaceGitService(workspaceGitService),
    daemonConfigStore: asDaemonConfigStore({
      readServicePorts: async () => undefined,
      get: vi.fn(() => ({
        mcp: { enabled: true },
        providers: {},
      })),
      onChange: vi.fn(() => () => {}),
    }),
    pluginRuntime: options.pluginRuntime,
    terminalManager: options.terminalManager ?? null,
    providerSnapshotManager:
      options.providerSnapshotManager ?? createProviderSnapshotManagerStub().manager,
    serverId: options.serverId,
    daemonVersion: options.daemonVersion,
    daemonRuntimeConfig: options.daemonRuntimeConfig,
    permissions: options.permissions ?? OWNER_PERMISSIONS,
    getPluginRpcCaller: () => ({
      account: {
        id: "owner",
        service: false,
        label: "Owner",
        permissions: options.permissions ?? OWNER_PERMISSIONS,
        metadata: {},
      },
      origin: { transport: "local_ipc" },
      scopedSession: {
        principalId: "owner",
        accountId: "owner",
        authMethod: "local_credential",
        transport: "local_ipc",
      },
    }),
  };
  if (options.sendToSource) sessionOptions.onMessageToSource = options.sendToSource;
  return new Session(sessionOptions);
}

test("routes plugin requests and releases its owned catalog subscription on cleanup", async () => {
  const messages: SessionOutboundMessage[] = [];
  const listeners = new Set<(pluginId: string) => void>();
  const releasePluginSubscription = vi.fn((listener: (pluginId: string) => void) => {
    listeners.delete(listener);
  });
  const plugin = {
    id: "example",
    path: "/plugins/example",
    enabled: true,
    status: "running" as const,
  };
  const pluginRuntime: NonNullable<SessionOptions["pluginRuntime"]> = {
    before: async (_name, request) => {
      return request;
    },
    emit: () => {},
    hasWorktreeManager: () => false,
    createWorktree: async () => null,
    removeWorktree: async () => null,
    restoreWorktree: async () => null,
    listPlugins: async () => [plugin],
    getLogs: () => [
      {
        sequence: 1,
        timestamp: "2026-08-16T12:00:00.000Z",
        stream: "stdout",
        message: "ready",
      },
    ],
    installDirectory: async () => plugin,
    reloadPlugin: async () => plugin,
    enablePlugin: async () => plugin,
    disablePlugin: async () => ({ ...plugin, enabled: false, status: "disabled" }),
    setPluginRequired: async (_id, required) => ({ ...plugin, required }),
    removePlugin: async () => undefined,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => releasePluginSubscription(listener);
    },
    invokePluginRpc: async () => ({ output: { ok: true }, requiredPermissions: ["daemon.manage"] }),
    listUsageReports: async () => [],
  };
  const session = createSessionForTest({ messages, pluginRuntime });

  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "catalog",
    events: ["status.plugin_catalog_changed"],
  });
  messages.length = 0;
  await session.handleMessage({ type: "plugin.list.request", requestId: "list" });
  await session.handleMessage({
    type: "plugin.logs.get.request",
    requestId: "logs",
    pluginId: "example",
  });
  await session.handleMessage({
    type: "plugin.directory.install.request",
    requestId: "install",
    path: "/plugins/example",
  });
  await session.handleMessage({
    type: "plugin.reload.request",
    requestId: "reload",
    pluginId: "example",
  });
  await session.handleMessage({
    type: "plugin.disable.request",
    requestId: "disable",
    pluginId: "example",
  });
  await session.handleMessage({
    type: "plugin.set_required.request",
    requestId: "set-required",
    pluginId: "example",
    required: true,
  });
  await session.handleMessage({
    type: "plugin.remove.request",
    requestId: "remove",
    pluginId: "example",
  });
  for (const listener of listeners) listener("example");

  expect(messages.map((message) => message.type)).toEqual([
    "plugin.list.response",
    "plugin.logs.get.response",
    "plugin.directory.install.response",
    "plugin.reload.response",
    "plugin.disable.response",
    "plugin.set_required.response",
    "plugin.remove.response",
    "status",
  ]);
  expect(messages.at(-1)).toEqual({
    type: "status",
    payload: { status: "plugin_catalog_changed", pluginId: "example" },
  });
  await session.cleanup();
  expect(listeners.size).toBe(0);
  expect(releasePluginSubscription).toHaveBeenCalledOnce();
});

test("pushes reports the daemon updates on its own only while a source asks for them", async () => {
  const messages: SessionOutboundMessage[] = [];
  const listeners = new Set<(report: UsageReportEntry) => void>();
  const pluginRuntime = {
    subscribe: () => () => {},
    subscribeUsageReports: (listener: (report: UsageReportEntry) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as NonNullable<SessionOptions["pluginRuntime"]>;
  const session = createSessionForTest({ messages, pluginRuntime });
  const report: UsageReportEntry = {
    id: "claude:account",
    account: {},
    fetchedAt: "2026-11-27T12:00:00.000Z",
    sourceId: "claude",
    sourceLabel: "Claude",
    report: { status: "available", windows: [{ id: "five_hour", label: "Session", usedPct: 73 }] },
  };

  expect(listeners.size).toBe(0);
  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "usage",
    events: ["status.usage_report_changed"],
  });
  expect(listeners.size).toBe(1);
  messages.length = 0;
  for (const listener of listeners) listener(report);
  expect(messages).toEqual([
    { type: "status", payload: { status: "usage_report_changed", report } },
  ]);

  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "none",
    events: [],
  });
  expect(listeners.size).toBe(0);
  await session.cleanup();
});

test("losing daemon.manage releases the session's plugin subscriptions", async () => {
  const messages: SessionOutboundMessage[] = [];
  const release = vi.fn();
  const pluginRuntime = {
    subscribe: () => () => {},
    subscribePluginRpc: () => ({
      ready: Promise.resolve(),
      requiredPermissions: ["daemon.manage"] as const,
      attach: () => {},
      release,
    }),
  } as unknown as NonNullable<SessionOptions["pluginRuntime"]>;
  const session = createSessionForTest({ messages, pluginRuntime });

  await session.handleMessage({
    type: "plugin.rpc.subscribe.request",
    requestId: "watch",
    pluginId: "example",
    method: "screen.capture",
    input: {},
  });
  expect(messages.map((message) => message.type)).toContain("plugin.rpc.subscribe.response");
  session.setPermissions(["daemon.read"]);

  // Bytes have no outbound permission check, so the stream itself has to end.
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
});

test("losing daemon.manage during a plugin RPC returns access_denied and emits access.denied.after", async () => {
  const messages: SessionOutboundMessage[] = [];
  const binaryMessages: Uint8Array[] = [];
  const emittedAudit: Array<{ name: string; event: unknown }> = [];
  const outputs = new Map<string, (output: unknown) => void>();
  const pluginRuntime = {
    subscribe: () => () => {},
    emit: (name: string, event: unknown) => {
      emittedAudit.push({ name, event });
    },
    invokePluginRpc: (_pluginId: string, method: string) =>
      new Promise((resolve) =>
        outputs.set(method, (output) =>
          resolve({ output, requiredPermissions: ["daemon.manage"] }),
        ),
      ),
  } as unknown as NonNullable<SessionOptions["pluginRuntime"]>;
  const session = createSessionForTest({
    messages,
    binaryMessages,
    pluginRuntime,
    clientCapabilities: { [CLIENT_CAPS.pluginBinaryPayloads]: true },
  });
  const invoke = (method: string) =>
    session.handleMessage({
      type: "plugin.rpc.invoke.request",
      requestId: method,
      pluginId: "example",
      method,
      input: {},
    });

  const pending = [invoke("capture.json"), invoke("capture.bytes")];
  await vi.waitFor(() => expect(outputs.size).toBe(2));
  session.setPermissions(["daemon.read"]);
  outputs.get("capture.json")?.({ width: 1 });
  outputs.get("capture.bytes")?.(new Uint8Array([1, 2, 3]));
  await Promise.all(pending);

  expect(messages.filter((message) => message.type === "plugin.rpc.invoke.response")).toEqual([]);
  expect(binaryMessages).toEqual([]);
  expect(messages.filter((message) => message.type === "rpc_error")).toEqual([
    expect.objectContaining({
      type: "rpc_error",
      payload: expect.objectContaining({
        requestId: "capture.json",
        requestType: "plugin.rpc.invoke.request",
        code: "access_denied",
      }),
    }),
    expect.objectContaining({
      type: "rpc_error",
      payload: expect.objectContaining({
        requestId: "capture.bytes",
        requestType: "plugin.rpc.invoke.request",
        code: "access_denied",
      }),
    }),
  ]);
  expect(emittedAudit).toEqual([
    expect.objectContaining({
      name: "access.denied.after",
      event: expect.objectContaining({
        operation: "plugin.rpc:example.capture.json",
        requirement: { kind: "any_permission", permissions: ["daemon.manage"] },
      }),
    }),
    expect.objectContaining({
      name: "access.denied.after",
      event: expect.objectContaining({
        operation: "plugin.rpc:example.capture.bytes",
        requirement: { kind: "any_permission", permissions: ["daemon.manage"] },
      }),
    }),
  ]);
});

describe("session authorization permissions", () => {
  test("rejects an operation without its semantic permission", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      permissions: ["workspace.read"],
      messages,
    });

    await session.handleMessage({ type: "ping", requestId: "restricted-ping", clientSentAt: 42 });

    expect(messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "restricted-ping",
          requestType: "ping",
          error: "Session is not authorized for ping",
          code: "access_denied",
        },
      },
    ]);
  });

  test("replaces a session's permissions without reconstructing the session", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ permissions: ["workspace.read"], messages });

    await session.handleMessage({
      type: "ping",
      requestId: "before-scope-change",
      clientSentAt: 1,
    });
    session.setPermissions(["daemon.read"]);
    await session.handleMessage({ type: "ping", requestId: "after-scope-change", clientSentAt: 2 });

    expect(messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "before-scope-change",
          requestType: "ping",
          error: "Session is not authorized for ping",
          code: "access_denied",
        },
      },
      {
        type: "pong",
        payload: {
          requestId: "after-scope-change",
          clientSentAt: 2,
          serverReceivedAt: expect.any(Number),
          serverSentAt: expect.any(Number),
        },
      },
    ]);
  });
});

describe("project command-center RPCs", () => {
  test("clone into a filesystem root passes the containment check", async () => {
    const targetDirectory = parse(resolvePath(tmpdir())).root;
    const checkoutPath = resolvePath(targetDirectory, "repo");
    const messages: SessionOutboundMessage[] = [];
    const ensureDirectory = vi
      .fn()
      .mockRejectedValueOnce(new Error("stop after containment check"));
    const session = createSessionForTest({
      messages,
      filesystem: { isDirectory: async () => true, ensureDirectory },
    });

    await session.handleMessage({
      type: "project.github.clone.request",
      repo: "https://example.invalid/owner/repo.git",
      targetDirectory,
      requestId: "req-clone-root",
    });

    expect(ensureDirectory).toHaveBeenCalledWith(targetDirectory);
    expect(messages).toEqual([
      {
        type: "project.github.clone.response",
        payload: {
          requestId: "req-clone-root",
          repo: "owner/repo",
          checkoutPath,
          project: null,
          error: "stop after containment check",
        },
      },
    ]);
  });

  test("returns normalized repositories from the host GitHub service", async () => {
    const messages: SessionOutboundMessage[] = [];
    const searchRepositories = vi.fn().mockResolvedValue([
      {
        id: "R_ren",
        name: "ren",
        nameWithOwner: "acme/ren",
        description: "Development environment in your pocket",
        visibility: "public",
        updatedAt: "2026-07-15T10:00:00Z",
        cloneUrl: "git@github.com:acme/ren.git",
      },
    ]);
    const session = createSessionForTest({ messages, github: { searchRepositories } });

    await session.handleMessage({
      type: "workspace.github.search_repositories.request",
      query: "ren",
      limit: 10,
      requestId: "req-repositories",
    });

    expect(searchRepositories).toHaveBeenCalledWith({
      cwd: expect.any(String),
      query: "ren",
      limit: 10,
    });
    expect(messages).toEqual([
      {
        type: "workspace.github.search_repositories.response",
        payload: {
          status: "success",
          requestId: "req-repositories",
          repositories: [
            {
              id: "R_ren",
              name: "ren",
              nameWithOwner: "acme/ren",
              description: "Development environment in your pocket",
              visibility: "public",
              updatedAt: "2026-07-15T10:00:00Z",
              cloneUrl: "git@github.com:acme/ren.git",
            },
          ],
          available: true,
          error: null,
        },
      },
    ]);
  });

  test.each([
    {
      error: new GitHubCliMissingError(),
      expected: {
        status: "unavailable",
        requestId: "req-repositories-error",
        reason: "gh_missing",
        repositories: [],
        available: false,
        error: "GitHub CLI (gh) is not installed or not in PATH",
      },
    },
    {
      error: new GitHubAuthenticationError({ stderr: "gh auth login" }),
      expected: {
        status: "unauthenticated",
        requestId: "req-repositories-error",
        repositories: [],
        available: false,
        error: "GitHub CLI is not authenticated. Run gh auth login on the host.",
      },
    },
    {
      error: new GitHubCommandError({
        args: ["search", "repos", "ren"],
        cwd: "/tmp",
        exitCode: 1,
        stderr: "GitHub API unavailable",
      }),
      expected: {
        status: "error",
        requestId: "req-repositories-error",
        repositories: [],
        available: true,
        error: "GitHub API unavailable",
      },
    },
  ])("maps GitHub runtime failures to $expected.status", async ({ error, expected }) => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      github: { searchRepositories: vi.fn().mockRejectedValue(error) },
    });

    await session.handleMessage({
      type: "workspace.github.search_repositories.request",
      query: "ren",
      requestId: "req-repositories-error",
    });

    expect(messages).toEqual([
      {
        type: "workspace.github.search_repositories.response",
        payload: expected,
      },
    ]);
  });

  test("creates a directory and returns its normalized Project descriptor", async () => {
    const parentDirectory = realpathSync(mkdtempSync(join(tmpdir(), "ren-project-session-")));
    const directoryPath = join(parentDirectory, "new-project");
    const messages: SessionOutboundMessage[] = [];
    const projectAllocation = vi.fn(async (input) =>
      createPersistedProjectRecord({
        projectId: "prj_created_directory",
        rootPath: input.rootPath,
        kind: input.kind,
        displayName: input.displayName,
        createdAt: input.timestamp,
        updatedAt: input.timestamp,
      }),
    );
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        getOrCreateActiveByRoot: projectAllocation,
      },
      workspaceGitService: {
        getCheckout: vi.fn(async (cwd: string) => ({
          cwd,
          isGit: false as const,
          currentBranch: null,
          remoteUrl: null,
          worktreeRoot: null,
          isRenOwnedWorktree: false as const,
          mainRepoRoot: null,
        })),
      },
    });

    try {
      await session.handleMessage({
        type: "project.create_directory.request",
        parentPath: parentDirectory,
        name: "new-project",
        requestId: "req-create-directory",
      });

      expect(existsSync(directoryPath)).toBe(true);
      expect(projectAllocation).toHaveBeenCalledWith({
        rootPath: directoryPath,
        kind: "non_git",
        displayName: "new-project",
        projectKey: deriveProjectKey({
          rootPath: directoryPath,
          remoteUrl: null,
          worktreeRoot: null,
          mainRepoRoot: null,
        }),
        timestamp: expect.any(String),
      });
      expect(messages).toEqual([
        {
          type: "project.create_directory.response",
          payload: {
            requestId: "req-create-directory",
            directoryPath,
            project: {
              projectId: "prj_created_directory",
              projectDisplayName: "new-project",
              projectCustomName: null,
              projectRootPath: directoryPath,
              projectDefaultBaseBranch: null,
              projectKind: "non_git",
            },
            error: null,
            errorCode: null,
          },
        },
      ]);
    } finally {
      rmSync(parentDirectory, { recursive: true, force: true });
    }
  });

  test("rolls back the directory when Project registration fails", async () => {
    const parentDirectory = realpathSync(mkdtempSync(join(tmpdir(), "ren-project-session-")));
    const directoryPath = join(parentDirectory, "unregistered");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        getOrCreateActiveByRoot: vi.fn().mockRejectedValue(new Error("registry unavailable")),
      },
      workspaceGitService: {
        getCheckout: vi.fn(async (cwd: string) => ({
          cwd,
          isGit: false as const,
          currentBranch: null,
          remoteUrl: null,
          worktreeRoot: null,
          isRenOwnedWorktree: false as const,
          mainRepoRoot: null,
        })),
      },
    });

    try {
      await session.handleMessage({
        type: "project.create_directory.request",
        parentPath: parentDirectory,
        name: "unregistered",
        requestId: "req-registration-failure",
      });

      expect(existsSync(directoryPath)).toBe(false);
      expect(messages).toEqual([
        {
          type: "project.create_directory.response",
          payload: {
            requestId: "req-registration-failure",
            directoryPath,
            project: null,
            error: "Failed to register project: registry unavailable",
            errorCode: "registration_failed",
          },
        },
      ]);
    } finally {
      rmSync(parentDirectory, { recursive: true, force: true });
    }
  });
});

describe("file explorer binary responses", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "file-explorer-session-test-")));
    tempDirs.push(root);
    return root;
  }

  test("answers a file read with binary frames", async () => {
    const cwd = makeRoot();
    writeFileSync(join(cwd, "logo.png"), "hello");
    const messages: unknown[] = [];
    const binaryMessages: Uint8Array[] = [];
    const session = createSessionForTest({ messages, binaryMessages });

    await session.handleMessage({
      type: "file_explorer_request",
      cwd,
      path: "logo.png",
      mode: "file",
      requestId: "req-new-client",
    });

    expect(messages).toEqual([]);
    expect(binaryMessages).toHaveLength(3);

    const frames = binaryMessages.map((frame) => decodeFileTransferFrame(frame));
    expect(frames[0]).toEqual({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "req-new-client",
      metadata: {
        mime: "image/png",
        size: 5,
        encoding: "binary",
        modifiedAt: expect.any(String),
        revision: expect.any(String),
      },
      payload: new Uint8Array(),
    });
    expect(frames[1]).toEqual({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-new-client",
      payload: new TextEncoder().encode("hello"),
    });
    expect(frames[2]).toEqual({
      opcode: FileTransferOpcode.FileEnd,
      requestId: "req-new-client",
      payload: new Uint8Array(),
    });
  });
});

describe("workspace file access (behavior preservation)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeDir(prefix: string): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    tempDirs.push(dir);
    return dir;
  }

  function uploadFrame(args: Parameters<typeof encodeFileTransferFrame>[0]): FileTransferFrame {
    const frame = decodeFileTransferFrame(encodeFileTransferFrame(args));
    if (!frame) {
      throw new Error("Expected a file transfer frame");
    }
    return frame;
  }

  test("file_explorer list returns directory entries", async () => {
    const cwd = makeDir("file-access-list-");
    writeFileSync(join(cwd, "a.txt"), "alpha");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-list",
    });

    expect(messages).toHaveLength(1);
    const message = messages[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.directory).not.toBeNull();
  });

  test("file_explorer rejects an empty cwd with an error envelope", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage({
      type: "file_explorer_request",
      cwd: "   ",
      path: ".",
      mode: "list",
      requestId: "req-empty",
    });

    expect(messages).toEqual([
      {
        type: "file_explorer_response",
        payload: expect.objectContaining({
          error: "cwd is required",
          directory: null,
          requestId: "req-empty",
        }),
      },
    ]);
  });

  test("file upload round-trips bytes through binary frames", async () => {
    const renHome = makeDir("file-access-upload-");
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages, renHome });

    const source = {};
    await session.handleMessage(
      {
        type: "file.upload.request",
        fileName: "notes.txt",
        mimeType: "text/plain",
        size: 11,
        modifiedAt: "2026-05-02T00:00:00.000Z",
        requestId: "req-upload",
      },
      source,
    );
    await session.handleBinaryFrame(
      {
        kind: "file_transfer",
        frame: uploadFrame({
          opcode: FileTransferOpcode.FileBegin,
          requestId: "req-upload",
          metadata: {
            mime: "text/plain",
            size: 11,
            encoding: "binary",
            modifiedAt: "2026-05-02T00:00:00.000Z",
            fileName: "notes.txt",
          },
        }),
      },
      source,
    );
    await session.handleBinaryFrame(
      {
        kind: "file_transfer",
        frame: uploadFrame({
          opcode: FileTransferOpcode.FileChunk,
          requestId: "req-upload",
          payload: new TextEncoder().encode("hello world"),
        }),
      },
      source,
    );
    await session.handleBinaryFrame(
      {
        kind: "file_transfer",
        frame: uploadFrame({
          opcode: FileTransferOpcode.FileEnd,
          requestId: "req-upload",
        }),
      },
      source,
    );

    const response = messages.find((message) => message.type === "file.upload.response");
    if (response?.type !== "file.upload.response") {
      throw new Error("expected a file.upload.response message");
    }
    expect(response.payload.error).toBeNull();
    expect(response.payload.file?.fileName).toBe("notes.txt");
    expect(response.payload.file?.size).toBe(11);
  });
});

function createStoredAgentRecord(
  overrides: Pick<StoredAgentRecord, "id" | "cwd"> & Partial<StoredAgentRecord>,
): StoredAgentRecord {
  return {
    id: overrides.id,
    provider: overrides.provider ?? "codex",
    cwd: overrides.cwd,
    workspaceId: overrides.workspaceId,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
    lastUserMessageAt: overrides.lastUserMessageAt ?? null,
    title: overrides.title ?? null,
    labels: overrides.labels ?? {},
    lastStatus: overrides.lastStatus ?? "idle",
    lastModeId: overrides.lastModeId ?? null,
    config: overrides.config ?? null,
    runtimeInfo: overrides.runtimeInfo,
    features: overrides.features,
    lastCapabilities: overrides.lastCapabilities,
    lastAvailableModes: overrides.lastAvailableModes,
    lastCommands: overrides.lastCommands,
    persistence: overrides.persistence ?? null,
    lastError: overrides.lastError,
    lastSettledTurnId: overrides.lastSettledTurnId,
    requiresAttention: overrides.requiresAttention,
    attentionReason: overrides.attentionReason,
    attentionTimestamp: overrides.attentionTimestamp,
    internal: overrides.internal,
    launchEnv: overrides.launchEnv,
    archivedAt: overrides.archivedAt ?? null,
  };
}

describe("agent detach RPC", () => {
  test("detaches a stored subagent and emits the updated standalone agent", async () => {
    const messages: unknown[] = [];
    const childBefore = createStoredAgentRecord({
      id: "child-agent",
      cwd: "/tmp/child",
      workspaceId: "workspace-child",
      title: "Child",
      labels: {
        [PARENT_AGENT_ID_LABEL]: "parent-agent",
        topic: "handoff",
      },
    });
    const childAfter = createStoredAgentRecord({
      ...childBefore,
      updatedAt: "2026-01-01T00:00:01.000Z",
      labels: { topic: "handoff" },
    });
    const workspace = {
      workspaceId: "workspace-child",
      projectId: "project-child",
      cwd: "/tmp/child",
      kind: "worktree" as const,
      displayName: "Child workspace",
      title: null,
      branch: "child",
      baseBranch: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    };
    const project = {
      projectId: "project-child",
      rootPath: "/tmp/child",
      kind: "git" as const,
      displayName: "Project",
      customName: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    };
    let storedChild = childBefore;
    const detachAgent = vi.fn().mockImplementation(async () => {
      storedChild = childAfter;
      return {
        record: childAfter,
        live: false,
        previousParentAgentId: "parent-agent",
      };
    });
    const getAgent = vi.fn(() => null);

    const session = createSessionForTest({
      messages,
      agentManager: {
        getAgent,
        detachAgent,
      },
      agentStorage: {
        list: vi.fn().mockResolvedValue([]),
        get: vi.fn(async () => storedChild),
      },
      workspaceRegistry: {
        get: vi.fn().mockResolvedValue(workspace),
        list: vi.fn().mockResolvedValue([workspace]),
      },
      projectRegistry: {
        get: vi.fn().mockResolvedValue(project),
        list: vi.fn().mockResolvedValue([project]),
      },
    });

    await session.handleMessage({
      type: "fetch_agents_request",
      requestId: "subscribe-agents",
      subscribe: { subscriptionId: "agents-sub" },
    });
    messages.splice(0);

    await session.handleMessage({
      type: "agent.detach.request",
      agentId: childBefore.id,
      requestId: "detach-1",
    });

    expect(detachAgent).toHaveBeenCalledWith("child-agent");
    expect(messages).toContainEqual({
      type: "agent_update",
      payload: {
        kind: "upsert",
        agent: expect.objectContaining({
          id: "child-agent",
          labels: { topic: "handoff" },
          workspaceId: "workspace-child",
        }),
        project: expect.objectContaining({
          projectKey: "project-child",
          workspaceName: "Child workspace",
        }),
      },
    });
    expect(messages).toContainEqual({
      type: "agent.detach.response",
      payload: {
        requestId: "detach-1",
        agentId: "child-agent",
        accepted: true,
        error: null,
      },
    });
  });
});

function createProjectRecord(rootPath: string, archivedAt: string | null = null) {
  return {
    projectId: `project:${rootPath}`,
    rootPath,
    kind: "git" as const,
    displayName: "Project",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt,
  };
}

describe("project config RPC authorization", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeRoot(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "project-config-session-test-")));
    tempDirs.push(root);
    return root;
  }

  test("read_project_config_request accepts the same root with a trailing slash", async () => {
    const repoRoot = makeRoot();
    writeFileSync(join(repoRoot, "ren.json"), JSON.stringify({ worktree: { setup: "npm ci" } }));
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: { list: vi.fn().mockResolvedValue([createProjectRecord(repoRoot)]) },
    });

    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "read-trailing-slash-1",
      repoRoot: `${repoRoot}/`,
    });

    expect(messages).toEqual([
      {
        type: "read_project_config_response",
        payload: {
          requestId: "read-trailing-slash-1",
          repoRoot,
          ok: true,
          config: { worktree: { setup: "npm ci" } },
          revision: expect.objectContaining({
            mtimeMs: expect.any(Number),
            size: expect.any(Number),
          }),
        },
      },
    ]);
  });

  // POSIX-only: creates a directory symlink without Windows privileges.
  test.skipIf(isPlatform("win32"))(
    "read_project_config_request accepts a symlink to an active project root",
    async () => {
      const repoRoot = makeRoot();
      writeFileSync(
        join(repoRoot, "ren.json"),
        JSON.stringify({ worktree: { setup: "npm ci" } }),
      );
      const linkRoot = join(makeRoot(), "link");
      symlinkSync(repoRoot, linkRoot, "dir");
      const messages: unknown[] = [];
      const session = createSessionForTest({
        messages,
        projectRegistry: { list: vi.fn().mockResolvedValue([createProjectRecord(repoRoot)]) },
      });

      await session.handleMessage({
        type: "read_project_config_request",
        requestId: "read-symlink-1",
        repoRoot: linkRoot,
      });

      expect(messages).toEqual([
        {
          type: "read_project_config_response",
          payload: {
            requestId: "read-symlink-1",
            repoRoot,
            ok: true,
            config: { worktree: { setup: "npm ci" } },
            revision: expect.objectContaining({
              mtimeMs: expect.any(Number),
              size: expect.any(Number),
            }),
          },
        },
      ]);
    },
  );

  test("read_project_config_request rejects archived and unknown roots with project_not_found", async () => {
    const archivedRoot = makeRoot();
    const unknownRoot = makeRoot();
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        list: vi
          .fn()
          .mockResolvedValue([createProjectRecord(archivedRoot, "2026-01-02T00:00:00.000Z")]),
      },
    });

    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "archived-1",
      repoRoot: archivedRoot,
    });
    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "unknown-1",
      repoRoot: unknownRoot,
    });

    expect(messages).toEqual([
      {
        type: "read_project_config_response",
        payload: {
          requestId: "archived-1",
          repoRoot: archivedRoot,
          ok: false,
          error: { code: "project_not_found" },
        },
      },
      {
        type: "read_project_config_response",
        payload: {
          requestId: "unknown-1",
          repoRoot: unknownRoot,
          ok: false,
          error: { code: "project_not_found" },
        },
      },
    ]);
  });

  test("read_project_config_request emits raw lifecycle forms for a known project root", async () => {
    const repoRoot = makeRoot();
    writeFileSync(
      join(repoRoot, "ren.json"),
      JSON.stringify({ worktree: { setup: "npm install", teardown: ["npm run clean"] } }),
    );
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: { list: vi.fn().mockResolvedValue([createProjectRecord(repoRoot)]) },
    });

    await session.handleMessage({
      type: "read_project_config_request",
      requestId: "read-1",
      repoRoot,
    });

    expect(messages).toEqual([
      {
        type: "read_project_config_response",
        payload: {
          requestId: "read-1",
          repoRoot,
          ok: true,
          config: { worktree: { setup: "npm install", teardown: ["npm run clean"] } },
          revision: expect.objectContaining({
            mtimeMs: expect.any(Number),
            size: expect.any(Number),
          }),
        },
      },
    ]);
  });

  test("write_project_config_request emits stale and write-failed inline domain failures", async () => {
    const staleRoot = makeRoot();
    writeFileSync(join(staleRoot, "ren.json"), JSON.stringify({ worktree: { setup: "old" } }));
    const writeFailedRoot = join(makeRoot(), "not-a-directory");
    writeFileSync(writeFailedRoot, "file");
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      projectRegistry: {
        list: vi
          .fn()
          .mockResolvedValue([
            createProjectRecord(staleRoot),
            createProjectRecord(writeFailedRoot),
          ]),
      },
    });

    await session.handleMessage({
      type: "write_project_config_request",
      requestId: "stale-1",
      repoRoot: staleRoot,
      config: { worktree: { setup: "new" } },
      expectedRevision: { mtimeMs: 1, size: 1 },
    });
    await session.handleMessage({
      type: "write_project_config_request",
      requestId: "write-failed-1",
      repoRoot: writeFailedRoot,
      config: { worktree: { setup: "new" } },
      expectedRevision: null,
    });

    expect(messages).toEqual([
      {
        type: "write_project_config_response",
        payload: {
          requestId: "stale-1",
          repoRoot: staleRoot,
          ok: false,
          error: {
            code: "stale_project_config",
            currentRevision: expect.objectContaining({
              mtimeMs: expect.any(Number),
              size: expect.any(Number),
            }),
          },
        },
      },
      {
        type: "write_project_config_response",
        payload: {
          requestId: "write-failed-1",
          repoRoot: writeFailedRoot,
          ok: false,
          error: { code: "write_failed" },
        },
      },
    ]);
  });
});

describe("daemon status RPC", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeHome(): string {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "daemon-session-test-")));
    tempDirs.push(home);
    return home;
  }

  test("daemon.get_status.request reports identity, runtime config, and mapped providers", async () => {
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      renHome: makeHome(),
      serverId: "srv-test",
      daemonVersion: "9.9.9",
      daemonRuntimeConfig: { listen: "127.0.0.1:6767" },
      agentManager: {
        listProviderAvailability: vi.fn().mockResolvedValue([
          { provider: "claude", available: true },
          { provider: "codex", available: false, error: "boom" },
        ]),
      },
    });

    await session.handleMessage({ type: "daemon.get_status.request", requestId: "status-1" });

    expect(messages).toEqual([
      {
        type: "daemon.get_status.response",
        payload: {
          requestId: "status-1",
          serverId: "srv-test",
          version: "9.9.9",
          renBuild: null,
          renBuiltAt: null,
          pid: process.pid,
          nodePath: process.execPath,
          startedAt: null,
          listen: "127.0.0.1:6767",
          providers: [
            { provider: "claude", available: true, error: null },
            { provider: "codex", available: false, error: "boom" },
          ],
          terminalCleanupUnconfirmed: [],
        },
      },
    ]);
  });

  test("daemon.get_status.request reports what a terminal cleanup could not confirm gone", async () => {
    const messages: unknown[] = [];
    const renHome = makeHome();
    const unresolved = {
      pid: 4242,
      role: "terminal program" as const,
      reason: "still alive" as const,
      detail: "survived SIGKILL",
    };
    await writeTerminalCleanupRecord(renHome, {
      recordId: "closing-record",
      pid: 4241,
      bootId: null,
      createdAt: new Date().toISOString(),
      identity: { startedAt: "Thu Jan  1 00:00:00 1970", commandLine: "worker" },
      protocolVersion: 1,
      renVersion: "0.0.0-test",
      socketPath: join(renHome, "closing.sock"),
      secret: "closing-secret",
      terminals: [{ id: "t1", pid: 4242, startedAt: "Thu Jan  1 00:00:00 1970" }],
      closing: { unresolved: [unresolved] },
    });
    const session = createSessionForTest({
      messages,
      renHome,
      serverId: "srv-test",
      daemonVersion: "9.9.9",
      daemonRuntimeConfig: { listen: "127.0.0.1:6767" },
      agentManager: { listProviderAvailability: vi.fn().mockResolvedValue([]) },
    });

    await session.handleMessage({ type: "daemon.get_status.request", requestId: "status-2" });

    expect(messages).toEqual([
      expect.objectContaining({
        type: "daemon.get_status.response",
        payload: expect.objectContaining({ terminalCleanupUnconfirmed: [unresolved] }),
      }),
    ]);
  });

  test("daemon.get_status.request fails when a terminal cleanup record cannot be read", async () => {
    const messages: unknown[] = [];
    const renHome = makeHome();
    mkdirSync(terminalWorkerDirectory(renHome), { recursive: true });
    const cleanupPath = terminalCleanupRecordPath(renHome, "closing-record");
    writeFileSync(cleanupPath, "{ not json");
    const session = createSessionForTest({
      messages,
      renHome,
      serverId: "srv-test",
      daemonVersion: "9.9.9",
      daemonRuntimeConfig: { listen: "127.0.0.1:6767" },
      agentManager: { listProviderAvailability: vi.fn().mockResolvedValue([]) },
    });

    await session.handleMessage({ type: "daemon.get_status.request", requestId: "status-3" });

    expect(messages).toContainEqual(
      expect.objectContaining({
        type: "rpc_error",
        payload: expect.objectContaining({
          requestId: "status-3",
          error: expect.stringContaining(cleanupPath),
        }),
      }),
    );
    expect(messages).not.toContainEqual(
      expect.objectContaining({ type: "daemon.get_status.response" }),
    );
  });

  test("daemon.get_status.request falls back to a null/empty status when provider listing fails", async () => {
    const messages: unknown[] = [];
    const session = createSessionForTest({
      messages,
      renHome: makeHome(),
      serverId: "srv-test",
      daemonVersion: "9.9.9",
      daemonRuntimeConfig: { listen: "127.0.0.1:6767" },
      agentManager: {
        listProviderAvailability: vi.fn().mockRejectedValue(new Error("provider listing failed")),
      },
    });

    await session.handleMessage({
      type: "daemon.get_status.request",
      requestId: "status-fallback-1",
    });

    expect(messages).toEqual([
      {
        type: "daemon.get_status.response",
        payload: {
          requestId: "status-fallback-1",
          serverId: "srv-test",
          version: "9.9.9",
          renBuild: null,
          renBuiltAt: null,
          pid: process.pid,
          nodePath: process.execPath,
          startedAt: null,
          listen: null,
          providers: [],
          terminalCleanupUnconfirmed: [],
        },
      },
    ]);
  });
});

function createWorkspaceGitSnapshot(
  cwd: string,
  overrides?: {
    git?: Record<string, unknown>;
    forge?: Record<string, unknown>;
  },
) {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: null,
      currentBranch: "feature/service",
      remoteUrl: "https://github.com/acme/ren.git",
      isRenOwnedWorktree: false,
      isDirty: true,
      baseRef: "main",
      aheadBehind: { ahead: 2, behind: 1 },
      aheadOfOrigin: 2,
      behindOfOrigin: 1,
      hasRemote: true,
      diffStat: { additions: 3, deletions: 1 },
      ...overrides?.git,
    },
  };
}

function createTerminalManagerStub(options?: {
  setTerminalTitle?: TerminalManager["setTerminalTitle"];
}): TerminalManager {
  return {
    ...createTerminalManager(),
    setTerminalTitle: options?.setTerminalTitle ?? vi.fn(async () => false),
    subscribeTerminalsChanged: vi.fn(() => () => {}),
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("session provider refresh cwd routing", () => {
  test("routes no-cwd provider snapshot refreshes through settings refresh", async () => {
    const {
      manager: providerSnapshotManager,
      refreshSettingsSnapshot,
      refreshSnapshotForCwd,
    } = createProviderSnapshotManagerStub();
    const session = createSessionForTest({ providerSnapshotManager });

    await session.handleMessage({
      type: "refresh_providers_snapshot_request",
      providers: ["codex"],
      requestId: "refresh-settings",
    });

    expect(refreshSettingsSnapshot).toHaveBeenCalledWith({
      providers: ["codex"],
    });
    expect(refreshSnapshotForCwd).not.toHaveBeenCalled();
  });

  test("routes cwd provider snapshot refreshes through workspace refresh", async () => {
    const {
      manager: providerSnapshotManager,
      refreshSnapshotForCwd,
      refreshSettingsSnapshot,
    } = createProviderSnapshotManagerStub();
    const session = createSessionForTest({ providerSnapshotManager });

    await session.handleMessage({
      type: "refresh_providers_snapshot_request",
      cwd: "/tmp/workspace-refresh",
      providers: ["codex"],
      requestId: "refresh-workspace",
    });

    expect(refreshSnapshotForCwd).toHaveBeenCalledWith({
      cwd: "/tmp/workspace-refresh",
      providers: ["codex"],
    });
    expect(refreshSettingsSnapshot).not.toHaveBeenCalled();
  });

  test("get_providers_snapshot_request forwards cwd to the provider authority", async () => {
    const messages: unknown[] = [];
    const workspaceCwd = resolvePath("/tmp/session-provider-snapshot");
    const { manager: providerSnapshotManager, getSnapshot } = createProviderSnapshotManagerStub();
    const session = createSessionForTest({ messages, providerSnapshotManager });

    await session.handleMessage({
      type: "get_providers_snapshot_request",
      cwd: workspaceCwd,
      requestId: "snapshot-workspace",
    });

    expect(getSnapshot).toHaveBeenCalledWith(workspaceCwd);
  });

  test("preserves legacy model and mode list requests without cwd as global", async () => {
    const messages: unknown[] = [];
    const {
      manager: providerSnapshotManager,
      getSnapshot,
      warmUpSnapshotForCwd,
    } = createProviderSnapshotManagerStub();
    getSnapshot.mockReturnValue(
      createProviderSnapshot([
        {
          provider: "codex",
          status: "loading",
          enabled: true,
        },
      ]),
    );
    const session = createSessionForTest({ messages, providerSnapshotManager });

    await session.handleMessage({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "models-home",
    });
    await session.handleMessage({
      type: "list_provider_modes_request",
      provider: "codex",
      requestId: "modes-home",
    });

    expect(getSnapshot).toHaveBeenCalledWith(undefined);
    expect(warmUpSnapshotForCwd).toHaveBeenCalledWith({
      cwd: undefined,
      providers: ["codex"],
    });
  });

  test("legacy model list request treats disabled snapshot entries as unavailable without warming", async () => {
    const messages: unknown[] = [];
    const { manager: providerSnapshotManager, warmUpSnapshotForCwd } =
      createProviderSnapshotManagerStub();
    providerSnapshotManager.getSnapshot = vi.fn(() =>
      createProviderSnapshot([
        {
          provider: "codex",
          status: "loading",
          enabled: false,
        },
      ]),
    );
    const session = createSessionForTest({ messages, providerSnapshotManager });

    await session.handleMessage({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "models-disabled",
    });

    expect(warmUpSnapshotForCwd).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "list_provider_models_response",
      payload: {
        provider: "codex",
        error: "Provider codex is disabled",
        fetchedAt: expect.any(String),
        requestId: "models-disabled",
      },
    });
  });

  test("legacy mode list request treats disabled snapshot entries as unavailable without warming", async () => {
    const messages: unknown[] = [];
    const { manager: providerSnapshotManager, warmUpSnapshotForCwd } =
      createProviderSnapshotManagerStub();
    providerSnapshotManager.getSnapshot = vi.fn(() =>
      createProviderSnapshot([
        {
          provider: "codex",
          status: "loading",
          enabled: false,
        },
      ]),
    );
    const session = createSessionForTest({ messages, providerSnapshotManager });

    await session.handleMessage({
      type: "list_provider_modes_request",
      provider: "codex",
      requestId: "modes-disabled",
    });

    expect(warmUpSnapshotForCwd).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "list_provider_modes_response",
      payload: {
        provider: "codex",
        error: "Provider codex is disabled",
        fetchedAt: expect.any(String),
        requestId: "modes-disabled",
      },
    });
  });

  test("list_provider_models_request awaits warmup and emits ready models", async () => {
    const messages: unknown[] = [];
    const warmupDeferred = deferred<void>();
    const {
      manager: providerSnapshotManager,
      getSnapshot,
      warmUpSnapshotForCwd,
    } = createProviderSnapshotManagerStub();
    getSnapshot.mockReturnValueOnce(
      createProviderSnapshot([
        {
          provider: "codex",
          status: "loading",
          enabled: true,
        },
      ]),
    );
    getSnapshot.mockReturnValue(
      createProviderSnapshot([
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          models: [{ provider: "codex", id: "gpt-5.4", label: "GPT-5.4" }],
          modes: [],
          fetchedAt: "2026-05-28T00:00:00.000Z",
        },
      ]),
    );
    warmUpSnapshotForCwd.mockReturnValue(warmupDeferred.promise);
    const session = createSessionForTest({ messages, providerSnapshotManager });

    const responsePromise = session.handleMessage({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "models-loading-home",
    });

    expect(warmUpSnapshotForCwd).toHaveBeenCalledWith({
      cwd: undefined,
      providers: ["codex"],
    });
    warmupDeferred.resolve();
    await responsePromise;

    expect(messages).toContainEqual({
      type: "list_provider_models_response",
      payload: {
        provider: "codex",
        models: [
          {
            provider: "codex",
            id: "gpt-5.4",
            label: "GPT-5.4",
          },
        ],
        error: null,
        fetchedAt: "2026-05-28T00:00:00.000Z",
        requestId: "models-loading-home",
      },
    });
  });
});

describe("session checkout status handling", () => {
  test("returns checkout status from the workspace git service snapshot", async () => {
    const messages: unknown[] = [];
    const workspaceRuntimeStore = { ...createWorkspaceRuntimeStore(), get: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(createWorkspaceGitSnapshot("/tmp/service-worktree")),
    };
    const session = createSessionForTest({ workspaceRuntimeStore, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_status_request",
      cwd: "/tmp/service-worktree",
      requestId: "request-status",
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/service-worktree", {
      force: true,
      reason: "checkout-status-catchup",
    });
    expect(checkoutGitMocks.getCheckoutStatus).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "checkout_status_response",
      payload: {
        cwd: "/tmp/service-worktree",
        isGit: true,
        repoRoot: "/tmp/service-worktree",
        mainRepoRoot: null,
        currentBranch: "feature/service",
        isDirty: true,
        baseRef: "main",
        aheadBehind: { ahead: 2, behind: 1 },
        aheadOfOrigin: 2,
        behindOfOrigin: 1,
        upstreamRef: null,
        hasRemote: true,
        remoteUrl: "https://github.com/acme/ren.git",
        isRenOwnedWorktree: false,
        error: null,
        requestId: "request-status",
      },
    });
  });

  test("returns fresh service data on the first checkout status read for a cwd", async () => {
    const messages: unknown[] = [];
    const workspaceRuntimeStore = { ...createWorkspaceRuntimeStore(), get: vi.fn(() => null) };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(
        createWorkspaceGitSnapshot("/tmp/cold-worktree", {
          git: {
            currentBranch: "fresh-branch",
            isDirty: false,
            aheadBehind: { ahead: 4, behind: 0 },
            aheadOfOrigin: 4,
            behindOfOrigin: 0,
          },
        }),
      ),
    };
    const session = createSessionForTest({ workspaceRuntimeStore, workspaceGitService, messages });

    await session.handleMessage({
      type: "checkout_status_request",
      cwd: "/tmp/cold-worktree",
      requestId: "request-cold-status",
    });

    expect(workspaceRuntimeStore.get).not.toHaveBeenCalled();
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledTimes(1);
    expect(messages).toContainEqual({
      type: "checkout_status_response",
      payload: expect.objectContaining({
        cwd: "/tmp/cold-worktree",
        isGit: true,
        currentBranch: "fresh-branch",
        isDirty: false,
        aheadBehind: { ahead: 4, behind: 0 },
        error: null,
        requestId: "request-cold-status",
      }),
    });
  });
});

describe("session workspace descriptors", () => {
  test("fetch_workspaces_request includes project placement for a GitHub-backed workspace", async () => {
    const messages: unknown[] = [];
    const workspace = {
      workspaceId: "ws-gh",
      projectId: "prj_app",
      cwd: "/repo/app",
      kind: "local_checkout" as const,
      displayName: "app",
      branch: "app",
      archivedAt: null,
    };
    const project = {
      projectId: "prj_app",
      projectKey: "remote:github.com/acme/app",
      rootPath: "/repo/app",
      kind: "git" as const,
      displayName: "acme/app",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    };
    const session = createSessionForTest({
      workspaceRuntimeStore: {
        ...createWorkspaceRuntimeStore(),
        get: vi.fn(() =>
          createWorkspaceGitSnapshot("/repo/app", {
            git: {
              remoteUrl: "https://github.com/acme/app.git",
              currentBranch: "main",
              isRenOwnedWorktree: false,
              mainRepoRoot: null,
            },
          }),
        ),
      },
      messages,
      workspaceRegistry: { get: vi.fn(), listActive: vi.fn().mockResolvedValue([workspace]) },
      projectRegistry: {
        list: vi.fn().mockResolvedValue([project]),
        get: vi.fn().mockResolvedValue(project),
      },
      workspaceGitService: {
        getSnapshot: vi.fn(),

        registerWorkspace: vi.fn(() => () => {}),
      },
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "fetch-workspaces-gh",
    });

    expect(messages).toContainEqual({
      type: "fetch_workspaces_response",
      payload: expect.objectContaining({
        requestId: "fetch-workspaces-gh",
        entries: [
          expect.objectContaining({
            id: "ws-gh",
            projectId: "prj_app",
            project: expect.objectContaining({
              projectKey: "prj_app",
              projectName: "acme/app",
              workspaceName: "app",
              checkout: expect.objectContaining({
                cwd: "/repo/app",
                isGit: true,
                currentBranch: "app",
                remoteUrl: null,
                worktreeRoot: "/repo/app",
                isRenOwnedWorktree: false,
                mainRepoRoot: null,
              }),
            }),
          }),
        ],
      }),
    });
  });

  test("fetch_workspaces_request includes repo-root fallback placement for a workspace without remote", async () => {
    const messages: unknown[] = [];
    const workspace = {
      workspaceId: "ws-local",
      projectId: "/repo/local",
      cwd: "/repo/local",
      kind: "local_checkout" as const,
      displayName: "local",
      branch: "local",
      archivedAt: null,
    };
    const project = {
      projectId: "/repo/local",
      rootPath: "/repo/local",
      kind: "git" as const,
      displayName: "local",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    };
    const session = createSessionForTest({
      workspaceRuntimeStore: {
        ...createWorkspaceRuntimeStore(),
        get: vi.fn(() =>
          createWorkspaceGitSnapshot("/repo/local", {
            git: {
              remoteUrl: null,
              currentBranch: "main",
              isRenOwnedWorktree: false,
              mainRepoRoot: null,
            },
          }),
        ),
      },
      messages,
      workspaceRegistry: { get: vi.fn(), listActive: vi.fn().mockResolvedValue([workspace]) },
      projectRegistry: { list: vi.fn().mockResolvedValue([project]), get: vi.fn() },
      workspaceGitService: {
        getSnapshot: vi.fn(),

        registerWorkspace: vi.fn(() => () => {}),
      },
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "fetch-workspaces-local",
    });

    expect(messages).toContainEqual({
      type: "fetch_workspaces_response",
      payload: expect.objectContaining({
        requestId: "fetch-workspaces-local",
        entries: [
          expect.objectContaining({
            id: "ws-local",
            project: expect.objectContaining({
              projectKey: "/repo/local",
              projectName: "local",
              workspaceName: "local",
              checkout: expect.objectContaining({
                cwd: "/repo/local",
                isGit: true,
                currentBranch: "local",
                remoteUrl: null,
                worktreeRoot: "/repo/local",
                isRenOwnedWorktree: false,
                mainRepoRoot: null,
              }),
            }),
          }),
        ],
      }),
    });
  });

  test("reads descriptor diff stat from the workspace runtime store", async () => {
    const workspaceRuntimeStore = {
      ...createWorkspaceRuntimeStore(),
      get: vi.fn(() =>
        createWorkspaceGitSnapshot("/tmp/workspace", {
          git: { diffStat: { additions: 7, deletions: 2 } },
        }),
      ),
    };
    const workspaceGitService = {
      getSnapshot: vi.fn(),
    };
    const session = createSessionForTest({ workspaceRuntimeStore, workspaceGitService });

    const descriptor = await asSessionInternals(session).describeWorkspaceRecord(
      {
        workspaceId: "workspace-1",
        projectId: "project-1",
        cwd: "/tmp/workspace",
        kind: "checkout",
        displayName: "Workspace",
      },
      {
        projectId: "project-1",
        rootPath: "/tmp/workspace",
        displayName: "Project",
        kind: "git",
      },
    );

    expect(workspaceRuntimeStore.get).toHaveBeenCalledWith("/tmp/workspace");
    expect(workspaceGitService.getSnapshot).not.toHaveBeenCalled();
    expect(descriptor.diffStat).toEqual({ additions: 7, deletions: 2 });
  });

  test("does not cold-load git data while describing a workspace", async () => {
    const workspaceRuntimeStore = { ...createWorkspaceRuntimeStore(), get: vi.fn(() => null) };
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue(createWorkspaceGitSnapshot("/tmp/workspace")),
    };
    const session = createSessionForTest({ workspaceRuntimeStore, workspaceGitService });

    const descriptor = await asSessionInternals(session).describeWorkspaceRecordWithGitData(
      {
        workspaceId: "workspace-1",
        projectId: "project-1",
        cwd: "/tmp/workspace",
        kind: "checkout",
        displayName: "Workspace",
      },
      {
        projectId: "project-1",
        rootPath: "/tmp/workspace",
        displayName: "Project",
        kind: "git",
      },
    );

    expect(workspaceRuntimeStore.get).toHaveBeenCalledWith("/tmp/workspace");
    expect(workspaceGitService.getSnapshot).not.toHaveBeenCalled();
    expect(descriptor.diffStat).toBeNull();
    expect(descriptor.gitRuntime).toBeUndefined();
  });
});

describe("session terminal listing", () => {
  const scopedRequests = [
    {
      label: "unscoped",
      request: { type: "list_terminals_request" as const, requestId: "req-all" },
    },
    {
      label: "cwd-scoped",
      request: {
        type: "list_terminals_request" as const,
        cwd: "/work/repo",
        requestId: "req-cwd",
      },
    },
    {
      label: "workspaceId-scoped",
      request: {
        type: "list_terminals_request" as const,
        workspaceId: "ws-1",
        requestId: "req-ws",
      },
    },
  ];

  describe.each([
    {
      failure: "manager missing",
      manager: () => null,
      error: "Terminal manager not available",
    },
    {
      failure: "enumeration failed",
      manager: () => ({
        ...createTerminalManager(),
        listDirectories: () => ["/work/repo"],
        getTerminals: async () => {
          throw new Error("worker IPC timeout");
        },
      }),
      error: "worker IPC timeout",
    },
    {
      failure: "worker unavailable",
      manager: () => ({
        ...createTerminalManager(),
        getUnavailableError: () => new Error("worker unavailable"),
      }),
      error: "worker unavailable",
    },
  ])("$failure", ({ manager, error }) => {
    test.each(scopedRequests)(
      "reports a handler error for a $label request",
      async ({ request }) => {
        const messages: unknown[] = [];
        const session = createSessionForTest({ terminalManager: manager(), messages });
        await session.handleMessage(request);
        expect(messages).toContainEqual({
          type: "rpc_error",
          payload: expect.objectContaining({
            requestId: request.requestId,
            requestType: request.type,
            code: "handler_error",
            error: `Request failed: ${error}`,
          }),
        });
      },
    );
  });

  test.each(scopedRequests)(
    "returns an empty list for a healthy $label request",
    async ({ request }) => {
      const messages: unknown[] = [];
      const session = createSessionForTest({ terminalManager: createTerminalManager(), messages });
      await session.handleMessage(request);
      expect(messages).toContainEqual({
        type: "list_terminals_response",
        payload: expect.objectContaining({ requestId: request.requestId, terminals: [] }),
      });
    },
  );
});

describe("session terminal rename handling", () => {
  test("rejects an empty terminal title without calling the terminal manager", async () => {
    const messages: unknown[] = [];
    const terminalManager = createTerminalManagerStub();
    const session = createSessionForTest({ terminalManager, messages });

    await session.handleMessage({
      type: "terminal.rename.request",
      terminalId: "terminal-1",
      title: "   ",
      requestId: "request-empty-title",
    });

    expect(terminalManager.setTerminalTitle).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "terminal.rename.response",
      payload: {
        requestId: "request-empty-title",
        success: false,
        error: "Title is required",
      },
    });
  });

  test("reports when the terminal manager cannot find the terminal", async () => {
    const messages: unknown[] = [];
    const terminalManager = createTerminalManagerStub({
      setTerminalTitle: vi.fn(async () => false),
    });
    const session = createSessionForTest({ terminalManager, messages });

    await session.handleMessage({
      type: "terminal.rename.request",
      terminalId: "missing-terminal",
      title: "Renamed terminal",
      requestId: "request-missing-terminal",
    });

    expect(terminalManager.setTerminalTitle).toHaveBeenCalledWith(
      "missing-terminal",
      "Renamed terminal",
    );
    expect(messages).toContainEqual({
      type: "terminal.rename.response",
      payload: {
        requestId: "request-missing-terminal",
        success: false,
        error: "Terminal not found",
      },
    });
  });

  test("trims and sets a valid terminal title", async () => {
    const messages: unknown[] = [];
    const terminalManager = createTerminalManagerStub({
      setTerminalTitle: vi.fn(async () => true),
    });
    const session = createSessionForTest({ terminalManager, messages });

    await session.handleMessage({
      type: "terminal.rename.request",
      terminalId: "terminal-1",
      title: "  Renamed terminal  ",
      requestId: "request-title-success",
    });

    expect(terminalManager.setTerminalTitle).toHaveBeenCalledWith("terminal-1", "Renamed terminal");
    expect(messages).toContainEqual({
      type: "terminal.rename.response",
      payload: {
        requestId: "request-title-success",
        success: true,
        error: null,
      },
    });
  });
});

describe("session branch suggestions handling", () => {
  test("lists branch suggestions through the workspace git service", async () => {
    const messages: unknown[] = [];
    const branchDetails = [
      { name: "feature/service", committerDate: 10, hasLocal: true, hasRemote: false },
    ];
    const workspaceRuntimeStore = { ...createWorkspaceRuntimeStore(), get: vi.fn() };
    const workspaceGitService = {
      getSnapshot: vi.fn(),
      suggestBranchesForCwd: vi.fn().mockResolvedValue(branchDetails),
    };
    const session = createSessionForTest({ workspaceRuntimeStore, workspaceGitService, messages });

    await session.handleMessage({
      type: "branch_suggestions_request",
      cwd: "/tmp/repo",
      query: "service",
      limit: 5,
      requestId: "request-branches",
    });

    expect(workspaceGitService.suggestBranchesForCwd).toHaveBeenCalledTimes(1);
    expect(workspaceGitService.suggestBranchesForCwd).toHaveBeenCalledWith("/tmp/repo", {
      query: "service",
      limit: 5,
    });
    expect(checkoutGitMocks.listBranchSuggestions).not.toHaveBeenCalled();
    expect(messages).toContainEqual({
      type: "branch_suggestions_response",
      payload: {
        branches: ["feature/service"],
        branchDetails,
        error: null,
        requestId: "request-branches",
      },
    });
  });
});

describe("session ren-daemon worktree creation handling", () => {
  test("forces workspace git refreshes for the source repo and created worktree", async () => {
    const workspaceGitService = {
      getSnapshot: vi.fn().mockResolvedValue({}),
    };
    const session = createSessionForTest({ workspaceGitService });
    renWorktreeServiceMocks.createRenWorktree.mockResolvedValue({
      repoRoot: "/tmp/repo",
      worktree: {
        branchName: "feature/new-worktree",
        worktreePath: "/tmp/ren/worktrees/new-worktree",
      },
      workspace: {
        workspaceId: "workspace-new-worktree",
        projectId: "project-repo",
        cwd: "/tmp/ren/worktrees/new-worktree",
        kind: "worktree",
        displayName: "feature/new-worktree",
      },
      created: true,
    });

    await asSessionInternals(session).createRenWorktree({
      cwd: "/tmp/repo",
      worktreeSlug: "new-worktree",
    });

    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith("/tmp/repo", {
      force: true,
      reason: "create-worktree",
    });
    expect(workspaceGitService.getSnapshot).toHaveBeenCalledWith(
      "/tmp/ren/worktrees/new-worktree",
      {
        force: true,
        reason: "create-worktree",
      },
    );
  });
});

describe("schedule dispatch routing", () => {
  // Each schedule/* type must reach its domain handler. The injected service stub
  // is unstubbed, so every handler's own try/catch emits its domain rpc_error code.
  // handleMessage receives already-parsed messages, so these fixtures only need to
  // satisfy the TS union here — zod parsing happens upstream at the transport.
  const routingCases: Array<{ msg: SessionInboundMessage; code: string }> = [
    {
      msg: {
        type: "schedule/create",
        requestId: "rt-sched-create",
        prompt: "p",
        cadence: { type: "every", everyMs: 1000 },
        target: { type: "agent", agentId: "00000000-0000-0000-0000-000000000000" },
      },
      code: "schedule_request_failed",
    },
    { msg: { type: "schedule/list", requestId: "rt-sched-list" }, code: "schedule_request_failed" },
    {
      msg: { type: "schedule/inspect", requestId: "rt-sched-inspect", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/pause", requestId: "rt-sched-pause", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/resume", requestId: "rt-sched-resume", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/delete", requestId: "rt-sched-delete", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/run-once", requestId: "rt-sched-run-once", scheduleId: "s1" },
      code: "schedule_request_failed",
    },
    {
      msg: { type: "schedule/update", requestId: "rt-sched-update", scheduleId: "s1", name: "new" },
      code: "schedule_request_failed",
    },
  ];

  test.each(routingCases)("routes $msg.type to its domain handler", async ({ msg, code }) => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({ messages });

    await session.handleMessage(msg);

    const routed = messages
      .filter(
        (m): m is Extract<SessionOutboundMessage, { type: "rpc_error" }> => m.type === "rpc_error",
      )
      .find((m) => m.payload.requestId === msg.requestId);
    expect(routed, `${msg.type} did not route to a handler (silent no-op)`).toBeDefined();
    expect(routed?.payload.code).toBe(code);
  });
});

test("replaces a capable session's complete viewed timeline set", async () => {
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({ messages });
  session.updateClientCapabilities({ selective_agent_timeline: true });

  await session.handleMessage({
    type: "agent.timeline.set_subscription.request",
    agentIds: ["agent-b", "agent-a", "agent-a"],
    requestId: "timeline-subscription-1",
  });

  expect(messages).toEqual([
    {
      type: "agent.timeline.set_subscription.response",
      payload: {
        agentIds: ["agent-a", "agent-b"],
        requestId: "timeline-subscription-1",
      },
    },
  ]);
});

test("acknowledges a timeline subscription only to its socket source", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const session = createSessionForTest({ messages, targetedMessages });
  const capableSocket = {};
  session.updateClientCapabilities({ selective_agent_timeline: true }, capableSocket);

  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["agent-a"],
      requestId: "timeline-subscription-targeted",
    },
    capableSocket,
  );

  expect(messages).toEqual([]);
  expect(targetedMessages).toEqual([
    {
      source: capableSocket,
      message: {
        type: "agent.timeline.set_subscription.response",
        payload: {
          agentIds: ["agent-a"],
          requestId: "timeline-subscription-targeted",
          subscriptionId: expect.any(String),
        },
      },
    },
  ]);
});

test("unions viewed timelines across socket sources and removes detached sources", async () => {
  const messages: SessionOutboundMessage[] = [];
  const agentEventListeners: Array<(event: AgentManagerEvent) => void> = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: (id: string) => ({ id, internal: false }),
      subscribe: vi.fn((listener: (event: AgentManagerEvent) => void) => {
        agentEventListeners.push(listener);
        return () => {};
      }),
    },
  });
  session.updateClientCapabilities({ selective_agent_timeline: true });
  const firstSocket = {};
  const secondSocket = {};
  session.updateClientCapabilities({ selective_agent_timeline: true }, firstSocket);
  session.updateClientCapabilities({ selective_agent_timeline: true }, secondSocket);

  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["agent-a"],
      requestId: "timeline-subscription-a",
    },
    firstSocket,
  );
  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["agent-b"],
      requestId: "timeline-subscription-b",
    },
    secondSocket,
  );
  messages.length = 0;

  if (agentEventListeners.length === 0) throw new Error("Agent event listener was not installed");
  const forward = (event: AgentManagerEvent) => {
    for (const listener of agentEventListeners) listener(event);
  };
  forward({
    type: "agent_stream",
    agentId: "agent-a",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-a", text: "A" },
    },
  });
  forward({
    type: "agent_stream",
    agentId: "agent-b",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-b", text: "B" },
    },
  });
  expect(messages.filter((message) => message.type === "agent_stream")).toHaveLength(2);

  const legacySocket = {};
  session.updateClientCapabilities(null, legacySocket);
  expect(session.supportsForSource(CLIENT_CAPS.selectiveAgentTimeline, legacySocket)).toBe(false);
  expect(session.supportsForSource(CLIENT_CAPS.selectiveAgentTimeline, firstSocket)).toBe(true);
  messages.length = 0;
  forward({
    type: "agent_stream",
    agentId: "agent-not-viewed",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-legacy", text: "legacy" },
    },
  });
  expect(messages.some((message) => message.type === "agent_stream")).toBe(true);

  session.clearAgentTimelineSubscription(legacySocket);

  session.clearAgentTimelineSubscription(firstSocket);
  messages.length = 0;
  forward({
    type: "agent_stream",
    agentId: "agent-a",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-a-2", text: "detached A" },
    },
  });
  forward({
    type: "agent_stream",
    agentId: "agent-b",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-b-2", text: "retained B" },
    },
  });
  expect(
    messages.flatMap((message) =>
      message.type === "agent_stream" ? [message.payload.agentId] : [],
    ),
  ).toEqual(["agent-b"]);
});

test("keeps selective delivery scoped per socket when a retained session also has a legacy socket", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const agentEventListeners: Array<(event: AgentManagerEvent) => void> = [];
  const session = createSessionForTest({
    messages,
    targetedMessages,
    agentManager: {
      getAgent: (id: string) => ({ id, internal: false }),
      subscribe: vi.fn((listener: (event: AgentManagerEvent) => void) => {
        agentEventListeners.push(listener);
        return () => {};
      }),
    },
  });
  const legacySocket = {};
  const selectiveSocket = {};
  session.updateClientCapabilities(null, legacySocket);
  session.updateClientCapabilities({ selective_agent_timeline: true }, selectiveSocket);
  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      agentIds: ["viewed-agent"],
      requestId: "timeline-subscription-selective",
    },
    selectiveSocket,
  );
  targetedMessages.length = 0;

  const listener = agentEventListeners[0];
  if (!listener) throw new Error("Agent event listener was not installed");
  listener({
    type: "agent_stream",
    agentId: "not-viewed-agent",
    event: {
      type: "timeline",
      provider: "mock",
      item: { type: "assistant_message", messageId: "message-global", text: "global" },
    },
  });

  expect(messages).toEqual([]);
  expect(targetedMessages).toEqual([
    {
      source: legacySocket,
      message: expect.objectContaining({
        type: "agent_stream",
        payload: expect.objectContaining({ agentId: "not-viewed-agent" }),
      }),
    },
  ]);
});

test("sends project updates only to capable sockets in a retained session", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const session = createSessionForTest({ messages, targetedMessages });
  const legacySocket = {};
  const capableSocket = {};
  session.updateClientCapabilities(null, legacySocket);
  session.updateClientCapabilities({ [CLIENT_CAPS.projectUpdates]: true }, capableSocket);

  await session.emitProjectUpdate({
    kind: "upsert",
    project: createPersistedProjectRecord({
      projectId: "project-capable-socket",
      rootPath: "/tmp/project-capable-socket",
      kind: "git",
      displayName: "project-capable-socket",
      createdAt: "2026-07-17T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
    }),
  });

  expect(messages).toEqual([]);
  expect(targetedMessages).toEqual([
    {
      source: capableSocket,
      message: expect.objectContaining({
        type: "project.update",
        payload: expect.objectContaining({ kind: "upsert" }),
      }),
    },
  ]);
});

test("project.list returns every active project descriptor", async () => {
  const messages: SessionOutboundMessage[] = [];
  const active = createPersistedProjectRecord({
    projectId: "project-active",
    projectKey: "remote:github.com/acme/app",
    rootPath: "/tmp/project-active",
    kind: "git",
    displayName: "acme/app",
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:00:00.000Z",
  });
  const archived = createPersistedProjectRecord({
    projectId: "project-archived",
    rootPath: "/tmp/project-archived",
    kind: "non_git",
    displayName: "archived",
    createdAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:00:00.000Z",
    archivedAt: "2026-07-18T00:00:00.000Z",
  });
  const session = createSessionForTest({
    messages,
    projectRegistry: { list: vi.fn().mockResolvedValue([active, archived]) },
  });

  await session.handleMessage({ type: "project.list.request", requestId: "projects-1" });

  expect(messages).toEqual([
    {
      type: "project.list.response",
      payload: {
        requestId: "projects-1",
        projects: [
          {
            projectId: "project-active",
            projectKey: "remote:github.com/acme/app",
            projectDisplayName: "acme/app",
            projectCustomName: null,
            projectRootPath: "/tmp/project-active",
            projectDefaultBaseBranch: null,
            projectKind: "git",
          },
        ],
      },
    },
  ]);
});

describe("agent config setters", () => {
  function liveAgentManager(overrides: { [K in keyof SessionOptions["agentManager"]]?: unknown }): {
    [K in keyof SessionOptions["agentManager"]]?: unknown;
  } {
    return {
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      getAgent: vi.fn(() => ({ id: "agent-1" })),
      waitForProviderSwitchUnlessAborted: vi.fn(async () => undefined),
      ...overrides,
    };
  }

  test("set_agent_mode_request: success emits accepted response carrying the notice", async () => {
    const messages: SessionOutboundMessage[] = [];
    const notice = { type: "info", message: "Switched to plan mode" } as const;
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({ applyAgentConfig: vi.fn().mockResolvedValue(notice) }),
    });

    await session.handleMessage({
      type: "set_agent_mode_request",
      agentId: "agent-1",
      modeId: "plan",
      requestId: "req-mode-ok",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_mode_response",
        payload: {
          requestId: "req-mode-ok",
          agentId: "agent-1",
          accepted: true,
          error: null,
          notice,
        },
      },
    ]);
  });

  test("set_agent_mode_request: failure emits the rejected response", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        applyAgentConfig: vi.fn().mockRejectedValue(new Error("mode boom")),
      }),
    });

    await session.handleMessage({
      type: "set_agent_mode_request",
      agentId: "agent-1",
      modeId: "plan",
      requestId: "req-mode-err",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_mode_response",
        payload: {
          requestId: "req-mode-err",
          agentId: "agent-1",
          accepted: false,
          error: "mode boom",
        },
      },
    ]);
  });

  test("set_agent_model_request: success emits accepted response with no notice", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({ applyAgentConfig: vi.fn().mockResolvedValue(null) }),
    });

    await session.handleMessage({
      type: "set_agent_model_request",
      agentId: "agent-1",
      modelId: "claude-opus-4-8",
      requestId: "req-model-ok",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_model_response",
        payload: { requestId: "req-model-ok", agentId: "agent-1", accepted: true, error: null },
      },
    ]);
  });

  test("set_agent_model_request: failure emits the rejected response", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        applyAgentConfig: vi.fn().mockRejectedValue(new Error("model boom")),
      }),
    });

    await session.handleMessage({
      type: "set_agent_model_request",
      agentId: "agent-1",
      modelId: "claude-opus-4-8",
      requestId: "req-model-err",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_model_response",
        payload: {
          requestId: "req-model-err",
          agentId: "agent-1",
          accepted: false,
          error: "model boom",
        },
      },
    ]);
  });

  test("set_agent_thinking_request: success emits accepted response carrying the notice", async () => {
    const messages: SessionOutboundMessage[] = [];
    const notice = { type: "warning", message: "Thinking budget reduced" } as const;
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({ applyAgentConfig: vi.fn().mockResolvedValue(notice) }),
    });

    await session.handleMessage({
      type: "set_agent_thinking_request",
      agentId: "agent-1",
      thinkingOptionId: "high",
      requestId: "req-thinking-ok",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_thinking_response",
        payload: {
          requestId: "req-thinking-ok",
          agentId: "agent-1",
          accepted: true,
          error: null,
          notice,
        },
      },
    ]);
  });

  test("set_agent_thinking_request: failure emits the rejected response", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentManager: liveAgentManager({
        applyAgentConfig: vi.fn().mockRejectedValue(new Error("thinking boom")),
      }),
    });

    await session.handleMessage({
      type: "set_agent_thinking_request",
      agentId: "agent-1",
      thinkingOptionId: "high",
      requestId: "req-thinking-err",
    });

    expect(messages).toEqual([
      {
        type: "set_agent_thinking_response",
        payload: {
          requestId: "req-thinking-err",
          agentId: "agent-1",
          accepted: false,
          error: "thinking boom",
        },
      },
    ]);
  });
});

test("provider snapshots follow client capability updates", async () => {
  const messages: SessionOutboundMessage[] = [];
  const { manager } = createProviderSnapshotManagerStub();
  manager.getSnapshot = () =>
    createProviderSnapshot([
      {
        provider: "codex",
        status: "ready",
        enabled: true,
        modes: [{ id: "default", label: "Default", icon: "Sparkles" }],
      },
      { provider: "plugin-provider", status: "ready", enabled: true },
    ]);
  const session = createSessionForTest({ messages, providerSnapshotManager: manager });
  const source = {};
  session.updateClientCapabilities(null, source);
  const read = async () => {
    messages.length = 0;
    await session.handleMessage(
      {
        type: "get_providers_snapshot_request",
        requestId: "visibility",
      },
      source,
    );
    return findByType(messages, "get_providers_snapshot_response")!.payload;
  };
  const initial = await read();
  expect(initial.entries.map((entry) => entry.provider)).toEqual([
    "codex",
    "plugin-provider",
  ]);
  expect(initial.entries[0]!.modes![0]!.icon).toBe("ShieldCheck");
  session.updateClientCapabilities(
    {
      [CLIENT_CAPS.customModeIcons]: true,
      [CLIENT_CAPS.providerSnapshotReferences]: true,
    },
    source,
  );
  const iconsOnly = await read();
  expect(iconsOnly.entries[0]!.modes![0]!.icon).toBe("Sparkles");
  expect(iconsOnly.snapshotHash).toBeUndefined();
  session.updateClientCapabilities(
    {
      [CLIENT_CAPS.compactProviderSnapshots]: true,
      [CLIENT_CAPS.providerSnapshotReferences]: true,
    },
    source,
  );
  const references = await read();
  expect(references.entries).toEqual([]);
  expect(references.compactSnapshot!.entries.map((entry) => entry.provider)).toEqual([
    "codex",
    "plugin-provider",
  ]);
  expect(references.compactSnapshot!.entries[0]!.modes![0]!.icon).toBe("ShieldCheck");
});

test("a failing direct source observes fire-and-forget file replies without unhandled rejections", async () => {
  const root = mkdtempSync(join(tmpdir(), "session-send-failure-"));
  writeFileSync(join(root, "readme.txt"), "source reply");
  let attempts = 0;
  const unhandled: unknown[] = [];
  const collect = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", collect);
  const session = createSessionForTest({
    sendToSource: async () => {
      attempts++;
      throw new Error("Physical source closed during send");
    },
  });
  try {
    const source = {};
    session.updateClientCapabilities(null, source);
    await session.handleMessage(
      {
        type: "file_explorer_request",
        requestId: "direct-file",
        cwd: root,
        path: ".",
        mode: "list",
      },
      source,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(attempts).toBeGreaterThan(0);
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", collect);
    await session.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

test("answers an agent background work list request", async () => {
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    permissions: ["workspace.read", "workspace.write"],
    agentManager: {
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      getAgent: vi.fn(() => ({ id: "agent-a" })),
      getAgentBackgroundWorkSummary: () => ({ count: 1 }),
      listAgentBackgroundWork: vi.fn(() => [
        {
          id: "bash-1",
          kind: "shell",
          description: "sleep 20",
          canStop: true,
          stopToken: "provider-token",
          startedAt: "2026-10-06T10:00:00.000Z",
        },
      ]),
    },
  });

  await session.handleMessage({
    type: "agent.background_work.list.request",
    agentId: "agent-a",
    requestId: "list-1",
  });

  expect(messages).toContainEqual({
    type: "agent.background_work.list.response",
    payload: {
      requestId: "list-1",
      agentId: "agent-a",
      items: [
        {
          id: "bash-1",
          kind: "shell",
          description: "sleep 20",
          canStop: true,
          stopToken: "provider-token",
          startedAt: "2026-10-06T10:00:00.000Z",
        },
      ],
      error: null,
    },
  });
});

const heartbeatBackgroundWork = {
  id: "heartbeat:heartbeat-a",
  kind: "heartbeat",
  description: "Check progress",
  startedAt: "2026-10-06T10:00:00.000Z",
  canStop: true,
  stopToken: "heartbeat-token",
};

const changeRequestBackgroundWork = {
  id: "daemon:change-request-watch:https://github.com/owner/repo/pull/42",
  kind: "monitor",
  description: "owner/repo #42",
  startedAt: heartbeatBackgroundWork.startedAt,
  canStop: true,
  stopToken: "watch-token",
};

test.each([
  { permissions: ["workspace.read"], canStop: false },
  { permissions: ["workspace.read", "automation.manage"], canStop: false },
  { permissions: ["workspace.read", "workspace.write"], canStop: false },
  { permissions: ["workspace.read", "workspace.write", "automation.manage"], canStop: true },
] satisfies Array<{ permissions: DaemonPermission[]; canStop: boolean }>)(
  "filters dormant daemon controls for $permissions on list and update",
  async ({ permissions, canStop }) => {
    const messages: SessionOutboundMessage[] = [];
    const inventory = [heartbeatBackgroundWork, changeRequestBackgroundWork];
    let listener: ((event: AgentManagerEvent) => void) | undefined;
    const record = createStoredAgentRecord({ id: "agent-a", cwd: "/tmp/repo" });
    const session = createSessionForTest({
      messages,
      permissions,
      agentManager: {
        getAgent: () => undefined,
        getAgentBackgroundWorkSummary: () => ({ count: inventory.length }),
        listAgentBackgroundWork: () => inventory,
        subscribe: (callback: (event: AgentManagerEvent) => void) => {
          listener = callback;
          return () => {};
        },
      },
      agentStorage: { get: async () => record },
    });
    await session.handleMessage({
      type: "session.events.set_subscription.request",
      requestId: "subscribe-heartbeat",
      events: ["agent.background_work.update"],
    });
    await session.handleMessage({
      type: "agent.background_work.list.request",
      requestId: "list-heartbeat",
      agentId: record.id,
    });
    if (!listener) throw new Error("Agent event listener was not installed");
    listener({
      type: "background_work",
      agentId: record.id,
      items: inventory,
    });

    const items = canStop
      ? inventory
      : inventory.map(({ canStop: _canStop, stopToken: _token, ...item }) => item);
    expect(findByType(messages, "agent.background_work.list.response")?.payload).toEqual({
      requestId: "list-heartbeat",
      agentId: record.id,
      items,
      error: null,
    });
    await expect
      .poll(() => findByType(messages, "agent.background_work.update")?.payload)
      .toEqual({ agentId: record.id, items });

    await session.cleanup();
  },
);

test("publishes the current dormant inventory when an older update waits on storage", async () => {
  const messages: SessionOutboundMessage[] = [];
  const record = createStoredAgentRecord({ id: "agent-a", cwd: "/tmp/repo" });
  const pendingRecord = deferred<StoredAgentRecord>();
  let firstRead = true;
  let listener: ((event: AgentManagerEvent) => void) | undefined;
  let items = [heartbeatBackgroundWork];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: () => null,
      getAgentBackgroundWorkSummary: () => (items.length ? { count: items.length } : undefined),
      listAgentBackgroundWork: () => items,
      subscribe: (callback: (event: AgentManagerEvent) => void) => {
        listener = callback;
        return () => {};
      },
    },
    agentStorage: {
      get: async () => {
        if (!firstRead) return record;
        firstRead = false;
        return pendingRecord.promise;
      },
    },
  });
  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "subscribe-delayed-inventory",
    events: ["agent.background_work.update"],
  });

  if (!listener) throw new Error("Agent event listener was not installed");
  listener({ type: "background_work", agentId: record.id, items });
  items = [];
  listener({ type: "background_work", agentId: record.id, items });
  await expect
    .poll(() => findByType(messages, "agent.background_work.update")?.payload.items)
    .toEqual([]);

  pendingRecord.resolve(record);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const updates = messages.filter((message) => message.type === "agent.background_work.update");
  expect(updates.every((message) => message.payload.items.length === 0)).toBe(true);
  await session.cleanup();
});

test("passes the automation grant to the dormant background work stop operation", async () => {
  const messages: SessionOutboundMessage[] = [];
  const stops: Parameters<SessionOptions["agentManager"]["stopAgentBackgroundWork"]>[0][] = [];
  const record = createStoredAgentRecord({ id: "agent-a", cwd: "/tmp/repo" });
  const session = createSessionForTest({
    messages,
    permissions: ["workspace.read", "automation.manage"],
    agentManager: {
      getAgent: () => undefined,
      stopAgentBackgroundWork: async (
        request: Parameters<SessionOptions["agentManager"]["stopAgentBackgroundWork"]>[0],
      ) => {
        stops.push(request);
      },
    },
    agentStorage: { get: async () => record },
  });
  const request = {
    type: "agent.background_work.stop.request",
    requestId: "stop-heartbeat",
    agentId: record.id,
    itemId: heartbeatBackgroundWork.id,
    stopToken: heartbeatBackgroundWork.stopToken,
  } as const;
  await session.handleMessage({ ...request, requestId: "stop-heartbeat-read-only" });
  expect(findByType(messages, "rpc_error")?.payload.code).toBe("access_denied");
  session.setPermissions(["workspace.read", "workspace.write"]);
  await session.handleMessage(request);
  session.setPermissions(["workspace.read", "workspace.write", "automation.manage"]);
  await session.handleMessage({ ...request, requestId: "stop-heartbeat-owner" });

  const { agentId, itemId, stopToken } = request;
  expect(stops).toEqual([
    { agentId, itemId, stopToken, canManageAutomation: false },
    { agentId, itemId, stopToken, canManageAutomation: true },
  ]);
  expect(findByType(messages, "agent.background_work.stop.response")?.payload.error).toBeNull();
  await session.cleanup();
});

function createStoredAgentSessionFixture(options: {
  records: StoredAgentRecord[];
  workspaceId: string;
  projectId: string;
  displayName?: string;
  projectName?: string;
  agentManager?: SessionForTestOptions["agentManager"];
}) {
  const { records, workspaceId, projectId } = options;
  const first = records[0];
  const messages: SessionOutboundMessage[] = [];
  const storedById = new Map(records.map((record) => [record.id, record]));
  const workspace = createPersistedWorkspaceRecord({
    workspaceId,
    projectId,
    cwd: first.cwd,
    kind: "directory",
    displayName: options.displayName ?? "Workspace",
    createdAt: first.createdAt,
    updatedAt: first.updatedAt,
  });
  const project = createPersistedProjectRecord({
    projectId: workspace.projectId,
    rootPath: workspace.cwd,
    kind: "non_git",
    displayName: options.projectName ?? "Project",
    createdAt: first.createdAt,
    updatedAt: first.updatedAt,
  });
  const providers = createProviderSnapshotManagerStub();
  providers.listRegisteredProviderIds.mockReturnValue([
    ...new Set(records.map((record) => record.provider)),
  ]);
  const session = createSessionForTest({
    messages,
    providerSnapshotManager: providers.manager,
    permissions: ["workspace.read"],
    agentManager: {
      getAgent: () => undefined,
      ...options.agentManager,
    },
    agentStorage: {
      get: async (agentId: string) => storedById.get(agentId) ?? null,
      listAll: async () => [...storedById.values()],
      // Tests here ask for agents by their full ID.
      listIdsByPrefix: async (agentId: string) => (storedById.has(agentId) ? [agentId] : []),
    },
    workspaceRegistry: { get: async () => workspace },
    projectRegistry: { get: async () => project },
  });
  return { messages, session };
}

test("projects dormant heartbeat counts in directory snapshots and live updates", async () => {
  let listener: ((event: AgentManagerEvent) => void) | undefined;
  let count = 1;
  const record = createStoredAgentRecord({
    id: "agent-a",
    workspaceId: "workspace-a",
    cwd: "/tmp/repo",
  });
  const { messages, session } = createStoredAgentSessionFixture({
    records: [record],
    workspaceId: "workspace-a",
    projectId: "project-a",
    agentManager: {
      getAgentBackgroundWorkSummary: () => (count ? { count } : undefined),
      subscribe: (callback: (event: AgentManagerEvent) => void) => {
        listener = callback;
        return () => {};
      },
    },
  });

  await session.handleMessage({
    type: "fetch_agents_request",
    requestId: "list-heartbeat-agents",
    subscribe: { subscriptionId: "heartbeat-agents" },
  });
  expect(findByType(messages, "fetch_agents_response")?.payload.entries).toMatchObject([
    { agent: { id: record.id, backgroundWork: { count: 1 } } },
  ]);

  if (!listener) throw new Error("Agent event listener was not installed");
  count = 0;
  listener({ type: "background_work", agentId: record.id, items: [] });
  await expect
    .poll(() => findByType(messages, "agent_update")?.payload)
    .toMatchObject({
      kind: "upsert",
      agent: { id: record.id },
    });
  const update = findByType(messages, "agent_update")?.payload;
  expect(update?.kind === "upsert" && update.agent.backgroundWork).toBeUndefined();
  await session.cleanup();
});

test("projects a stored thread's Rewind from the agent manager's stored capabilities", async () => {
  const messages: SessionOutboundMessage[] = [];
  const record = createStoredAgentRecord({
    id: "agent-a",
    provider: "claude",
    persistence: { provider: "claude", sessionId: "session-a" },
    workspaceId: "workspace-a",
    cwd: "/tmp/repo",
  });
  const workspace = createPersistedWorkspaceRecord({
    workspaceId: "workspace-a",
    projectId: "project-a",
    cwd: record.cwd,
    kind: "directory",
    displayName: "Workspace",
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
  const project = createPersistedProjectRecord({
    projectId: workspace.projectId,
    rootPath: workspace.cwd,
    kind: "non_git",
    displayName: "Project",
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
  const providers = createProviderSnapshotManagerStub();
  providers.listRegisteredProviderIds.mockReturnValue([record.provider]);
  const resolveCapabilitiesFor = vi.fn(() => ({
    supportsStreaming: false,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: true,
    supportsRewindConversation: true,
    supportsRewindFiles: true,
    supportsRewindBoth: true,
  }));
  const session = createSessionForTest({
    messages,
    providerSnapshotManager: providers.manager,
    permissions: ["workspace.read"],
    agentManager: { getAgent: () => undefined, resolveCapabilitiesFor },
    agentStorage: { get: async () => record, listAll: async () => [record] },
    workspaceRegistry: { get: vi.fn(async () => workspace) },
    projectRegistry: { get: async () => project },
  });

  await session.handleMessage({ type: "fetch_agents_request", requestId: "list-rewind-agents" });

  expect(findByType(messages, "fetch_agents_response")?.payload.entries).toMatchObject([
    {
      agent: {
        id: record.id,
        capabilities: {
          supportsRewindConversation: true,
          supportsRewindFiles: true,
          supportsRewindBoth: true,
        },
      },
    },
  ]);
  expect(resolveCapabilitiesFor).toHaveBeenCalledWith(record.provider, {});
  await session.cleanup();
});

test("returns an empty background work inventory for a stored agent without loading it", async () => {
  const messages: SessionOutboundMessage[] = [];
  const loadAgentFromRecord = vi.fn();
  const createAgent = vi.fn();
  const listAgentBackgroundWork = vi.fn(() => []);
  const session = createSessionForTest({
    messages,
    agentManager: {
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      getAgent: () => undefined,
      getRegisteredProviderIds: vi.fn(() => ["claude"]),
      loadAgentFromRecord,
      createAgent,
      listAgentBackgroundWork,
    },
    agentStorage: {
      get: vi.fn().mockResolvedValue(
        createStoredAgentRecord({
          id: "agent-a",
          cwd: "/tmp/repo",
          provider: "claude",
          persistence: { provider: "claude", sessionId: "session-a" },
        }),
      ),
    },
  });

  await session.handleMessage({
    type: "agent.background_work.list.request",
    agentId: "agent-a",
    requestId: "list-stored",
  });

  expect(messages).toContainEqual({
    type: "agent.background_work.list.response",
    payload: {
      requestId: "list-stored",
      agentId: "agent-a",
      items: [],
      error: null,
    },
  });
  expect(loadAgentFromRecord).not.toHaveBeenCalled();
  expect(createAgent).not.toHaveBeenCalled();
  expect(listAgentBackgroundWork).not.toHaveBeenCalled();
});

test.each(["live", "dormant"] as const)(
  "returns an empty background work inventory for a %s agent after daemon background work clears",
  async (mode) => {
    const messages: SessionOutboundMessage[] = [];
    const store = new AgentBackgroundWorkStore();
    store.setDaemonBackgroundWork({
      agentId: "agent-a",
      namespace: "heartbeat",
      id: "heartbeat-a",
      kind: "heartbeat",
      description: "Check progress",
      startedAt: "2026-10-06T10:00:00.000Z",
      countsAsRunning: false,
      stop: async () => {},
    });
    const listAgentBackgroundWork = vi.fn((agentId: string) => store.list(agentId));
    const record =
      mode === "dormant"
        ? createStoredAgentRecord({ id: "agent-a", cwd: "/tmp/repo" })
        : undefined;
    const session = createSessionForTest({
      messages,
      permissions: ["workspace.read", "workspace.write", "automation.manage"],
      agentManager: {
        getAgent: () => (mode === "live" ? { id: "agent-a" } : undefined),
        getAgentBackgroundWorkSummary: (agentId: string) => store.summary(agentId),
        listAgentBackgroundWork,
      },
      agentStorage: { get: async () => record },
    });

    await session.handleMessage({
      type: "agent.background_work.list.request",
      agentId: "agent-a",
      requestId: "list-before-clear",
    });

    expect(messages).toContainEqual({
      type: "agent.background_work.list.response",
      payload: {
        requestId: "list-before-clear",
        agentId: "agent-a",
        items: [
          expect.objectContaining({
            id: "heartbeat:heartbeat-a",
            kind: "heartbeat",
            description: "Check progress",
            canStop: true,
          }),
        ],
        error: null,
      },
    });
    expect(listAgentBackgroundWork).toHaveBeenCalledTimes(1);

    store.removeDaemonBackgroundWork({
      agentId: "agent-a",
      namespace: "heartbeat",
      id: "heartbeat-a",
    });
    expect(store.summary("agent-a")).toBeUndefined();

    await session.handleMessage({
      type: "agent.background_work.list.request",
      agentId: "agent-a",
      requestId: "list-after-clear",
    });

    expect(messages).toContainEqual({
      type: "agent.background_work.list.response",
      payload: {
        requestId: "list-after-clear",
        agentId: "agent-a",
        items: [],
        error: null,
      },
    });
    expect(listAgentBackgroundWork).toHaveBeenCalledTimes(1);
    await session.cleanup();
  },
);

describe("resume_agent_request for a thread that is already active", () => {
  const handle = { provider: "claude", sessionId: "session-a" };
  const overrides = { model: "opus" };

  function setup(options: { loaded: boolean }) {
    const messages: SessionOutboundMessage[] = [];
    const record = createStoredAgentRecord({
      id: "agent-a",
      cwd: "/tmp/repo",
      provider: "claude",
      persistence: handle,
    });
    const agents = new Map<string, ManagedAgent>();
    const open = (id: string) => {
      const agent = {
        id,
        provider: "claude",
        cwd: record.cwd,
        lifecycle: "idle",
        createdAt: new Date(record.createdAt),
        updatedAt: new Date(record.updatedAt),
        lastUserMessageAt: null,
        config: { provider: "claude", cwd: record.cwd },
        capabilities: {},
        currentModeId: null,
        availableModes: [],
        pendingPermissions: new Map(),
        persistence: handle,
        labels: {},
        attention: { requiresAttention: false },
      } as unknown as ManagedAgent;
      agents.set(id, agent);
      return agent;
    };
    if (options.loaded) open(record.id);
    const reloadAgentSession = vi.fn(async (id: string) => agents.get(id));
    const session = createSessionForTest({
      messages,
      agentManager: {
        getAgent: (id: string) => agents.get(id) ?? null,
        getRegisteredProviderIds: () => ["claude"],
        waitForAgentClose: async () => {},
        reconcilePendingProviderSwitch: async () => {},
        loadAgentFromRecord: async (id: string) => open(id),
        ensureInteractiveSession: async (id: string) => agents.get(id)!,
        resumeAgentFromPersistence: async (_handle: unknown, _overrides: unknown, id?: string) =>
          open(id ?? `duplicate-${agents.size}`),
        reloadAgentSession,
        unarchiveSnapshot: async () => false,
        describeTimeline: async () => ({ size: 0 }),
      },
      agentStorage: {
        get: async (id: string) => (id === record.id ? record : null),
        listByProviderSession: async () => [record],
      },
    });
    const resume = async (requestOverrides?: typeof overrides) => {
      messages.length = 0;
      await session.handleMessage({
        type: "resume_agent_request",
        requestId: "resume-a",
        handle,
        agentId: record.id,
        ...(requestOverrides ? { overrides: requestOverrides } : {}),
      });
      const status = findByType(messages, "status")?.payload;
      return status && "agentId" in status ? status.agentId : messages;
    };
    return { session, agents, resume, reloadAgentSession };
  }

  test.each([
    { name: "loaded", loaded: true },
    { name: "stored but not loaded", loaded: false },
  ])("returns the $name thread each time it is asked for by id", async ({ loaded }) => {
    const { session, agents, resume, reloadAgentSession } = setup({ loaded });

    expect([await resume(), await resume()]).toEqual(["agent-a", "agent-a"]);
    expect([...agents.keys()]).toEqual(["agent-a"]);
    expect(reloadAgentSession).not.toHaveBeenCalled();
    await session.cleanup();
  });

  test("applies overrides to the thread itself", async () => {
    const { session, agents, resume, reloadAgentSession } = setup({ loaded: true });

    expect(await resume(overrides)).toBe("agent-a");
    expect([...agents.keys()]).toEqual(["agent-a"]);
    expect(reloadAgentSession).toHaveBeenCalledWith("agent-a", overrides, {
      caller: expect.objectContaining({
        account: expect.objectContaining({ id: "owner" }),
        origin: expect.objectContaining({ transport: "local_ipc" }),
      }),
    });
    await session.cleanup();
  });
});

test.each([
  {
    name: "an archived agent",
    record: createStoredAgentRecord({
      id: "agent-a",
      cwd: "/tmp/repo",
      archivedAt: "2026-10-06T10:00:00.000Z",
    }),
    error: "Agent is archived: agent-a",
  },
  { name: "an unknown agent", record: undefined, error: "Unknown agent 'agent-a'" },
  {
    name: "an internal agent",
    record: createStoredAgentRecord({ id: "agent-a", cwd: "/tmp/repo", internal: true }),
    error: "Unknown agent 'agent-a'",
  },
])("rejects background work control and updates for $name that is not loaded", async (scenario) => {
  const messages: SessionOutboundMessage[] = [];
  let listener: ((event: AgentManagerEvent) => void) | undefined;
  const session = createSessionForTest({
    messages,
    agentManager: {
      waitForAgentClose: vi.fn().mockResolvedValue(undefined),
      getAgent: () => undefined,
      getRegisteredProviderIds: vi.fn(() => ["codex"]),
      loadAgentFromRecord: vi.fn(),
      createAgent: vi.fn(),
      subscribe: (callback: (event: AgentManagerEvent) => void) => {
        listener = callback;
        return () => {};
      },
    },
    agentStorage: { get: vi.fn().mockResolvedValue(scenario.record) },
  });

  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "subscribe-background-work",
    events: ["agent.background_work.update"],
  });
  await session.handleMessage({
    type: "agent.background_work.list.request",
    agentId: "agent-a",
    requestId: "list-rejected",
  });

  await session.handleMessage({
    type: "agent.background_work.stop.request",
    requestId: "stop-rejected",
    agentId: "agent-a",
    itemId: heartbeatBackgroundWork.id,
    stopToken: heartbeatBackgroundWork.stopToken,
  });
  if (!listener) throw new Error("Agent event listener was not installed");
  listener({ type: "background_work", agentId: "agent-a", items: [heartbeatBackgroundWork] });
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(messages).toContainEqual({
    type: "agent.background_work.list.response",
    payload: { requestId: "list-rejected", agentId: "agent-a", items: [], error: scenario.error },
  });
  expect(findByType(messages, "agent.background_work.stop.response")?.payload.error).toBe(
    scenario.error,
  );
  expect(findByType(messages, "agent.background_work.update")).toBeUndefined();
  await session.cleanup();
});

test("never pushes background work to an old app", async () => {
  const messages: SessionOutboundMessage[] = [];
  const targetedMessages: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const agentEventListeners: Array<(event: AgentManagerEvent) => void> = [];
  const session = createSessionForTest({
    messages,
    targetedMessages,
    agentManager: {
      getAgent: vi.fn(() => undefined),
      subscribe: vi.fn((listener: (event: AgentManagerEvent) => void) => {
        agentEventListeners.push(listener);
        return () => {};
      }),
    },
    agentStorage: { get: async () => createStoredAgentRecord({ id: "agent-a", cwd: "/tmp/repo" }) },
  });
  // provider_subagents makes subagent updates flow to this legacy socket, so the
  // manager listener is installed for it.
  const legacySocket = {};
  session.updateClientCapabilities({ provider_subagents: true }, legacySocket);
  const listener = agentEventListeners[0];
  if (!listener) throw new Error("Agent event listener was not installed");

  listener({
    type: "background_work",
    agentId: "agent-a",
    items: [
      { id: "bash-1", kind: "shell", description: null, startedAt: "2026-10-06T10:00:00.000Z" },
    ],
  });

  await new Promise<void>((resolve) => setImmediate(resolve));
  const pushed = [...messages, ...targetedMessages.map((entry) => entry.message)];
  expect(pushed.some((message) => message.type === "agent.background_work.update")).toBe(false);
});

test("pushes background work only to clients that subscribed to it", async () => {
  const messages: SessionOutboundMessage[] = [];
  const agentEventListeners: Array<(event: AgentManagerEvent) => void> = [];
  const event: AgentManagerEvent = {
    type: "background_work",
    agentId: "agent-a",
    items: [
      { id: "bash-1", kind: "shell", description: null, startedAt: "2026-10-06T10:00:00.000Z" },
    ],
  };
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: vi.fn(() => undefined),
      getAgentBackgroundWorkSummary: () => ({ count: event.items.length }),
      listAgentBackgroundWork: () => event.items,
      subscribe: vi.fn((listener: (event: AgentManagerEvent) => void) => {
        agentEventListeners.push(listener);
        return () => {};
      }),
    },
    agentStorage: { get: async () => createStoredAgentRecord({ id: "agent-a", cwd: "/tmp/repo" }) },
  });
  const forward = () => {
    for (const listener of agentEventListeners) listener(event);
  };

  // Subscribe to an unrelated event so the manager listener is installed, then prove
  // a client that did not ask for background work never receives it.
  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "events-1",
    events: ["agent.provider_subagents.update"],
  });
  if (agentEventListeners.length === 0) throw new Error("Agent event listener was not installed");
  forward();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(messages.some((message) => message.type === "agent.background_work.update")).toBe(false);

  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "events-2",
    events: ["agent.background_work.update"],
  });
  messages.length = 0;

  forward();

  await expect
    .poll(() => messages)
    .toContainEqual(
      expect.objectContaining({
        type: "agent.background_work.update",
        payload: expect.objectContaining({ agentId: "agent-a", items: event.items }),
      }),
    );
});

test("streams provider subagent rows with the row each one updates", async () => {
  const messages: SessionOutboundMessage[] = [];
  let listener: ((event: AgentManagerEvent) => void) | undefined;
  const session = createSessionForTest({
    messages,
    clientCapabilities: { [CLIENT_CAPS.projectedSubagentTimeline]: true },
    agentManager: {
      getAgent: () => null,
      subscribe: (callback: (event: AgentManagerEvent) => void) => {
        listener = callback;
        return () => {};
      },
    },
  });
  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "subscribe-subagents",
    events: ["agent.provider_subagents.update"],
  });
  messages.length = 0;
  if (!listener) throw new Error("Agent event listener was not installed");
  const item = { type: "assistant_message" as const, text: "chunk", messageId: "reply" };
  for (const seq of [4, 6]) {
    listener({
      type: "provider_subagent",
      event: {
        type: "timeline",
        parentAgentId: "agent-a",
        subagentId: "child-1",
        provider: "codex",
        row: { seq, item, timestamp: "2026-10-06T10:00:00.000Z" },
        seqStart: 4,
        epoch: "epoch-1",
      },
    });
  }

  const row = {
    kind: "timeline",
    parentAgentId: "agent-a",
    subagentId: "child-1",
    provider: "codex",
    item,
    timestamp: "2026-10-06T10:00:00.000Z",
    epoch: "epoch-1",
  };
  await vi.waitFor(() =>
    expect(
      messages.map(
        (message) => message.type === "agent.provider_subagents.update" && message.payload,
      ),
    ).toEqual([
      expect.objectContaining({ ...row, seq: 4, seqStart: 4 }),
      expect.objectContaining({ ...row, seq: 6, seqStart: 4 }),
    ]),
  );
});

test("does not publish internal agents' background work to subscribed clients", async () => {
  const messages: SessionOutboundMessage[] = [];
  let listener: ((event: AgentManagerEvent) => void) | undefined;
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: () => ({ id: "internal-agent", internal: true }) as never,
      subscribe: (callback: (event: AgentManagerEvent) => void) => {
        listener = callback;
        return () => {};
      },
    },
  });
  await session.handleMessage({
    type: "session.events.set_subscription.request",
    requestId: "subscribe-internal-background",
    events: ["agent.background_work.update"],
  });
  messages.length = 0;
  if (!listener) throw new Error("Agent event listener was not installed");
  listener({
    type: "background_work",
    agentId: "internal-agent",
    items: [
      { id: "work", kind: "shell", description: "private", startedAt: "2026-10-06T10:00:00.000Z" },
    ],
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(messages.some((message) => message.type === "agent.background_work.update")).toBe(false);
});

test("deduplicates repeated command names in list_commands_response for drafts", async () => {
  const duplicateCommands = [
    {
      name: "goal",
      description: "Run until goal is finished",
      argumentHint: "",
      kind: "command" as const,
    },
    {
      name: "plan",
      description: "Plan carefully before executing a task.",
      argumentHint: "",
      kind: "command" as const,
    },
    {
      name: "plan",
      description: "Local plan skill description",
      argumentHint: "",
      kind: "skill" as const,
    },
  ];
  const expected = [duplicateCommands[0], duplicateCommands[1]];

  const draftMessages: SessionOutboundMessage[] = [];
  const draftSession = createSessionForTest({
    messages: draftMessages,
    agentManager: {
      waitForAgentClose: async () => undefined,
      reconcilePendingProviderSwitch: async () => undefined,
      getAgent: () => undefined,
      listDraftCommands: async () => duplicateCommands,
    },
    agentStorage: { get: async () => null },
  });
  await draftSession.handleMessage({
    type: "list_commands_request",
    agentId: "draft-1",
    requestId: "req-draft",
    draftConfig: { provider: "antigravity", cwd: "/tmp/repo" },
  });
  expect(findByType(draftMessages, "list_commands_response")).toMatchObject({
    payload: {
      agentId: "draft-1",
      requestId: "req-draft",
      error: null,
      commands: expected,
    },
  });
});

test("list_commands_request answers for the draft with or without an agent id", async () => {
  const drafted: unknown[] = [];
  const messages: SessionOutboundMessage[] = [];
  const review = { name: "review", description: "", argumentHint: "", kind: "command" as const };
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: (() => ({ id: "agent-1", provider: "claude" })) as never,
      listDraftCommands: async (config) => {
        drafted.push(config);
        return [review];
      },
    },
    agentStorage: { get: async () => null },
  });
  const draftConfig = { provider: "codex", cwd: "/tmp/repo", providerOptions: { web: true } };
  await session.handleMessage({ type: "list_commands_request", requestId: "alone", draftConfig });
  await session.handleMessage({
    type: "list_commands_request",
    agentId: "agent-1",
    requestId: "beside-agent",
    draftConfig,
  });
  await session.handleMessage({ type: "list_commands_request", requestId: "neither" });

  expect(messages.map((message) => "payload" in message && message.payload)).toEqual([
    { requestId: "alone", commands: [review], error: null },
    { agentId: "agent-1", requestId: "beside-agent", commands: [review], error: null },
    {
      requestId: "neither",
      commands: [],
      error: "Listing commands needs an agentId or a draftConfig",
    },
  ]);
  expect(drafted).toEqual([draftConfig, draftConfig]);
});

test("path.inspect.request answers for a directory and refuses daemon state", async () => {
  const root = mkdtempSync(join(tmpdir(), "ren-path-inspect-"));
  const renHome = join(root, "ren-home");
  mkdirSync(renHome);
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    renHome,
    permissions: ["workspace.read"],
    workspaceGitService: {
      getCheckout: vi.fn(async (cwd: string) => ({
        cwd,
        isGit: true as const,
        currentBranch: "trunk",
        remoteUrl: null,
        worktreeRoot: cwd,
        isRenOwnedWorktree: false as const,
        mainRepoRoot: null,
      })),
    },
  });
  try {
    await session.handleMessage({ type: "path.inspect.request", path: root, requestId: "open" });
    await session.handleMessage({
      type: "path.inspect.request",
      path: renHome,
      requestId: "daemon",
    });
    expect(messages).toEqual([
      {
        type: "path.inspect.response",
        payload: {
          requestId: "open",
          path: root,
          exists: true,
          isDirectory: true,
          isGit: true,
          branch: "trunk",
          repoRoot: root,
          error: null,
        },
      },
      {
        type: "path.inspect.response",
        payload: expect.objectContaining({
          requestId: "daemon",
          exists: false,
          error: "Access to ren daemon state is not allowed",
        }),
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lists commands for a stored agent without resuming its provider session", async () => {
  const commands = [
    {
      name: "goal",
      description: "Run until goal is finished",
      argumentHint: "",
      kind: "command" as const,
    },
  ];
  const record = createStoredAgentRecord({
    id: "idle-agent",
    cwd: "/tmp/repo",
    provider: "claude",
    config: { model: "claude-haiku-5-5", modeId: "default" },
    persistence: { provider: "claude", sessionId: "session-idle" },
  });
  const loadAgentFromRecord = vi.fn(async () => ({
    id: "idle-agent",
    session: { listCommands: async () => commands },
  }));
  const listDraftCommands = vi.fn(async () => commands);
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      waitForAgentClose: async () => undefined,
      getAgent: () => undefined,
      getRegisteredProviderIds: () => ["claude"],
      reconcilePendingProviderSwitch: async () => undefined,
      loadAgentFromRecord,
      listDraftCommands,
    },
    agentStorage: { get: async () => record },
  });

  await session.handleMessage({
    type: "list_commands_request",
    agentId: "idle-agent",
    requestId: "req-idle",
  });

  expect(findByType(messages, "list_commands_response")).toMatchObject({
    payload: { agentId: "idle-agent", requestId: "req-idle", error: null, commands },
  });
  expect(loadAgentFromRecord).not.toHaveBeenCalled();
  expect(listDraftCommands).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "claude", cwd: "/tmp/repo", model: "claude-haiku-5-5" }),
  );
});

test("resumes a stored agent to list commands when its record names no model", async () => {
  const commands = [
    {
      name: "goal",
      description: "Run until goal is finished",
      argumentHint: "",
      kind: "command" as const,
    },
  ];
  const record = createStoredAgentRecord({
    id: "imported-agent",
    cwd: "/tmp/repo",
    provider: "claude",
    persistence: { provider: "claude", sessionId: "session-imported" },
  });
  const listDraftCommands = vi.fn(async () => []);
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      waitForAgentClose: async () => undefined,
      getAgent: () => undefined,
      getRegisteredProviderIds: () => ["claude"],
      reconcilePendingProviderSwitch: async () => undefined,
      queryLiveAgentCommands: async (_id, options) =>
        options?.upgradeHistory ? { kind: "commands", commands } : { kind: "unavailable" },
      loadAgentFromRecord: async () =>
        ({ id: "imported-agent", session: { listCommands: async () => commands } }) as never,
      listDraftCommands,
    },
    agentStorage: { get: async () => record },
  });

  await session.handleMessage({
    type: "list_commands_request",
    agentId: "imported-agent",
    requestId: "req-imported",
  });

  expect(findByType(messages, "list_commands_response")).toMatchObject({
    payload: { agentId: "imported-agent", error: null, commands },
  });
  expect(listDraftCommands).not.toHaveBeenCalled();
});

test("lists commands from the record repaired after a crash mid provider switch", async () => {
  const commands = [
    {
      name: "goal",
      description: "Goal",
      argumentHint: "",
      kind: "command" as const,
    },
  ];
  let record = createStoredAgentRecord({
    id: "switch-agent",
    cwd: "/tmp/repo",
    provider: "claude",
    config: { model: "claude-haiku-5-5", modeId: "default" },
    persistence: { provider: "claude", sessionId: "session-switch" },
  });
  const repaired = createStoredAgentRecord({
    id: "switch-agent",
    cwd: "/tmp/repo",
    provider: "codex",
    config: { model: "gpt-5", modeId: "default" },
    persistence: { provider: "codex", sessionId: "session-switch" },
  });
  const listDraftCommands = vi.fn(async () => commands);
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      waitForAgentClose: async () => undefined,
      getAgent: () => undefined,
      getRegisteredProviderIds: () => ["claude", "codex"],
      reconcilePendingProviderSwitch: async () => {
        record = repaired;
      },
      listDraftCommands,
    },
    agentStorage: { get: async () => record },
  });

  await session.handleMessage({
    type: "list_commands_request",
    agentId: "switch-agent",
    requestId: "req-switch",
  });

  expect(listDraftCommands).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "codex", model: "gpt-5" }),
  );
});

test("resumes a stored agent to list commands when its record carries a launch env", async () => {
  const commands = [
    {
      name: "goal",
      description: "Goal",
      argumentHint: "",
      kind: "command" as const,
    },
  ];
  const record = createStoredAgentRecord({
    id: "env-agent",
    cwd: "/tmp/repo",
    provider: "claude",
    config: { model: "claude-haiku-5-5", modeId: "default" },
    persistence: { provider: "claude", sessionId: "session-env" },
    launchEnv: { CLAUDE_CONFIG_DIR: "/tmp/cfg" },
  });
  const listDraftCommands = vi.fn(async () => []);
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      waitForAgentClose: async () => undefined,
      getAgent: () => undefined,
      getRegisteredProviderIds: () => ["claude"],
      reconcilePendingProviderSwitch: async () => undefined,
      queryLiveAgentCommands: async (_id, options) =>
        options?.upgradeHistory ? { kind: "commands", commands } : { kind: "unavailable" },
      loadAgentFromRecord: async () =>
        ({
          id: "env-agent",
          session: { listCommands: async () => commands },
        }) as never,
      listDraftCommands,
    },
    agentStorage: { get: async () => record },
  });

  await session.handleMessage({
    type: "list_commands_request",
    agentId: "env-agent",
    requestId: "req-env",
  });

  expect(findByType(messages, "list_commands_response")).toMatchObject({
    payload: { agentId: "env-agent", error: null, commands },
  });
  expect(listDraftCommands).not.toHaveBeenCalled();
});

async function createRealSessionCommandsHarness(options?: {
  onBeforeClose?: () => Promise<void>;
  timelineBackend?: DeferredTimelineBackend;
}) {
  const [
    { randomUUID },
    { createTestLogger },
    { AgentManager },
    { TestAgentStorage },
    { AgentTimeline },
    { createTestAgentClient },
    { seedCommittedProviderSwitch },
  ] = await Promise.all([
    import("node:crypto"),
    import("../test-utils/test-logger.js"),
    import("./agent/agent-manager.js"),
    import("./test-utils/agent-storage.js"),
    import("./agent/timeline/index.js"),
    import("./test-utils/fake-agent-client.js"),
    import("./agent/test-utils/agent-loading.js"),
  ]);
  const workdir = mkdtempSync(join(tmpdir(), "session-commands-e2e-"));
  const logger = createTestLogger();
  const storage = new TestAgentStorage(join(workdir, "agents"), logger);
  const timeline = new AgentTimeline(options?.timelineBackend);
  const claudeCommands = [
    { name: "plan", description: "Plan", argumentHint: "", kind: "command" as const },
  ];
  const codexCommands = [
    {
      name: "codex-only",
      description: "Codex command",
      argumentHint: "",
      kind: "command" as const,
    },
  ];

  function createCommandsClient(
    provider: "claude" | "codex" | "opencode",
    commands: typeof claudeCommands | "unsupported",
  ) {
    let resumes = 0;
    let listCalls = 0;
    const client = createTestAgentClient(provider, {
      commands,
      beforeResumeSession: async () => {
        resumes += 1;
      },
      closeSession: options?.onBeforeClose,
      onListCommands: ({ resumePurpose }) => {
        if (resumePurpose === "history") {
          throw new Error("listCommands must never run on a history-only session");
        }
        listCalls += 1;
      },
    });
    return {
      client,
      getResumes: () => resumes,
      getListCalls: () => listCalls,
    };
  }

  const claude = createCommandsClient("claude", claudeCommands);
  const codex = createCommandsClient("codex", codexCommands);
  const opencode = createCommandsClient("opencode", "unsupported");
  const manager = new AgentManager({
    clients: { claude: claude.client, codex: codex.client, opencode: opencode.client },
    registry: storage,
    timeline,
    logger,
  });
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    realAgentManager: manager,
    realAgentStorage: storage,
  });
  const cleanup = async () => {
    for (const agent of manager.listAgents()) {
      await manager.closeAgent(agent.id).catch(() => undefined);
    }
    rmSync(workdir, { recursive: true, force: true });
  };
  return {
    randomUUID,
    workdir,
    storage,
    timeline,
    manager,
    session,
    messages,
    claude,
    codex,
    opencode,
    claudeCommands,
    codexCommands,
    seedCommittedProviderSwitch,
    cleanup,
  };
}

test("legacy pre-upgrade record wakes once through real manager and storage and serves persisted commands thereafter", async () => {
  const h = await createRealSessionCommandsHarness();
  try {
    const legacyId = h.randomUUID();
    await h.storage.upsert(
      createStoredAgentRecord({
        id: legacyId,
        cwd: h.workdir,
        provider: "claude",
        lastStatus: "closed",
        persistence: { provider: "claude", sessionId: "session-legacy-real" },
      }),
    );
    await h.session.handleMessage({
      type: "list_commands_request",
      agentId: legacyId,
      requestId: "req-legacy-real-1",
    });
    expect(h.claude.getResumes()).toBe(1);
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-legacy-real-1",
      ),
    ).toMatchObject({ payload: { commands: h.claudeCommands, error: null } });
    expect((await h.storage.get(legacyId))?.lastCommands).toEqual(h.claudeCommands);
    await h.manager.closeAgent(legacyId);
    await h.session.handleMessage({
      type: "list_commands_request",
      agentId: legacyId,
      requestId: "req-legacy-real-2",
    });
    expect(h.claude.getResumes()).toBe(1);
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-legacy-real-2",
      ),
    ).toMatchObject({ payload: { commands: h.claudeCommands, error: null } });
  } finally {
    await h.cleanup();
  }
});

test("unsupported provider persists null on first request and returns empty list with zero wake afterwards", async () => {
  const h = await createRealSessionCommandsHarness();
  try {
    const unsupportedId = h.randomUUID();
    await h.storage.upsert(
      createStoredAgentRecord({
        id: unsupportedId,
        cwd: h.workdir,
        provider: "opencode",
        lastStatus: "closed",
        persistence: { provider: "opencode", sessionId: "session-unsupported-real" },
      }),
    );
    await h.session.handleMessage({
      type: "list_commands_request",
      agentId: unsupportedId,
      requestId: "req-unsup-1",
    });
    expect(h.opencode.getResumes()).toBe(1);
    expect((await h.storage.get(unsupportedId))?.lastCommands).toBeNull();
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-unsup-1",
      ),
    ).toMatchObject({
      payload: { commands: [], error: "Agent does not support listing commands" },
    });
    await h.manager.closeAgent(unsupportedId);
    await h.session.handleMessage({
      type: "list_commands_request",
      agentId: unsupportedId,
      requestId: "req-unsup-2",
    });
    expect(h.opencode.getResumes()).toBe(1);
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-unsup-2",
      ),
    ).toMatchObject({ payload: { commands: [], error: null } });
  } finally {
    await h.cleanup();
  }
});

test("reload and resume report the stored row count without reading the whole history", async () => {
  const backend = new DeferredTimelineBackend();
  const h = await createRealSessionCommandsHarness({ timelineBackend: backend });
  try {
    const agent = await h.manager.createAgent(
      { provider: "claude", cwd: h.workdir },
      h.randomUUID(),
      { workspaceId: undefined },
    );
    await h.manager.runAgent(agent.id, "Say hello", { clientMessageId: "hello" });
    const stored = await h.manager.fetchTimeline(agent.id, { limit: 0 });
    expect(stored.rows).toHaveLength(2);
    const persistence = h.manager.getAgent(agent.id)!.persistence!;
    const readsBefore = backend.fullHistoryReads;

    await h.session.handleMessage({
      type: "refresh_agent_request",
      agentId: agent.id,
      requestId: "req-reload",
    });
    await h.session.handleMessage({
      type: "resume_agent_request",
      handle: persistence,
      requestId: "req-resume",
    });

    const replies = h.messages.flatMap((message) =>
      message.type === "status" ? [message.payload] : [],
    );
    expect(replies).toMatchObject([
      { status: "agent_refreshed", requestId: "req-reload", timelineSize: 2 },
      // Resume by handle opens a new agent holding the fake provider's replay.
      { status: "agent_resumed", requestId: "req-resume", timelineSize: 1 },
    ]);
    expect(backend.fullHistoryReads).toBe(readsBefore);
  } finally {
    await h.cleanup();
  }
});

test("committed provider switch crash reconciles before trusting stored commands", async () => {
  const h = await createRealSessionCommandsHarness();
  try {
    const switchedId = h.randomUUID();
    await h.storage.upsert(
      createStoredAgentRecord({
        id: switchedId,
        cwd: h.workdir,
        provider: "claude",
        lastStatus: "closed",
        persistence: { provider: "claude", sessionId: "session-claude-old" },
        lastCommands: h.claudeCommands,
      }),
    );
    await h.seedCommittedProviderSwitch({
      timeline: h.timeline,
      agentId: switchedId,
      messageId: "msg-switch-crash-cmd",
      fromProvider: "claude",
      fromSessionId: "session-claude-old",
      toProvider: "codex",
      toSessionId: "session-codex-new",
      toModeId: "auto",
    });
    await h.session.handleMessage({
      type: "list_commands_request",
      agentId: switchedId,
      requestId: "req-switch-crash",
    });
    expect(h.codex.getResumes()).toBe(1);
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-switch-crash",
      ),
    ).toMatchObject({ payload: { commands: h.codexCommands, error: null } });
    expect((await h.storage.get(switchedId))?.provider).toBe("codex");
    expect((await h.storage.get(switchedId))?.lastCommands).toEqual(h.codexCommands);
  } finally {
    await h.cleanup();
  }
});

test("legacy resident history-only session upgrades to interactive before listing commands", async () => {
  const h = await createRealSessionCommandsHarness();
  try {
    const historyId = h.randomUUID();
    const historyCwd = join(h.workdir, "missing-then-restored");
    await h.storage.upsert(
      createStoredAgentRecord({
        id: historyId,
        cwd: historyCwd,
        provider: "claude",
        lastStatus: "closed",
        persistence: { provider: "claude", sessionId: "session-history-upgrade" },
      }),
    );
    await h.manager.resumeAgentFromPersistence(
      { provider: "claude", sessionId: "session-history-upgrade" },
      { cwd: historyCwd },
      historyId,
      undefined,
      { purpose: "history" },
    );
    mkdirSync(historyCwd, { recursive: true });
    const listCallsBefore = h.claude.getListCalls();
    const resumesBefore = h.claude.getResumes();
    await h.session.handleMessage({
      type: "list_commands_request",
      agentId: historyId,
      requestId: "req-history-upgrade",
    });
    expect(h.claude.getResumes()).toBe(resumesBefore + 1);
    expect(h.claude.getListCalls()).toBe(listCallsBefore + 1);
    expect((await h.storage.get(historyId))?.lastCommands).toEqual(h.claudeCommands);
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-history-upgrade",
      ),
    ).toMatchObject({ payload: { commands: h.claudeCommands, error: null } });
  } finally {
    await h.cleanup();
  }
});

test("serves resident history-only session from persisted lastCommands without waking or calling listCommands", async () => {
  const h = await createRealSessionCommandsHarness();
  try {
    const historyId = h.randomUUID();
    const historyCwd = join(h.workdir, "missing-history-dir");
    const persistedCommands = [
      ...h.claudeCommands,
      { name: "plan", description: "Duplicate", argumentHint: "", kind: "command" as const },
    ];
    await h.storage.upsert(
      createStoredAgentRecord({
        id: historyId,
        cwd: historyCwd,
        provider: "claude",
        lastStatus: "closed",
        persistence: { provider: "claude", sessionId: "session-history-cached" },
        lastCommands: persistedCommands,
      }),
    );
    await h.manager.resumeAgentFromPersistence(
      { provider: "claude", sessionId: "session-history-cached" },
      { cwd: historyCwd },
      historyId,
      undefined,
      { purpose: "history" },
    );
    const listCallsBefore = h.claude.getListCalls();
    const resumesBefore = h.claude.getResumes();
    await h.session.handleMessage({
      type: "list_commands_request",
      agentId: historyId,
      requestId: "req-history-cached",
    });
    expect(h.claude.getListCalls()).toBe(listCallsBefore);
    expect(h.claude.getResumes()).toBe(resumesBefore);
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-history-cached",
      ),
    ).toMatchObject({ payload: { commands: h.claudeCommands, error: null } });
  } finally {
    await h.cleanup();
  }
});

test("list_commands_request during an in-flight close falls back to persisted commands instead of throwing", async () => {
  const closeEntered = deferred<void>();
  const closeGate = deferred<void>();
  const h = await createRealSessionCommandsHarness({
    onBeforeClose: async () => {
      closeEntered.resolve();
      await closeGate.promise;
    },
  });
  try {
    const created = await h.manager.createAgent({ provider: "claude", cwd: h.workdir }, undefined, {
      workspaceId: undefined,
    });
    expect(await h.manager.queryLiveAgentCommands(created.id)).toEqual({
      kind: "commands",
      commands: h.claudeCommands,
    });
    const listCallsBeforeClose = h.claude.getListCalls();
    const closePromise = h.manager.closeAgent(created.id);
    await closeEntered.promise;

    const listPromise = h.session.handleMessage({
      type: "list_commands_request",
      agentId: created.id,
      requestId: "req-during-close",
    });
    closeGate.resolve();
    await Promise.all([closePromise, listPromise]);

    expect(h.claude.getListCalls()).toBe(listCallsBeforeClose);
    expect(h.claude.getResumes()).toBe(0);
    expect(
      h.messages.find(
        (m) => m.type === "list_commands_response" && m.payload.requestId === "req-during-close",
      ),
    ).toMatchObject({ payload: { commands: h.claudeCommands, error: null } });
  } finally {
    closeGate.resolve();
    await h.cleanup();
  }
});

test("archived agent returns empty commands with zero wake even with lastCommands undefined", async () => {
  const record = createStoredAgentRecord({
    id: "archived-commands-agent",
    cwd: "/tmp/repo",
    provider: "claude",
    archivedAt: "2026-01-01T00:00:00.000Z",
    persistence: { provider: "claude", sessionId: "session-archived" },
  });
  const loadAgentFromRecord = vi.fn();
  const queryLiveAgentCommands = vi.fn(async () => ({
    kind: "commands" as const,
    commands: [{ name: "should-not-run", description: "Nope", argumentHint: "" }],
  }));
  const messages: SessionOutboundMessage[] = [];
  const session = createSessionForTest({
    messages,
    agentManager: {
      getAgent: () => undefined,
      getRegisteredProviderIds: () => ["claude"],
      queryLiveAgentCommands,
      loadAgentFromRecord,
    },
    agentStorage: { get: async () => record },
  });

  await session.handleMessage({
    type: "list_commands_request",
    agentId: "archived-commands-agent",
    requestId: "req-archived",
  });

  expect(findByType(messages, "list_commands_response")).toMatchObject({
    payload: {
      agentId: "archived-commands-agent",
      requestId: "req-archived",
      commands: [],
      error: "Agent not found: archived-commands-agent",
    },
  });
  expect(queryLiveAgentCommands).not.toHaveBeenCalled();
  expect(loadAgentFromRecord).not.toHaveBeenCalled();
});

test("a chat whose row is stored before the subscribe answer is told it is behind", async () => {
  const backend = new ObservedHeadBackend();
  const { workdir, manager, session, messages, cleanup } = await createRealSessionCommandsHarness({
    timelineBackend: backend,
  });
  onTestFinished(cleanup);
  const source = {};
  session.updateClientCapabilities(
    { [CLIENT_CAPS.ownedSubscriptions]: true, [CLIENT_CAPS.selectiveAgentTimeline]: true },
    source,
  );
  const cursors: Record<string, { epoch: string; seq: number }> = {};
  for (let index = 0; index < 2; index += 1) {
    const agent = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {});
    const { epoch, seq } = await manager.appendTimelineItem(agent.id, {
      type: "assistant_message",
      text: "Already on screen",
    });
    cursors[agent.id] = { epoch, seq };
  }
  messages.length = 0;

  // The second chat is being compared when the first, already compared, stores a row.
  const compared: string[] = [];
  backend.beforeHead = async (agentId) => {
    compared.push(agentId);
    if (compared.length !== 2) return;
    await manager.appendTimelineItem(compared[0], {
      type: "assistant_message",
      text: "Stored before the answer",
    });
  };
  await session.handleMessage(
    {
      type: "agent.timeline.set_subscription.request",
      requestId: "subscribe",
      agentIds: Object.keys(cursors),
      cursors,
    },
    source,
  );

  const [missed, unchanged] = compared;
  const delivered = messages.filter(
    (message) =>
      message.type === "agent_stream" ||
      message.type === "agent.timeline.set_subscription.response",
  );
  // The client learns the subscription's ID from the answer, so it drops the row sent before it.
  expect(delivered).toEqual([
    expect.objectContaining({
      type: "agent_stream",
      payload: expect.objectContaining({ agentId: missed, seq: cursors[missed].seq + 1 }),
    }),
    expect.objectContaining({
      type: "agent.timeline.set_subscription.response",
      payload: expect.objectContaining({
        timelines: { [missed]: "behind", [unchanged]: "current" },
        agents: { [unchanged]: expect.objectContaining({ id: unchanged }) },
      }),
    }),
  ]);
});

/** Runs a callback before each read of a chat's position. */
class ObservedHeadBackend extends DeferredTimelineBackend {
  beforeHead: (agentId: string) => Promise<void> = async () => {};
  override async head(scope: TimelineScope): Promise<TimelineHead | null> {
    await this.beforeHead(scope.agentId);
    return super.head(scope);
  }
}

describe("non-agent activeTurnBehavior queue in Session", () => {
  test("queues behind a running turn, preserves title/mode/attachments/dedup, and dispatches unwrapped", async () => {
    const receiptDir = mkdtempSync(join(tmpdir(), "ren-session-queue-"));
    let running = true;
    const listeners = new Set<(id: string) => void>();
    const dispatched: Array<{
      prompt: unknown;
      sessionMode?: string;
      clearPendingPermissions: boolean;
      idleOnly: boolean;
    }> = [];
    const setTitles: Array<[string, string]> = [];
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => running,
      canSteer: () => true,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dispatch: async (request) => {
        dispatched.push({
          prompt: request.prompt,
          sessionMode: request.sessionMode,
          clearPendingPermissions: request.clearPendingPermissions,
          idleOnly: request.idleOnly,
        });
        return "turn_started";
      },
      onError: (error) => {
        throw error;
      },
    });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentMessages,
      messageReceipts: createTestMessageReceipts(receiptDir),
      renHome: receiptDir,
      agentManager: {
        waitForAgentClose: async () => undefined,
        getAgent: (id: string) =>
          id === "agent-1"
            ? ({
                id: "agent-1",
                status: running ? "running" : "idle",
                config: { title: null },
              } as never)
            : undefined,
        setTitle: async (id: string, title: string) => {
          setTitles.push([id, title]);
        },
      },
      agentStorage: {
        get: async (id: string) =>
          id === "agent-1"
            ? ({ id: "agent-1", title: null, lastUserMessageAt: null } as never)
            : null,
      },
    });

    try {
      await session.handleMessage({
        type: "send_agent_message_request",
        requestId: "req-1",
        agentId: "agent-1",
        text: "Approve decision D4",
        messageId: "msg-d4",
        sessionMode: "plan",
        activeTurnBehavior: "queue",
        images: [{ data: "aW1n", mimeType: "image/png" }],
      });

      expect(findByType(messages, "send_agent_message_response")).toMatchObject({
        payload: {
          requestId: "req-1",
          agentId: "agent-1",
          accepted: true,
          deliveryStatus: "queued",
          activeTurnBehavior: "queue",
          messageId: "msg-d4",
          error: null,
        },
      });
      expect(dispatched).toEqual([]);
      expect(setTitles).toEqual([["agent-1", "Approve decision D4"]]);

      // Finish the active turn so the queued non-agent message dispatches.
      running = false;
      for (const listener of listeners) listener("agent-1");
      await expect.poll(() => dispatched.length).toBe(1);

      expect(dispatched[0]).toEqual({
        prompt: [
          { type: "text", text: "Approve decision D4" },
          { type: "image", data: "aW1n", mimeType: "image/png" },
        ],
        sessionMode: "plan",
        clearPendingPermissions: false,
        idleOnly: true,
      });

      // Replaying the same messageId deduplicates without dispatching a second turn.
      messages.length = 0;
      await session.handleMessage({
        type: "send_agent_message_request",
        requestId: "req-2",
        agentId: "agent-1",
        text: "Approve decision D4",
        messageId: "msg-d4",
        sessionMode: "plan",
        activeTurnBehavior: "queue",
        images: [{ data: "aW1n", mimeType: "image/png" }],
      });
      expect(findByType(messages, "send_agent_message_response")).toMatchObject({
        payload: {
          requestId: "req-2",
          agentId: "agent-1",
          accepted: true,
          error: null,
        },
      });
      expect(dispatched).toHaveLength(1);
    } finally {
      await agentMessages.close();
      rmSync(receiptDir, { recursive: true, force: true });
    }
  });
});

describe("agent.queue RPCs and live updates in Session", () => {
  test("lists queued items with mapped senders and attachments, and rejects unknown or archived agents", async () => {
    const receiptDir = mkdtempSync(join(tmpdir(), "ren-queue-list-"));
    const listeners = new Set<(id: string) => void>();
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => true,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dispatch: async () => "turn_started",
      onError: (error) => {
        throw error;
      },
    });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentMessages,
      messageReceipts: createTestMessageReceipts(receiptDir),
      renHome: receiptDir,
      agentManager: {
        getAgent: (id: string) => {
          if (id === "agent-1") {
            return { id: "agent-1", status: "running", config: { title: "Recipient" } } as never;
          }
          if (id === "internal-1") {
            return { id: "internal-1", internal: true, status: "running", config: {} } as never;
          }
          return undefined;
        },
      },
      agentStorage: {
        get: async (id: string) => {
          if (id === "agent-1") return { id: "agent-1", title: "Recipient" } as never;
          if (id === "archived-1") {
            return { id: "archived-1", archivedAt: "2026-11-30T00:00:00.000Z" } as never;
          }
          if (id === "internal-1") return { id: "internal-1", internal: true } as never;
          return null;
        },
      },
    });

    try {
      const attachment = {
        type: "text" as const,
        fileName: "notes.txt",
        mimeType: "text/plain",
        content: "hello",
      };
      await agentMessages.enqueue({
        recipientId: "agent-1",
        messageId: "m-user",
        text: "Human follow-up",
        attachments: [attachment],
        activeTurnBehavior: "queue",
      });
      await agentMessages.enqueue({
        recipientId: "agent-1",
        messageId: "m-agent",
        text: "Worker reply",
        source: { kind: "agent-message", agentId: "worker-1", serverId: "srv-2", title: "Worker" },
        activeTurnBehavior: "queue",
      });
      await agentMessages.enqueue({
        recipientId: "agent-1",
        messageId: "m-notify",
        text: "Finished",
        source: {
          kind: "agent-notification",
          agentId: "worker-2",
          title: "Helper",
          event: "finished",
        },
        activeTurnBehavior: "queue",
      });

      await session.handleMessage({
        type: "agent.queue.sync.request",
        requestId: "req-list",
        args: { agentId: "agent-1" },
      });

      const listResponse = findByType(messages, "agent.queue.sync.response");
      expect(listResponse?.payload).toMatchObject({
        requestId: "req-list",
        sync: { mode: "snapshot", epoch: expect.any(String), headSeq: 4, reason: "no_cursor" },
        error: null,
        snapshot: {
          meta: { held: false },
          items: [
            {
              seq: expect.any(Number),
              value: {
                id: "m-user",
                seq: 1,
                text: "Human follow-up",
                attachments: [attachment],
                sender: { kind: "user" },
                held: false,
                state: "queued",
              },
            },
            {
              seq: expect.any(Number),
              value: {
                id: "m-agent",
                seq: 2,
                text: "Worker reply",
                sender: {
                  kind: "agent_message",
                  agentId: "worker-1",
                  serverId: "srv-2",
                  title: "Worker",
                },
                held: false,
                state: "queued",
              },
            },
            {
              seq: expect.any(Number),
              value: {
                id: "m-notify",
                seq: 3,
                text: "Finished",
                sender: {
                  kind: "agent_notification",
                  agentId: "worker-2",
                  title: "Helper",
                  event: "finished",
                  body: "Finished",
                },
                held: false,
                state: "queued",
              },
            },
          ],
        },
      });
      expect("attachments" in listResponse!.payload.snapshot!.items[1]!.value).toBe(false);

      for (const [index, badId] of ["missing-1", "internal-1", "archived-1"].entries()) {
        messages.length = 0;
        await session.handleMessage({
          type: "agent.queue.sync.request",
          requestId: `bad-${index}`,
          args: { agentId: badId },
        });
        expect(findByType(messages, "agent.queue.sync.response")?.payload).toEqual({
          requestId: `bad-${index}`,
          error: expect.any(String),
          errorCode: "not_found",
        });
      }
    } finally {
      await session.cleanup();
      await agentMessages.close();
      rmSync(receiptDir, { recursive: true, force: true });
    }
  });

  test("withdraws queued messages cleanly, distinguishes not_found and already_dispatching, and suppresses AbortError logs", async () => {
    const receiptDir = mkdtempSync(join(tmpdir(), "ren-queue-withdraw-"));
    let running = true;
    const inFlight = deferred<"turn_started">();
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => running,
      canSteer: () => true,
      dispatch: () => inFlight.promise,
      onError: (error) => {
        throw error;
      },
    });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentMessages,
      messageReceipts: createTestMessageReceipts(receiptDir),
      renHome: receiptDir,
      agentManager: {
        waitForAgentClose: async () => undefined,
        setTitle: async () => {},
        getAgent: (id: string) =>
          id === "agent-1"
            ? ({ id: "agent-1", status: "running", config: { title: "Agent 1" } } as never)
            : undefined,
      },
      agentStorage: {
        get: async (id: string) => (id === "agent-1" ? ({ id: "agent-1" } as never) : null),
      },
    });

    try {
      await session.handleMessage({
        type: "send_agent_message_request",
        requestId: "send-1",
        agentId: "agent-1",
        text: "Withdraw me",
        activeTurnBehavior: "queue",
      });
      const sendResponse = findByType(messages, "send_agent_message_response");
      const generatedId = sendResponse?.payload.messageId;
      expect(typeof generatedId).toBe("string");

      messages.length = 0;
      await session.handleMessage({
        type: "agent.queue.withdraw.request",
        requestId: "withdraw-1",
        agentId: "agent-1",
        messageId: generatedId!,
      });
      expect(findByType(messages, "agent.queue.withdraw.response")?.payload).toMatchObject({
        requestId: "withdraw-1",
        agentId: "agent-1",
        messageId: generatedId,
        withdrawn: true,
        item: {
          id: generatedId,
          text: "Withdraw me",
          sender: { kind: "user" },
        },
        reason: null,
        error: null,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      messages.length = 0;
      await session.handleMessage({
        type: "agent.queue.withdraw.request",
        requestId: "withdraw-missing",
        agentId: "agent-1",
        messageId: generatedId!,
      });
      expect(findByType(messages, "agent.queue.withdraw.response")?.payload).toEqual({
        requestId: "withdraw-missing",
        agentId: "agent-1",
        messageId: generatedId,
        withdrawn: false,
        item: null,
        reason: "not_found",
        error: null,
      });

      const dispatching = agentMessages.enqueue({
        recipientId: "agent-1",
        messageId: "m-dispatching",
        text: "Going out",
        activeTurnBehavior: "interrupt",
      });
      await expect
        .poll(async () => (await agentMessages.list("agent-1")).items[0]?.state)
        .toBe("dispatching");

      messages.length = 0;
      await session.handleMessage({
        type: "agent.queue.withdraw.request",
        requestId: "withdraw-busy",
        agentId: "agent-1",
        messageId: "m-dispatching",
      });
      expect(findByType(messages, "agent.queue.withdraw.response")?.payload).toEqual({
        requestId: "withdraw-busy",
        agentId: "agent-1",
        messageId: "m-dispatching",
        withdrawn: false,
        item: null,
        reason: "already_dispatching",
        error: null,
      });

      inFlight.resolve("turn_started");
      await dispatching;
      await expect.poll(async () => (await agentMessages.list("agent-1")).items.length).toBe(0);
    } finally {
      running = false;
      inFlight.resolve("turn_started");
      await session.cleanup();
      await agentMessages.close();
      rmSync(receiptDir, { recursive: true, force: true });
    }
  });

  test("promotes queued messages and distinguishes not_found and already_dispatching", async () => {
    const receiptDir = mkdtempSync(join(tmpdir(), "ren-queue-promote-"));
    const inFlight = deferred<"turn_started">();
    const dispatchedBehaviors: string[] = [];
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => true,
      canSteer: () => true,
      dispatch: async (request) => {
        dispatchedBehaviors.push(request.activeTurnBehavior);
        return inFlight.promise;
      },
      onError: (error) => {
        throw error;
      },
    });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentMessages,
      messageReceipts: createTestMessageReceipts(receiptDir),
      renHome: receiptDir,
      agentManager: {
        getAgent: (id: string) =>
          id === "agent-1"
            ? ({ id: "agent-1", status: "running", config: {} } as never)
            : undefined,
      },
      agentStorage: {
        get: async (id: string) => (id === "agent-1" ? ({ id: "agent-1" } as never) : null),
      },
    });

    try {
      await agentMessages.enqueue({
        recipientId: "agent-1",
        messageId: "m-1",
        text: "First queued",
        activeTurnBehavior: "queue",
      });

      const promoteOk = session.handleMessage({
        type: "agent.queue.promote.request",
        requestId: "promote-ok",
        agentId: "agent-1",
        messageId: "m-1",
        activeTurnBehavior: "steer",
      });
      await expect.poll(() => dispatchedBehaviors).toEqual(["steer"]);
      expect(findByType(messages, "agent.queue.promote.response")).toBeUndefined();

      messages.length = 0;
      await session.handleMessage({
        type: "agent.queue.promote.request",
        requestId: "promote-busy",
        agentId: "agent-1",
        messageId: "m-1",
        activeTurnBehavior: "interrupt",
      });
      expect(findByType(messages, "agent.queue.promote.response")?.payload).toEqual({
        requestId: "promote-busy",
        agentId: "agent-1",
        messageId: "m-1",
        promoted: false,
        reason: "already_dispatching",
        error: null,
      });

      messages.length = 0;
      await session.handleMessage({
        type: "agent.queue.promote.request",
        requestId: "promote-missing",
        agentId: "agent-1",
        messageId: "missing-msg",
        activeTurnBehavior: "interrupt",
      });
      expect(findByType(messages, "agent.queue.promote.response")?.payload).toEqual({
        requestId: "promote-missing",
        agentId: "agent-1",
        messageId: "missing-msg",
        promoted: false,
        reason: "not_found",
        error: null,
      });

      messages.length = 0;
      inFlight.resolve("turn_started");
      await promoteOk;
      expect(findByType(messages, "agent.queue.promote.response")?.payload).toEqual({
        requestId: "promote-ok",
        agentId: "agent-1",
        messageId: "m-1",
        promoted: true,
        dispatchedIds: ["m-1"],
        reason: null,
        error: null,
      });
      await expect.poll(async () => (await agentMessages.list("agent-1")).items.length).toBe(0);
    } finally {
      inFlight.resolve("turn_started");
      await session.cleanup();
      await agentMessages.close();
      rmSync(receiptDir, { recursive: true, force: true });
    }
  });

  test("pushes agent.queue.update only to owned subscribers, never for internal agents, and catches reconnects up with changes", async () => {
    const receiptDir = mkdtempSync(join(tmpdir(), "ren-queue-push-"));
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => true,
      dispatch: async () => "turn_started",
      onError: (error) => {
        throw error;
      },
    });
    const agentManager = {
      getAgent: (id: string) =>
        id === "internal-1" ? ({ id: "internal-1", internal: true } as never) : undefined,
    };
    const agentStorage = {
      get: async (id: string) =>
        id === "internal-1"
          ? createStoredAgentRecord({ id: "internal-1", cwd: "/tmp/repo", internal: true })
          : createStoredAgentRecord({ id: "agent-1", cwd: "/tmp/repo" }),
    };
    const agentQueue = createAgentQueueBackend({ agentMessages });

    const legacyMessages: SessionOutboundMessage[] = [];
    const legacyTargeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
    const legacySession = createSessionForTest({
      messages: legacyMessages,
      targetedMessages: legacyTargeted,
      agentMessages,
      agentQueue,
      agentStorage,
    });
    legacySession.updateClientCapabilities({ provider_subagents: true }, {});

    const subscribedMessages: SessionOutboundMessage[] = [];
    const subscribedSource = {};
    const subscribedSession = createSessionForTest({
      messages: subscribedMessages,
      agentMessages,
      agentQueue,
      agentManager,
      agentStorage,
    });
    subscribedSession.updateClientCapabilities({ owned_subscriptions: true }, subscribedSource);

    try {
      await agentMessages.enqueue({
        recipientId: "agent-1",
        messageId: "m-before-sub",
        text: "Early",
        activeTurnBehavior: "queue",
      });

      await subscribedSession.handleMessage(
        {
          type: "agent.queue.sync.request",
          requestId: "sub-queue",
          args: { agentId: "agent-1" },
          subscribe: {},
        },
        subscribedSource,
      );
      const initialResponse = findByType(subscribedMessages, "agent.queue.sync.response");
      expect(initialResponse?.payload).toMatchObject({
        requestId: "sub-queue",
        subscriptionId: expect.any(String),
        sync: { mode: "snapshot", epoch: expect.any(String), headSeq: 2 },
        snapshot: {
          meta: { held: false },
          items: [{ seq: 1, value: expect.objectContaining({ id: "m-before-sub" }) }],
        },
        error: null,
      });
      const subId = initialResponse!.payload.subscriptionId!;
      const epoch = initialResponse!.payload.sync!.epoch;
      subscribedMessages.length = 0;

      // An internal agent's queue is never readable, so its changes never reach anyone.
      await subscribedSession.handleMessage(
        {
          type: "agent.queue.sync.request",
          requestId: "sub-internal",
          args: { agentId: "internal-1" },
          subscribe: {},
        },
        subscribedSource,
      );
      expect(findByType(subscribedMessages, "agent.queue.sync.response")?.payload).toEqual({
        requestId: "sub-internal",
        error: "Unknown agent 'internal-1'",
        errorCode: "not_found",
      });
      await agentMessages.enqueue({
        recipientId: "internal-1",
        messageId: "m-internal",
        text: "Private",
        activeTurnBehavior: "queue",
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(subscribedMessages.some((m) => m.type === "agent.queue.update")).toBe(false);

      const queueUpdates = () =>
        subscribedMessages.flatMap((m) => (m.type === "agent.queue.update" ? [m.payload] : []));

      // Only the new item travels, chained to the response by prevSeq.
      await agentMessages.enqueue({
        recipientId: "agent-1",
        messageId: "m-visible",
        text: "Visible",
        activeTurnBehavior: "queue",
      });
      await expect.poll(() => queueUpdates().length).toBe(1);
      expect(queueUpdates()[0]).toEqual({
        subscriptionId: subId,
        epoch,
        prevSeq: 2,
        seq: 3,
        event: {
          upserts: [{ seq: 3, value: expect.objectContaining({ id: "m-visible" }) }],
          removals: [],
        },
      });
      const legacyAll = [...legacyMessages, ...legacyTargeted.map((e) => e.message)];
      expect(legacyAll.some((m) => m.type === "agent.queue.update")).toBe(false);

      // Queue RPCs flush pending updates ahead of their own response so optimistic overlays settle
      // on the same turn without an extra sync round trip.
      const beforeWithdraw = subscribedMessages.length;
      await subscribedSession.handleMessage(
        {
          type: "agent.queue.withdraw.request",
          requestId: "withdraw-order",
          agentId: "agent-1",
          messageId: "m-visible",
        },
        subscribedSource,
      );
      const afterWithdraw = subscribedMessages.slice(beforeWithdraw).map((m) => m.type);
      expect(afterWithdraw.indexOf("agent.queue.update")).toBeGreaterThanOrEqual(0);
      expect(afterWithdraw.indexOf("agent.queue.update")).toBeLessThan(
        afterWithdraw.indexOf("agent.queue.withdraw.response"),
      );

      // Clearing the queue (archive/delete) pushes tombstones for every item.
      await agentMessages.clearRecipient("agent-1", "archived");
      await expect.poll(() => queueUpdates().length).toBe(3);
      expect(queueUpdates()[2]).toMatchObject({
        prevSeq: 4,
        seq: 5,
        event: {
          upserts: [],
          removals: [{ id: "m-before-sub", seq: 5 }],
        },
      });

      // A client reconnecting with its cursor gets only what it missed.
      const reconnectedMessages: SessionOutboundMessage[] = [];
      const reconnectedSource = {};
      const reconnectedSession = createSessionForTest({
        messages: reconnectedMessages,
        agentMessages,
        agentQueue,
        agentManager,
        agentStorage,
      });
      reconnectedSession.updateClientCapabilities({ owned_subscriptions: true }, reconnectedSource);
      try {
        await reconnectedSession.handleMessage(
          {
            type: "agent.queue.sync.request",
            requestId: "reconnect-1",
            args: { agentId: "agent-1" },
            subscribe: {},
            sync: { epoch, afterSeq: 3 },
          },
          reconnectedSource,
        );
        expect(findByType(reconnectedMessages, "agent.queue.sync.response")?.payload).toEqual({
          requestId: "reconnect-1",
          subscriptionId: expect.any(String),
          sync: { mode: "changes", epoch, headSeq: 5 },
          delta: {
            upserts: [],
            removals: [
              { id: "m-visible", seq: 4 },
              { id: "m-before-sub", seq: 5 },
            ],
          },
          error: null,
        });
      } finally {
        await reconnectedSession.cleanup();
      }
    } finally {
      await legacySession.cleanup();
      await subscribedSession.cleanup();
      agentQueue.close();
      await agentMessages.close();
      rmSync(receiptDir, { recursive: true, force: true });
    }
  });
});

describe("session agent_update and agent_stream ordering", () => {
  test("delivers queued agent_update snapshots ahead of agent_stream turn_completed and keeps subsequent stream events ordered", async () => {
    const messages: SessionOutboundMessage[] = [];
    let listener: ((event: AgentManagerEvent) => void) | null = null;
    const record = createStoredAgentRecord({
      id: "agent-order",
      cwd: "/tmp/order-repo",
      workspaceId: "ws-order",
      provider: "antigravity",
      title: "Order Test",
    });
    const workspace = createPersistedWorkspaceRecord({
      workspaceId: "ws-order",
      projectId: "proj-order",
      cwd: record.cwd,
      kind: "directory",
      displayName: "Order Workspace",
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    const project = createPersistedProjectRecord({
      projectId: workspace.projectId,
      rootPath: workspace.cwd,
      kind: "non_git",
      displayName: "order-repo",
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    const storageReads: Array<{ resolve: (value: StoredAgentRecord | null) => void }> = [];
    const providers = createProviderSnapshotManagerStub();
    providers.listRegisteredProviderIds.mockReturnValue(["antigravity"]);

    const makeManaged = (
      lifecycle: "running" | "idle",
      activeTurnId: string | null,
      usage?: { inputTokens: number; outputTokens: number },
    ): ManagedAgent =>
      ({
        id: record.id,
        provider: record.provider,
        cwd: record.cwd,
        workspaceId: record.workspaceId,
        lifecycle,
        activeTurnId,
        activeForegroundTurnId: activeTurnId,
        activeTurnStartedAt: activeTurnId ? new Date("2026-12-02T12:00:00.000Z") : null,
        createdAt: new Date(record.createdAt),
        updatedAt: new Date("2026-12-02T12:00:05.000Z"),
        lastUserMessageAt: new Date("2026-12-02T12:00:00.000Z"),
        config: { provider: record.provider, cwd: record.cwd },
        capabilities: {
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: true,
          supportsMcpServers: true,
          supportsReasoningStream: true,
          supportsToolInvocations: true,
        },
        currentModeId: null,
        availableModes: [],
        pendingPermissions: new Map(),
        persistence: null,
        lastUsage: usage,
        labels: {},
        attention: { requiresAttention: false },
        internal: false,
        background: false,
      }) as unknown as ManagedAgent;

    const session = createSessionForTest({
      messages,
      providerSnapshotManager: providers.manager,
      permissions: ["workspace.read"],
      agentManager: {
        getAgent: () => undefined,
        getAgentBackgroundWorkSummary: () => undefined,
        subscribe: (callback: (event: AgentManagerEvent) => void) => {
          listener = callback;
          return () => {};
        },
      },
      agentStorage: {
        get: () =>
          new Promise<StoredAgentRecord | null>((resolve) => {
            storageReads.push({ resolve });
          }),
        listAll: async () => [],
      },
      workspaceRegistry: { get: vi.fn(async () => workspace) },
      projectRegistry: { get: async () => project },
    });

    try {
      await session.handleMessage({
        type: "fetch_agents_request",
        requestId: "sub-agents",
        subscribe: { subscriptionId: "agents-sub" },
      });
      messages.length = 0;

      if (!listener) throw new Error("Agent event listener was not installed");

      // Mirror Antigravity turn end with interleaved stream events:
      // U1 (running, usage_updated) -> S1 (timeline) -> U2 (idle) -> S2 (turn_completed) -> S3 (turn_started).
      listener({
        type: "agent_state",
        agent: makeManaged("running", "turn-1", { inputTokens: 100, outputTokens: 20 }),
      });
      listener({
        type: "agent_stream",
        agentId: record.id,
        event: {
          type: "timeline",
          provider: "antigravity",
          item: { type: "assistant_message", text: "ok" },
          turnId: "turn-1",
        },
        timestamp: "2026-12-02T12:00:04.999Z",
      });
      listener({
        type: "agent_state",
        agent: makeManaged("idle", null, { inputTokens: 100, outputTokens: 20 }),
      });
      listener({
        type: "agent_stream",
        agentId: record.id,
        event: { type: "turn_completed", provider: "antigravity", turnId: "turn-1" },
        timestamp: "2026-12-02T12:00:05.000Z",
      });
      listener({
        type: "agent_stream",
        agentId: record.id,
        event: { type: "turn_started", provider: "antigravity", turnId: "turn-2" },
        timestamp: "2026-12-02T12:00:05.001Z",
      });

      // While the first storage read is still pending, no stream event may cut ahead.
      await expect.poll(() => storageReads.length).toBe(1);
      expect(messages.filter((m) => m.type === "agent_stream")).toEqual([]);

      // Complete both agent_update storage reads in order.
      storageReads.shift()!.resolve(record);
      await expect.poll(() => storageReads.length).toBe(1);
      storageReads.shift()!.resolve(record);

      const relevantMessages = () =>
        messages.filter((m) => m.type === "agent_update" || m.type === "agent_stream");
      await expect.poll(() => relevantMessages().length).toBe(5);

      const sequence = relevantMessages().map((m) =>
        m.type === "agent_update"
          ? `agent_update:${m.payload.kind === "upsert" ? `${m.payload.agent.status}:${m.payload.agent.activeTurn?.turnId ?? "null"}` : "remove"}`
          : `agent_stream:${m.payload.event.type}:${"turnId" in m.payload.event ? (m.payload.event.turnId ?? "null") : "none"}`,
      );

      expect(sequence).toEqual([
        "agent_update:running:turn-1",
        "agent_stream:timeline:turn-1",
        "agent_update:idle:null",
        "agent_stream:turn_completed:turn-1",
        "agent_stream:turn_started:turn-2",
      ]);
    } finally {
      await session.cleanup();
    }
  });

  function createModernAgentSteerFixture(options: {
    prefix: string;
    dispatch: Parameters<typeof createAgentMessageDelivery>[0]["dispatch"];
    onDelivered?: (input: {
      recipientId: string;
      id: string;
      fingerprint?: string;
      messageReceipts: SessionOptions["messageReceipts"];
    }) => Promise<void>;
  }) {
    const receiptDir = mkdtempSync(join(tmpdir(), options.prefix));
    const messageReceipts = createTestMessageReceipts(receiptDir);
    const records = new Map<string, StoredAgentRecord>([
      [
        "agent-1",
        createStoredAgentRecord({ id: "agent-1", cwd: receiptDir, lastStatus: "running" }),
      ],
      [
        "sender-1",
        createStoredAgentRecord({
          id: "sender-1",
          cwd: receiptDir,
          title: "Sender",
          lastStatus: "running",
        }),
      ],
    ]);
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => true,
      canSteer: () => true,
      ...(options.onDelivered
        ? {
            onDelivered: (delivered) => options.onDelivered!({ ...delivered, messageReceipts }),
          }
        : {}),
      dispatch: options.dispatch,
      onError: (error) => {
        throw error;
      },
    });
    const messages: SessionOutboundMessage[] = [];
    const session = createSessionForTest({
      messages,
      agentMessages,
      messageReceipts,
      renHome: receiptDir,
      agentManager: {
        getAgent: (id: string) => {
          const record = records.get(id);
          return record
            ? {
                ...makeRaceManagedAgent(record),
                lifecycle: "running",
                config: { provider: "codex", cwd: record.cwd, title: record.title ?? undefined },
              }
            : undefined;
        },
      },
      agentStorage: {
        get: async (id: string) => records.get(id),
      },
    });
    session.updateClientCapabilities({ agent_active_turn_behaviors: true });
    return {
      session,
      messages,
      async cleanup() {
        await session.cleanup();
        await agentMessages.close();
        rmSync(receiptDir, { recursive: true, force: true });
      },
    };
  }

  test("agent-originated send_agent_message defaults omitted activeTurnBehavior to steer for modern clients and keeps explicit queue", async () => {
    const dispatched: Array<{ activeTurnBehavior: string; idleOnly: boolean }> = [];
    const fixture = createModernAgentSteerFixture({
      prefix: "ren-agent-default-steer-",
      dispatch: async (request) => {
        dispatched.push({
          activeTurnBehavior: request.activeTurnBehavior,
          idleOnly: request.idleOnly,
        });
        return "steered";
      },
    });

    try {
      await fixture.session.handleMessage({
        type: "send_agent_message_request",
        requestId: "req-default",
        agentId: "agent-1",
        sourceAgentId: "sender-1",
        text: "Steer by default",
        messageId: "msg-steer-default",
      });
      const defaultResponse = findByType(fixture.messages, "send_agent_message_response");
      expect(defaultResponse).toMatchObject({
        payload: {
          requestId: "req-default",
          accepted: true,
          disposition: "steered",
          activeTurnBehavior: "steer",
          guidance: expect.stringContaining("Steered the running turn."),
        },
      });
      expect(defaultResponse?.payload).not.toHaveProperty("deliveryStatus");
      expect(dispatched).toEqual([{ activeTurnBehavior: "steer", idleOnly: false }]);

      fixture.messages.length = 0;
      await fixture.session.handleMessage({
        type: "send_agent_message_request",
        requestId: "req-explicit-queue",
        agentId: "agent-1",
        sourceAgentId: "sender-1",
        text: "Wait explicitly",
        messageId: "msg-explicit-queue",
        activeTurnBehavior: "queue",
      });
      expect(findByType(fixture.messages, "send_agent_message_response")).toMatchObject({
        payload: {
          requestId: "req-explicit-queue",
          accepted: true,
          deliveryStatus: "queued",
          activeTurnBehavior: "queue",
        },
      });
    } finally {
      await fixture.cleanup();
    }
  });

  test("concurrent idempotent send_agent_message_request retries receive the steered receipt while completion is pending without deadlocking MessageReceipts", async () => {
    const gate = deferred<void>();
    const deliveredGate = deferred<void>();
    let dispatchCount = 0;
    const fixture = createModernAgentSteerFixture({
      prefix: "ren-steer-retry-",
      onDelivered: async ({ recipientId, id, fingerprint, messageReceipts }) => {
        await deliveredGate.promise;
        if (fingerprint) {
          await messageReceipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        }
      },
      dispatch: async (request) => {
        dispatchCount += 1;
        await gate.promise;
        if (!request.admit()) throw new Error("not admitted");
        return "steered";
      },
    });

    try {
      const first = fixture.session.handleMessage({
        type: "send_agent_message_request",
        requestId: "req-retry-1",
        agentId: "agent-1",
        sourceAgentId: "sender-1",
        text: "Steer once",
        messageId: "msg-idem-steer",
      });
      const second = fixture.session.handleMessage({
        type: "send_agent_message_request",
        requestId: "req-retry-2",
        agentId: "agent-1",
        sourceAgentId: "sender-1",
        text: "Steer once",
        messageId: "msg-idem-steer",
      });
      await vi.waitFor(() => expect(dispatchCount).toBe(1));
      gate.resolve();
      await Promise.all([first, second]);

      const responses = fixture.messages.filter(
        (m): m is Extract<SessionOutboundMessage, { type: "send_agent_message_response" }> =>
          m.type === "send_agent_message_response",
      );
      expect(responses).toHaveLength(2);
      for (const requestId of ["req-retry-1", "req-retry-2"] as const) {
        const response = responses.find((r) => r.payload.requestId === requestId);
        expect(response?.payload).toMatchObject({
          requestId,
          accepted: true,
          disposition: "steered",
          activeTurnBehavior: "steer",
          messageId: "msg-idem-steer",
          guidance: expect.stringContaining("Steered the running turn."),
          error: null,
        });
        expect(response?.payload).not.toHaveProperty("deliveryStatus");
      }
      expect(dispatchCount).toBe(1);
    } finally {
      deliveredGate.resolve();
      await fixture.cleanup();
    }
  });

  test.each([
    { sender: "on this host", sourceAgentServerId: undefined, title: "Current title" },
    { sender: "on a connected host", sourceAgentServerId: "srv_other", title: undefined },
  ])(
    "send_agent_message_request names a sender $sender from this host's records only when it is local",
    async ({ sourceAgentServerId, title }) => {
      const receiptDir = mkdtempSync(join(tmpdir(), "ren-agent-sender-title-"));
      const agentMessages = createAgentMessageDelivery({
        store: createMemoryAgentMessageQueueStore(),
        renHome: receiptDir,
        isRunning: () => true,
        canSteer: () => true,
        dispatch: async () => "steered",
        onError: (error) => {
          throw error;
        },
      });
      const sources: unknown[] = [];
      agentMessages.onEnqueued(({ source }) => sources.push(source));
      const session = createSessionForTest({
        agentMessages,
        messageReceipts: createTestMessageReceipts(receiptDir),
        renHome: receiptDir,
        agentManager: {
          getAgent: (id: string) =>
            ({ id, status: "running", config: { title: "First title" } }) as never,
        },
        agentStorage: {
          get: async (id: string) =>
            ({ id, title: "Current title", lastUserMessageAt: null }) as never,
        },
      });

      try {
        await session.handleMessage({
          type: "send_agent_message_request",
          requestId: "req-sender-title",
          agentId: "agent-1",
          sourceAgentId: "sender-1",
          sourceAgentServerId,
          text: "Start work",
          messageId: "msg-sender-title",
        });
        expect(sources).toEqual([
          {
            kind: "agent-message",
            agentId: "sender-1",
            serverId: sourceAgentServerId,
            title,
          },
        ]);
      } finally {
        await session.cleanup();
        await agentMessages.close();
        rmSync(receiptDir, { recursive: true, force: true });
      }
    },
  );

  test("handleRefreshAgentRequest does not overwrite an intervening archive with a stale pre-archive snapshot", async () => {
    const messages: SessionOutboundMessage[] = [];
    const cwd = "/tmp/ren-refresh-archive-race";
    const workspaceId = "ws-refresh-race";
    const project = createPersistedProjectRecord({
      projectId: cwd,
      rootPath: cwd,
      kind: "non_git",
      displayName: "repo",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });
    const workspace = createPersistedWorkspaceRecord({
      workspaceId,
      projectId: cwd,
      cwd,
      kind: "directory",
      displayName: "repo",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });

    let storedRecord: StoredAgentRecord = {
      id: "agent-refresh-race",
      provider: "codex",
      cwd,
      workspaceId,
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      lastUserMessageAt: null,
      title: "Race Test",
      labels: {},
      lastStatus: "idle",
      lastModeId: null,
      config: { provider: "codex", cwd },
      persistence: { provider: "codex", sessionId: "thread-race" },
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      archivedAt: null,
    };

    const providers = createProviderSnapshotManagerStub();
    providers.listRegisteredProviderIds.mockReturnValue(["codex"]);

    const preArchiveSnapshot = {
      id: storedRecord.id,
      provider: "codex",
      cwd,
      workspaceId,
      session: null,
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: false,
        supportsMcpServers: false,
        supportsReasoningStream: false,
        supportsToolInvocations: false,
      },
      config: { provider: "codex", cwd },
      lifecycle: "idle",
      createdAt: new Date(storedRecord.createdAt),
      updatedAt: new Date("2026-12-01T10:00:01.000Z"),
      availableModes: [],
      currentModeId: null,
      pendingPermissions: new Map(),
      persistence: storedRecord.persistence,
      lastUserMessageAt: null,
      labels: {},
      attention: { requiresAttention: false },
      internal: false,
      background: false,
    };

    let liveAgent: typeof preArchiveSnapshot | null = preArchiveSnapshot;
    let releaseReconcile!: () => void;
    const reconcileGate = new Promise<void>((resolve) => {
      releaseReconcile = resolve;
    });
    let markEnteredReconcile!: () => void;
    const enteredReconcile = new Promise<void>((resolve) => {
      markEnteredReconcile = resolve;
    });

    const session = createSessionForTest({
      messages,
      providerSnapshotManager: providers.manager,
      agentManager: {
        effectiveOptionsFor: () => ({}),
        waitForAgentClose: async () => undefined,
        reconcilePendingProviderSwitch: async () => undefined,
        loadAgentFromRecord: async () => preArchiveSnapshot,
        getAgent: (id: string) => (id === storedRecord.id ? liveAgent : null),
        hasStoredHistory: async () => true,
        reloadAgentSession: async () => preArchiveSnapshot,
        reconcileProviderHistory: async () => {
          markEnteredReconcile();
          await reconcileGate;
          return { kind: "unchanged" };
        },
        describeTimeline: async () => ({ size: 0 }),
        archiveAgentForClient: async (_agentId: string) => {
          const archivedAt = "2026-12-01T10:05:00.000Z";
          liveAgent = null;
          storedRecord = {
            ...storedRecord,
            lastStatus: "closed",
            archivedAt,
            updatedAt: archivedAt,
          };
          return { archivedAt };
        },
        unarchiveSnapshot: async () => false,
        notifyAgentState: () => {},
        cancelAgentRun: async () => ({ status: "not_running" }),
        hasInFlightRun: () => false,
        getRegisteredProviderIds: () => ["codex"],
      },
      agentStorage: {
        get: async (id: string) => (id === storedRecord.id ? storedRecord : null),
        upsert: async (record: StoredAgentRecord) => {
          storedRecord = record;
        },
        listAll: async () => [storedRecord],
      },
      workspaceRegistry: { get: async (id: string) => (id === workspaceId ? workspace : null) },
      projectRegistry: { get: async (id: string) => (id === cwd ? project : null) },
    });

    try {
      await session.handleMessage({
        type: "fetch_agents_request",
        requestId: "sub-all",
        filter: { includeArchived: true },
        subscribe: { subscriptionId: "sub-all" },
      });
      messages.length = 0;

      const refreshPromise = session.handleMessage({
        type: "refresh_agent_request",
        agentId: storedRecord.id,
        requestId: "req-refresh",
      });

      await enteredReconcile;
      await session.handleMessage({
        type: "archive_agent_request",
        agentId: storedRecord.id,
        requestId: "req-archive",
      });

      releaseReconcile();
      await refreshPromise;

      expect(findByType(messages, "rpc_error")).toBeUndefined();
      expect(
        messages.find((m) => m.type === "status" && m.payload.status === "agent_refreshed"),
      ).toBeDefined();

      const agentUpserts = messages
        .filter((m) => m.type === "agent_update" && m.payload.kind === "upsert")
        .map((m) => {
          if (m.type !== "agent_update" || m.payload.kind !== "upsert")
            throw new Error("unreachable");
          return { status: m.payload.agent.status, archivedAt: m.payload.agent.archivedAt };
        });

      expect(agentUpserts).toEqual([{ status: "closed", archivedAt: "2026-12-01T10:05:00.000Z" }]);
    } finally {
      await session.cleanup();
    }
  });

  function makeRaceManagedAgent(record: StoredAgentRecord) {
    return {
      id: record.id,
      provider: "codex" as const,
      cwd: record.cwd,
      workspaceId: record.workspaceId,
      session: null,
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: false,
        supportsMcpServers: false,
        supportsReasoningStream: false,
        supportsToolInvocations: false,
      },
      config: { provider: "codex" as const, cwd: record.cwd },
      lifecycle: "closed" as const,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
      availableModes: [],
      currentModeId: null,
      pendingPermissions: new Map(),
      persistence: record.persistence,
      lastUserMessageAt: null,
      labels: {},
      attention: { requiresAttention: false },
      internal: false,
    };
  }

  test("handleRefreshAgentRequest fallback forwardStoredAgent does not emit stale unarchived upsert after intervening archive", async () => {
    const messages: SessionOutboundMessage[] = [];
    const cwd = "/tmp/ren-refresh-stored-race";
    const workspaceId = cwd;
    const project = createPersistedProjectRecord({
      projectId: cwd,
      rootPath: cwd,
      kind: "non_git",
      displayName: "repo",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });
    const workspace = createPersistedWorkspaceRecord({
      workspaceId,
      projectId: cwd,
      cwd,
      kind: "directory",
      displayName: "repo",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });

    let storedRecord: StoredAgentRecord = {
      id: "agent-refresh-stored-race",
      provider: "codex",
      cwd,
      workspaceId,
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      lastUserMessageAt: null,
      title: "Stored Refresh Race",
      labels: {},
      lastStatus: "closed",
      lastModeId: null,
      config: { provider: "codex", cwd },
      persistence: { provider: "codex", sessionId: "thread-race-2" },
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      archivedAt: null,
    };

    const providers = createProviderSnapshotManagerStub();
    providers.listRegisteredProviderIds.mockReturnValue(["codex"]);
    let releaseSlowEnrich!: () => void;
    const slowEnrichGate = new Promise<void>((resolve) => {
      releaseSlowEnrich = resolve;
    });
    let markEnteredSlowEnrich!: () => void;
    const enteredSlowEnrich = new Promise<void>((resolve) => {
      markEnteredSlowEnrich = resolve;
    });

    let holdLiveUpdateStorageRead = false;
    let reconciledOnce = false;
    let markPostReconcileGet!: () => void;
    const postReconcileGet = new Promise<void>((resolve) => {
      markPostReconcileGet = resolve;
    });
    let emitManagerEvent!: (event: unknown) => void;

    const session = createSessionForTest({
      messages,
      providerSnapshotManager: providers.manager,
      agentManager: {
        subscribe: (listener: (event: unknown) => void) => {
          emitManagerEvent = listener;
          return () => {};
        },
        effectiveOptionsFor: () => ({}),
        waitForAgentClose: async () => undefined,
        reconcilePendingProviderSwitch: async () => undefined,
        loadAgentFromRecord: async () => makeRaceManagedAgent(storedRecord),
        unarchiveSnapshot: async () => false,
        notifyAgentState: () => {},
        hasStoredHistory: async () => true,
        getAgent: () => null,
        reconcileProviderHistory: async () => {
          reconciledOnce = true;
          return { kind: "unchanged" };
        },
        describeTimeline: async () => ({ size: 0 }),
        getRegisteredProviderIds: () => ["codex"],
      },
      agentStorage: {
        get: async (id: string) => {
          if (id !== storedRecord.id) return null;
          if (holdLiveUpdateStorageRead) {
            holdLiveUpdateStorageRead = false;
            markEnteredSlowEnrich();
            await slowEnrichGate;
          }
          if (reconciledOnce) {
            markPostReconcileGet();
          }
          return storedRecord;
        },
        upsert: async (record: StoredAgentRecord) => {
          storedRecord = record;
        },
        listAll: async () => [storedRecord],
      },
      workspaceRegistry: { get: async (id: string) => (id === workspaceId ? workspace : null) },
      projectRegistry: { get: async (id: string) => (id === cwd ? project : null) },
    });

    try {
      await session.handleMessage({
        type: "fetch_agents_request",
        requestId: "sub-all",
        filter: { includeArchived: false },
        subscribe: { subscriptionId: "sub-all" },
      });
      messages.length = 0;

      // Drive an in-flight manager update via the public subscription so forwardStoredAgent queues behind it.
      holdLiveUpdateStorageRead = true;
      emitManagerEvent({
        type: "agent_state",
        agent: makeRaceManagedAgent(storedRecord),
      });
      await enteredSlowEnrich;

      // Refresh reads unarchived storedRecord, queues forwardStoredAgent behind the in-flight event.
      const refreshPromise = session.handleMessage({
        type: "refresh_agent_request",
        agentId: storedRecord.id,
        requestId: "req-refresh",
      });
      await postReconcileGet;
      // Drain microtask continuations past `await this.agentStorage.get(agentId)` so forwardStoredAgent queues before archiving.
      await new Promise<void>((resolve) => setImmediate(resolve));

      // Intervening archive lands in storage before forwardStoredAgent executes in liveAgentUpdateTails.
      const archivedAt = "2026-12-01T10:08:00.000Z";
      storedRecord = { ...storedRecord, archivedAt, updatedAt: archivedAt };
      releaseSlowEnrich();
      await refreshPromise;

      const updates = messages
        .filter((m) => m.type === "agent_update")
        .map((m) => (m.type === "agent_update" ? m.payload.kind : null));
      expect(updates).toEqual(["remove"]);
    } finally {
      await session.cleanup();
    }
  });

  test("forwards portable: true on agent.fork_context.request without writing handoff bundles or host paths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ren-session-portable-fork-"));
    const handoffsDir = join(dir, "handoffs");
    const repoDir = join(dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    const messages: SessionOutboundMessage[] = [];
    const providers = createProviderSnapshotManagerStub();
    providers.listRegisteredProviderIds.mockReturnValue(["codex"]);
    const storedRecord: StoredAgentRecord = {
      id: "agent-portable-session",
      provider: "codex",
      cwd: repoDir,
      workspaceId: "ws-portable",
      title: "Portable source thread",
      labels: {},
      lastStatus: "closed",
      lastModeId: null,
      config: {
        provider: "codex",
        cwd: repoDir,
      },
      persistence: { provider: "codex", sessionId: "thread-portable-1" },
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      archivedAt: null,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:05:00.000Z",
      lastActivityAt: "2026-12-01T10:05:00.000Z",
      lastUserMessageAt: "2026-12-01T10:04:00.000Z",
    };

    const session = createSessionForTest({
      messages,
      providerSnapshotManager: providers.manager,
      agentManager: {
        subscribe: () => () => {},
        effectiveOptionsFor: () => ({}),
        reconcilePendingProviderSwitch: async () => undefined,
        hasStoredHistory: async () => true,
        getAgent: () => null,
        getHandoffsDir: () => handoffsDir,
        describeTimeline: async () => ({ epoch: "ep-1", seq: 4, retirementCount: 0 }),
        async *walkTimelineForward() {
          yield* [
            {
              seq: 1,
              seqStart: 1,
              seqEnd: 1,
              timestamp: "2026-12-01T10:01:00.000Z",
              sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
              collapsed: [],
              item: { type: "user_message", text: "First turn", messageId: "u-1" },
            },
            {
              seq: 2,
              seqStart: 2,
              seqEnd: 2,
              timestamp: "2026-12-01T10:02:00.000Z",
              sourceSeqRanges: [{ startSeq: 2, endSeq: 2 }],
              collapsed: [],
              item: {
                type: "tool_call",
                callId: "c-1",
                name: "shell",
                status: "completed",
                error: null,
                detail: {
                  type: "shell",
                  command: "pnpm test",
                  output: `${"x".repeat(4_000)}DONE`,
                  exitCode: 0,
                },
              },
            },
            {
              seq: 3,
              seqStart: 3,
              seqEnd: 3,
              timestamp: "2026-12-01T10:03:00.000Z",
              sourceSeqRanges: [{ startSeq: 3, endSeq: 3 }],
              collapsed: [],
              item: { type: "assistant_message", text: "First reply", messageId: "a-1" },
            },
            {
              seq: 4,
              seqStart: 4,
              seqEnd: 4,
              timestamp: "2026-12-01T10:04:00.000Z",
              sourceSeqRanges: [{ startSeq: 4, endSeq: 4 }],
              collapsed: [],
              item: { type: "user_message", text: "Second turn", messageId: "u-2" },
            },
          ];
        },
        getAgentBackgroundWorkSummary: () => [],
        getAgentWaitingOn: () => [],
        getAgentLocalWaitingOn: () => [],
        getAgentWaitingPeers: () => [],
        getAgentSubscribedTo: () => [],
        resolveCapabilitiesFor: () => ({
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: true,
          supportsMcpServers: false,
          supportsReasoningStream: true,
          supportsToolInvocations: true,
        }),
        getRegisteredProviderIds: () => ["codex"],
      },
      agentStorage: {
        get: async (id: string) => (id === storedRecord.id ? storedRecord : null),
        listAll: async () => [storedRecord],
      },
    });

    try {
      await session.handleMessage({
        type: "agent.fork_context.request",
        requestId: "req-portable",
        agentId: storedRecord.id,
        portable: true,
      });

      const response = findByType(messages, "agent.fork_context.response");
      expect(response).toBeDefined();
      expect(response?.payload.error).toBeNull();
      expect(response?.payload.attachment).not.toBeNull();
      expect(existsSync(handoffsDir)).toBe(false);
      expect(response?.payload.attachment?.text).not.toContain(handoffsDir);
      expect(response?.payload.attachment?.text).not.toContain("Directory:");
      expect(response?.payload.attachment?.text).not.toContain(repoDir);
      expect(response?.payload.attachment?.text).not.toContain("get_agent_activity");
      expect(response?.payload.attachment?.forkSource).toEqual({
        agentId: storedRecord.id,
        title: "Portable source thread",
        turnNumber: null,
        totalTurns: 2,
      });
    } finally {
      await session.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stored_agent_updated updates workspace observation and preserves projected modes and Rewind capabilities", async () => {
    const messages: SessionOutboundMessage[] = [];
    const cwd = "/tmp/ren-stored-agent-updated";
    const workspaceId = cwd;
    const project = createPersistedProjectRecord({
      projectId: cwd,
      rootPath: cwd,
      kind: "non_git",
      displayName: "repo",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });
    const workspace = createPersistedWorkspaceRecord({
      workspaceId,
      projectId: cwd,
      cwd,
      kind: "directory",
      displayName: "repo",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });
    let storedRecord: StoredAgentRecord = {
      id: "agent-stored-update-1",
      provider: "claude",
      cwd,
      workspaceId,
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      title: "Asleep chat",
      lastStatus: "idle",
      lastModeId: "plan",
      requiresAttention: true,
      attentionReason: "finished",
      attentionTimestamp: "2026-12-01T10:00:00.000Z",
      labels: {},
      metadata: {},
      config: { modeId: "plan" },
      persistence: { provider: "claude", sessionId: "sess-1" },
      archivedAt: null,
    };
    let emitManagerEvent: (event: AgentManagerEvent) => void = () => {
      throw new Error("Expected session to subscribe to agentManager");
    };
    const providers = createProviderSnapshotManagerStub();
    providers.listRegisteredProviderIds.mockReturnValue(["claude"]);
    providers.peek.mockReturnValue({
      modes: [{ id: "plan", label: "Plan" }],
    });

    const session = createSessionForTest({
      messages,
      providerSnapshotManager: providers.manager,
      agentManager: {
        subscribe: (listener: (event: AgentManagerEvent) => void) => {
          emitManagerEvent = listener;
          return () => {};
        },
        getAgent: () => null,
        listAgents: () => [],
        effectiveOptionsFor: () => ({}),
        resolveCapabilitiesFor: () => ({
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: true,
          supportsMcpServers: true,
          supportsReasoningStream: true,
          supportsToolInvocations: true,
          supportsRewindConversation: true,
          supportsRewindFiles: true,
          supportsRewindBoth: true,
        }),
      },
      agentStorage: {
        get: async (id: string) => (id === storedRecord.id ? storedRecord : null),
        listAll: async () => [storedRecord],
      },
      workspaceRegistry: {
        get: async (id: string) => (id === workspaceId ? workspace : null),
        listActive: async () => [workspace],
      },
      projectRegistry: { get: async (id: string) => (id === cwd ? project : null) },
    });

    try {
      session.updateClientCapabilities({ all_providers: true });
      await session.handleMessage({
        type: "fetch_workspaces_request",
        requestId: "sub-ws",
        filter: undefined,
        subscribe: { subscriptionId: "sub-ws" },
      });
      await session.handleMessage({
        type: "fetch_agents_request",
        requestId: "sub-all",
        filter: { includeArchived: false },
        subscribe: { subscriptionId: "sub-all" },
      });
      messages.length = 0;

      const isAgentUpsert = (
        m: SessionOutboundMessage,
      ): m is Extract<SessionOutboundMessage, { type: "agent_update" }> & {
        payload: { kind: "upsert" };
      } => m.type === "agent_update" && m.payload.kind === "upsert";
      const isWorkspaceUpsert = (
        m: SessionOutboundMessage,
      ): m is Extract<SessionOutboundMessage, { type: "workspace_update" }> & {
        payload: { kind: "upsert" };
      } =>
        m.type === "workspace_update" &&
        m.payload.kind === "upsert" &&
        m.payload.workspace.id === workspaceId;

      // Clear attention on asleep agent via stored_agent_updated.
      storedRecord = {
        ...storedRecord,
        updatedAt: "2026-12-01T10:05:00.000Z",
        requiresAttention: false,
        attentionReason: null,
        attentionTimestamp: null,
      };
      emitManagerEvent({ type: "stored_agent_updated", record: storedRecord });
      await vi.waitFor(() => {
        expect(messages.some(isAgentUpsert)).toBe(true);
        expect(messages.some(isWorkspaceUpsert)).toBe(true);
      });

      const upsert = messages.find(isAgentUpsert);
      if (!upsert) {
        throw new Error("Expected upsert");
      }
      expect(upsert.payload.agent.availableModes).toEqual([{ id: "plan", label: "Plan" }]);
      expect(upsert.payload.agent.capabilities.supportsRewindConversation).toBe(true);
      expect(upsert.payload.agent.capabilities.supportsRewindBoth).toBe(true);
      expect(upsert.payload.agent.requiresAttention).toBe(false);
      expect(messages.findLast(isWorkspaceUpsert)?.payload.workspace).toMatchObject({
        id: workspaceId,
        status: "done",
      });

      // Mark unread via stored_agent_updated publishes workspace attention state.
      messages.length = 0;
      storedRecord = {
        ...storedRecord,
        updatedAt: "2026-12-01T10:06:00.000Z",
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: "2026-12-01T10:06:00.000Z",
      };
      emitManagerEvent({ type: "stored_agent_updated", record: storedRecord });
      await vi.waitFor(() => {
        expect(messages.some(isWorkspaceUpsert)).toBe(true);
      });
      expect(messages.findLast(isWorkspaceUpsert)?.payload.workspace).toMatchObject({
        id: workspaceId,
        status: "attention",
      });

      // Archive the unread asleep agent via stored_agent_updated clears workspace attention back to done.
      messages.length = 0;
      storedRecord = {
        ...storedRecord,
        updatedAt: "2026-12-01T10:07:00.000Z",
        archivedAt: "2026-12-01T10:07:00.000Z",
        requiresAttention: false,
        attentionReason: null,
        attentionTimestamp: null,
      };
      emitManagerEvent({ type: "stored_agent_updated", record: storedRecord });
      await vi.waitFor(() => {
        expect(messages.some(isWorkspaceUpsert)).toBe(true);
      });
      expect(messages.findLast(isWorkspaceUpsert)?.payload.workspace).toMatchObject({
        id: workspaceId,
        status: "done",
      });
    } finally {
      await session.cleanup();
    }
  });
});

describe("session snapshot lastSettledTurnId round-trip", () => {
  test("carries lastSettledTurnId across fetch_agent and wait_for_finish_response.final for stored agents", async () => {
    const storedSettled = createStoredAgentRecord({
      id: "agent-stored-settled",
      cwd: "/tmp/settle-repo",
      workspaceId: "ws-settle",
      provider: "codex",
      title: "Stored Settled",
      lastSettledTurnId: "turn-stored-7",
    });
    const storedUnsettled = createStoredAgentRecord({
      id: "agent-stored-unsettled",
      cwd: "/tmp/settle-repo",
      workspaceId: "ws-settle",
      provider: "codex",
      title: "Stored Unsettled",
    });
    const { messages, session } = createStoredAgentSessionFixture({
      records: [storedSettled, storedUnsettled],
      workspaceId: "ws-settle",
      projectId: "proj-settle",
      displayName: "Settle Workspace",
      projectName: "settle-repo",
      agentManager: {
        getLastAssistantMessage: async () => "done",
        waitForProviderSwitchUnlessAborted: async () => {},
      },
    });

    try {
      session.updateClientCapabilities({ all_providers: true });

      const cases: Array<{ label: string; agentId: string; expected: string | null }> = [
        { label: "stored-settled", agentId: storedSettled.id, expected: "turn-stored-7" },
        { label: "stored-unsettled", agentId: storedUnsettled.id, expected: null },
      ];
      for (const { label, agentId, expected } of cases) {
        messages.length = 0;
        await session.handleMessage({
          type: "fetch_agent_request",
          requestId: `fetch-${label}`,
          agentId,
        });
        await session.handleMessage({
          type: "wait_for_finish_request",
          requestId: `wait-${label}`,
          agentId,
        });
        const fetched = SessionOutboundMessageSchema.parse(
          findByType(messages, "fetch_agent_response"),
        );
        const waited = SessionOutboundMessageSchema.parse(
          findByType(messages, "wait_for_finish_response"),
        );
        expect(
          fetched.type === "fetch_agent_response" ? fetched.payload.agent?.lastSettledTurnId : null,
        ).toBe(expected);
        expect(
          waited.type === "wait_for_finish_response"
            ? waited.payload.final?.lastSettledTurnId
            : null,
        ).toBe(expected);
      }
    } finally {
      await session.cleanup();
    }
  });
});
