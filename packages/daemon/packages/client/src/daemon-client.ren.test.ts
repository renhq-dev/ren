import { afterEach, expect, it, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";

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
