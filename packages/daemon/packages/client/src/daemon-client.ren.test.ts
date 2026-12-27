import { afterEach, expect, it, vi } from "vitest";
import {
  AgentProviderSwitchError,
  DaemonClient,
  DaemonConnectionError,
  DaemonRpcError,
  type DaemonTransport,
} from "./daemon-client.js";
import { openRoutedHostClient } from "./hosts/index.js";
import { createRenApi } from "./index.js";

const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  clients.length = 0;
});

function createClient() {
  const sent: Record<string, unknown>[] = [];
  let receive: (data: unknown, binary: boolean) => void | Promise<void> = () => {};
  let opened = () => {};
  const transport: DaemonTransport = {
    send: (data) => {
      const raw = typeof data === "string" ? data : new TextDecoder().decode(data);
      const frame = JSON.parse(raw);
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
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "ren_unit_test",
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    reconnect: { enabled: false },
    transportFactory: () => transport,
  });
  clients.push(client);
  const triggerMessage = (message: unknown) => {
    void receive(JSON.stringify({ type: "session", message }), false);
  };
  const triggerOpen = (features: Record<string, boolean> = { ownedSubscriptions: true }) => {
    opened();
    triggerMessage({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "srv_test",
        hostname: null,
        version: null,
        features,
      },
    });
  };
  return { client, mock: { sent, triggerMessage, triggerOpen } };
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
  const request = mock.sent[0];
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
    const request = mock.sent[index];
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

function createReconnectableClient(reconnect: {
  enabled: boolean;
  baseDelayMs?: number;
  maxDelayMs?: number;
}) {
  const attempts: Array<{
    sent: Record<string, unknown>[];
    triggerOpen: (features?: Record<string, boolean>) => void;
    triggerMessage: (message: unknown) => void;
    triggerClose: (event?: { code?: number; reason?: string }) => void;
  }> = [];

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "ren_reconnect_test",
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    reconnect,
    transportFactory: () => {
      const sent: Record<string, unknown>[] = [];
      let receive: (data: unknown, binary: boolean) => void | Promise<void> = () => {};
      let opened = () => {};
      let closed: (event: { code?: number; reason?: string }) => void = () => {};
      const triggerMessage = (message: unknown) => {
        void receive(JSON.stringify({ type: "session", message }), false);
      };
      const triggerOpen = (
        features: Record<string, boolean> = {
          ownedSubscriptions: true,
          providerSwitching: true,
        },
      ) => {
        opened();
        triggerMessage({
          type: "status",
          payload: {
            status: "server_info",
            serverId: "srv_test",
            hostname: null,
            version: null,
            features,
          },
        });
      };
      const triggerClose = (event: { code?: number; reason?: string } = { code: 1006 }) => {
        closed(event);
      };
      attempts.push({ sent, triggerOpen, triggerMessage, triggerClose });
      const transport: DaemonTransport = {
        send: (data) => {
          const raw = typeof data === "string" ? data : new TextDecoder().decode(data);
          const frame = JSON.parse(raw);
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
      return transport;
    },
  });
  clients.push(client);
  return { client, attempts };
}

it("retries sendAgentMessage with the same messageId after a transient code 1006 disconnect", async () => {
  vi.useFakeTimers();
  try {
    const { client, attempts } = createReconnectableClient({
      enabled: true,
      baseDelayMs: 50,
      maxDelayMs: 100,
    });
    const connecting = client.connect();
    attempts[0].triggerOpen();
    await connecting;

    const send = client.sendAgentMessage("agent-1", "2 kurumafu large", {
      messageId: "msg-1006",
      activeTurnBehavior: "steer",
    });
    const first = attempts[0].sent[0];
    expect(first).toMatchObject({
      type: "send_agent_message_request",
      agentId: "agent-1",
      text: "2 kurumafu large",
      messageId: "msg-1006",
      activeTurnBehavior: "steer",
    });

    attempts[0].triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    expect(attempts).toHaveLength(2);
    attempts[1].triggerOpen();
    await vi.waitFor(() => expect(attempts[1].sent).toHaveLength(1));

    const retry = attempts[1].sent[0];
    expect(retry).toMatchObject({
      type: "send_agent_message_request",
      agentId: "agent-1",
      text: "2 kurumafu large",
      messageId: "msg-1006",
      activeTurnBehavior: "steer",
    });
    expect(retry.requestId).not.toBe(first.requestId);

    attempts[1].triggerMessage({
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
    const { client, attempts } = createReconnectableClient({
      enabled: true,
      baseDelayMs: 50,
      maxDelayMs: 100,
    });
    const connecting = client.connect();
    attempts[0].triggerOpen();
    await connecting;

    const sw = client.switchAgentProvider("agent-1", {
      provider: "codex",
      model: "gpt-5.4",
      text: "continue",
      messageId: "sw-1006",
    });
    const first = attempts[0].sent[0];
    attempts[0].triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    attempts[1].triggerOpen();
    await vi.waitFor(() => expect(attempts[1].sent).toHaveLength(1));

    const retry = attempts[1].sent[0];
    expect(retry).toMatchObject({
      type: "agent.provider.switch.request",
      messageId: "sw-1006",
      provider: "codex",
    });
    expect(retry.requestId).not.toBe(first.requestId);
    attempts[1].triggerMessage({
      type: "agent.provider.switch.response",
      payload: { requestId: retry.requestId, agentId: "agent-1", accepted: true, error: null },
    });
    await expect(sw).resolves.toEqual({});

    const rejected = client.switchAgentProvider("agent-1", {
      provider: "codex",
      text: "fail",
      messageId: "sw-reject",
    });
    const rejectReq = attempts[1].sent[1];
    attempts[1].triggerMessage({
      type: "agent.provider.switch.response",
      payload: {
        requestId: rejectReq.requestId,
        agentId: "agent-1",
        accepted: false,
        error: "provider rejected",
      },
    });
    await expect(rejected).rejects.toBeInstanceOf(AgentProviderSwitchError);
    expect(attempts[1].sent).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects sendAgentMessage cleanly when reconnect is disabled, timed out, closed, or server rejects", async () => {
  vi.useFakeTimers();
  try {
    const disabled = createReconnectableClient({ enabled: false });
    const c1 = disabled.client.connect();
    disabled.attempts[0].triggerOpen();
    await c1;
    const sendDisabled = disabled.client.sendAgentMessage("agent-1", "hi", { messageId: "m-off" });
    disabled.attempts[0].triggerClose({ code: 1006 });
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
    timedOut.attempts[0].triggerOpen();
    await c2;
    const sendTimeout = timedOut.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-timeout" })
      .catch((err: unknown) => err);
    timedOut.attempts[0].triggerClose({ code: 1006 });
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
    closedMidWait.attempts[0].triggerOpen();
    await c3;
    const sendClosed = closedMidWait.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-close" })
      .catch((err: unknown) => err);
    closedMidWait.attempts[0].triggerClose({ code: 1006 });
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
    disabledMidWait.attempts[0].triggerOpen();
    await c3b;
    const sendDisabledMidWait = disabledMidWait.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-disable-mid" })
      .catch((err: unknown) => err);
    disabledMidWait.attempts[0].triggerClose({ code: 1006 });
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
    closedInFlightRetry.attempts[0].triggerOpen();
    await c3c;
    const sendClosedInRetry = closedInFlightRetry.client
      .sendAgentMessage("agent-1", "hi", { messageId: "m-close-retry" })
      .catch((err: unknown) => err);
    closedInFlightRetry.attempts[0].triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    closedInFlightRetry.attempts[1].triggerOpen();
    await vi.waitFor(() => expect(closedInFlightRetry.attempts[1].sent).toHaveLength(1));
    await closedInFlightRetry.client.close();
    const closedRetryErr = await sendClosedInRetry;
    expect(closedRetryErr).toBeInstanceOf(DaemonConnectionError);
    expect(closedRetryErr).toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
      message: "Daemon client closed",
    });

    const rpcFail = createReconnectableClient({ enabled: true, baseDelayMs: 50, maxDelayMs: 100 });
    const c4 = rpcFail.client.connect();
    rpcFail.attempts[0].triggerOpen();
    await c4;
    const sendRpcErr = rpcFail.client.sendAgentMessage("agent-1", "hi", { messageId: "m-rpc" });
    const req = rpcFail.attempts[0].sent[0];
    rpcFail.attempts[0].triggerMessage({
      type: "rpc_error",
      payload: {
        requestId: req.requestId,
        requestType: "send_agent_message_request",
        error: "conflict",
        code: "conflict",
      },
    });
    await expect(sendRpcErr).rejects.toBeInstanceOf(DaemonRpcError);
    expect(rpcFail.attempts[0].sent).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("generates a messageId for empty input, snapshots mutable options, and waits for a new generation on closing-socket send failure", async () => {
  vi.useFakeTimers();
  try {
    const attempts: Array<{
      sent: Record<string, unknown>[];
      triggerOpen: () => void;
      triggerMessage: (message: unknown) => void;
      triggerClose: (event?: { code?: number; reason?: string }) => void;
      failNextSend: () => void;
    }> = [];

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "ren_edge_cases_test",
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      reconnect: { enabled: true, baseDelayMs: 50, maxDelayMs: 100 },
      transportFactory: () => {
        const sent: Record<string, unknown>[] = [];
        let receive: (data: unknown, binary: boolean) => void | Promise<void> = () => {};
        let opened = () => {};
        let closed: (event: { code?: number; reason?: string }) => void = () => {};
        let closing = false;
        const triggerMessage = (message: unknown) => {
          void receive(JSON.stringify({ type: "session", message }), false);
        };
        const triggerOpen = () => {
          opened();
          triggerMessage({
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_test",
              hostname: null,
              version: null,
              features: { ownedSubscriptions: true, providerSwitching: true },
            },
          });
        };
        const triggerClose = (event: { code?: number; reason?: string } = { code: 1006 }) => {
          closed(event);
        };
        attempts.push({
          sent,
          triggerOpen,
          triggerMessage,
          triggerClose,
          failNextSend: () => {
            closing = true;
          },
        });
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
        return transport;
      },
    });
    clients.push(client);

    const connecting = client.connect();
    attempts[0].triggerOpen();
    await connecting;

    const mutableOptions: { messageId: string; sessionMode: string } = {
      messageId: "",
      sessionMode: "plan",
    };
    attempts[0].failNextSend();
    const send = client.sendAgentMessage("agent-1", "keep payload", mutableOptions);
    mutableOptions.sessionMode = "auto";

    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toHaveLength(1);

    attempts[0].triggerClose({ code: 1006 });
    await vi.advanceTimersByTimeAsync(50);
    expect(attempts).toHaveLength(2);
    attempts[1].triggerOpen();
    await vi.waitFor(() => expect(attempts[1].sent).toHaveLength(1));

    const retry = attempts[1].sent[0];
    expect(retry).toMatchObject({
      type: "send_agent_message_request",
      sessionMode: "plan",
    });
    expect(typeof retry.messageId).toBe("string");
    expect((retry.messageId as string).length).toBeGreaterThan(0);

    attempts[1].triggerMessage({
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
  await open(client, mock, { ownedSubscriptions: true, agentForkContextPortable: true });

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
  await open(client, mock, { ownedSubscriptions: true });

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

function createHeartbeatHarness(config?: {
  livenessHeartbeat?: boolean;
  livenessHeartbeatIntervalMs?: number;
  reconnect?: { enabled: boolean; baseDelayMs?: number; maxDelayMs?: number };
}) {
  const attempts: Array<{
    frames: Record<string, unknown>[];
    triggerOpen: (features?: Record<string, boolean>) => void;
    triggerRaw: (frame: unknown) => void;
    triggerClose: (event?: { code?: number; reason?: string }) => void;
  }> = [];

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "ren_heartbeat_test",
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    reconnect: config?.reconnect ?? { enabled: false },
    ...(config?.livenessHeartbeat !== undefined
      ? { livenessHeartbeat: config.livenessHeartbeat }
      : {}),
    ...(config?.livenessHeartbeatIntervalMs !== undefined
      ? { livenessHeartbeatIntervalMs: config.livenessHeartbeatIntervalMs }
      : {}),
    transportFactory: () => {
      const frames: Record<string, unknown>[] = [];
      let receive: (data: unknown, binary: boolean) => void | Promise<void> = () => {};
      let opened = () => {};
      let closed: (event: { code?: number; reason?: string }) => void = () => {};
      const triggerRaw = (frame: unknown) => {
        void receive(JSON.stringify(frame), false);
      };
      const triggerOpen = (
        features: Record<string, boolean> = { ownedSubscriptions: true, connectedHosts: true },
      ) => {
        opened();
        triggerRaw({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_origin",
              hostname: null,
              version: null,
              features,
            },
          },
        });
      };
      const triggerClose = (event: { code?: number; reason?: string } = { code: 1006 }) => {
        closed(event);
      };
      attempts.push({ frames, triggerOpen, triggerRaw, triggerClose });
      return {
        send: (data) => {
          const raw = typeof data === "string" ? data : new TextDecoder().decode(data);
          frames.push(JSON.parse(raw) as Record<string, unknown>);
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
    },
  });
  clients.push(client);
  return { client, attempts };
}

it("honors custom livenessHeartbeatIntervalMs for scheduled and activity-adjusted probes and falls back to 10s when invalid", async () => {
  vi.useFakeTimers();
  try {
    const custom = createHeartbeatHarness({ livenessHeartbeatIntervalMs: 20_000 });
    const c1 = custom.client.connect();
    custom.attempts[0].triggerOpen();
    await c1;

    const pingCount = (frames: Record<string, unknown>[]) =>
      frames.filter((frame) => frame.type === "ping").length;

    await vi.advanceTimersByTimeAsync(19_999);
    expect(pingCount(custom.attempts[0].frames)).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(pingCount(custom.attempts[0].frames)).toBe(1);
    custom.attempts[0].triggerRaw({ type: "pong" });
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(19_999);
    expect(pingCount(custom.attempts[0].frames)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pingCount(custom.attempts[0].frames)).toBe(2);

    await vi.advanceTimersByTimeAsync(2_000);
    custom.attempts[0].triggerRaw({
      type: "session",
      message: { type: "status", payload: { status: "ready" } },
    });
    await vi.advanceTimersByTimeAsync(5_500);
    await vi.advanceTimersByTimeAsync(14_499);
    expect(pingCount(custom.attempts[0].frames)).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(pingCount(custom.attempts[0].frames)).toBe(3);

    for (const invalid of [0, -5_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      const fallback = createHeartbeatHarness({ livenessHeartbeatIntervalMs: invalid });
      const conn = fallback.client.connect();
      fallback.attempts[0].triggerOpen();
      await conn;
      await vi.advanceTimersByTimeAsync(9_999);
      expect(pingCount(fallback.attempts[0].frames)).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(pingCount(fallback.attempts[0].frames)).toBe(1);
    }
  } finally {
    vi.useRealTimers();
  }
});

it("skips top-level ping probes on ensureConnected({ verify: true }) when livenessHeartbeat is false while still reconnecting disconnected clients immediately", async () => {
  vi.useFakeTimers();
  try {
    const { client, attempts } = createHeartbeatHarness({
      livenessHeartbeat: false,
      reconnect: { enabled: true, baseDelayMs: 10_000, maxDelayMs: 60_000 },
    });
    const connecting = client.connect();
    attempts[0].triggerOpen();
    await connecting;

    client.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts[0].frames.filter((frame) => frame.type === "ping")).toEqual([]);
    expect(client.getConnectionState()).toEqual({ status: "connected" });

    attempts[0].triggerClose({ code: 1006 });
    expect(client.getConnectionState().status).toBe("disconnected");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toHaveLength(1);

    client.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toHaveLength(2);
    attempts[1].triggerOpen();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(client.getConnectionState()).toEqual({ status: "connected" });
    expect(attempts[1].frames.filter((frame) => frame.type === "ping")).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("disables liveness heartbeat pings on openRoutedHostClient peer channels", async () => {
  vi.useFakeTimers();
  try {
    const { client: origin, attempts } = createHeartbeatHarness({
      livenessHeartbeat: false,
      reconnect: { enabled: true, baseDelayMs: 50, maxDelayMs: 100 },
    });
    const connecting = origin.connect();
    attempts[0].triggerOpen({ ownedSubscriptions: true, connectedHosts: true });
    await connecting;

    const controller = new AbortController();
    const routedPromise = openRoutedHostClient(origin, "srv_peer", {
      signal: controller.signal,
      api: createRenApi,
    });

    await vi.waitFor(() =>
      expect(
        attempts[0].frames.some(
          (frame) =>
            frame.type === "session" &&
            (frame.message as { type?: string }).type === "hosts.route.open.request",
        ),
      ).toBe(true),
    );
    const openReq = attempts[0].frames.find(
      (frame) =>
        frame.type === "session" &&
        (frame.message as { type?: string }).type === "hosts.route.open.request",
    )!.message as { requestId: string };
    attempts[0].triggerRaw({
      type: "session",
      message: {
        type: "hosts.route.open.response",
        payload: { requestId: openReq.requestId, routeId: "route-1", error: null },
      },
    });

    await vi.waitFor(() =>
      expect(
        attempts[0].frames.some(
          (frame) =>
            frame.type === "session" &&
            (frame.message as { type?: string }).type === "hosts.route.frame.request",
        ),
      ).toBe(true),
    );
    attempts[0].triggerRaw({
      type: "session",
      message: {
        type: "hosts.route.frame",
        payload: {
          subscriptionId: "route-1",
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
      },
    });

    const routed = await routedPromise;
    await vi.advanceTimersByTimeAsync(60_000);
    routed.daemon.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(10_000);

    const routedPayloads = attempts[0].frames
      .filter(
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
