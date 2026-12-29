import { expect, test } from "vitest";
import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import { DaemonClient, type DaemonTransport } from "./daemon-client";

function connection(
  options: {
    acknowledgeSubscriptions?: boolean;
    acknowledgeTimelineReads?: boolean;
    timelineFreshnessCheck?: boolean;
    workspaceArchiveWarnings?: boolean;
  } = {},
) {
  const sent: Array<{
    type: string;
    capabilities?: Record<string, unknown>;
    message?: {
      type: string;
      requestId?: string;
      agentIds?: string[];
      events?: string[];
      subscriptionId?: string;
    };
  }> = [];
  let receive = (_data: unknown) => {};
  let open = () => {};
  let closed = (_event?: unknown) => {};
  const transport: DaemonTransport = {
    send(data) {
      const frame = JSON.parse(String(data));
      sent.push(frame);
      if (frame.type === "hello") {
        receive(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: {
                status: "server_info",
                serverId: "test",
                hostname: null,
                version: null,
                features: {
                  ownedSubscriptions: true,
                  workspaceMultiplicity: true,
                  selectiveAgentTimeline: true,
                  explicitEventSubscriptions: true,
                  timelineFreshnessCheck: options.timelineFreshnessCheck === true,
                  ...(options.workspaceArchiveWarnings ? { workspaceArchiveWarnings: true } : {}),
                },
              },
            },
          }),
        );
      } else if (
        options.acknowledgeSubscriptions !== false &&
        frame.type === "session" &&
        frame.message.type.endsWith("set_subscription.request")
      ) {
        receive(
          JSON.stringify({
            type: "session",
            message: {
              type: frame.message.type.replace(".request", ".response"),
              payload: {
                requestId: frame.message.requestId,
                agentIds: frame.message.agentIds,
                subscriptionId: `server-${sent.length}`,
              },
            },
          }),
        );
      }
      if (
        frame.message?.type === "fetch_agent_timeline_request" &&
        options.acknowledgeTimelineReads !== false
      ) {
        receive(
          JSON.stringify({
            type: "session",
            message: timelinePage(frame.message.requestId, "epoch", 0),
          }),
        );
      }
      if (frame.message?.type === "subscription.release.request") {
        receive(
          JSON.stringify({
            type: "session",
            message: {
              type: "subscription.release.response",
              payload: {
                requestId: frame.message.requestId,
                subscriptionId: frame.message.subscriptionId,
              },
            },
          }),
        );
      }
    },
    close() {},
    onMessage(handler) {
      receive = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen(handler) {
      open = handler;
      return () => {};
    },
    onClose(handler) {
      closed = handler;
      return () => {};
    },
    onError() {
      return () => {};
    },
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "test",
    transportFactory: () => transport,
    reconnect: { enabled: false },
  });
  return {
    client,
    sent,
    open: () => open(),
    disconnect: () => closed(),
    receive: (message: unknown) => receive(JSON.stringify({ type: "session", message })),
  };
}

test("a plain client advertises every protocol capability and no host-owned capabilities", async () => {
  const h = connection();
  try {
    const ready = h.client.connect();
    h.open();
    await ready;
    const {
      frameCodecs: _frameCodecs,
      // COMPAT(projectlessWorkspaces): opt-in in Phase 1 until Phase 2 lands app UI.
      projectlessWorkspaces: _projectlessWorkspaces,
      // COMPAT(workspaceArchiveWarnings): opt-in in Phase 1 (CLI opts in; App opts in during Phase 2).
      workspaceArchiveWarnings: _workspaceArchiveWarnings,
      // COMPAT(providerSubagentArchive): opt-in in Phase 1 until Phases 2/3 handle archivedAt in packages/app.
      providerSubagentArchive: _providerSubagentArchive,
      // Resource-backed: DaemonClient advertises deviceAuth when a deviceKeyStore is configured.
      deviceAuth: _deviceAuth,
      ...protocolCapabilities
    } = CLIENT_CAPS;
    // Every new capability needs a deliberate default or a host-owned exception.
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].capabilities).toEqual(
      Object.fromEntries(Object.values(protocolCapabilities).map((key) => [key, true])),
    );
  } finally {
    await h.client.close();
  }
});

test("SDK timelines have independent lifetimes and fresh IDs on reconnect", async () => {
  const { createRenApi } = await import("./index");
  const h = connection();
  const api = createRenApi(h.client);
  try {
    const connecting = h.client.connect();
    h.open();
    await connecting;
    const a = api.agents.ref("a").timeline.subscribe(() => {});
    const same = api.agents.ref("a").timeline.subscribe(() => {});
    const b = api.agents.ref("b").timeline.subscribe(() => {});
    await Promise.all([a.ready, same.ready, b.ready]);
    expect(new Set([a.subscriptionId, same.subscriptionId, b.subscriptionId]).size).toBe(3);
    const memberships = () =>
      h.sent
        .filter((frame) => frame.message?.type === "agent.timeline.set_subscription.request")
        .map((frame) => frame.message?.agentIds);
    expect(memberships()).toEqual([["a"], ["a"], ["b"]]);
    await a.release();
    await same.release();
    const previousId = b.subscriptionId;
    h.disconnect();
    const reconnecting = h.client.connect();
    h.open();
    await reconnecting;
    await expect.poll(() => b.subscriptionId).not.toBe(previousId);
    expect(memberships()).toEqual([["a"], ["a"], ["b"], ["b"]]);
    await b.release();
  } finally {
    await api.dispose();
    await h.client.close();
  }
});

test("SDK subscribers receive timeline replacement instead of silently losing history", async () => {
  const { createRenApi } = await import("./index");
  const h = connection();
  const received: unknown[] = [];
  try {
    const ready = h.client.connect();
    h.open();
    await ready;
    const off = createRenApi(h.client)
      .agents.ref("agent")
      .timeline.subscribe((event) => received.push(event));
    await off.ready;
    h.receive({
      type: "agent.timeline.replacement",
      payload: { agentId: "agent", epoch: "next", subscriptionId: off.subscriptionId },
    });
    expect(received).toEqual([{ agentId: "agent", event: { type: "replacement", epoch: "next" } }]);
    off();
  } finally {
    await h.client.close();
  }
});

test("SDK subscribers receive a conversation rewind as a retired range", async () => {
  const { createRenApi } = await import("./index");
  const h = connection();
  const received: unknown[] = [];
  try {
    const ready = h.client.connect();
    h.open();
    await ready;
    const off = createRenApi(h.client)
      .agents.ref("agent")
      .timeline.subscribe((event) => received.push(event));
    await off.ready;
    h.receive({
      type: "agent.timeline.rewind",
      payload: {
        agentId: "agent",
        epoch: "epoch-1",
        seq: 12,
        retireFromSeq: 7,
        subscriptionId: off.subscriptionId,
      },
    });
    expect(received).toEqual([
      { agentId: "agent", event: { type: "rewind", epoch: "epoch-1", seq: 12, retireFromSeq: 7 } },
    ]);
    off();
  } finally {
    await h.client.close();
  }
});

test("local listeners create no demand before or after reconnect", async () => {
  const h = connection();
  try {
    const connecting = h.client.connect();
    h.open();
    await connecting;
    const off = h.client.on("project.update", () => {});
    h.disconnect();
    const reconnecting = h.client.connect();
    h.open();
    await reconnecting;
    expect(h.sent.filter((frame) => frame.type === "session")).toEqual([]);
    off();
  } finally {
    await h.client.close();
  }
});

test("provider reference hydration preserves independent owners and drops released work", async () => {
  const h = connection();
  const updates: string[] = [];
  try {
    const connecting = h.client.connect();
    h.open();
    await connecting;
    const a = h.client.observeEvents(["providers_snapshot_update"]);
    const b = h.client.observeEvents(["providers_snapshot_update"]);
    await Promise.all([a.ready, b.ready]);
    for (const owner of [a, b])
      owner.subscribe({
        snapshot: () => {},
        update: (message) => {
          if (message.type === "providers_snapshot_update")
            updates.push(message.payload.subscriptionId!);
        },
      });
    const payload = {
      entries: [],
      snapshotHash: "catalog",
      generatedAt: "2026-09-08T00:00:00.000Z",
    };
    for (const owner of [a, b])
      h.receive({
        type: "providers_snapshot_update",
        payload: { ...payload, subscriptionId: owner.subscriptionId },
      });
    const requests = h.sent.filter(
      (frame) => frame.message?.type === "get_providers_snapshot_request",
    );
    expect(requests).toHaveLength(2);
    await a.release();
    for (const request of requests)
      h.receive({
        type: "get_providers_snapshot_response",
        payload: {
          ...payload,
          requestId: request.message!.requestId,
          compactSnapshot: { entries: [], thinkingSets: [] },
        },
      });
    await expect.poll(() => updates).toEqual([b.subscriptionId]);
    await b.release();
  } finally {
    await h.client.close();
  }
});

test("timeline readiness and updates belong to the acknowledged handle", async () => {
  const h = connection({ acknowledgeSubscriptions: false });
  try {
    const connecting = h.client.connect();
    h.open();
    await connecting;
    const a = h.client.subscribeAgentTimeline("agent", () => {});
    const b = h.client.subscribeAgentTimeline("agent", () => {});
    const requests = h.sent.filter(
      (frame) => frame.message?.type === "agent.timeline.set_subscription.request",
    );
    let bReady = false;
    void b.ready.then(() => {
      bReady = true;
      return undefined;
    });
    h.receive({
      type: "agent.timeline.set_subscription.response",
      payload: {
        requestId: requests[0].message!.requestId,
        agentIds: ["agent"],
        subscriptionId: "a",
      },
    });
    await a.ready;
    expect(bReady).toBe(false);
    h.receive({
      type: "agent.timeline.set_subscription.response",
      payload: {
        requestId: requests[1].message!.requestId,
        agentIds: ["agent"],
        subscriptionId: "b",
      },
    });
    await b.ready;
    await a.release();
    await b.release();
  } finally {
    await h.client.close();
  }
});

test("timeline readiness remains pending before connect and rejects when released", async () => {
  const h = connection();
  try {
    const release = h.client.subscribeAgentTimeline("agent", () => {});
    const canceled = h.client.subscribeAgentTimeline("canceled", () => {});
    canceled();
    await expect(canceled.ready).rejects.toThrow("released");
    let established = false;
    void release.ready.then(() => {
      return (established = true);
    });
    await Promise.resolve();
    expect(established).toBe(false);
    expect(h.sent).toEqual([]);
    const connect = h.client.connect();
    h.open();
    await connect;
    await release.ready;
    expect(established).toBe(true);
    release();
  } finally {
    await h.client.close();
  }
});

test("passive provider listeners never hydrate unowned references", async () => {
  const h = connection();
  try {
    const connecting = h.client.connect();
    h.open();
    await connecting;
    const off = h.client.on("providers_snapshot_update", () => {});
    h.receive({
      type: "providers_snapshot_update",
      payload: { entries: [], snapshotHash: "updated", generatedAt: "2026-09-08T00:00:00.000Z" },
    });
    h.disconnect();
    off();
    const reconnecting = h.client.connect();
    h.open();
    await reconnecting;
    expect(h.sent.filter((frame) => frame.type === "session")).toEqual([]);
  } finally {
    await h.client.close();
  }
});

test("failed terminal bootstrap reports the domain error without reconnecting or retaining a route", async () => {
  const h = connection();
  try {
    const connecting = h.client.connect();
    h.open();
    await connecting;
    const terminal = h.client.observeTerminal("missing-terminal", () => {});
    const request = h.sent.at(-1)!.message!;
    h.receive({
      type: "subscribe_terminal_response",
      payload: {
        requestId: request.requestId,
        terminalId: "missing-terminal",
        error: "Terminal not found",
      },
    });
    await expect(terminal.ready).rejects.toThrow("Terminal not found");
    await terminal.release();
    expect(terminal.subscriptionId).toBeNull();
    expect(h.client.isConnected).toBe(true);
    expect(
      h.sent.filter((frame) => frame.message?.type === "subscription.release.request"),
    ).toEqual([]);
  } finally {
    await h.client.close();
  }
});

test("a timed-out subscription rejects and cannot replay on reconnect", async () => {
  const h = connection();
  try {
    const connecting = h.client.connect();
    h.open();
    await connecting;
    const observation = h.client.observeAgents({ timeout: 10 });
    await expect(observation.ready).rejects.toMatchObject({ code: "DAEMON_REQUEST_TIMEOUT" });
    await observation.release();
    const reconnecting = h.client.connect();
    h.open();
    await reconnecting;
    expect(h.sent.filter((frame) => frame.message?.type === "fetch_agents_request")).toHaveLength(
      1,
    );
  } finally {
    await h.client.close();
  }
});

function timelinePage(requestId: string | undefined, epoch: string, seq: number) {
  return {
    type: "fetch_agent_timeline_response",
    payload: {
      requestId,
      agentId: "agent",
      agent: null,
      direction: "before",
      projection: "projected",
      epoch,
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 1, maxSeq: seq, nextSeq: seq + 1 },
      startCursor: { epoch, seq },
      endCursor: { epoch, seq },
      hasOlder: seq > 1,
      hasNewer: false,
      error: null,
      entries: seq
        ? [
            {
              provider: "codex",
              item: { type: "user_message", text: `persisted-${epoch}-${seq}` },
              timestamp: new Date(0).toISOString(),
              seqStart: seq,
              seqEnd: seq,
              sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
              collapsed: [],
            },
          ]
        : [],
    },
  };
}

test("timelines restore live delivery without requesting history", async () => {
  const { createRenApi } = await import("./index");
  const h = connection();
  const api = createRenApi(h.client);
  const received: import("./index").RenAgentTimelineEvent[][] = [[], [], []];
  try {
    const connected = h.client.connect();
    h.open();
    await connected;
    const owners = received.map((events) =>
      api.agents.ref("agent").timeline.subscribe((event) => events.push(event)),
    );
    await Promise.all(owners.map((owner) => owner.ready));
    expect(received).toEqual([[], [], []]);
    for (let cycle = 0; cycle < 2; cycle++) {
      const oldIds = owners.map((owner) => owner.subscriptionId);
      h.disconnect();
      await owners[2].release();
      const reconnected = h.client.connect();
      h.open();
      await reconnected;
      await expect.poll(() => owners[0].subscriptionId).not.toBe(oldIds[0]);
      expect(
        h.sent.filter((frame) => frame.message?.type === "fetch_agent_timeline_request"),
      ).toEqual([]);
      for (const index of [0, 1]) {
        expect(owners[index].subscriptionId).not.toBeNull();
        expect(received[index].at(-1)).toEqual({
          agentId: "agent",
          subscriptionId: owners[index].subscriptionId,
          event: { type: "subscription_restored" },
        });
      }
      const live = {
        agentId: "agent",
        timestamp: new Date(0).toISOString(),
        event: { type: "turn_completed", provider: "codex" },
      };
      for (const owner of owners.slice(0, 2))
        h.receive({
          type: "agent_stream",
          payload: { ...live, subscriptionId: owner.subscriptionId },
        });
      for (const events of received.slice(0, 2))
        expect(events.map((update) => update.event.type)).toEqual(
          Array.from({ length: cycle + 1 }, () => [
            "subscription_restored",
            "turn_completed",
          ]).flat(),
        );
      expect(received[2]).toEqual([]);
    }
  } finally {
    await api.dispose();
    await h.client.close();
  }
});

test("a consumer chooses its recovery cursor and a failed read leaves live delivery active", async () => {
  const { createRenApi } = await import("./index");
  const h = connection({ acknowledgeTimelineReads: false });
  const api = createRenApi(h.client);
  const received: import("./index").RenAgentTimelineEvent[] = [];
  let read: Promise<unknown> | undefined;
  try {
    const connected = h.client.connect();
    h.open();
    await connected;
    const timeline = api.agents.ref("agent").timeline;
    const owner = timeline.subscribe((message) => {
      received.push(message);
      if (message.event.type === "subscription_restored") {
        read = timeline.refetch({
          direction: "after",
          cursor: { epoch: "cached", seq: 42 },
          limit: 7,
        });
        void read.catch(() => {});
      }
    });
    await owner.ready;
    h.disconnect();
    const reconnected = h.client.connect();
    h.open();
    await reconnected;
    await expect.poll(() => read !== undefined).toBe(true);
    const requests = h.sent.filter(
      (frame) => frame.message?.type === "fetch_agent_timeline_request",
    );
    expect(requests).toHaveLength(1);
    expect(requests[0].message).toMatchObject({
      direction: "after",
      cursor: { epoch: "cached", seq: 42 },
      limit: 7,
    });
    // A slow consumer-owned history read must not buffer or filter live events.
    for (let seq = 43; seq < 173; seq++)
      h.receive({
        type: "agent_stream",
        payload: {
          agentId: "agent",
          subscriptionId: owner.subscriptionId,
          seq,
          epoch: "cached",
          timestamp: new Date(0).toISOString(),
          event: { type: "turn_completed", provider: "codex" },
        },
      });
    expect(received).toHaveLength(131);
    h.receive({
      type: "agent.timeline.replacement",
      payload: { agentId: "agent", subscriptionId: owner.subscriptionId, epoch: "new" },
    });
    expect(received.at(-1)?.event).toEqual({ type: "replacement", epoch: "new" });
    const page = timelinePage(requests[0].message?.requestId, "cached", 42);
    h.receive({ ...page, payload: { ...page.payload, error: "History unavailable" } });
    await expect(read).rejects.toThrow("History unavailable");
    expect(owner.subscriptionId).not.toBeNull();
    expect(received.some((message) => message.event.type === "error")).toBe(false);
    expect(
      h.sent.filter((frame) => frame.message?.type === "fetch_agent_timeline_request"),
    ).toHaveLength(1);
    await owner.release();
  } finally {
    await api.dispose();
    await h.client.close();
  }
});

test("subscription-restored notification waits for the new membership acknowledgement", async () => {
  const h = connection({ acknowledgeSubscriptions: false });
  const received: unknown[] = [];
  const acknowledge = (id: string) =>
    h.receive({
      type: "agent.timeline.set_subscription.response",
      payload: {
        agentIds: ["agent"],
        requestId: h.sent.at(-1)?.message?.requestId,
        subscriptionId: id,
      },
    });
  try {
    const connected = h.client.connect();
    h.open();
    await connected;
    const owner = h.client.subscribeAgentTimeline("agent", (message) => received.push(message));
    acknowledge("first");
    await owner.ready;
    h.disconnect();
    const reconnected = h.client.connect();
    h.open();
    await reconnected;
    expect(received).toEqual([]);
    acknowledge("second");
    expect(received).toEqual([
      {
        type: "agent.timeline.subscription_restored",
        payload: { agentId: "agent", subscriptionId: "second" },
      },
    ]);
    await owner.release();
  } finally {
    await h.client.close();
  }
});

test("timeline cursors reach only hosts that answer freshness", async () => {
  const cursors = { agent: { epoch: "epoch-1", seq: 9 } };
  const sentCursors = async (timelineFreshnessCheck: boolean) => {
    const h = connection({ timelineFreshnessCheck });
    try {
      const connected = h.client.connect();
      h.open();
      await connected;
      const observation = h.client.observeTimeline(["agent"], { cursors });
      await observation.ready;
      await observation.release();
      return h.sent.find(
        (frame) => frame.message?.type === "agent.timeline.set_subscription.request",
      )?.message;
    } finally {
      await h.client.close();
    }
  };

  expect(await sentCursors(true)).toMatchObject({ cursors });
  expect(await sentCursors(false)).not.toHaveProperty("cursors");
});

test("inspectWorkspaceArchive gates on features.workspaceArchiveWarnings", async () => {
  const older = connection({ workspaceArchiveWarnings: false });
  try {
    const connecting = older.client.connect();
    older.open();
    await connecting;
    const sentBefore = older.sent.length;
    await expect(older.client.inspectWorkspaceArchive(["wks_1"])).rejects.toThrow(
      "Update the host to inspect workspace archive warnings",
    );
    expect(older.sent).toHaveLength(sentBefore);
  } finally {
    await older.client.close();
  }

  const capable = connection({ workspaceArchiveWarnings: true });
  try {
    const connecting = capable.client.connect();
    capable.open();
    await connecting;
    const inspecting = capable.client.inspectWorkspaceArchive(["wks_1"]);
    const request = capable.sent.at(-1)!.message!;
    expect(request).toMatchObject({
      type: "workspace.archive.inspect.request",
      workspaceIds: ["wks_1"],
    });
    capable.receive({
      type: "workspace.archive.inspect.response",
      payload: {
        requestId: request.requestId,
        results: [
          {
            workspaceId: "wks_1",
            warnings: [
              {
                code: "agents.running",
                params: { count: 1 },
                message: "1 agent is still running and will be stopped.",
              },
            ],
            error: null,
          },
        ],
        error: null,
      },
    });
    await expect(inspecting).resolves.toEqual({
      requestId: request.requestId,
      results: [
        {
          workspaceId: "wks_1",
          warnings: [
            {
              code: "agents.running",
              params: { count: 1 },
              message: "1 agent is still running and will be stopped.",
            },
          ],
          error: null,
        },
      ],
      error: null,
    });
  } finally {
    await capable.client.close();
  }
});
