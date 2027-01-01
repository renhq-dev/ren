import {
  Client as McpClientV2,
  InMemoryTransport as InMemoryTransportV2,
} from "@modelcontextprotocol/client";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { Client as McpClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport as InMemoryTransportV1 } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AgentProfile } from "@ren/protocol/messages";
import type { StoredSchedule } from "@ren/protocol/schedule/types";
import { afterAll, describe, expect, test } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
  type ProjectRegistry,
  type WorkspaceRegistry,
} from "../../workspace-registry.js";
import type { WorkspaceArchive } from "../../workspace-archive/index.js";
import type { TerminalManager } from "../../../terminal/terminal-manager.js";
import type { TerminalSession } from "../../../terminal/terminal.js";
import type { ScheduleService } from "../../schedule/service.js";
import type { AgentManager, ManagedAgent } from "../agent-manager.js";
import { createTestEnsureAgentInitialized } from "../test-utils/agent-loading.js";
import type { AgentStorage } from "../agent-storage.js";
import type { AgentMessageDelivery } from "../agent-messages/index.js";
import type { AgentSubscriptions } from "../agent-subscriptions/index.js";
import type { ToolHosts } from "../host-operations/index.js";
import { createAgentMcpServer } from "../mcp-server.js";
import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createRenToolCatalog, type RenToolHostDependencies } from "./ren-tools.js";
import {
  serializeRenToolOutputSchema,
  toRenToolOutputZodSchema,
} from "./ren-tool-serialization.js";
import type { AgentSession } from "../agent-sdk-types.js";
import { BUILTIN_TOOL_METADATA, isToolAllowedInScope } from "./tool-metadata.js";

const SERVER_ID = "server-local";
const CALLER_AGENT_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_AGENT_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID = "wks-local-1";
const PROJECT_ID = "prj-local-1";
const REPO_CWD = createTempDirSync("ren-conformance-repo-", { cleanup: "manual" });
const NOW_ISO = "2026-12-20T00:00:00.000Z";

afterAll(() => {
  removeTempDirSync(REPO_CWD);
});

type IdleManagedAgent = Extract<ManagedAgent, { lifecycle: "idle" }>;

function createAgent(id: string, overrides: Partial<IdleManagedAgent> = {}): IdleManagedAgent {
  const session = {} as AgentSession;
  return {
    id,
    provider: "codex",
    cwd: REPO_CWD,
    workspaceId: WORKSPACE_ID,
    lifecycle: "idle",
    activeForegroundTurnId: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    turnCallers: new Map(),
    permissionCallers: new Map(),
    pendingTurnClaim: null,
    currentModeId: "default",
    availableModes: [{ id: "default", label: "Default" }],
    labels: id === TARGET_AGENT_ID ? { "ren.parent-agent-id": CALLER_AGENT_ID } : {},
    pendingPermissions: new Map(),
    bufferedPermissionResolutions: new Map(),
    inFlightPermissionResponses: new Set(),
    policyAnsweredPermissions: new Set(),
    foregroundTurnWaiters: new Set(),
    finalizedForegroundTurnIds: new Set(),
    unsubscribeSession: null,
    config: {
      provider: "codex",
      cwd: REPO_CWD,
      modeId: "default",
      model: "gpt-5.4",
      title: id === CALLER_AGENT_ID ? "Caller Agent" : "Target Agent",
    },
    createdAt: new Date(NOW_ISO),
    updatedAt: new Date(NOW_ISO),
    lastUserMessageAt: null,
    attention: { requiresAttention: false },
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
      supportsRewindBoth: false,
    },
    session,
    metadata: {},
    persistence: null,
    ...overrides,
  };
}

function createWorkspaceRecord(
  overrides: Partial<Parameters<typeof createPersistedWorkspaceRecord>[0]> = {},
): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    cwd: REPO_CWD,
    kind: "directory",
    displayName: "Conformance Workspace",
    title: "Conformance Workspace",
    isRenOwnedDirectory: false,
    background: false,
    metadata: {},
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    archivedAt: null,
    ...overrides,
  });
}

function createStoredSchedule(overrides: Partial<StoredSchedule> = {}): StoredSchedule {
  return {
    id: "sch-1",
    name: "Daily check",
    prompt: "Run status check",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: {
      type: "new-agent",
      config: { provider: "codex", cwd: REPO_CWD, isolation: "local" },
    },
    status: "active",
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    nextRunAt: NOW_ISO,
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs: [
      {
        id: "run-1",
        scheduledFor: NOW_ISO,
        startedAt: NOW_ISO,
        endedAt: NOW_ISO,
        status: "succeeded",
        agentId: TARGET_AGENT_ID,
        output: "ok",
        error: null,
      },
    ],
    ...overrides,
  };
}

function createConformanceDeps(options?: { archiveBlocked?: boolean }): RenToolHostDependencies {
  const callerAgent = createAgent(CALLER_AGENT_ID);
  const targetAgent = createAgent(TARGET_AGENT_ID, {
    pendingPermissions: new Map([
      [
        "perm-1",
        {
          id: "perm-1",
          provider: "codex",
          name: "Bash",
          kind: "tool",
          title: "Run command",
          input: {},
          suggestions: [],
          actions: [],
          metadata: {},
        },
      ],
    ]),
  });
  const agents = new Map<string, ManagedAgent>([
    [CALLER_AGENT_ID, callerAgent],
    [TARGET_AGENT_ID, targetAgent],
  ]);
  const workspace = createWorkspaceRecord();
  const workspaces = new Map<string, PersistedWorkspaceRecord>([[WORKSPACE_ID, workspace]]);
  const schedule = createStoredSchedule();
  const heartbeat = createStoredSchedule({
    id: "hb-1",
    name: "Check-in",
    target: { type: "agent", agentId: CALLER_AGENT_ID },
  });
  const terminalRecord = {
    id: "term-1",
    name: "Shell",
    cwd: REPO_CWD,
    workspaceId: WORKSPACE_ID,
    kill: () => {},
    send: () => {},
    getReplayPreamble: () => "",
  } satisfies Pick<
    TerminalSession,
    "id" | "name" | "cwd" | "workspaceId" | "kill" | "send" | "getReplayPreamble"
  >;
  const profile: AgentProfile = {
    id: "prof-1",
    name: "Default Codex",
    provider: "codex",
    model: "gpt-5.4",
    notes: "Conformance profile",
  };
  const agentManager = {
    getAgent: (id) => agents.get(id) ?? null,
    listAgents: () => [...agents.values()],
    describeTimeline: async () => ({
      epoch: "epoch-conformance",
      seq: 0,
      size: 0,
      retirementCount: 0,
      activeSegmentStartSeq: 0,
      rewind: null,
      providerSwitch: null,
    }),
    walkTimelineBack: async function* () {},
    getPluginTools: () => [],
    canSteer: () => true,
    hasInFlightRun: () => false,
    hasPendingWakeup: () => false,
    hasPendingPermissions: () => false,
    tryRunOutOfBand: async () => false,
    streamAgent: (_id, _prompt, _opts, promptStart) => {
      promptStart?.bind?.({
        start: { status: "started", turnId: "turn-1" },
        turnStartedPromise: Promise.resolve(),
        settledPromise: new Promise(() => {}),
      } as Parameters<NonNullable<typeof promptStart>["bind"]>[0]);
      return (async function* () {})();
    },
    reloadStalePluginSession: async () => undefined,
    getAgentWaitingOn: () => 0,
    getAgentWaitingPeers: () => [],
    getAgentSubscribedTo: () => [],
    getAgentLocalWaitingOn: () => 0,
    getAgentBackgroundWorkSummary: () => undefined,
    ensureAgentInitialized: createTestEnsureAgentInitialized((agentId) => agents.get(agentId)),
    effectiveOptionsFor: (_provider, own) => own ?? {},
    resolveCapabilitiesFor: () => null,
    createAgent: async () => targetAgent,
    applyAgentConfig: async () => null,
    updateAgentMetadata: async () => {},
    getActiveCaller: () => null,
    archiveAgentForClient: async () => ({ archivedAt: NOW_ISO }),
    cancelAgentRun: async () => ({ status: "settled" }),
    closeAgent: async () => {},
    respondToPermission: async () => {},
    listDraftControls: async () => ({ controls: [], options: {}, defaults: {} }),
    listProviderSubagentActivity: async () => [],
    listBusyAgentIds: () => [],
  } satisfies Pick<
    AgentManager,
    | "getAgent"
    | "listAgents"
    | "describeTimeline"
    | "walkTimelineBack"
    | "getPluginTools"
    | "canSteer"
    | "hasInFlightRun"
    | "hasPendingWakeup"
    | "hasPendingPermissions"
    | "tryRunOutOfBand"
    | "streamAgent"
    | "reloadStalePluginSession"
    | "getAgentWaitingOn"
    | "getAgentWaitingPeers"
    | "getAgentSubscribedTo"
    | "getAgentLocalWaitingOn"
    | "getAgentBackgroundWorkSummary"
    | "ensureAgentInitialized"
    | "effectiveOptionsFor"
    | "resolveCapabilitiesFor"
    | "createAgent"
    | "applyAgentConfig"
    | "updateAgentMetadata"
    | "getActiveCaller"
    | "archiveAgentForClient"
    | "cancelAgentRun"
    | "closeAgent"
    | "respondToPermission"
    | "listDraftControls"
    | "listProviderSubagentActivity"
    | "listBusyAgentIds"
  > as unknown as AgentManager;

  const agentStorage = {
    get: async () => null,
    getMany: async () => new Map(),
    queryRows: async () => ({ rows: [], endPosition: null }),
    countByWorkspace: async () => new Map(),
    listActive: async () => [],
    listByWorkspaces: async () => [],
    lastUserMessageAtByWorkspace: async () => new Map(),
  } satisfies Pick<
    AgentStorage,
    | "get"
    | "getMany"
    | "queryRows"
    | "countByWorkspace"
    | "listActive"
    | "listByWorkspaces"
    | "lastUserMessageAtByWorkspace"
  > as unknown as AgentStorage;

  const providerEntries = [
    {
      provider: "codex",
      label: "Codex",
      description: "Codex provider",
      enabled: true,
      modes: [{ id: "default", label: "Default" }],
      status: "ready" as const,
    },
    {
      provider: "claude",
      label: "Claude",
      description: "Claude provider",
      enabled: true,
      modes: [],
      status: "unavailable" as const,
      error: "Missing API key",
    },
  ];
  const providerSnapshotManager = {
    listRegisteredProviderIds: () => providerEntries.map((entry) => entry.provider),
    listProviders: async () => providerEntries,
    getProvider: async ({ provider }) =>
      providerEntries.find((entry) => entry.provider === provider) ?? providerEntries[0],
    listModels: async () => [{ provider: "codex", id: "gpt-5.4", label: "GPT-5.4" }],
    resolveCreateConfig: async ({ requestedMode, providerOptions }) => ({
      modeId: requestedMode ?? "default",
      providerOptions,
    }),
  } satisfies Pick<
    ProviderSnapshotManager,
    | "listRegisteredProviderIds"
    | "listProviders"
    | "getProvider"
    | "listModels"
    | "resolveCreateConfig"
  > as unknown as ProviderSnapshotManager;

  const workspaceRegistry = {
    get: async (id) => workspaces.get(id) ?? null,
    listActive: async () => [...workspaces.values()],
    listMetadataByIds: async (ids) => {
      const out = new Map();
      for (const id of ids) {
        const ws = workspaces.get(id);
        if (ws) {
          out.set(id, {
            workspaceId: ws.workspaceId,
            projectId: ws.projectId,
            background: ws.background,
            archivedAt: ws.archivedAt,
          });
        }
      }
      return out;
    },
    listWorkspaceIdsByFilter: async (filter) =>
      [...workspaces.values()]
        .filter((ws) => {
          if (filter.projectIds !== undefined) {
            if (ws.projectId === null || !filter.projectIds.includes(ws.projectId)) return false;
          }
          if (filter.projectlessOnly && ws.projectId !== null) return false;
          if (filter.backgroundOnly && !ws.background) return false;
          return true;
        })
        .map((ws) => ws.workspaceId),
    upsert: async (record) => {
      workspaces.set(record.workspaceId, record);
    },
    update: async (id, updater) => {
      const current = workspaces.get(id);
      if (!current) {
        return null;
      }
      const next = updater(current);
      workspaces.set(id, next);
      return next;
    },
  } satisfies Pick<
    WorkspaceRegistry,
    "get" | "listActive" | "listMetadataByIds" | "listWorkspaceIdsByFilter" | "upsert" | "update"
  >;

  const projectRecord = {
    projectId: PROJECT_ID,
    kind: "non_git",
    rootPath: REPO_CWD,
    displayName: "Conformance Project",
    customName: null,
    projectKey: null,
    defaultBaseBranch: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    archivedAt: null,
  } satisfies PersistedProjectRecord;
  const projectRegistry = {
    get: async () => projectRecord,
    list: async () => [projectRecord],
  } satisfies Pick<ProjectRegistry, "get" | "list">;

  const terminalManager = {
    listDirectories: () => [REPO_CWD],
    getTerminals: async () => [terminalRecord as unknown as TerminalSession],
    getTerminal: (id) =>
      id === "term-1" ? (terminalRecord as unknown as TerminalSession) : undefined,
    createTerminal: async () => terminalRecord as unknown as TerminalSession,
    captureTerminal: async () => ({ lines: ["hello"], totalLines: 1 }),
  } satisfies Pick<
    TerminalManager,
    "listDirectories" | "getTerminals" | "getTerminal" | "createTerminal" | "captureTerminal"
  > as unknown as TerminalManager;

  const scheduleService = {
    createOrReplace: async (input) => (input.target.type === "agent" ? heartbeat : schedule),
    list: async () => [schedule, heartbeat],
    inspect: async (id) => (id === "hb-1" ? heartbeat : schedule),
    pause: async () => schedule,
    resume: async () => schedule,
    delete: async () => {},
    update: async () => schedule,
    logs: async () => schedule.runs,
    runOnce: async () => ({ schedule, runId: "run-1" }),
  } satisfies Pick<
    ScheduleService,
    | "createOrReplace"
    | "list"
    | "inspect"
    | "pause"
    | "resume"
    | "delete"
    | "update"
    | "logs"
    | "runOnce"
  > as unknown as ScheduleService;

  const subscriptionRecord = {
    id: "sub-1",
    subscriberAgentId: CALLER_AGENT_ID,
    targetAgentId: TARGET_AGENT_ID,
    targetServerId: null,
    boundToParent: false,
    lastNotifiedTurnId: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };
  const listedSubscription = {
    agentId: TARGET_AGENT_ID,
    boundToParent: false,
    createdAt: NOW_ISO,
  };
  const agentSubscriptions = {
    subscribe: async () => subscriptionRecord,
    unsubscribe: async () => true,
    listBySubscriber: async () => [listedSubscription],
    isSubscribed: () => false,
  } satisfies Pick<
    AgentSubscriptions,
    "subscribe" | "unsubscribe" | "listBySubscriber" | "isSubscribed"
  > as unknown as AgentSubscriptions;

  const hosts = {
    directory: async () => ({
      self: { serverId: SERVER_ID, label: "Local" },
      hosts: [],
    }),
  } satisfies Pick<ToolHosts, "directory"> as unknown as ToolHosts;

  const workspaceArchive = {
    archive: async () =>
      options?.archiveBlocked
        ? {
            status: "blocked" as const,
            warnings: [{ code: "active_agents" as const, message: "Agent is still running" }],
          }
        : {
            status: "archived" as const,
            archivedAt: NOW_ISO,
            archivedAgentIds: [TARGET_AGENT_ID],
            archivedWorkspaceIds: [WORKSPACE_ID],
            removedDirectory: false,
          },
  } satisfies Pick<WorkspaceArchive, "archive"> as unknown as WorkspaceArchive;

  const agentMessages = {
    hasPending: () => false,
    sendDirect: async (direct, send) =>
      send({
        prompt: direct.prompt,
        uploadedImages: direct.uploadedImages ?? [],
        authorsByMessageId: new Map(),
        messageId: direct.messageId,
        sessionMode: direct.sessionMode,
        unarchive: direct.unarchive ?? false,
      }),
    enqueue: async () => ({
      status: "queued" as const,
      messageId: "msg-1",
      activeTurnBehavior: "queue" as const,
      guidance: "Queued.",
      dispatched: Promise.resolve("turn_started" as const),
    }),
  } satisfies Pick<
    AgentMessageDelivery,
    "hasPending" | "sendDirect" | "enqueue"
  > as unknown as AgentMessageDelivery;

  return {
    serverId: SERVER_ID,
    hosts: () => hosts,
    agentManager,
    agentStorage,
    agentMessages: () => agentMessages,
    agentSubscriptions: () => agentSubscriptions,
    providerSnapshotManager,
    daemonConfigStore: {
      get: () => ({ agentProfiles: [profile] }),
    } as RenToolHostDependencies["daemonConfigStore"],
    workspaceRegistry,
    projectRegistry,
    terminalManager,
    scheduleService,
    projectConfigStore: createTestProjectConfigStore(),
    listActiveWorkspaces: async () => [workspace],
    createWorkspaceArchive: () => workspaceArchive,
    createDirectoryWorkspace: async (_cwd, title) =>
      createWorkspaceRecord({ title: title ?? "Created Workspace" }),
    emitWorkspaceUpdatesForWorkspaceIds: async () => {},
    callerAgentId: CALLER_AGENT_ID,
    logger: createTestLogger(),
  };
}

const TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  list_hosts: {},
  create_workspace: { isolation: "local", path: REPO_CWD, title: "New WS" },
  list_workspaces: {},
  inspect_workspace: { workspaceId: WORKSPACE_ID },
  archive_workspace: { workspaceId: WORKSPACE_ID },
  update_workspace: { workspaceId: WORKSPACE_ID, title: "Updated WS" },
  create_agent: {
    title: "Child Agent",
    provider: "codex/gpt-5.4",
    initialPrompt: "Say hi",
    workspaceId: WORKSPACE_ID,
  },
  send_agent_prompt: { agentId: TARGET_AGENT_ID, prompt: "Ping" },
  subscribe_agent: { agentId: TARGET_AGENT_ID },
  unsubscribe_agent: { agentId: TARGET_AGENT_ID },
  list_agent_subscriptions: {},
  get_agent_status: { agentId: TARGET_AGENT_ID },
  get_agent_activity: { agentId: TARGET_AGENT_ID },
  list_agents: {},
  cancel_agent: { agentId: TARGET_AGENT_ID },
  archive_agent: { agentId: TARGET_AGENT_ID },
  kill_agent: { agentId: TARGET_AGENT_ID },
  update_agent: { agentId: TARGET_AGENT_ID, name: "Renamed Agent" },
  set_agent_mode: { agentId: TARGET_AGENT_ID, modeId: "default" },
  list_pending_permissions: {},
  respond_to_permission: {
    agentId: TARGET_AGENT_ID,
    requestId: "perm-1",
    response: { behavior: "allow" },
  },
  list_providers: {},
  list_models: { provider: "codex" },
  list_profiles: {},
  inspect_provider: { provider: "codex/gpt-5.4", cwd: REPO_CWD },
  list_terminals: { cwd: REPO_CWD },
  create_terminal: { cwd: REPO_CWD, name: "Shell" },
  kill_terminal: { terminalId: "term-1" },
  capture_terminal: { terminalId: "term-1" },
  send_terminal_keys: { terminalId: "term-1", keys: "Enter" },
  create_schedule: {
    prompt: "Run check",
    cron: "0 9 * * *",
    provider: "codex/gpt-5.4",
    cwd: REPO_CWD,
  },
  create_heartbeat: { prompt: "Ping me", cron: "*/15 * * * *" },
  delete_heartbeat: { id: "hb-1" },
  list_schedules: {},
  inspect_schedule: { id: "sch-1" },
  pause_schedule: { id: "sch-1" },
  resume_schedule: { id: "sch-1" },
  delete_schedule: { id: "sch-1" },
  update_schedule: { id: "sch-1", name: "Updated check" },
  schedule_logs: { id: "sch-1" },
  run_schedule_once: { id: "sch-1" },
};

const EXPECTED_TOOL_NAMES = Object.entries(BUILTIN_TOOL_METADATA)
  .filter(([, meta]) => meta.group !== "ren" && isToolAllowedInScope(meta.scope, "agent"))
  .map(([name]) => name)
  .sort();

const conformanceAjv = new AjvJsonSchemaValidator();

describe("ren built-in tool output schema conformance", () => {
  test("fixture table covers every built-in tool", () => {
    expect(Object.keys(TOOL_INPUTS).sort()).toEqual(EXPECTED_TOOL_NAMES);
  });

  test.each(EXPECTED_TOOL_NAMES)(
    "%s returns structuredContent valid under both Zod and AJV",
    async (name) => {
      const catalog = createRenToolCatalog(createConformanceDeps());
      const tool = catalog.getTool(name);
      expect(tool, `${name} missing from catalog`).toBeDefined();
      expect(tool?.outputSchema, `${name} missing outputSchema`).toBeDefined();

      const result = await catalog.executeTool(name, TOOL_INPUTS[name]);
      expect(
        result.isError,
        `${name} returned unexpected isError=true (${JSON.stringify(result.structuredContent ?? result.content)})`,
      ).not.toBe(true);

      if (name === "update_workspace") {
        expect(result.structuredContent).toMatchObject({ title: "Updated WS" });
      }

      const zodSchema = toRenToolOutputZodSchema(tool!.outputSchema!);
      const zodCheck = zodSchema.safeParse(result.structuredContent);
      expect(
        zodCheck.success,
        zodCheck.success ? undefined : `${name}: Zod failed: ${zodCheck.error.message}`,
      ).toBe(true);

      const serialized = serializeRenToolOutputSchema(tool!);
      expect(serialized, `${name}: serialized outputSchema was undefined`).toBeDefined();
      const validate = conformanceAjv.getValidator(
        serialized as Parameters<AjvJsonSchemaValidator["getValidator"]>[0],
      );
      const ajvCheck = validate(result.structuredContent);
      expect(ajvCheck.valid, `${name}: AJV failed: ${ajvCheck.errorMessage}`).toBe(true);
    },
  );

  test("list_providers explicitly declares status and error in its serialized outputSchema", async () => {
    const catalog = createRenToolCatalog(createConformanceDeps());
    const tool = catalog.getTool("list_providers");
    expect(tool).toBeDefined();

    const serialized = serializeRenToolOutputSchema(tool!) as {
      properties?: {
        providers?: {
          items?: {
            properties?: Record<string, unknown>;
          };
        };
      };
    };
    const itemProps = serialized.properties?.providers?.items?.properties ?? {};
    expect(itemProps).toHaveProperty("status");
    expect(itemProps).toHaveProperty("error");

    const result = await catalog.executeTool("list_providers", {});
    expect(result.isError).not.toBe(true);
    const providers = (result.structuredContent as { providers: Array<Record<string, unknown>> })
      .providers;
    expect(providers.find((entry) => entry.id === "codex")?.status).toBe("available");
    expect(providers.find((entry) => entry.id === "claude")).toMatchObject({
      status: "unavailable",
      error: "Missing API key",
    });
  });

  test.each([
    {
      label: "@modelcontextprotocol/client v2",
      connect: async (server: Awaited<ReturnType<typeof createAgentMcpServer>>) => {
        const client = new McpClientV2({ name: "conformance-v2", version: "1.0.0" });
        const [clientTransport, serverTransport] = InMemoryTransportV2.createLinkedPair();
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        return client;
      },
    },
    {
      label: "@modelcontextprotocol/sdk v1",
      connect: async (server: Awaited<ReturnType<typeof createAgentMcpServer>>) => {
        const client = new McpClientV1({ name: "conformance-v1", version: "1.0.0" });
        const [clientTransport, serverTransport] = InMemoryTransportV1.createLinkedPair();
        await server.connect(serverTransport as Parameters<typeof server.connect>[0]);
        await client.connect(clientTransport);
        return client;
      },
    },
  ])(
    "$label omits outputSchema on tools/list, succeeds on normal/error calls",
    async ({ connect }) => {
      const server = await createAgentMcpServer(createConformanceDeps({ archiveBlocked: true }));
      const client = await connect(server);
      try {
        const listed = await client.listTools();
        expect(listed.tools.map((tool) => tool.name)).toEqual(
          expect.arrayContaining(["list_agents", "archive_workspace"]),
        );
        for (const tool of listed.tools) {
          expect(tool, `${tool.name} must omit outputSchema`).not.toHaveProperty("outputSchema");
        }

        const agentsResult = await client.callTool({ name: "list_agents", arguments: {} });
        expect(agentsResult.isError).not.toBe(true);
        expect(agentsResult.structuredContent).toMatchObject({
          serverId: SERVER_ID,
          totalCount: expect.any(Number),
          hasMore: false,
        });

        const blockedResult = await client.callTool({
          name: "archive_workspace",
          arguments: { workspaceId: WORKSPACE_ID },
        });
        expect(blockedResult.isError).toBe(true);
        expect(blockedResult.structuredContent).toMatchObject({
          workspaceId: WORKSPACE_ID,
          blocked: true,
        });
      } finally {
        await client.close();
        await server.close();
      }
    },
  );
});
