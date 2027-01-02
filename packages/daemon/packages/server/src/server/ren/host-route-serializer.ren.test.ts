import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostRouteTextSerializer } from "./host-route-serializer.js";
import { SessionDelivery, type SerializedJsonFrame } from "../session/owned-subscriptions/index.js";
import {
  ConnectedHostSession,
  DaemonLinkEndpoint,
  type ConnectedHosts,
  type VirtualHostSocket,
} from "../connected-hosts/index.js";
import { createTestRenDaemon } from "../test-utils/ren-daemon.js";
import { createHostClient, createHostChannelTransport } from "@ren/client/node";
import { DaemonClient } from "@ren/client/internal/daemon-client";
import type { SessionInboundMessage, SessionOutboundMessage } from "@ren/protocol/messages";

const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).toReversed()) {
    await close();
  }
});

describe("createHostRouteTextSerializer", () => {
  it("matches JSON.stringify(wrapSessionMessage) byte-for-byte across special strings", () => {
    const subscriptionId = 'sub-"quoted"\\界😀';
    const serialize = createHostRouteTextSerializer(subscriptionId);
    const samples = [
      "",
      '{"type":"session","message":{"type":"timeline_event","payload":{"text":"hello \\"world\\"\\n"}}}',
      "control:\u0000\u0008\u000c\u001f line:\u2028\u2029 bom:\ufeff",
      "unicode: 界😀🚀 lone:\ud800",
    ];
    for (const data of samples) {
      const prepared = serialize(data);
      const expectedPayload = JSON.stringify({
        type: "session",
        message: prepared.message,
      });
      expect(prepared.serialized.payload).toBe(expectedPayload);
      expect(prepared.serialized.bytes).toBe(Buffer.byteLength(expectedPayload));
    }
  });
});

describe("SessionDelivery pre-serialized JSON delivery", () => {
  it("forwards pre-serialized frame when unchanged and drops it if projection or tagging rewrites the message", async () => {
    const source = {};
    const delivered: Array<{
      message: SessionOutboundMessage;
      serialized: SerializedJsonFrame | undefined;
    }> = [];
    let mode: "identity" | "rewrite" | "drop" = "identity";
    const delivery = new SessionDelivery(
      (target, message, serialized) => {
        expect(target).toBe(source);
        expect(delivery.permits(target, message)).toBe(true);
        delivered.push({ message, serialized });
      },
      undefined,
      (_target, message) => {
        if (mode === "drop") return null;
        if (mode === "rewrite") return { ...message };
        return message;
      },
    );
    cleanup.push(() => delivery.close());
    delivery.attach(source, true);

    await delivery.request(
      source,
      { type: "hosts.link.open.request", requestId: "req-1", channelId: "chan-1" },
      async () => {
        const owner = delivery.begin("host-link", undefined, () => {});
        const serialize = createHostRouteTextSerializer(owner.id);
        const unchanged = serialize("hello");
        await owner.emitAndWait(unchanged.message, unchanged.serialized);

        mode = "rewrite";
        const rewritten = serialize("rewritten");
        await owner.emitAndWait(rewritten.message, rewritten.serialized);

        mode = "identity";
        const mismatched = createHostRouteTextSerializer("wrong-id")("mismatch");
        await owner.emitAndWait(mismatched.message, mismatched.serialized);

        mode = "drop";
        const dropped = serialize("dropped");
        await owner.emitAndWait(dropped.message, dropped.serialized);
      },
    );

    expect(delivered).toHaveLength(3);
    expect(delivered[0]?.serialized).toBeDefined();
    expect(delivered[0]?.serialized?.payload).toBe(
      JSON.stringify({ type: "session", message: delivered[0]?.message }),
    );
    expect(delivered[1]?.serialized).toBeUndefined();
    expect(delivered[2]?.serialized).toBeUndefined();
  });
});

describe("connected-hosts single-serialization and backpressure invariants", () => {
  it("DaemonLinkEndpoint serializes routed text once per frame and preserves 64 MiB - 65536 limit", async () => {
    const source = {};
    const received: Array<{
      message: SessionOutboundMessage;
      serialized: SerializedJsonFrame | undefined;
    }> = [];
    const sockets: VirtualHostSocket[] = [];
    let buffered = 0;
    const delivery = new SessionDelivery((_source, message, serialized) => {
      received.push({ message, serialized });
    });
    delivery.attach(source, true);
    const endpoint = new DaemonLinkEndpoint({
      identity: "physical",
      permissions: () => ["daemon.read"],
      routed: () => false,
      bufferedAmount: () => buffered,
      delivery,
      admit: async (socket) => {
        sockets.push(socket);
      },
    });
    cleanup.push(async () => {
      endpoint.close();
      await delivery.close();
    });

    const openReq: SessionInboundMessage = {
      type: "hosts.link.open.request",
      requestId: "open-1",
      channelId: "chan-1",
      flowControl: false,
    };
    await delivery.request(source, openReq, () => endpoint.dispatch(openReq));
    const socket = sockets[0];
    if (!socket) throw new Error("Missing admitted socket");

    const stringifySpy = vi.spyOn(JSON, "stringify");
    for (let index = 0; index < 10; index += 1) {
      await socket.send(`{"seq":${index},"text":"hello \\"world\\""}`);
    }
    expect(stringifySpy).toHaveBeenCalledTimes(10);
    stringifySpy.mockRestore();

    const routedFrames = received.filter((entry) => entry.message.type === "hosts.route.frame");
    expect(routedFrames).toHaveLength(10);
    for (const entry of routedFrames) {
      expect(entry.serialized).toBeDefined();
      if (!entry.serialized) throw new Error("Missing serialized frame");
      expect(entry.serialized.payload).toBe(
        JSON.stringify({ type: "session", message: entry.message }),
      );
      expect(entry.serialized.bytes).toBe(Buffer.byteLength(entry.serialized.payload));
    }

    buffered = 64 * 1024 * 1024 - 65536;
    await expect(socket.send("overflow")).rejects.toThrow("Host channel output limit reached");
    expect(socket.readyState).toBe(3);
    expect(
      received.some(
        (entry) =>
          entry.message.type === "hosts.route.closed" &&
          entry.message.payload.code === "resource_limit",
      ),
    ).toBe(true);
  });

  it("ConnectedHostSession serializes routed text once per frame and preserves 32 MiB limit", async () => {
    const source = {};
    const received: Array<{
      message: SessionOutboundMessage;
      serialized: SerializedJsonFrame | undefined;
    }> = [];
    const delivery = new SessionDelivery((_source, message, serialized) => {
      received.push({ message, serialized });
    });
    cleanup.push(() => delivery.close());
    delivery.attach(source, true);

    let receiveFrame!: Parameters<ConnectedHosts["openRoute"]>[0]["frame"];
    let buffered = 0;
    const unexpected = (): never => {
      throw new Error("Unexpected host operation");
    };
    const session = new ConnectedHostSession(
      {
        list: unexpected,
        observe: unexpected,
        add: unexpected,
        update: unexpected,
        setLabel: unexpected,
        remove: unexpected,
        openRoute: async (input) => {
          receiveFrame = input.frame;
          return { send: () => {}, close: () => {} };
        },
      },
      delivery,
      { sourceId: "owner", manageSources: false },
      () => [],
      () => {},
      () => false,
      () => "owner",
      "origin",
      () => buffered,
    );

    const request = {
      type: "hosts.route.open.request" as const,
      requestId: "open-route",
      serverId: "remote",
      scopeId: "scope-1",
    };
    await delivery.request(source, request, () => session.dispatch(request)!);

    const stringifySpy = vi.spyOn(JSON, "stringify");
    for (let index = 0; index < 10; index += 1) {
      await receiveFrame(`{"seq":${index},"text":"forwarded"}`);
    }
    expect(stringifySpy).toHaveBeenCalledTimes(10);
    stringifySpy.mockRestore();

    const routedFrames = received.filter((entry) => entry.message.type === "hosts.route.frame");
    expect(routedFrames).toHaveLength(10);
    for (const entry of routedFrames) {
      expect(entry.serialized).toBeDefined();
      if (!entry.serialized) throw new Error("Missing serialized frame");
      expect(entry.serialized.payload).toBe(
        JSON.stringify({ type: "session", message: entry.message }),
      );
      expect(entry.serialized.bytes).toBe(Buffer.byteLength(entry.serialized.payload));
    }

    buffered = 32 * 1024 * 1024;
    await receiveFrame("overflow");
    expect(
      received.some(
        (entry) =>
          entry.message.type === "hosts.route.closed" &&
          entry.message.payload.code === "resource_limit",
      ),
    ).toBe(true);
  });

  it("two-hop routed WebSocket text frames serialize once per hop end-to-end without double stringify", async () => {
    const target = await createTestRenDaemon();
    cleanup.push(() => target.close());
    const origin = await createTestRenDaemon();
    cleanup.push(() => origin.close());

    const originClient = createHostClient(`127.0.0.1:${origin.port}`, {
      clientId: "origin-framing-client",
      frameCodecs: [],
    });
    cleanup.push(() => originClient.close());
    await originClient.connect();

    const added = await originClient.addHost({
      connection: `127.0.0.1:${target.port}`,
      label: "Target",
    });
    await expect
      .poll(
        async () => {
          const dir = await originClient.listHosts();
          return dir.hosts.find((host) => host.registrationId === added.registrationId)?.status;
        },
        { timeout: 15_000 },
      )
      .toBe("online");
    const targetServerId = (await originClient.listHosts()).hosts.find(
      (host) => host.registrationId === added.registrationId,
    )?.serverId;
    if (!targetServerId) throw new Error("Missing target serverId");

    const routedClient = new DaemonClient({
      url: "ws://routed-host/ws",
      clientId: "routed-framing-client",
      frameCodecs: [],
      transportFactory: createHostChannelTransport(
        originClient,
        targetServerId,
        "framing-scope",
        null,
      ),
      livenessHeartbeat: false,
      reconnect: { enabled: false },
    });
    cleanup.push(() => routedClient.close());
    await routedClient.connect();

    let routeFrameEnvelopeStringifies = 0;
    let routePongDataStringifies = 0;
    const origStringify = JSON.stringify;
    function spyStringify(
      value: unknown,
      replacer?: (this: unknown, key: string, value: unknown) => unknown,
      space?: string | number,
    ): string;
    function spyStringify(
      value: unknown,
      replacer?: (number | string)[] | null,
      space?: string | number,
    ): string;
    function spyStringify(
      value: unknown,
      replacer?:
        | ((this: unknown, key: string, value: unknown) => unknown)
        | (number | string)[]
        | null,
      space?: string | number,
    ): string {
      if (typeof value === "object" && value !== null && "type" in value && "message" in value) {
        const inner = value.message;
        if (
          value.type === "session" &&
          typeof inner === "object" &&
          inner !== null &&
          "type" in inner &&
          inner.type === "hosts.route.frame"
        ) {
          routeFrameEnvelopeStringifies += 1;
        }
      } else if (typeof value === "string" && value.includes('"type":"pong"')) {
        routePongDataStringifies += 1;
      }
      if (typeof replacer === "function") {
        return origStringify(value, replacer, space);
      }
      return origStringify(value, replacer ?? undefined, space);
    }
    vi.spyOn(JSON, "stringify").mockImplementation(spyStringify);

    const burst = 12;
    for (let index = 0; index < burst; index += 1) {
      await routedClient.ping();
    }

    expect(routeFrameEnvelopeStringifies).toBe(0);
    expect(routePongDataStringifies).toBe(burst * 2);
  });
});
