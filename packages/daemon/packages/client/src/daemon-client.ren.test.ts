import { createRng } from "../../protocol/src/ren/testkit.js";
import { afterEach, assert, expect, it, vi } from "vitest";
import {
  AgentProviderSwitchError,
  DaemonClient,
  DaemonConnectionError,
  DaemonRpcError,
  type DaemonClientConfig,
  type DaemonTransport,
} from "./daemon-client.js";
import { openRoutedHostClient } from "./hosts/index.js";
import { createRenApi } from "./index.js";

const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  clients.length = 0;
});

function requiredAt<T>(items: readonly T[], index: number): T {
  const item = items.at(index);
  assert.isDefined(item, `Expected item at index ${index} in array of length ${items.length}`);
  return item;
}

function createAttempt(serverId: string, defaultFeatures: Record<string, boolean>) {
  const frames: Record<string, unknown>[] = [];
  const sent: Record<string, unknown>[] = [];
  let receive: (data: unknown, binary: boolean) => void | Promise<void> = () => {};
  let opened = () => {};
  let closed: (event?: unknown) => void = () => {};
  let closing = false;

  const transport: DaemonTransport = {
    send: (data) => {
      if (closing) {
        throw new DaemonConnectionError(
          "WebSocket not open (readyState=2)",
          "DAEMON_CONNECTION_LOST",
        );
      }
      const raw = typeof data === "string" ? data : new TextDecoder().decode(data);
      const frame = JSON.parse(raw);
      frames.push(frame);
      if (frame.type === "session") sent.push(frame.message);
    },
    close: () => {},
    onMessage: (handler) => {
      receive = handler;
      return () => {};
    },
    onOpen: (handler) => {
      opened = handler;
      return () => {};
    },
    onClose: (handler) => {
      closed = handler;
      return () => {};
    },
    onError: () => () => {},
  };
  const triggerRaw = (frame: unknown) => {
    void receive(JSON.stringify(frame), false);
  };
  const triggerMessage = (message: unknown) => triggerRaw({ type: "session", message });
  const triggerOpen = (features = defaultFeatures) => {
    opened();
    triggerMessage({
      type: "status",
      payload: {
        status: "server_info",
        serverId,
        hostname: null,
        version: null,
        features,
      },
    });
  };
  return {
    transport,
    frames,
    sent,
    triggerRaw,
    triggerMessage,
    triggerOpen,
    triggerClose: (event: { code?: number; reason?: string } = { code: 1006 }) => closed(event),
    startClosing: () => {
      closing = true;
    },
  };
}

function createTestClient(config: Omit<DaemonClientConfig, "url" | "logger">) {
  const client = new DaemonClient({
    url: "ws://test",
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    reconnect: { enabled: false },
    ...config,
  });
  clients.push(client);
  return client;
}

function createClient() {
  const mock = createAttempt("srv_test", { ownedSubscriptions: true });
  const client = createTestClient({
    clientId: "ren_unit_test",
    transportFactory: () => mock.transport,
  });
  return { client, mock };
}

async function open(
  client: DaemonClient,
  mock: ReturnType<typeof createClient>["mock"],
  features?: Record<string, boolean>,
) {
  const connected = client.connect();
  mock.triggerOpen(features);
  await connected;
}

it("asks for whole turns when history is requested before the connection opens", async () => {
  const { client, mock } = createClient();
  const connected = client.connect();
  const subscription = client.subscribeAgentTimeline("agent-1", () => {});
  const history = client.fetchAgentTimeline("agent-1", {
    requestId: "history-early",
    direction: "tail",
    wholeTurns: true,
  });
  void history.catch(() => undefined);
  void Promise.resolve(subscription.ready).catch(() => undefined);
  mock.triggerOpen({ wholeTurnTimeline: true, ownedSubscriptions: true });
  await connected;
  await vi.waitFor(() => expect(mock.sent).toHaveLength(2));
  const [subscribe, fetch] = mock.sent;
  expect(subscribe).toMatchObject({ type: "agent.timeline.set_subscription.request" });
  expect(fetch).toMatchObject({ type: "fetch_agent_timeline_request", wholeTurns: true });
});

it("registers timeline demand before optional host features are known", async () => {
  const { client, mock } = createClient();
  const cursors = { agent: { epoch: "epoch-1", seq: 9 } };
  const observation = client.observeTimeline(["agent"], { cursors });
  void observation.ready.catch(() => {});
  expect(client.supportsBackgroundWorkspaces()).toBe(false);
  await open(client, mock, { ownedSubscriptions: true, backgroundWorkspaces: true });
  expect(client.supportsBackgroundWorkspaces()).toBe(true);
  const request = requiredAt(mock.sent, 0);
  expect(request).toMatchObject({
    type: "agent.timeline.set_subscription.request",
    agentIds: ["agent"],
  });
  expect(request).not.toHaveProperty("cursors");
});

it("background work observed before the connection opens subscribes once it does", async () => {
  const { client, mock } = createClient();
  const observation = client.observeAgentBackgroundWork();
  void observation.ready.catch(() => {});
  const connecting = client.connect();
  mock.triggerOpen({ agentBackgroundWork: true });
  await connecting;
  expect(mock.sent).toContainEqual(
    expect.objectContaining({
      type: "session.events.set_subscription.request",
      events: ["agent.background_work.update"],
    }),
  );
});

it("lists draft commands without an agent id", async () => {
  const { client, mock } = createClient();
  await open(client, mock);

  const draftConfig = { provider: "codex", cwd: "/tmp/project", model: "gpt-5" };
  const promise = client.listCommands({ draftConfig });
  const request = requiredAt(mock.sent, 0);
  expect(request).toEqual({
    type: "list_commands_request",
    draftConfig,
    requestId: request.requestId,
  });
  mock.triggerMessage({
    type: "list_commands_response",
    payload: { commands: [], error: null, requestId: request.requestId },
  });
  await expect(promise).resolves.toEqual({
    commands: [],
    error: null,
    requestId: request.requestId,
  });
});

it("inspectPath returns the inspection and throws when the host could not look", async () => {
  const { client, mock } = createClient();
  await open(client, mock);

  const inspection = {
    path: "/srv/app",
    exists: true,
    isDirectory: true,
    isGit: true,
    branch: "main",
    repoRoot: "/srv/app",
  };
  const answer = (index: number, error: string | null) => {
    const request = requiredAt(mock.sent, index);
    expect(request).toMatchObject({ type: "path.inspect.request", path: "/srv/app" });
    mock.triggerMessage({
      type: "path.inspect.response",
      payload: { ...inspection, requestId: request.requestId, error },
    });
  };

  const found = client.inspectPath("/srv/app");
  answer(0, null);
  await expect(found).resolves.toEqual(inspection);
  const denied = client.inspectPath("/srv/app");
  answer(1, "EACCES: permission denied");
  await expect(denied).rejects.toThrow("EACCES: permission denied");
});

type HarnessOptions = Pick<
  DaemonClientConfig,
  "reconnect" | "livenessHeartbeat" | "livenessHeartbeatIntervalMs"
>;

function createHarness(
  config: HarnessOptions & { clientId: string },
  serverId: string,
  features: Record<string, boolean>,
) {
  const attempts: ReturnType<typeof createAttempt>[] = [];
  const client = createTestClient({
    ...config,
    transportFactory: () => {
      const attempt = createAttempt(serverId, features);
      attempts.push(attempt);
      return attempt.transport;
    },
  });
  return { client, attempts, attempt: (index: number) => requiredAt(attempts, index) };
}

function createReconnectableClient(
  reconnect: NonNullable<DaemonClientConfig["reconnect"]>,
  clientId = "ren_reconnect_test",
) {
  return createHarness({ clientId, reconnect }, "srv_test", {
    ownedSubscriptions: true,
    providerSwitching: true,
  });
}

it("retries sendAgentMessage with the same messageId after a transient code 1006 disconnect", async () => {
  vi.useFakeTimers();
  try {
    const { client, attempts, attempt } = createReconnectableClient({
      enabled: true,
      baseDelayMs: 50,
      maxDelayMs: 100,
    });
    const connecting = client.connect();
    attempt(0).triggerOpen();
    await connecting;

    const send = client.sendAgentMessage("agent-1", "2 kurumafu large", {
      messageId: "msg-1006",
      activeTurnBehavior: "steer",
    });
    const first = requiredAt(attempt(0).sent, 0);
    expect(first).toMatchObject({
      type: "send_agent_message_request",
      agentId: "agent-1",
      text: "2 kurumafu large",
      messageId: "msg-1006",
      activeTurnBehavior: "steer",
    });

    attempt(0).triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    expect(attempts).toHaveLength(2);
    attempt(1).triggerOpen();
    await vi.waitFor(() => expect(attempt(1).sent).toHaveLength(1));

    const retry = requiredAt(attempt(1).sent, 0);
    expect(retry).toMatchObject({
      type: "send_agent_message_request",
      agentId: "agent-1",
      text: "2 kurumafu large",
      messageId: "msg-1006",
      activeTurnBehavior: "steer",
    });
    expect(retry.requestId).not.toBe(first.requestId);

    attempt(1).triggerMessage({
      type: "send_agent_message_response",
      payload: {
        requestId: retry.requestId,
        agentId: "agent-1",
        accepted: true,
        error: null,
      },
    });
    await expect(send).resolves.toEqual({});
  } finally {
    vi.useRealTimers();
  }
});

it("retries switchAgentProvider on code 1006 and does not retry AgentProviderSwitchError", async () => {
  vi.useFakeTimers();
  try {
    const { client, attempt } = createReconnectableClient({
      enabled: true,
      baseDelayMs: 50,
      maxDelayMs: 100,
    });
    const connecting = client.connect();
    attempt(0).triggerOpen();
    await connecting;

    const sw = client.switchAgentProvider("agent-1", {
      provider: "codex",
      model: "gpt-5.4",
      text: "continue",
      messageId: "sw-1006",
    });
    const first = requiredAt(attempt(0).sent, 0);
    attempt(0).triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    attempt(1).triggerOpen();
    await vi.waitFor(() => expect(attempt(1).sent).toHaveLength(1));

    const retry = requiredAt(attempt(1).sent, 0);
    expect(retry).toMatchObject({
      type: "agent.provider.switch.request",
      messageId: "sw-1006",
      provider: "codex",
    });
    expect(retry.requestId).not.toBe(first.requestId);
    attempt(1).triggerMessage({
      type: "agent.provider.switch.response",
      payload: { requestId: retry.requestId, agentId: "agent-1", accepted: true, error: null },
    });
    await expect(sw).resolves.toEqual({});

    const rejected = client.switchAgentProvider("agent-1", {
      provider: "codex",
      text: "fail",
      messageId: "sw-reject",
    });
    const rejectReq = requiredAt(attempt(1).sent, 1);
    attempt(1).triggerMessage({
      type: "agent.provider.switch.response",
      payload: {
        requestId: rejectReq.requestId,
        agentId: "agent-1",
        accepted: false,
        error: "provider rejected",
      },
    });
    await expect(rejected).rejects.toBeInstanceOf(AgentProviderSwitchError);
    expect(attempt(1).sent).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects sendAgentMessage cleanly when reconnect is disabled, timed out, closed, or server rejects", async () => {
  vi.useFakeTimers();
  try {
    const disabled = createReconnectableClient({ enabled: false });
    const c1 = disabled.client.connect();
    disabled.attempt(0).triggerOpen();
    await c1;
    const sendDisabled = disabled.client.sendAgentMessage("agent-1", "hi", { messageId: "m-off" });
    disabled.attempt(0).triggerClose({ code: 1006 });
    await expect(sendDisabled).rejects.toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
      message: "Transport closed (code 1006)",
    });

    const timedOut = createReconnectableClient({
      enabled: true,
      baseDelayMs: 60_000,
      maxDelayMs: 60_000,
    });
    const c2 = timedOut.client.connect();
    timedOut.attempt(0).triggerOpen();
    await c2;
    const sendTimeout = timedOut.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-timeout" })
      .catch((err: unknown) => err);
    timedOut.attempt(0).triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(15_000);
    const timeoutErr = await sendTimeout;
    expect(timeoutErr).toBeInstanceOf(DaemonConnectionError);
    expect(timeoutErr).toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
      message: "Transport closed (code 1006)",
    });

    const closedMidWait = createReconnectableClient({
      enabled: true,
      baseDelayMs: 60_000,
      maxDelayMs: 60_000,
    });
    const c3 = closedMidWait.client.connect();
    closedMidWait.attempt(0).triggerOpen();
    await c3;
    const sendClosed = closedMidWait.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-close" })
      .catch((err: unknown) => err);
    closedMidWait.attempt(0).triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1);
    await closedMidWait.client.close();
    const closedErr = await sendClosed;
    expect(closedErr).toBeInstanceOf(DaemonConnectionError);
    expect(closedErr).toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
      message: "Daemon client closed",
    });

    const disabledMidWait = createReconnectableClient({
      enabled: true,
      baseDelayMs: 60_000,
      maxDelayMs: 60_000,
    });
    const c3b = disabledMidWait.client.connect();
    disabledMidWait.attempt(0).triggerOpen();
    await c3b;
    const sendDisabledMidWait = disabledMidWait.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-disable-mid" })
      .catch((err: unknown) => err);
    disabledMidWait.attempt(0).triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1);
    disabledMidWait.client.setReconnectEnabled(false);
    expect(await sendDisabledMidWait).toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
      message: "Transport closed (code 1006)",
    });

    const closedInFlightRetry = createReconnectableClient({
      enabled: true,
      baseDelayMs: 50,
      maxDelayMs: 100,
    });
    const c3c = closedInFlightRetry.client.connect();
    closedInFlightRetry.attempt(0).triggerOpen();
    await c3c;
    const sendClosedInRetry = closedInFlightRetry.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-close-retry" })
      .catch((err: unknown) => err);
    closedInFlightRetry.attempt(0).triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    closedInFlightRetry.attempt(1).triggerOpen();
    await vi.waitFor(() => expect(closedInFlightRetry.attempt(1).sent).toHaveLength(1));
    await closedInFlightRetry.client.close();
    const closedRetryErr = await sendClosedInRetry;
    expect(closedRetryErr).toBeInstanceOf(DaemonConnectionError);
    expect(closedRetryErr).toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
      message: "Daemon client closed",
    });

    const rpcFail = createReconnectableClient({ enabled: true, baseDelayMs: 50, maxDelayMs: 100 });
    const c4 = rpcFail.client.connect();
    rpcFail.attempt(0).triggerOpen();
    await c4;
    const sendRpcErr = rpcFail.client.sendAgentMessage("agent-1", "hi", { messageId: "m-rpc" });
    const req = requiredAt(rpcFail.attempt(0).sent, 0);
    rpcFail.attempt(0).triggerMessage({
      type: "rpc_error",
      payload: {
        requestId: req.requestId,
        requestType: "send_agent_message_request",
        error: "conflict",
        code: "conflict",
      },
    });
    await expect(sendRpcErr).rejects.toBeInstanceOf(DaemonRpcError);
    expect(rpcFail.attempt(0).sent).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("generates a messageId for empty input, snapshots mutable options, and waits for a new generation on closing-socket send failure", async () => {
  vi.useFakeTimers();
  try {
    const { client, attempts, attempt } = createReconnectableClient(
      { enabled: true, baseDelayMs: 50, maxDelayMs: 100 },
      "ren_edge_cases_test",
    );
    const connecting = client.connect();
    attempt(0).triggerOpen();
    await connecting;

    const mutableOptions: { messageId: string; sessionMode: string } = {
      messageId: "",
      sessionMode: "plan",
    };
    attempt(0).startClosing();
    const send = client.sendAgentMessage("agent-1", "keep payload", mutableOptions);
    mutableOptions.sessionMode = "auto";

    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toHaveLength(1);

    attempt(0).triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    expect(attempts).toHaveLength(2);
    attempt(1).triggerOpen();
    await vi.waitFor(() => expect(attempt(1).sent).toHaveLength(1));

    const retry = requiredAt(attempt(1).sent, 0);
    expect(retry).toMatchObject({
      type: "send_agent_message_request",
      sessionMode: "plan",
    });
    expect(typeof retry.messageId).toBe("string");
    expect((retry.messageId as string).length).toBeGreaterThan(0);

    attempt(1).triggerMessage({
      type: "send_agent_message_response",
      payload: { requestId: retry.requestId, agentId: "agent-1", accepted: true, error: null },
    });
    await expect(send).resolves.toEqual({});
  } finally {
    vi.useRealTimers();
  }
});

it("forwards portable option on buildAgentForkContext and preserves forkSource metadata", async () => {
  const { client, mock } = createClient();
  await open(client, mock, {
    ownedSubscriptions: true,
    agentForkContext: true,
    agentForkContextPortable: true,
  });

  const portablePromise = client.buildAgentForkContext("agent-1", {
    portable: true,
    boundaryMessageId: "msg-2",
    requestId: "fork-portable",
  });
  expect(mock.sent[0]).toEqual({
    type: "agent.fork_context.request",
    agentId: "agent-1",
    requestId: "fork-portable",
    boundaryMessageId: "msg-2",
    portable: true,
  });

  const forkSource = {
    agentId: "agent-1",
    title: "Refactor auth",
    turnNumber: 2,
    totalTurns: 4,
  };
  mock.triggerMessage({
    type: "agent.fork_context.response",
    payload: {
      requestId: "fork-portable",
      agentId: "agent-1",
      attachment: {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "Portable history",
        forkSource,
      },
      itemCount: 2,
      boundaryMessageId: "msg-2",
      boundaryCursor: null,
      error: null,
    },
  });
  const portablePayload = await portablePromise;
  expect(portablePayload.attachment?.forkSource).toEqual(forkSource);

  const standardPromise = client.buildAgentForkContext("agent-1", {
    requestId: "fork-standard",
  });
  expect(mock.sent[1]).toEqual({
    type: "agent.fork_context.request",
    agentId: "agent-1",
    requestId: "fork-standard",
  });
  mock.triggerMessage({
    type: "agent.fork_context.response",
    payload: {
      requestId: "fork-standard",
      agentId: "agent-1",
      attachment: null,
      itemCount: 0,
      boundaryMessageId: null,
      boundaryCursor: null,
      error: null,
    },
  });
  await standardPromise;
});

it("fails closed when buildAgentForkContext requests portable mode on a host without agentForkContextPortable", async () => {
  const { client, mock } = createClient();
  await open(client, mock, { ownedSubscriptions: true, agentForkContext: true });

  await expect(
    client.buildAgentForkContext("agent-1", {
      portable: true,
      requestId: "fork-unsupported",
    }),
  ).rejects.toThrow("Update the ren host to build portable fork context.");
  expect(mock.sent).toHaveLength(0);

  const standardPromise = client.buildAgentForkContext("agent-1", {
    requestId: "fork-standard-legacy",
  });
  expect(mock.sent[0]).toEqual({
    type: "agent.fork_context.request",
    agentId: "agent-1",
    requestId: "fork-standard-legacy",
  });
  mock.triggerMessage({
    type: "agent.fork_context.response",
    payload: {
      requestId: "fork-standard-legacy",
      agentId: "agent-1",
      attachment: null,
      itemCount: 0,
      boundaryMessageId: null,
      boundaryCursor: null,
      error: null,
    },
  });
  await standardPromise;
});

it("fails closed when singletonKey or reuseExisting is requested on a host without support", async () => {
  const { client, mock } = createClient();
  await open(client, mock, { ownedSubscriptions: true });

  await expect(
    client.createAgentResult({
      provider: "codex",
      cwd: "/tmp",
      singletonKey: "captain:ren",
    }),
  ).rejects.toThrow("Update the host to use singletonKey.");
  await expect(
    client.createWorkspace({
      source: { kind: "directory", path: "/tmp", reuseExisting: true },
    }),
  ).rejects.toThrow("Update the host to use reuseExisting.");
  expect(mock.sent).toHaveLength(0);
});

function createHeartbeatHarness(config: HarnessOptions = {}) {
  return createHarness({ clientId: "ren_heartbeat_test", ...config }, "srv_origin", {
    ownedSubscriptions: true,
    connectedHosts: true,
  });
}

it("honors custom livenessHeartbeatIntervalMs for scheduled and activity-adjusted probes and falls back to 10s when invalid", async () => {
  vi.useFakeTimers();
  try {
    const custom = createHeartbeatHarness({ livenessHeartbeatIntervalMs: 20_000 });
    const c1 = custom.client.connect();
    custom.attempt(0).triggerOpen();
    await c1;

    const pingCount = (frames: Record<string, unknown>[]) =>
      frames.filter((frame) => frame.type === "ping").length;

    await vi.advanceTimersByTimeAsync(19_999);
    expect(pingCount(custom.attempt(0).frames)).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(pingCount(custom.attempt(0).frames)).toBe(1);
    custom.attempt(0).triggerRaw({ type: "pong" });
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(19_999);
    expect(pingCount(custom.attempt(0).frames)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pingCount(custom.attempt(0).frames)).toBe(2);

    await vi.advanceTimersByTimeAsync(2_000);
    custom.attempt(0).triggerRaw({
      type: "session",
      message: { type: "status", payload: { status: "ready" } },
    });
    await vi.advanceTimersByTimeAsync(5_500);
    await vi.advanceTimersByTimeAsync(14_499);
    expect(pingCount(custom.attempt(0).frames)).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(pingCount(custom.attempt(0).frames)).toBe(3);

    for (const invalid of [0, -5_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      const fallback = createHeartbeatHarness({ livenessHeartbeatIntervalMs: invalid });
      const conn = fallback.client.connect();
      fallback.attempt(0).triggerOpen();
      await conn;
      await vi.advanceTimersByTimeAsync(9_999);
      expect(pingCount(fallback.attempt(0).frames)).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(pingCount(fallback.attempt(0).frames)).toBe(1);
    }
  } finally {
    vi.useRealTimers();
  }
});

it("skips top-level ping probes on ensureConnected({ verify: true }) when livenessHeartbeat is false while still reconnecting disconnected clients immediately", async () => {
  vi.useFakeTimers();
  try {
    const { client, attempts, attempt } = createHeartbeatHarness({
      livenessHeartbeat: false,
      reconnect: { enabled: true, baseDelayMs: 10_000, maxDelayMs: 60_000 },
    });
    const connecting = client.connect();
    attempt(0).triggerOpen();
    await connecting;

    client.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempt(0).frames.filter((frame) => frame.type === "ping")).toEqual([]);
    expect(client.getConnectionState()).toEqual({ status: "connected" });

    attempt(0).triggerClose({ code: 1006 });
    expect(client.getConnectionState().status).toBe("disconnected");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toHaveLength(1);

    client.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toHaveLength(2);
    attempt(1).triggerOpen();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(client.getConnectionState()).toEqual({ status: "connected" });
    expect(attempt(1).frames.filter((frame) => frame.type === "ping")).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

type Attempt = ReturnType<typeof createAttempt>;

const routeRequests = (attempt: Attempt) =>
  attempt.sent.filter((msg) => msg.type === "hosts.route.open.request");

async function acceptRoute(attempt: Attempt, routeId: string) {
  const request = requiredAt(routeRequests(attempt), -1);
  attempt.triggerMessage({
    type: "hosts.route.open.response",
    payload: { requestId: request.requestId, routeId, error: null },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(attempt.sent).toContainEqual(
    expect.objectContaining({ type: "hosts.route.frame.request", routeId }),
  );
  attempt.triggerMessage({
    type: "hosts.route.frame",
    payload: {
      subscriptionId: routeId,
      data: JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "srv_peer",
            hostname: null,
            version: null,
            features: { ownedSubscriptions: true },
          },
        },
      }),
      binary: false,
    },
  });
  await vi.advanceTimersByTimeAsync(0);
}

async function openPeer() {
  const { client: origin, attempt } = createHeartbeatHarness({
    livenessHeartbeat: false,
    reconnect: { enabled: true, baseDelayMs: 50, maxDelayMs: 100 },
  });
  const connecting = origin.connect();
  attempt(0).triggerOpen();
  await connecting;
  const routed = openRoutedHostClient(origin, "srv_peer", {
    signal: new AbortController().signal,
    api: createRenApi,
  });
  await vi.advanceTimersByTimeAsync(0);
  await acceptRoute(attempt(0), "route-1");
  return { origin, attempt, routed: await routed };
}

it("reopens a closed peer route promptly while the origin stays online", async () => {
  vi.useFakeTimers();
  try {
    const { attempt, routed } = await openPeer();
    const origin = attempt(0);
    origin.triggerMessage({
      type: "hosts.route.closed",
      payload: { subscriptionId: "route-1", code: "host_offline", message: "route lost" },
    });
    await vi.advanceTimersByTimeAsync(399);
    expect(routeRequests(origin)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(routeRequests(origin)).toHaveLength(2);
    await acceptRoute(origin, "route-2");
    expect(routed.daemon.isConnected).toBe(true);
    await routed.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it("reopens once without backoff when origin recovers before the peer close microtask", async () => {
  vi.useFakeTimers();
  try {
    const { origin, attempt, routed } = await openPeer();
    attempt(0).triggerClose();
    origin.ensureConnected();
    attempt(1).triggerOpen();
    expect(origin.isConnected).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(routeRequests(attempt(1))).toHaveLength(1);
    await acceptRoute(attempt(1), "route-2");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(routed.daemon.isConnected).toBe(true);
    expect(routeRequests(attempt(1))).toHaveLength(1);
    await routed.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it("disables liveness heartbeat pings on openRoutedHostClient peer channels", async () => {
  vi.useFakeTimers();
  try {
    const { attempt, routed } = await openPeer();
    await vi.advanceTimersByTimeAsync(60_000);
    routed.daemon.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(10_000);

    const routedPayloads = attempt(0)
      .frames.filter(
        (frame) =>
          frame.type === "session" &&
          (frame.message as { type?: string }).type === "hosts.route.frame.request",
      )
      .map((frame) => JSON.parse((frame.message as { data: string }).data) as { type?: string });

    expect(routedPayloads.filter((payload) => payload.type === "ping")).toEqual([]);
    await routed.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it.each([0x5e11, 0x5e12, 0x5e13, 0x5e14])(
  "replays only unacknowledged sends in order across origin changes, seed %i",
  async (seed) => {
    const rng = createRng(seed);
    vi.useFakeTimers();
    try {
      const { origin, attempt, routed } = await openPeer();
      const pending = new Set<string>();
      const receipts = new Map<string, unknown>();
      const requests = new Set<unknown>();
      const settled: Promise<void>[] = [];
      let previous: Record<string, unknown>[] = [];
      const ack = (connection: Attempt, request: Record<string, unknown>) =>
        connection.triggerMessage({
          type: "send_agent_message_response",
          payload: {
            requestId: request.requestId,
            agentId: "agent",
            accepted: true,
            error: null,
            messageId: request.messageId,
          },
        });
      for (let round = 0; round < 5; round++) {
        const current = attempt(round);
        const count = 1 + rng.int(4);
        for (let i = 0; i < count; i++) {
          const messageId = "msg-" + round + "-" + i;
          pending.add(messageId);
          settled.push(
            origin.sendAgentMessage("agent", messageId, { messageId }).then(
              (receipt) => {
                receipts.set(messageId, receipt.messageId);
              },
              (error: unknown) => {
                receipts.set(messageId, error);
              },
            ),
          );
        }
        const sends = current.sent.filter(
          (message) => message.type === "send_agent_message_request",
        );
        expect(sends.map((message) => message.messageId)).toEqual([...pending]);
        for (const message of sends) {
          expect(message.text).toBe(message.messageId);
          expect(requests.has(message.requestId)).toBe(false);
          requests.add(message.requestId);
        }
        for (const old of previous) ack(current, old);
        current.triggerMessage({
          type: "hosts.route.closed",
          payload: { subscriptionId: "other-origin", code: "server_id_mismatch", message: "stale" },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(routed.daemon.isConnected).toBe(true);
        expect([...pending].some((id) => receipts.has(id))).toBe(false);
        for (const message of sends.toReversed()) {
          if (rng.bool() && round < 4) continue;
          const id = String(message.messageId);
          ack(current, message);
          if (rng.bool()) ack(current, message);
          pending.delete(id);
        }
        await vi.advanceTimersByTimeAsync(0);
        for (const [id, receipt] of receipts) {
          expect(receipt).toBe(id);
          expect(pending.has(id)).toBe(false);
        }
        expect(receipts.size + pending.size).toBe(settled.length);
        if (round === 4) break;
        previous = sends;
        current.triggerClose();
        await vi.advanceTimersByTimeAsync(rng.pick([0, 1, 49, 50]));
        origin.ensureConnected();
        const next = attempt(round + 1);
        next.triggerOpen();
        await vi.advanceTimersByTimeAsync(0);
        expect(routeRequests(next)).toHaveLength(1);
        await acceptRoute(next, "route-" + (round + 2));
      }
      await Promise.all(settled);
      const wire = attempt(4);
      const messageId = "peer-" + seed;
      const send = routed.daemon.sendAgentMessage("agent", "peer", { messageId });
      const outcome = Promise.allSettled([send]);
      const peerSends = () =>
        wire.sent.flatMap((frame) => {
          if (frame.type !== "hosts.route.frame.request" || typeof frame.data !== "string")
            return [];
          const { message } = JSON.parse(frame.data);
          return message?.type === "send_agent_message_request"
            ? [{ routeId: frame.routeId, messageId: message.messageId }]
            : [];
        });
      wire.triggerMessage({
        type: "hosts.route.closed",
        payload: { subscriptionId: "route-5", code: "server_id_mismatch", message: "peer changed" },
      });
      await vi.advanceTimersByTimeAsync(400 + rng.int(200));
      expect(routed.daemon.isConnected).toBe(false);
      expect(routeRequests(wire).map((request) => request.serverId)).toEqual([
        "srv_peer",
        "srv_peer",
      ]);
      expect(peerSends()).toEqual([{ routeId: "route-5", messageId }]);
      await acceptRoute(wire, "route-6");
      expect(peerSends()).toEqual([
        { routeId: "route-5", messageId },
        { routeId: "route-6", messageId },
      ]);
      await routed.dispose();
      expect(await outcome).toMatchObject([
        { status: "rejected", reason: { code: "DAEMON_CONNECTION_LOST" } },
      ]);
      await origin.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  [0x5e20, 1],
  [0x59ff1, 3],
  [0x643bc, 6],
] as const)(
  "bounds outstanding sends on retry exhaustion and timeouts, seed %i, losses %i",
  async (seed, failures) => {
    const rng = createRng(seed);
    vi.useFakeTimers();
    try {
      const { client, attempt, attempts } = createReconnectableClient({
        enabled: true,
        baseDelayMs: 10,
        maxDelayMs: 10,
      });
      const connected = client.connect();
      attempt(0).triggerOpen();
      await connected;
      const sends = Array.from({ length: 1 + rng.int(6) }, (_, i) =>
        client.sendAgentMessage("agent", "msg", { messageId: "msg-" + i }),
      );
      const result = Promise.allSettled(sends);
      for (let i = 0; i < failures; i++) {
        expect(attempt(i).sent).toHaveLength(sends.length);
        attempt(i).triggerClose();
        if (i + 1 < failures) {
          await vi.advanceTimersByTimeAsync(10);
          attempt(i + 1).triggerOpen();
          await vi.advanceTimersByTimeAsync(0);
        }
      }
      await vi.advanceTimersByTimeAsync(failures === 6 ? 0 : 15001);
      for (const outcome of await result)
        expect(outcome).toMatchObject({
          status: "rejected",
          reason: { code: "DAEMON_CONNECTION_LOST" },
        });
      expect(attempts.flatMap((connection) => connection.sent)).toHaveLength(
        sends.length * failures,
      );
      await client.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);
