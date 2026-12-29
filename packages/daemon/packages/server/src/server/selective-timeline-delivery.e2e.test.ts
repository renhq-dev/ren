import {
  RewindNotAppliedError,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentPersistenceHandle,
  type AgentPromptInput,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentSession,
  type AgentSessionConfig,
  type AgentStreamEvent,
  type ConversationRewindCut,
} from "./agent/agent-sdk-types.js";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import type { SessionOutboundMessage } from "@ren/protocol/messages";
import { DaemonClient, type WebSocketLike } from "@ren/client/internal/daemon-client";
import { WebSocket } from "ws";
import { createTestRenDaemon, type TestRenDaemon } from "./test-utils/ren-daemon.js";

interface MessageWaiter {
  predicate(message: SessionOutboundMessage): boolean;
  resolve(message: SessionOutboundMessage): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}

class ConnectedClient {
  readonly messages: SessionOutboundMessage[] = [];
  private readonly waiters: MessageWaiter[] = [];
  private readonly unsubscribe: () => void;

  constructor(
    readonly client: DaemonClient,
    private readonly socket: WebSocket,
  ) {
    this.unsubscribe = client.subscribeRawMessages((message) => {
      this.messages.push(message);
      for (let waiterIndex = this.waiters.length - 1; waiterIndex >= 0; waiterIndex -= 1) {
        const waiter = this.waiters[waiterIndex];
        if (!waiter.predicate(message)) continue;
        clearTimeout(waiter.timeout);
        this.waiters.splice(waiterIndex, 1);
        waiter.resolve(message);
      }
    });
  }

  // These cases exercise the pre-owned-subscriptions selective timeline contract.
  async setLegacyTimelineMembership(agentIds: string[]): Promise<void> {
    const requestId = crypto.randomUUID();
    this.socket.send(
      JSON.stringify({
        type: "session",
        message: {
          type: "agent.timeline.set_subscription.request",
          requestId,
          agentIds,
        },
      }),
    );
    await this.next(
      (message) =>
        message.type === "agent.timeline.set_subscription.response" &&
        message.payload.requestId === requestId,
      "legacy timeline acknowledgement",
    );
  }

  async observeLegacyDirectory(subscriptionId: string): Promise<void> {
    const requestId = crypto.randomUUID();
    this.socket.send(
      JSON.stringify({
        type: "session",
        message: {
          type: "fetch_agents_request",
          requestId,
          subscribe: { subscriptionId },
        },
      }),
    );
    await this.next(
      (message) =>
        message.type === "fetch_agents_response" && message.payload.requestId === requestId,
      "legacy directory acknowledgement",
    );
  }

  clear(): void {
    this.messages.length = 0;
  }

  next(
    predicate: (message: SessionOutboundMessage) => boolean,
    description: string,
  ): Promise<SessionOutboundMessage> {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        const index = this.waiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for ${description}`));
      }, 5_000);
      this.waiters.push({ predicate, resolve, reject, timeout });
    });
  }

  hasTimeline(agentId: string): boolean {
    return this.messages.some(
      (message) => message.type === "agent_stream" && message.payload.agentId === agentId,
    );
  }

  async barrier(label: string): Promise<void> {
    await this.client.ping({ requestId: `barrier-${label}` });
  }

  close(): void {
    this.unsubscribe();
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timeout);
      waiter.reject(new Error("Client boundary closed"));
    }
    this.waiters.length = 0;
  }
}

function isAgentStream(agentId: string) {
  return (message: SessionOutboundMessage): boolean =>
    message.type === "agent_stream" && message.payload.agentId === agentId;
}

let daemon: TestRenDaemon;
const clients: ConnectedClient[] = [];

beforeEach(async () => {
  daemon = await createTestRenDaemon();
});

afterEach(async () => {
  for (const connected of clients) {
    connected.close();
    await connected.client.close().catch(() => undefined);
  }
  clients.length = 0;
  await daemon.close();
}, 30_000);

async function connect(input: {
  clientId: string;
  selective: boolean;
  timelineReplacementInvalidation?: boolean;
  timelineRewindOperations?: boolean;
  boundedTimelinePages?: boolean;
  timelineNotifications?: boolean;
  pluginTimelineItems?: boolean;
  workspaceSetupBlocked?: boolean;
  ownedSubscriptions?: boolean;
}): Promise<ConnectedClient> {
  let socket!: WebSocket;
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: input.clientId,
    webSocketFactory: (url) => {
      socket = new WebSocket(url);
      return socket as unknown as WebSocketLike;
    },
    capabilities: {
      [CLIENT_CAPS.ownedSubscriptions]: input.ownedSubscriptions ?? false,
      [CLIENT_CAPS.selectiveAgentTimeline]: input.selective,
      [CLIENT_CAPS.pluginTimelineItems]: input.pluginTimelineItems ?? false,
      [CLIENT_CAPS.workspaceSetupBlocked]: input.workspaceSetupBlocked ?? false,
      ...(input.timelineNotifications === undefined
        ? {}
        : { [CLIENT_CAPS.timelineNotifications]: input.timelineNotifications }),
      [CLIENT_CAPS.timelineReplacementInvalidation]: input.timelineReplacementInvalidation ?? false,
      [CLIENT_CAPS.timelineRewindOperations]: input.timelineRewindOperations ?? false,
      [CLIENT_CAPS.boundedTimelinePages]: input.boundedTimelinePages ?? false,
    },
    reconnect: { enabled: false },
  });
  await client.connect();
  const connected = new ConnectedClient(client, socket);
  clients.push(connected);
  return connected;
}

async function restartDaemon(
  home: { renHomeRoot: string; cleanup: boolean } | Record<string, never> = {},
): Promise<void> {
  await daemon.close();
  daemon = await createTestRenDaemon(home);
}

async function connectForFreshness(clientId: string): Promise<ConnectedClient> {
  return connect({ clientId, selective: true, ownedSubscriptions: true });
}

async function createChatAtHead(connected: ConnectedClient, title: string) {
  const agent = await connected.client.createAgent({
    provider: "codex",
    cwd: "/tmp",
    title,
  });
  await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
    type: "assistant_message",
    text: "Already on screen",
  });
  const page = await connected.client.fetchAgentTimeline(agent.id, { direction: "tail" });
  if (!page.endCursor) throw new Error("Expected a timeline cursor");
  return { agentId: agent.id, head: { epoch: page.endCursor.epoch, seq: page.endCursor.seq } };
}

test("subscribing with a cursor answers whether each chat is at its head", async () => {
  const connected = await connectForFreshness("freshness-loaded");
  const atHead = await createChatAtHead(connected, "At head");
  const staleSeq = await createChatAtHead(connected, "Stale seq");
  const otherEpoch = await createChatAtHead(connected, "Other epoch");
  const noCursor = await createChatAtHead(connected, "No cursor");

  const observation = connected.client.observeTimeline(
    [atHead.agentId, staleSeq.agentId, otherEpoch.agentId, noCursor.agentId],
    {
      cursors: {
        [atHead.agentId]: atHead.head,
        [staleSeq.agentId]: { ...staleSeq.head, seq: staleSeq.head.seq - 1 },
        [otherEpoch.agentId]: { ...otherEpoch.head, epoch: "another-epoch" },
      },
    },
  );

  const answer = await observation.ready;
  expect(answer.timelines).toEqual({
    [atHead.agentId]: "current",
    [staleSeq.agentId]: "behind",
    [otherEpoch.agentId]: "behind",
  });
  // Only a current chat skips the fetch that would have delivered its agent row.
  expect(Object.keys(answer.agents ?? {})).toEqual([atHead.agentId]);
  expect(answer.agents?.[atHead.agentId]).toMatchObject({ id: atHead.agentId, title: "At head" });

  connected.clear();
  await daemon.daemon.agentManager.appendTimelineItem(atHead.agentId, {
    type: "assistant_message",
    text: "Arrives after the answer",
  });
  await connected.next(isAgentStream(atHead.agentId), "live row after a current answer");
  await observation.release();
});

test("subscribing with a cursor answers behind for a stored agent and leaves it unloaded", async () => {
  const renHomeRoot = await mkdtemp(path.join(os.tmpdir(), "ren-freshness-"));
  await restartDaemon({ renHomeRoot, cleanup: false });
  const before = await connectForFreshness("freshness-before-restart");
  const stored = await createChatAtHead(before, "Stored");
  before.close();
  await before.client.close();
  await restartDaemon({ renHomeRoot, cleanup: true });
  expect(daemon.daemon.agentManager.getAgent(stored.agentId)).toBeNull();

  const connected = await connectForFreshness("freshness-after-restart");
  const observation = connected.client.observeTimeline([stored.agentId], {
    cursors: { [stored.agentId]: stored.head },
  });

  const answer = await observation.ready;
  expect(answer.timelines).toEqual({ [stored.agentId]: "behind" });
  expect(answer.agents).toEqual({});
  expect(daemon.daemon.agentManager.getAgent(stored.agentId)).toBeNull();
  await observation.release();
});

test("a page requested right behind the subscribe loses no row appended meanwhile", async () => {
  const connected = await connectForFreshness("page-behind-subscribe");
  const { agentId } = await createChatAtHead(connected, "Page behind subscribe");
  connected.clear();

  const appended = Array.from({ length: 60 }, (_, index) => `row ${index}`);
  let started = false;
  const appending = (async () => {
    for (const text of appended) {
      await daemon.daemon.agentManager.appendTimelineItem(agentId, { type: "notification", level: "info", message: text });
      started = true;
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();
  while (!started) await new Promise((resolve) => setImmediate(resolve));

  const live: { seq: number; ready: boolean }[] = [];
  let ready = false;
  const observation = connected.client.observeTimeline([agentId]);
  observation.subscribe({
    snapshot: () => {
      ready = true;
    },
    update: (message) => {
      if (message.type === "agent_stream" && typeof message.payload.seq === "number") {
        live.push({ seq: message.payload.seq, ready });
      }
    },
  });
  const page = await connected.client.fetchAgentTimeline(agentId, { direction: "tail", limit: 200 });
  await appending;
  await connected.barrier("page-behind-subscribe");

  const pageMaxSeq = page.window.maxSeq;
  const finalPage = await connected.client.fetchAgentTimeline(agentId, { direction: "tail", limit: 200 });
  const missing = finalPage.entries
    .map((entry) => entry.seqEnd)
    .filter((seq) => seq > pageMaxSeq && !live.some((row) => row.seq === seq));
  expect(missing).toEqual([]);
  expect(live.length).toBeGreaterThan(0);
  expect(live.every((row) => row.ready)).toBe(true);
  await observation.release();
});

test("notification timeline items are sent only to clients that advertise support", async () => {
  const capable = await connect({
    clientId: "notification-capable",
    selective: false,
    timelineNotifications: true,
  });
  const legacy = await connect({
    clientId: "notification-legacy",
    selective: false,
    timelineNotifications: false,
  });
  const agent = await capable.client.createAgent({
    provider: "codex",
    cwd: "/tmp",
    title: "Notification compatibility",
  });
  capable.clear();
  legacy.clear();

  await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
    type: "notification",
    level: "warning",
    message: "Capable clients only",
  });
  await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
    type: "assistant_message",
    text: "Visible to every client",
  });
  await Promise.all([
    capable.next(isAgentStream(agent.id), "capable timeline delivery"),
    legacy.next(isAgentStream(agent.id), "legacy timeline delivery"),
  ]);
  await Promise.all([
    capable.barrier("notification-capable"),
    legacy.barrier("notification-legacy"),
  ]);

  const capableLiveItems = capable.messages.flatMap((message) =>
    message.type === "agent_stream" && message.payload.event.type === "timeline"
      ? [message.payload.event.item]
      : [],
  );
  const legacyLiveItems = legacy.messages.flatMap((message) =>
    message.type === "agent_stream" && message.payload.event.type === "timeline"
      ? [message.payload.event.item]
      : [],
  );
  expect(capableLiveItems.some((item) => item.type === "notification")).toBe(true);
  expect(legacyLiveItems.some((item) => item.type === "notification")).toBe(false);
  expect(legacyLiveItems).toContainEqual(
    expect.objectContaining({ type: "assistant_message", text: "Visible to every client" }),
  );

  const [capableTimeline, legacyTimeline] = await Promise.all([
    capable.client.fetchAgentTimeline(agent.id, { direction: "tail", projection: "canonical" }),
    legacy.client.fetchAgentTimeline(agent.id, { direction: "tail", projection: "canonical" }),
  ]);
  expect(capableTimeline.entries.some((entry) => entry.item.type === "notification")).toBe(true);
  expect(legacyTimeline.entries.some((entry) => entry.item.type === "notification")).toBe(false);
  expect(legacyTimeline.entries).toContainEqual(
    expect.objectContaining({
      item: expect.objectContaining({
        type: "assistant_message",
        text: "Visible to every client",
      }),
    }),
  );
  expect(legacyTimeline.window).toEqual(capableTimeline.window);
  expect(legacyTimeline.endCursor).toEqual(capableTimeline.endCursor);
});

test("plugin timeline items are sent only to clients that advertise support", async () => {
  const capable = await connect({
    clientId: "plugin-shared",
    selective: false,
    pluginTimelineItems: true,
  });
  const legacy = await connect({
    clientId: "plugin-shared",
    selective: false,
    pluginTimelineItems: false,
  });
  const agent = await capable.client.createAgent({
    provider: "codex",
    cwd: "/tmp",
    title: "Plugin compatibility",
  });
  capable.clear();
  legacy.clear();

  await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
    type: "plugin",
    id: "compat-row",
    pluginId: "timeline-items",
    kind: "notice",
    version: 1,
    data: { text: "Capable clients only" },
  });
  await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
    type: "plugin",
    id: "compat-row",
    pluginId: "timeline-items",
    kind: "notice",
    version: 1,
    data: { text: "Updated" },
  });
  await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
    type: "assistant_message",
    text: "Visible to every client",
  });
  await Promise.all([
    capable.next(isAgentStream(agent.id), "capable timeline delivery"),
    legacy.next(isAgentStream(agent.id), "legacy timeline delivery"),
  ]);
  await Promise.all([capable.barrier("plugin-capable"), legacy.barrier("plugin-legacy")]);

  const capableLiveItems = capable.messages.flatMap((message) =>
    message.type === "agent_stream" && message.payload.event.type === "timeline"
      ? [message.payload.event.item]
      : [],
  );
  const legacyLiveItems = legacy.messages.flatMap((message) =>
    message.type === "agent_stream" && message.payload.event.type === "timeline"
      ? [message.payload.event.item]
      : [],
  );
  expect(capableLiveItems.some((item) => item.type === "plugin")).toBe(true);
  expect(legacyLiveItems.some((item) => item.type === "plugin")).toBe(false);
  expect(legacyLiveItems).toContainEqual(
    expect.objectContaining({ type: "assistant_message", text: "Visible to every client" }),
  );

  for (const projection of ["canonical", "projected"] as const) {
    const [capableTimeline, legacyTimeline] = await Promise.all([
      capable.client.fetchAgentTimeline(agent.id, { direction: "tail", projection }),
      legacy.client.fetchAgentTimeline(agent.id, { direction: "tail", projection }),
    ]);
    expect(capableTimeline.entries.some((entry) => entry.item.type === "plugin")).toBe(true);
    expect(legacyTimeline.entries.some((entry) => entry.item.type === "plugin")).toBe(false);
    expect(legacyTimeline.entries).toContainEqual(
      expect.objectContaining({
        item: expect.objectContaining({
          type: "assistant_message",
          text: "Visible to every client",
        }),
      }),
    );
    expect(legacyTimeline.window).toEqual(capableTimeline.window);
    expect(legacyTimeline.endCursor).toEqual(capableTimeline.endCursor);
    expect(legacyTimeline.entries.flatMap((entry) => entry.collapsed)).not.toContain("identity");
  }
});

test("a rewind reaches every client that reads the agent", async () => {
  await daemon.close();
  daemon = await createTestRenDaemon({
    agentClients: { codex: new ControllableTestAgentClient() },
  });
  const initiating = await connect({
    clientId: "rewind-initiating",
    selective: true,
    timelineReplacementInvalidation: true,
    timelineRewindOperations: true,
  });
  const capable = await connect({
    clientId: "rewind-capable",
    selective: true,
    timelineReplacementInvalidation: true,
    timelineRewindOperations: true,
  });
  const unrelated = await connect({
    clientId: "rewind-unrelated",
    selective: true,
    timelineReplacementInvalidation: true,
  });
  const agent = await initiating.client.createAgent({
    provider: "codex",
    cwd: "/tmp",
    title: "Rewind routing",
  });

  await Promise.all([
    initiating.setLegacyTimelineMembership([agent.id]),
    capable.setLegacyTimelineMembership([agent.id]),
    unrelated.setLegacyTimelineMembership([]),
  ]);
  await initiating.client.sendMessage(agent.id, "Keep this prompt");
  await initiating.client.cancelAgent(agent.id);
  await initiating.client.sendMessage(agent.id, "Rewind this prompt");
  await initiating.client.cancelAgent(agent.id);
  const loaded = await initiating.client.fetchAgentTimeline(agent.id, {
    direction: "tail",
    limit: 0,
  });
  const target = loaded.entries.find(
    (entry) => entry.item.type === "user_message" && entry.item.text === "Rewind this prompt",
  );
  if (!target || target.item.type !== "user_message" || !target.item.messageId) {
    throw new Error("Expected rewindable user message");
  }
  const epoch = loaded.epoch;

  for (const connected of [initiating, capable, unrelated]) connected.clear();
  await initiating.client.rewindAgent(agent.id, target.item.messageId, "conversation");
  await Promise.all(
    [initiating, capable, unrelated].map((connected, index) =>
      connected.barrier(`rewind-${index}`),
    ),
  );

  const rewind = {
    type: "agent.timeline.rewind",
    payload: {
      agentId: agent.id,
      epoch,
      seq: loaded.window.nextSeq,
      retireFromSeq: target.seqStart,
    },
  };
  const timelineChanges = (connected: ConnectedClient) =>
    connected.messages.filter(
      (message) =>
        message.type === "agent.timeline.rewind",
    );
  expect(
    initiating.messages.filter((message) => message.type === "agent.rewind.response"),
  ).toHaveLength(1);
  // A client that applies rewinds keeps its history and epoch, including the one that asked.
  expect(timelineChanges(initiating)).toEqual([
    expect.objectContaining({ ...rewind, payload: expect.objectContaining(rewind.payload) }),
  ]);
  expect(timelineChanges(capable)).toEqual([
    expect.objectContaining({ ...rewind, payload: expect.objectContaining(rewind.payload) }),
  ]);
  expect(timelineChanges(unrelated)).toEqual([]);
  expect(unrelated.hasTimeline(agent.id)).toBe(false);

  // A reader catches up from where it was.
  const capableCatchUp = await capable.client.fetchAgentTimeline(agent.id, {
    direction: "after",
    cursor: { epoch, seq: loaded.endCursor!.seq },
    limit: 50,
  });
  expect(capableCatchUp).toMatchObject({
    epoch,
    reset: false,
    retirements: [{ seq: loaded.window.nextSeq, retireFromSeq: target.seqStart }],
    entries: [],
  });
});

test("real WebSocket sessions enforce selective delivery, retained resets, downgrade, and dedicated attention", async () => {
  const legacy = await connect({ clientId: "legacy-client", selective: false });
  let capable = await connect({ clientId: "capable-client", selective: true });
  const workspaceId = await createAttentionWorkspace(legacy.client);
  const agents = await Promise.all(
    ["A", "B", "C"].map((title) =>
      legacy.client.createAgent({
        provider: "codex",
        cwd: daemon.renHome,
        title: `Selective ${title}`,
        workspaceId,
        modeId: "full-access",
      }),
    ),
  );
  const [agentA, agentB, agentC] = agents;
  legacy.clear();
  capable.clear();

  await daemon.daemon.agentManager.emitLiveTimelineItem(agentC.id, {
    type: "assistant_message",
    text: "before membership",
  });
  await legacy.next(isAgentStream(agentC.id), "legacy global delivery before membership");
  await capable.barrier("before-membership");
  expect(capable.hasTimeline(agentC.id)).toBe(false);

  await capable.setLegacyTimelineMembership([agentA.id, agentB.id]);
  legacy.clear();
  capable.clear();
  await daemon.daemon.agentManager.emitLiveTimelineItem(agentA.id, {
    type: "assistant_message",
    text: "viewed A",
  });
  await daemon.daemon.agentManager.emitLiveTimelineItem(agentB.id, {
    type: "assistant_message",
    text: "viewed B",
  });
  await daemon.daemon.agentManager.emitLiveTimelineItem(agentC.id, {
    type: "assistant_message",
    text: "unviewed C",
  });
  await Promise.all([
    capable.next(isAgentStream(agentA.id), "capable A delivery"),
    capable.next(isAgentStream(agentB.id), "capable B delivery"),
    legacy.next(isAgentStream(agentC.id), "legacy C delivery"),
  ]);
  await capable.barrier("unviewed-c");
  expect(capable.hasTimeline(agentC.id)).toBe(false);

  await capable.setLegacyTimelineMembership([agentB.id]);
  legacy.clear();
  capable.clear();
  await daemon.daemon.agentManager.emitLiveTimelineItem(agentA.id, {
    type: "assistant_message",
    text: "removed A",
  });
  await daemon.daemon.agentManager.emitLiveTimelineItem(agentB.id, {
    type: "assistant_message",
    text: "retained B",
  });
  await Promise.all([
    legacy.next(isAgentStream(agentA.id), "legacy removed A delivery"),
    capable.next(isAgentStream(agentB.id), "capable retained B delivery"),
  ]);
  await capable.barrier("removed-a");
  expect(capable.hasTimeline(agentA.id)).toBe(false);

  capable.close();
  await capable.client.close();
  clients.splice(clients.indexOf(capable), 1);
  capable = await connect({ clientId: "capable-client", selective: true });
  legacy.clear();
  capable.clear();
  await daemon.daemon.agentManager.emitLiveTimelineItem(agentB.id, {
    type: "assistant_message",
    text: "after capable resume",
  });
  await legacy.next(isAgentStream(agentB.id), "legacy delivery after capable resume");
  await capable.barrier("resumed-membership-reset");
  expect(capable.hasTimeline(agentB.id)).toBe(false);

  capable.close();
  await capable.client.close();
  clients.splice(clients.indexOf(capable), 1);
  const downgraded = await connect({ clientId: "capable-client", selective: false });
  downgraded.clear();
  await daemon.daemon.agentManager.emitLiveTimelineItem(agentA.id, {
    type: "assistant_message",
    text: "after downgrade",
  });
  const downgradedDelivery = await downgraded.next(
    isAgentStream(agentA.id),
    "legacy global delivery after capability downgrade",
  );

  expect(downgradedDelivery.type).toBe("agent_stream");
}, 30_000);

const CONTROLLABLE_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
  supportsRewindConversation: true,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

class ControllableTestAgentSession implements AgentSession {
  readonly provider = "codex";
  readonly capabilities = CONTROLLABLE_CAPABILITIES;
  readonly id: string;
  private readonly observers = new Set<(event: AgentStreamEvent) => void>();
  private readonly history: AgentStreamEvent[] = [];
  private activeTurnId: string | null = null;

  constructor(
    private readonly config: AgentSessionConfig,
    sessionId = randomUUID(),
  ) {
    this.id = sessionId;
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.observers.add(callback);
    return () => {
      this.observers.delete(callback);
    };
  }

  push(event: AgentStreamEvent): void {
    this.history.push(event);
    for (const callback of this.observers) callback(event);
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    await this.startTurn(prompt, options);
    return { sessionId: this.id, finalText: "", timeline: [] };
  }

  async startTurn(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    const turnId = randomUUID();
    this.activeTurnId = turnId;
    const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
    this.push({ type: "turn_started", provider: this.provider, turnId });
    this.push({
      type: "timeline",
      provider: this.provider,
      turnId,
      item: {
        type: "user_message",
        text,
        messageId: randomUUID(),
        ...(options?.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
      },
    });
    return { turnId };
  }

  async interrupt(): Promise<void> {
    const turnId = this.activeTurnId;
    if (!turnId) return;
    this.activeTurnId = null;
    this.push({ type: "turn_canceled", provider: this.provider, reason: "Interrupted", turnId });
  }

  async revertConversation(input: { messageId: string }): Promise<ConversationRewindCut> {
    const cutIndex = this.history.findIndex(
      (event) =>
        event.type === "timeline" &&
        event.item.type === "user_message" &&
        event.item.messageId === input.messageId,
    );
    if (cutIndex < 0) {
      throw new RewindNotAppliedError(
        `Rewind target ${input.messageId} was not found in session history`,
      );
    }
    this.history.splice(cutIndex);
    return { kind: "at_target" };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    yield* this.history;
  }

  async getRuntimeInfo() {
    return {
      provider: this.provider,
      sessionId: this.id,
      model: this.config.model ?? null,
      modeId: this.config.modeId ?? null,
    };
  }

  async getAvailableModes() {
    return [];
  }

  async getCurrentMode() {
    return this.config.modeId ?? null;
  }

  async setMode(modeId: string) {
    this.config.modeId = modeId;
  }

  getPendingPermissions() {
    return [];
  }

  async respondToPermission() {}

  describePersistence(): AgentPersistenceHandle {
    return { provider: this.provider, sessionId: this.id };
  }

  async close(): Promise<void> {
    await this.interrupt();
    this.observers.clear();
  }
}

class ControllableTestAgentClient implements AgentClient {
  readonly provider = "codex";
  readonly capabilities = CONTROLLABLE_CAPABILITIES;
  session!: ControllableTestAgentSession;

  async createSession(config: AgentSessionConfig): Promise<ControllableTestAgentSession> {
    this.session = new ControllableTestAgentSession(config);
    return this.session;
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
  ): Promise<ControllableTestAgentSession> {
    this.session = new ControllableTestAgentSession(
      { provider: this.provider, cwd: overrides?.cwd ?? "/tmp", ...overrides },
      handle.sessionId,
    );
    return this.session;
  }

  async fetchCatalog() {
    return { models: [], modes: [] };
  }

  async isAvailable() {
    return true;
  }
}

test("plugin items are gated in provider child streams and child fetches", async () => {
  await daemon.close();
  const provider = new ControllableTestAgentClient();
  daemon = await createTestRenDaemon({ agentClients: { codex: provider } });
  const legacy = await connect({ clientId: "provider-shared", selective: false });
  const capable = await connect({
    clientId: "provider-shared",
    selective: false,
    pluginTimelineItems: true,
  });
  const agent = await capable.client.createAgent({
    provider: "codex",
    cwd: "/tmp",
  });
  const plugin = {
    type: "plugin" as const,
    id: "provider-row",
    pluginId: "provider",
    kind: "notice",
    version: 1,
    data: { text: "Provider notice" },
  };
  provider.session.push({ type: "timeline", provider: "codex", item: plugin });
  provider.session.push({
    type: "provider_subagent",
    provider: "codex",
    event: { type: "upsert", id: "child", title: "Child", status: "running" },
  });
  provider.session.push({
    type: "provider_subagent",
    provider: "codex",
    event: { type: "timeline", id: "child", item: plugin },
  });
  provider.session.push({
    type: "provider_subagent",
    provider: "codex",
    event: {
      type: "timeline",
      id: "child",
      item: { type: "assistant_message", text: "Child result" },
    },
  });
  function childResult(message: SessionOutboundMessage): boolean {
    return (
      message.type === "agent.provider_subagents.update" &&
      message.payload.kind === "timeline" &&
      message.payload.item.type === "assistant_message"
    );
  }
  await Promise.all([
    capable.next(childResult, "capable child result"),
    legacy.next(childResult, "legacy child result"),
  ]);
  function childItems(client: ConnectedClient) {
    return client.messages.flatMap((message) =>
      message.type === "agent.provider_subagents.update" && message.payload.kind === "timeline"
        ? [message.payload.item]
        : [],
    );
  }
  expect(childItems(capable)).toContainEqual(plugin);
  expect(childItems(legacy)).toEqual([{ type: "assistant_message", text: "Child result" }]);
  const oldChild = await legacy.client.fetchProviderSubagentTimeline(agent.id, "child");
  const newChild = await capable.client.fetchProviderSubagentTimeline(agent.id, "child");
  expect(newChild.rows.map((row) => row.item)).toContainEqual(plugin);
  expect(oldChild.rows.map((row) => row.item)).toEqual([
    { type: "assistant_message", text: "Child result" },
  ]);
  expect(oldChild.window).toEqual(newChild.window);

});

test("timeline pages are bounded only for clients that advertise support", async () => {
  await daemon.close();
  const provider = new ControllableTestAgentClient();
  daemon = await createTestRenDaemon({ agentClients: { codex: provider } });
  // Sockets of one session, so each request follows its own socket's capabilities.
  const legacy = await connect({ clientId: "pages-shared", selective: false });
  // Released clients apply replacements and rewinds, and still expect complete pages.
  const released = await connect({
    clientId: "pages-shared",
    selective: false,
    timelineReplacementInvalidation: true,
    timelineRewindOperations: true,
  });
  const capable = await connect({
    clientId: "pages-shared",
    selective: false,
    timelineReplacementInvalidation: true,
    timelineRewindOperations: true,
    boundedTimelinePages: true,
  });
  const agent = await capable.client.createAgent({
    provider: "codex",
    cwd: "/tmp",
  });
  const callIds = Array.from({ length: 250 }, (_, index) => `call-${index}`);
  const toolCall = (callId: string) => ({
    type: "tool_call" as const,
    callId,
    name: "shell",
    status: "completed" as const,
    error: null,
    detail: { type: "plain_text" as const, label: callId },
  });
  const toolCallIds = (items: Array<{ type: string; callId?: string }>) =>
    items.flatMap((item) => (item.type === "tool_call" && item.callId ? [item.callId] : []));

  for (const callId of callIds) {
    await daemon.daemon.agentManager.appendTimelineItem(agent.id, toolCall(callId));
  }
  // The first tool gets a late update, so its anchor and its latest seq differ.
  await daemon.daemon.agentManager.appendTimelineItem(agent.id, toolCall(callIds[0]!));
  provider.session.push({
    type: "provider_subagent",
    provider: "codex",
    event: { type: "upsert", id: "child", title: "Child", status: "running" },
  });
  for (const callId of callIds) {
    provider.session.push({
      type: "provider_subagent",
      provider: "codex",
      event: { type: "timeline", id: "child", item: toolCall(callId) },
    });
  }
  await capable.next(
    (message) =>
      message.type === "agent.provider_subagents.update" &&
      message.payload.kind === "timeline" &&
      message.payload.item.type === "tool_call" &&
      message.payload.item.callId === callIds.at(-1),
    "last child row",
  );

  const legacyTail = await legacy.client.fetchAgentTimeline(agent.id, {
    direction: "tail",
    limit: 0,
  });
  expect(toolCallIds(legacyTail.entries.map((row) => row.item))).toEqual(callIds);
  expect(legacyTail.hasOlder).toBe(false);
  expect(legacyTail.entries[0]).toMatchObject({ seqStart: 1, seqEnd: 251 });
  const releasedTail = await released.client.fetchAgentTimeline(agent.id, {
    direction: "tail",
    limit: 0,
  });
  expect(releasedTail.entries).toEqual(legacyTail.entries);
  expect(releasedTail.hasOlder).toBe(false);
  const boundedTail = await capable.client.fetchAgentTimeline(agent.id, {
    direction: "tail",
    limit: 0,
  });
  expect(toolCallIds(boundedTail.entries.map((row) => row.item))).toEqual(callIds.slice(-200));
  expect(boundedTail.hasOlder).toBe(true);

  // Older clients catch up on a child without a limit and expect every newer row.
  const { epoch } = await capable.client.fetchProviderSubagentTimeline(agent.id, "child");
  const childCatchUp = { direction: "after" as const, cursor: { epoch, seq: 0 } };
  for (const { client } of [legacy, released]) {
    const child = await client.fetchProviderSubagentTimeline(agent.id, "child", childCatchUp);
    expect(toolCallIds(child.rows.map((row) => row.item))).toEqual(callIds);
    expect(child.hasNewer).toBe(false);
  }
  const boundedChild = await capable.client.fetchProviderSubagentTimeline(
    agent.id,
    "child",
    childCatchUp,
  );
  expect(toolCallIds(boundedChild.rows.map((row) => row.item))).toEqual(callIds.slice(0, 200));
  expect(boundedChild.hasNewer).toBe(true);

  expect(capable.messages).toContainEqual(
    expect.objectContaining({
      type: "agent_stream",
      payload: expect.objectContaining({ agentId: agent.id, seqStart: 1, seq: 251 }),
    }),
  );
}, 30_000);

async function createAttentionWorkspace(client: DaemonClient): Promise<string> {
  const result = await client.createWorkspace({
    source: { kind: "directory", path: daemon.renHome },
  });
  if (!result.workspace) throw new Error(result.error ?? "Expected workspace");
  return result.workspace.id;
}
