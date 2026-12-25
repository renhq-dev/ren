import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type { SessionOutboundMessage } from "@ren/protocol/messages";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
} from "./agent/agent-messages/index.js";
import { AgentRunState, type ForegroundPromptStart } from "./agent/agent-run-state.js";
import type { ManagedAgent } from "./agent/agent-manager.js";
import { MessageReceipts } from "./message-receipts/index.js";
import { Session, type SessionOptions } from "./session.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import {
  DaemonClient as SharedDaemonClient,
  type WebSocketLike,
} from "@ren/client/internal/daemon-client";
import { createTestRenDaemon, type TestRenDaemon } from "./test-utils/ren-daemon.js";
import {
  asAgentManager,
  asAgentStorage,
  asCheckoutDiffManager,
  asDaemonConfigStore,
  asGitHubService,
  asScheduleService,
  asWorkspaceGitService,
  createAgentMessageDeliveryStub,
  createProviderSnapshotManagerStub,
  createTestCreationService,
  createTestProjectConfigResources,
} from "./test-utils/session-stubs.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeManagedAgent(overrides: Partial<ManagedAgent> = {}): ManagedAgent {
  const now = new Date("2026-12-25T00:00:00.000Z");
  return {
    id: "agent-1",
    provider: "claude",
    cwd: "/tmp/repo",
    status: "idle",
    config: { provider: "claude", cwd: "/tmp/repo", title: "Fitness" },
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
      supportsRewindBoth: false,
    },
    currentModeId: "default",
    availableModes: [],
    pendingPermissions: new Map(),
    attention: {
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
    },
    labels: {},
    lifecycle: "running",
    persistence: null,
    ...overrides,
  } as ManagedAgent;
}

function createSessionHarness(options: {
  receiptDir: string;
  agentManager?: { [K in keyof SessionOptions["agentManager"]]?: unknown };
  agentStorage?: { [K in keyof SessionOptions["agentStorage"]]?: unknown };
  agentMessages?: SessionOptions["agentMessages"];
}) {
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const messages: SessionOutboundMessage[] = [];
  const github = { invalidate: vi.fn() };
  const session = new Session({
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    messageReceipts: new MessageReceipts(options.receiptDir),
    agentMessages: options.agentMessages ?? createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    ...createTestProjectConfigResources(),
    clientId: "test-send-recovery",
    onMessage: (message) => messages.push(message),
    onMessageToSource: (source, message) => targeted.push({ source, message }),
    logger: pino({ level: "silent" }),
    renHome: options.receiptDir,
    agentManager: asAgentManager({
      listAgents: vi.fn(() => []),
      listProviderAvailability: vi.fn(async () => []),
      invalidateProviderAvailability: vi.fn(),
      subscribe: vi.fn(() => () => {}),
      waitForAgentClose: vi.fn(async () => undefined),
      tryRunOutOfBand: vi.fn(async () => false),
      hasInFlightRun: vi.fn(() => false),
      reloadStalePluginSession: vi.fn(async () => {}),
      reloadAgentSession: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
      ...options.agentManager,
    }),
    agentStorage: asAgentStorage({
      get: vi.fn(async () => ({ id: "agent-1", title: "Fitness", lastUserMessageAt: null })),
      list: vi.fn(async () => []),
      ...options.agentStorage,
    }),
    projectRegistry: {
      list: vi.fn(async () => []),
      get: vi.fn(),
      getOrCreateActiveByRoot: vi.fn(),
      upsert: vi.fn(),
      archive: vi.fn(),
      remove: vi.fn(),
      initialize: vi.fn(),
    },
    workspaceRegistry: {
      listActive: async () => [],
      get: vi.fn(),
      list: vi.fn(async () => []),
    },
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({}),
    github: asGitHubService(github),
    workspaceGitService: asWorkspaceGitService({
      getCheckout: vi.fn(),
      getSnapshot: vi.fn(),
      suggestBranchesForCwd: vi.fn(),
      resolveRepoRoot: vi.fn(),
      getWorkspaceGitMetadata: vi.fn(),
      resolveForge: vi.fn(async () => ({ forge: "github", service: github })),
      invalidateForge: vi.fn(),
    }),
    daemonConfigStore: asDaemonConfigStore({
      readServicePorts: async () => undefined,
      get: vi.fn(() => ({ mcp: { enabled: true }, providers: {} })),
      onChange: vi.fn(() => () => {}),
    }),
    terminalManager: null,
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    permissions: OWNER_PERMISSIONS,
  });
  return { session, messages, targeted };
}

function readReceiptStates(receiptDir: string): Array<{ state: string; agentId: string }> {
  return readdirSync(receiptDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const parsed = JSON.parse(readFileSync(join(receiptDir, name), "utf8")) as {
        state: string;
        agentId: string;
      };
      return { state: parsed.state, agentId: parsed.agentId };
    });
}

function pendingStream(finish: Promise<void>) {
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      await finish;
      return { done: true as const, value: undefined };
    },
  };
}

describe("send reconnect recovery (daemon server)", () => {
  it("completes receipt after socket detaches during send_agent_message_request and deduplicates retry", async () => {
    const receiptDir = makeTempDir("ren-send-detach-");
    const runState = new AgentRunState();
    const agent = makeManagedAgent();
    let streamCalls = 0;
    let boundRun: ReturnType<AgentRunState["createPendingRun"]> | null = null;
    const dispatched = Promise.withResolvers<void>();
    const finishIterator = Promise.withResolvers<void>();

    const { session, targeted } = createSessionHarness({
      receiptDir,
      agentManager: {
        getAgent: (id: string) => (id === "agent-1" ? agent : undefined),
        streamAgent: (
          agentId: string,
          _prompt: unknown,
          _opts: unknown,
          promptStart?: ForegroundPromptStart,
        ) => {
          streamCalls += 1;
          boundRun = runState.createPendingRun(agentId);
          promptStart?.bind(boundRun);
          dispatched.resolve();
          return pendingStream(finishIterator.promise);
        },
      },
    });

    const source1 = { id: "ws-1" };
    const source2 = { id: "ws-2" };
    session.updateClientCapabilities({ owned_subscriptions: true }, source1);

    try {
      const firstRequest = session.handleMessage(
        {
          type: "send_agent_message_request",
          requestId: "req-1",
          agentId: "agent-1",
          text: "2 kurumafu large",
          messageId: "msg-1",
        },
        source1,
      );

      await dispatched.promise;
      expect(readReceiptStates(receiptDir)).toEqual([{ state: "pending", agentId: "agent-1" }]);

      session.clearAgentTimelineSubscription(source1);
      session.updateClientCapabilities({ owned_subscriptions: true }, source2);

      const retryRequest = session.handleMessage(
        {
          type: "send_agent_message_request",
          requestId: "req-2",
          agentId: "agent-1",
          text: "2 kurumafu large",
          messageId: "msg-1",
        },
        source2,
      );

      runState.settleForegroundStart(boundRun!, { status: "started", turnId: "turn-1" });
      await Promise.all([firstRequest, retryRequest]);

      expect(streamCalls).toBe(1);
      expect(readReceiptStates(receiptDir)).toEqual([{ state: "completed", agentId: "agent-1" }]);
      expect(targeted.filter((entry) => entry.source === source1)).toEqual([]);
      expect(targeted.filter((entry) => entry.source === source2)).toEqual([
        expect.objectContaining({
          source: source2,
          message: {
            type: "send_agent_message_response",
            payload: {
              requestId: "req-2",
              agentId: "agent-1",
              accepted: true,
              error: null,
            },
          },
        }),
      ]);
    } finally {
      finishIterator.resolve();
      await session.cleanup();
    }
  });

  it("completes receipt after socket detaches during agent.provider.switch.request and deduplicates retry", async () => {
    const receiptDir = makeTempDir("ren-switch-detach-");
    const runState = new AgentRunState();
    let currentAgent = makeManagedAgent({ provider: "claude" });
    let switchCalls = 0;
    let streamCalls = 0;
    let boundRun: ReturnType<AgentRunState["createPendingRun"]> | null = null;
    const dispatched = Promise.withResolvers<void>();
    const finishIterator = Promise.withResolvers<void>();

    const { session, targeted } = createSessionHarness({
      receiptDir,
      agentManager: {
        getAgent: (id: string) => (id === "agent-1" ? currentAgent : undefined),
        switchAgentProvider: async (
          agentId: string,
          params: {
            toProvider: string;
            admitFirstTurn: (
              result: { agent: ManagedAgent; handoffPrompt: string },
              token: string,
            ) => Promise<void>;
          },
        ) => {
          switchCalls += 1;
          currentAgent = makeManagedAgent({ provider: params.toProvider });
          await params.admitFirstTurn(
            { agent: currentAgent, handoffPrompt: "switch prompt" },
            "tok-1",
          );
          return { agent: currentAgent };
        },
        streamAgent: (
          agentId: string,
          _prompt: unknown,
          _opts: unknown,
          promptStart?: ForegroundPromptStart,
        ) => {
          streamCalls += 1;
          boundRun = runState.createPendingRun(agentId);
          promptStart?.bind(boundRun);
          dispatched.resolve();
          return pendingStream(finishIterator.promise);
        },
      },
    });

    const source1 = { id: "ws-1" };
    const source2 = { id: "ws-2" };
    session.updateClientCapabilities({ owned_subscriptions: true }, source1);

    try {
      const firstRequest = session.handleMessage(
        {
          type: "agent.provider.switch.request",
          requestId: "req-sw-1",
          agentId: "agent-1",
          provider: "codex",
          model: "gpt-5.4",
          text: "continue on codex",
          messageId: "sw-1",
        },
        source1,
      );

      await dispatched.promise;
      expect(readReceiptStates(receiptDir)).toEqual([{ state: "pending", agentId: "agent-1" }]);

      session.clearAgentTimelineSubscription(source1);
      session.updateClientCapabilities({ owned_subscriptions: true }, source2);

      const retryRequest = session.handleMessage(
        {
          type: "agent.provider.switch.request",
          requestId: "req-sw-2",
          agentId: "agent-1",
          provider: "codex",
          model: "gpt-5.4",
          text: "continue on codex",
          messageId: "sw-1",
        },
        source2,
      );

      runState.settleForegroundStart(boundRun!, { status: "started", turnId: "turn-sw-1" });
      await Promise.all([firstRequest, retryRequest]);

      expect(switchCalls).toBe(1);
      expect(streamCalls).toBe(1);
      expect(readReceiptStates(receiptDir)).toEqual([{ state: "completed", agentId: "agent-1" }]);
      expect(targeted.filter((entry) => entry.source === source1)).toEqual([]);
      expect(targeted.filter((entry) => entry.source === source2)).toEqual([
        expect.objectContaining({
          source: source2,
          message: expect.objectContaining({
            type: "agent.provider.switch.response",
            payload: expect.objectContaining({
              requestId: "req-sw-2",
              agentId: "agent-1",
              accepted: true,
              error: null,
              agent: expect.objectContaining({ provider: "codex" }),
            }),
          }),
        }),
      ]);
    } finally {
      finishIterator.resolve();
      await session.cleanup();
    }
  });

  it("keeps receipt pending and rejects cleanly on real provider start failure", async () => {
    const receiptDir = makeTempDir("ren-send-fail-");
    const runState = new AgentRunState();
    const agent = makeManagedAgent();
    let streamCalls = 0;

    const { session, targeted } = createSessionHarness({
      receiptDir,
      agentManager: {
        getAgent: (id: string) => (id === "agent-1" ? agent : undefined),
        streamAgent: (
          agentId: string,
          _prompt: unknown,
          _opts: unknown,
          promptStart?: ForegroundPromptStart,
        ) => {
          streamCalls += 1;
          const run = runState.createPendingRun(agentId);
          promptStart?.bind(run);
          queueMicrotask(() => {
            runState.settleForegroundStart(run, {
              status: "failed",
              error: "provider start failed",
            });
            runState.settleForegroundRun(agentId, run.token);
          });
          return pendingStream(Promise.resolve());
        },
      },
    });

    const source = { id: "ws-1" };
    session.updateClientCapabilities({ owned_subscriptions: true }, source);

    try {
      await session.handleMessage(
        {
          type: "send_agent_message_request",
          requestId: "req-fail-1",
          agentId: "agent-1",
          text: "hello",
          messageId: "msg-fail-1",
        },
        source,
      );

      expect(readReceiptStates(receiptDir)).toEqual([{ state: "pending", agentId: "agent-1" }]);
      expect(targeted).toContainEqual(
        expect.objectContaining({
          source,
          message: {
            type: "send_agent_message_response",
            payload: {
              requestId: "req-fail-1",
              agentId: "agent-1",
              accepted: false,
              error: "provider start failed",
            },
          },
        }),
      );

      targeted.length = 0;
      await session.handleMessage(
        {
          type: "send_agent_message_request",
          requestId: "req-fail-2",
          agentId: "agent-1",
          text: "hello",
          messageId: "msg-fail-1",
        },
        source,
      );

      expect(streamCalls).toBe(1);
      expect(targeted).toContainEqual(
        expect.objectContaining({
          source,
          message: {
            type: "send_agent_message_response",
            payload: {
              requestId: "req-fail-2",
              agentId: "agent-1",
              accepted: false,
              error: "agent_request_outcome_unknown",
            },
          },
        }),
      );
    } finally {
      await session.cleanup();
    }
  });

  it("queued provider switch deduplicates retries while queued and omits queued status once delivered", async () => {
    const receiptDir = makeTempDir("ren-queued-switch-");
    const listeners = new Set<(id: string) => void>();
    let running = true;
    const dispatched: string[] = [];
    const receipts = new MessageReceipts(receiptDir);
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => running,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onDelivered: async ({ recipientId, id, fingerprint }) => {
        if (fingerprint) {
          await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        }
      },
      dispatch: async (batch) => {
        dispatched.push(...batch.messageIds);
        return "turn_started";
      },
      onError: (error) => {
        throw error;
      },
    });
    const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
    const github = { invalidate: vi.fn() };
    const session = new Session({
      workspaceRuntimeStore: createWorkspaceRuntimeStore(),
      messageReceipts: receipts,
      agentMessages,
      creationService: createTestCreationService(),
      ...createTestProjectConfigResources(),
      clientId: "test-queued-switch",
      onMessage: () => {},
      onMessageToSource: (source, message) => targeted.push({ source, message }),
      logger: pino({ level: "silent" }),
      renHome: receiptDir,
      agentManager: asAgentManager({
        listAgents: vi.fn(() => []),
        listProviderAvailability: vi.fn(async () => []),
        invalidateProviderAvailability: vi.fn(),
        subscribe: vi.fn(() => () => {}),
        waitForAgentClose: vi.fn(async () => undefined),
        getAgent: (id: string) =>
          id === "agent-1" ? makeManagedAgent({ status: running ? "running" : "idle" }) : undefined,
        setTitle: vi.fn(async () => {}),
      }),
      agentStorage: asAgentStorage({
        get: vi.fn(async () => ({ id: "agent-1", title: "Fitness", lastUserMessageAt: null })),
        list: vi.fn(async () => []),
      }),
      projectRegistry: {
        list: vi.fn(async () => []),
        get: vi.fn(),
        getOrCreateActiveByRoot: vi.fn(),
        upsert: vi.fn(),
        archive: vi.fn(),
        remove: vi.fn(),
        initialize: vi.fn(),
      },
      workspaceRegistry: {
        listActive: async () => [],
        get: vi.fn(),
        list: vi.fn(async () => []),
      },
      scheduleService: asScheduleService(),
      checkoutDiffManager: asCheckoutDiffManager({}),
      github: asGitHubService(github),
      workspaceGitService: asWorkspaceGitService({
        getCheckout: vi.fn(),
        getSnapshot: vi.fn(),
        suggestBranchesForCwd: vi.fn(),
        resolveRepoRoot: vi.fn(),
        getWorkspaceGitMetadata: vi.fn(),
        resolveForge: vi.fn(async () => ({ forge: "github", service: github })),
        invalidateForge: vi.fn(),
      }),
      daemonConfigStore: asDaemonConfigStore({
        readServicePorts: async () => undefined,
        get: vi.fn(() => ({ mcp: { enabled: true }, providers: {} })),
        onChange: vi.fn(() => () => {}),
      }),
      terminalManager: null,
      providerSnapshotManager: createProviderSnapshotManagerStub().manager,
      permissions: OWNER_PERMISSIONS,
    });

    const source = { id: "ws-q" };
    session.updateClientCapabilities({ owned_subscriptions: true }, source);
    const req = {
      type: "agent.provider.switch.request" as const,
      agentId: "agent-1",
      provider: "codex" as const,
      model: "gpt-5.4",
      text: "queued switch",
      messageId: "sw-q-1",
      activeTurnBehavior: "queue" as const,
    };

    try {
      await session.handleMessage({ ...req, requestId: "req-1" }, source);
      await session.handleMessage({ ...req, requestId: "req-2" }, source);
      expect((await agentMessages.list("agent-1")).items).toHaveLength(1);
      expect(targeted[1]?.message).toMatchObject({
        type: "agent.provider.switch.response",
        payload: { requestId: "req-2", accepted: true, deliveryStatus: "queued" },
      });

      running = false;
      for (const listener of listeners) listener("agent-1");
      await expect.poll(() => dispatched).toEqual(["sw-q-1"]);

      targeted.length = 0;
      await session.handleMessage({ ...req, requestId: "req-3" }, source);
      expect(targeted[0]?.message).toMatchObject({
        type: "agent.provider.switch.response",
        payload: { requestId: "req-3", accepted: true, error: null },
      });
      expect(
        (targeted[0]?.message as { payload?: { deliveryStatus?: string } })?.payload
          ?.deliveryStatus,
      ).toBeUndefined();
      expect(dispatched).toEqual(["sw-q-1"]);
    } finally {
      await session.cleanup();
      await agentMessages.close();
    }
  });

  it("never resurrects a withdrawn queued message or provider switch on reconnect retry", async () => {
    const receiptDir = makeTempDir("ren-withdrawn-retry-");
    const listeners = new Set<(id: string) => void>();
    let running = true;
    const dispatched: string[] = [];
    const receipts = new MessageReceipts(receiptDir);
    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => running,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onDelivered: async ({ recipientId, id, fingerprint }) => {
        if (fingerprint) {
          await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        }
      },
      dispatch: async (batch) => {
        dispatched.push(...batch.messageIds);
        return "turn_started";
      },
      onError: (error) => {
        throw error;
      },
    });
    const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
    const github = { invalidate: vi.fn() };
    const session = new Session({
      workspaceRuntimeStore: createWorkspaceRuntimeStore(),
      messageReceipts: receipts,
      agentMessages,
      creationService: createTestCreationService(),
      ...createTestProjectConfigResources(),
      clientId: "test-withdrawn-retry",
      onMessage: () => {},
      onMessageToSource: (source, message) => targeted.push({ source, message }),
      logger: pino({ level: "silent" }),
      renHome: receiptDir,
      agentManager: asAgentManager({
        listAgents: vi.fn(() => []),
        listProviderAvailability: vi.fn(async () => []),
        invalidateProviderAvailability: vi.fn(),
        subscribe: vi.fn(() => () => {}),
        waitForAgentClose: vi.fn(async () => undefined),
        getAgent: (id: string) =>
          id === "agent-1" ? makeManagedAgent({ status: running ? "running" : "idle" }) : undefined,
        setTitle: vi.fn(async () => {}),
      }),
      agentStorage: asAgentStorage({
        get: vi.fn(async () => ({ id: "agent-1", title: "Fitness", lastUserMessageAt: null })),
        list: vi.fn(async () => []),
      }),
      projectRegistry: {
        list: vi.fn(async () => []),
        get: vi.fn(),
        getOrCreateActiveByRoot: vi.fn(),
        upsert: vi.fn(),
        archive: vi.fn(),
        remove: vi.fn(),
        initialize: vi.fn(),
      },
      workspaceRegistry: {
        listActive: async () => [],
        get: vi.fn(),
        list: vi.fn(async () => []),
      },
      scheduleService: asScheduleService(),
      checkoutDiffManager: asCheckoutDiffManager({}),
      github: asGitHubService(github),
      workspaceGitService: asWorkspaceGitService({
        getCheckout: vi.fn(),
        getSnapshot: vi.fn(),
        suggestBranchesForCwd: vi.fn(),
        resolveRepoRoot: vi.fn(),
        getWorkspaceGitMetadata: vi.fn(),
        resolveForge: vi.fn(async () => ({ forge: "github", service: github })),
        invalidateForge: vi.fn(),
      }),
      daemonConfigStore: asDaemonConfigStore({
        readServicePorts: async () => undefined,
        get: vi.fn(() => ({ mcp: { enabled: true }, providers: {} })),
        onChange: vi.fn(() => () => {}),
      }),
      terminalManager: null,
      providerSnapshotManager: createProviderSnapshotManagerStub().manager,
      permissions: OWNER_PERMISSIONS,
    });

    const source = { id: "ws-w" };
    session.updateClientCapabilities({ owned_subscriptions: true }, source);
    const queuedMsg = {
      type: "send_agent_message_request" as const,
      agentId: "agent-1",
      text: "withdraw me",
      messageId: "msg-withdrawn-1",
      activeTurnBehavior: "queue" as const,
    };
    const queuedSwitch = {
      type: "agent.provider.switch.request" as const,
      agentId: "agent-1",
      provider: "codex" as const,
      model: "gpt-5.4",
      text: "withdraw switch",
      messageId: "sw-withdrawn-1",
      activeTurnBehavior: "queue" as const,
    };

    try {
      await session.handleMessage({ ...queuedMsg, requestId: "req-w1" }, source);
      await session.handleMessage({ ...queuedSwitch, requestId: "req-w2" }, source);
      expect((await agentMessages.list("agent-1")).items).toHaveLength(2);

      await expect(agentMessages.withdraw("agent-1", "msg-withdrawn-1")).resolves.toMatchObject({
        status: "withdrawn",
      });
      await expect(agentMessages.withdraw("agent-1", "sw-withdrawn-1")).resolves.toMatchObject({
        status: "withdrawn",
      });
      expect((await agentMessages.list("agent-1")).items).toHaveLength(0);

      targeted.length = 0;
      await session.handleMessage({ ...queuedMsg, requestId: "req-w1-retry" }, source);
      await session.handleMessage({ ...queuedSwitch, requestId: "req-w2-retry" }, source);

      expect((await agentMessages.list("agent-1")).items).toHaveLength(0);
      expect(
        (targeted[0]?.message as { payload?: { deliveryStatus?: string } })?.payload
          ?.deliveryStatus,
      ).toBeUndefined();
      expect(
        (targeted[1]?.message as { payload?: { deliveryStatus?: string } })?.payload
          ?.deliveryStatus,
      ).toBeUndefined();

      running = false;
      for (const listener of listeners) listener("agent-1");
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(dispatched).toEqual([]);
    } finally {
      await session.cleanup();
      await agentMessages.close();
    }
  });

  it("avoids deadlock and resurrection when archive clearRecipient races with user and agent retries", async () => {
    const receiptDir = makeTempDir("ren-archive-race-");
    const receipts = new MessageReceipts(receiptDir);
    const firstReceiptWrite = Promise.withResolvers<void>();
    const releaseFirstReceipt = Promise.withResolvers<void>();
    const archiveDone = Promise.withResolvers<void>();
    const retryEnteredCloseWait = Promise.withResolvers<void>();
    let holdClose = false;
    let blockFirstReceipt = false;

    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => true,
      onDelivered: async ({ recipientId, id, fingerprint }) => {
        if (blockFirstReceipt && id === "msg-race-1") {
          blockFirstReceipt = false;
          firstReceiptWrite.resolve();
          await releaseFirstReceipt.promise;
        }
        if (fingerprint) {
          await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        }
      },
      dispatch: async () => "turn_started",
      onError: (error) => {
        throw error;
      },
    });
    const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
    const github = { invalidate: vi.fn() };
    const session = new Session({
      workspaceRuntimeStore: createWorkspaceRuntimeStore(),
      messageReceipts: receipts,
      agentMessages,
      creationService: createTestCreationService(),
      ...createTestProjectConfigResources(),
      clientId: "test-archive-race",
      onMessage: () => {},
      onMessageToSource: (source, message) => targeted.push({ source, message }),
      logger: pino({ level: "silent" }),
      renHome: receiptDir,
      agentManager: asAgentManager({
        listAgents: vi.fn(() => []),
        listProviderAvailability: vi.fn(async () => []),
        invalidateProviderAvailability: vi.fn(),
        subscribe: vi.fn(() => () => {}),
        waitForAgentClose: vi.fn(async () => {
          if (holdClose) {
            retryEnteredCloseWait.resolve();
            await archiveDone.promise;
          }
        }),
        getAgent: (id: string) =>
          id === "agent-1" ? makeManagedAgent({ status: "running" }) : undefined,
        setTitle: vi.fn(async () => {}),
      }),
      agentStorage: asAgentStorage({
        get: vi.fn(async () => ({ id: "agent-1", title: "Fitness", lastUserMessageAt: null })),
        list: vi.fn(async () => []),
      }),
      projectRegistry: {
        list: vi.fn(async () => []),
        get: vi.fn(),
        getOrCreateActiveByRoot: vi.fn(),
        upsert: vi.fn(),
        archive: vi.fn(),
        remove: vi.fn(),
        initialize: vi.fn(),
      },
      workspaceRegistry: {
        listActive: async () => [],
        get: vi.fn(),
        list: vi.fn(async () => []),
      },
      scheduleService: asScheduleService(),
      checkoutDiffManager: asCheckoutDiffManager({}),
      github: asGitHubService(github),
      workspaceGitService: asWorkspaceGitService({
        getCheckout: vi.fn(),
        getSnapshot: vi.fn(),
        suggestBranchesForCwd: vi.fn(),
        resolveRepoRoot: vi.fn(),
        getWorkspaceGitMetadata: vi.fn(),
        resolveForge: vi.fn(async () => ({ forge: "github", service: github })),
        invalidateForge: vi.fn(),
      }),
      daemonConfigStore: asDaemonConfigStore({
        readServicePorts: async () => undefined,
        get: vi.fn(() => ({ mcp: { enabled: true }, providers: {} })),
        onChange: vi.fn(() => () => {}),
      }),
      terminalManager: null,
      providerSnapshotManager: createProviderSnapshotManagerStub().manager,
      permissions: OWNER_PERMISSIONS,
    });

    const source = { id: "ws-race" };
    session.updateClientCapabilities(
      { owned_subscriptions: true, agent_active_turn_behaviors: true },
      source,
    );
    const userMsg = {
      type: "send_agent_message_request" as const,
      agentId: "agent-1",
      text: "queued user msg",
      messageId: "msg-race-1",
      activeTurnBehavior: "queue" as const,
    };
    const agentMsg = {
      type: "send_agent_message_request" as const,
      agentId: "agent-1",
      sourceAgentId: "sender-1",
      text: "queued agent msg",
      messageId: "msg-race-2",
      activeTurnBehavior: "queue" as const,
    };

    try {
      await session.handleMessage({ ...userMsg, requestId: "req-r1" }, source);
      await session.handleMessage({ ...agentMsg, requestId: "req-r2" }, source);
      expect((await agentMessages.list("agent-1")).items).toHaveLength(2);

      holdClose = true;
      blockFirstReceipt = true;
      const userRetry = session.handleMessage({ ...userMsg, requestId: "req-r1-retry" }, source);
      await retryEnteredCloseWait.promise;

      const archiveClear = agentMessages.clearRecipient("agent-1", "archived").finally(() => {
        archiveDone.resolve();
      });
      await firstReceiptWrite.promise;

      const agentRetry = session.handleMessage({ ...agentMsg, requestId: "req-r2-retry" }, source);
      await agentRetry;
      releaseFirstReceipt.resolve();

      await Promise.all([archiveClear, userRetry]);
      expect((await agentMessages.list("agent-1")).items).toHaveLength(0);
    } finally {
      releaseFirstReceipt.resolve();
      archiveDone.resolve();
      await session.cleanup();
      await agentMessages.close();
    }
  });

  it("does not double-dispatch when a queued item completes while a retry is paused in prepareAgentMessage", async () => {
    const receiptDir = makeTempDir("ren-complete-race-");
    const listeners = new Set<(id: string) => void>();
    let running = true;
    const dispatched: string[] = [];
    const receipts = new MessageReceipts(receiptDir);
    const retryInPrepare = Promise.withResolvers<void>();
    const releaseRetryPrepare = Promise.withResolvers<void>();
    let holdPrepare = false;

    const agentMessages = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      renHome: receiptDir,
      isRunning: () => running,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onDelivered: async ({ recipientId, id, fingerprint }) => {
        if (fingerprint) {
          await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
        }
      },
      dispatch: async (batch) => {
        dispatched.push(...batch.messageIds);
        return "turn_started";
      },
      onError: (error) => {
        throw error;
      },
    });
    const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
    const github = { invalidate: vi.fn() };
    const session = new Session({
      workspaceRuntimeStore: createWorkspaceRuntimeStore(),
      messageReceipts: receipts,
      agentMessages,
      creationService: createTestCreationService(),
      ...createTestProjectConfigResources(),
      clientId: "test-complete-race",
      onMessage: () => {},
      onMessageToSource: (source, message) => targeted.push({ source, message }),
      logger: pino({ level: "silent" }),
      renHome: receiptDir,
      agentManager: asAgentManager({
        listAgents: vi.fn(() => []),
        listProviderAvailability: vi.fn(async () => []),
        invalidateProviderAvailability: vi.fn(),
        subscribe: vi.fn(() => () => {}),
        waitForAgentClose: vi.fn(async () => {
          if (holdPrepare) {
            holdPrepare = false;
            retryInPrepare.resolve();
            await releaseRetryPrepare.promise;
          }
        }),
        getAgent: (id: string) =>
          id === "agent-1" ? makeManagedAgent({ status: running ? "running" : "idle" }) : undefined,
        setTitle: vi.fn(async () => {}),
      }),
      agentStorage: asAgentStorage({
        get: vi.fn(async () => ({ id: "agent-1", title: "Fitness", lastUserMessageAt: null })),
        list: vi.fn(async () => []),
      }),
      projectRegistry: {
        list: vi.fn(async () => []),
        get: vi.fn(),
        getOrCreateActiveByRoot: vi.fn(),
        upsert: vi.fn(),
        archive: vi.fn(),
        remove: vi.fn(),
        initialize: vi.fn(),
      },
      workspaceRegistry: {
        listActive: async () => [],
        get: vi.fn(),
        list: vi.fn(async () => []),
      },
      scheduleService: asScheduleService(),
      checkoutDiffManager: asCheckoutDiffManager({}),
      github: asGitHubService(github),
      workspaceGitService: asWorkspaceGitService({
        getCheckout: vi.fn(),
        getSnapshot: vi.fn(),
        suggestBranchesForCwd: vi.fn(),
        resolveRepoRoot: vi.fn(),
        getWorkspaceGitMetadata: vi.fn(),
        resolveForge: vi.fn(async () => ({ forge: "github", service: github })),
        invalidateForge: vi.fn(),
      }),
      daemonConfigStore: asDaemonConfigStore({
        readServicePorts: async () => undefined,
        get: vi.fn(() => ({ mcp: { enabled: true }, providers: {} })),
        onChange: vi.fn(() => () => {}),
      }),
      terminalManager: null,
      providerSnapshotManager: createProviderSnapshotManagerStub().manager,
      permissions: OWNER_PERMISSIONS,
    });

    const source = { id: "ws-cr" };
    session.updateClientCapabilities({ owned_subscriptions: true }, source);
    const req = {
      type: "send_agent_message_request" as const,
      agentId: "agent-1",
      text: "queued once",
      messageId: "msg-complete-race",
      activeTurnBehavior: "queue" as const,
    };

    try {
      await session.handleMessage({ ...req, requestId: "req-cr-1" }, source);
      expect((await agentMessages.list("agent-1")).items).toHaveLength(1);

      holdPrepare = true;
      const retry = session.handleMessage({ ...req, requestId: "req-cr-2" }, source);
      await retryInPrepare.promise;

      running = false;
      for (const listener of listeners) listener("agent-1");
      await expect.poll(() => dispatched).toEqual(["msg-complete-race"]);
      await expect.poll(async () => (await agentMessages.list("agent-1")).items).toHaveLength(0);

      releaseRetryPrepare.resolve();
      await retry;
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(dispatched).toEqual(["msg-complete-race"]);
      expect((await agentMessages.list("agent-1")).items).toHaveLength(0);
    } finally {
      releaseRetryPrepare.resolve();
      await session.cleanup();
      await agentMessages.close();
    }
  });

  it(
    "recovers end to end across a real WebSocket 1006 drop mid-send without duplicating the turn",
    { timeout: 20_000 },
    async () => {
      const cwd = makeTempDir("ren-e2e-send-cwd-");
      const renHomeRoot = makeTempDir("ren-e2e-send-home-");
      let turnStarts = 0;
      const sockets: WebSocket[] = [];
      let dropNextTurn = false;
      const turnStarted = Promise.withResolvers<void>();
      const releaseTurn = Promise.withResolvers<void>();

      let daemon: TestRenDaemon | null = null;
      let client: SharedDaemonClient | null = null;

      try {
        daemon = await createTestRenDaemon({
          renHomeRoot,
          cleanup: false,
          agentClients: createTestAgentClients({
            onStartTurn: () => {
              turnStarts += 1;
              if (dropNextTurn) {
                dropNextTurn = false;
                sockets[0]?.terminate();
                turnStarted.resolve();
              }
            },
            beforeTurnComplete: async () => {
              await releaseTurn.promise;
            },
          }),
        });

        client = new SharedDaemonClient({
          url: `ws://127.0.0.1:${daemon.port}/ws`,
          clientId: "clid_e2e_send_recovery",
          reconnect: { enabled: true, baseDelayMs: 40, maxDelayMs: 120 },
          webSocketFactory: (url, options) => {
            const ws = new WebSocket(url, options?.protocols, { headers: options?.headers });
            sockets.push(ws);
            return ws as unknown as WebSocketLike;
          },
        });
        await client.connect();

        const created = await client.createAgent({
          config: { provider: "claude", model: "haiku", cwd },
          title: "Fitness",
        });

        dropNextTurn = true;
        const messageId = "966ef363-0bdf-445c-95de-257ba77ab8f1";
        const sendPromise = client.sendAgentMessage(created.id, "2 kurumafu large", {
          messageId,
          activeTurnBehavior: "steer",
        });

        await turnStarted.promise;
        releaseTurn.resolve();

        await expect(sendPromise).resolves.toEqual({});
        expect(sockets.length).toBeGreaterThanOrEqual(2);
        expect(turnStarts).toBe(1);

        const receiptDir = join(renHomeRoot, ".ren-daemon", "agent-requests");
        expect(readReceiptStates(receiptDir)).toEqual([
          expect.objectContaining({ state: "completed", agentId: created.id }),
        ]);

        const timeline = await client.fetchAgentTimeline(created.id, { direction: "tail" });
        const userMessages = timeline.entries.filter(
          (entry) => entry.item.type === "user_message" && entry.item.text === "2 kurumafu large",
        );
        expect(userMessages).toHaveLength(1);
      } finally {
        releaseTurn.resolve();
        await client?.close().catch(() => undefined);
        await daemon?.close().catch(() => undefined);
      }
    },
  );
});
