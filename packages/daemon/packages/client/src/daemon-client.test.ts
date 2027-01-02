import { afterEach, describe, expect, expectTypeOf, test, vi, onTestFinished } from "vitest";
import { z } from "zod";
import {
  DaemonAuthenticationError,
  DaemonClient,
  DaemonConnectionError,
  DaemonRpcError,
  DaemonHelloRejectedError,
  DictationStreamError,
  ProjectAddError,
  ProjectRemoveBlockedError,
  getDaemonAuthFailureReason,
  getDaemonHelloRejection,
  normalizeHelloRejection,
  requireTerminalKeepCapability,
  supportsUsageReports,
  type ConnectionState,
  type DaemonTransport,
  type Logger,
} from "./daemon-client";
import { createHostChannelTransport, reconnectWithOrigin } from "./hosts/index.js";
import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import { FrameTransport } from "@ren/protocol/frame-transport";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
} from "@ren/protocol/binary-frames/index";
import {
  encodeTerminalSnapshotPayload,
  encodeTerminalStreamFrame,
  TerminalStreamOpcode,
} from "@ren/protocol/binary-frames/terminal";

expectTypeOf<"getGitDiff" extends keyof DaemonClient ? true : false>().toEqualTypeOf<false>();
expectTypeOf<
  "getHighlightedDiff" extends keyof DaemonClient ? true : false
>().toEqualTypeOf<false>();
expectTypeOf<
  "exploreFileSystem" extends keyof DaemonClient ? true : false
>().toEqualTypeOf<false>();

function createMockLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createMockTransport() {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];

  let onMessage: (data: unknown) => void = () => {};
  let onOpen: () => void = () => {};
  let onClose: (_event?: unknown) => void = () => {};
  let onError: (_event?: unknown) => void = () => {};
  let serverInfoOrdinal = 1;

  const transport: DaemonTransport = {
    send: (data) => {
      sent.push(data);
      if (typeof data !== "string") {
        return;
      }
      const frame = JSON.parse(data) as { type?: string };
      if (frame.type === "ping") {
        onMessage(JSON.stringify({ type: "pong" }));
      }
    },
    close: () => {},
    onMessage: (handler) => {
      onMessage = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen: (handler) => {
      onOpen = handler;
      return () => {};
    },
    onClose: (handler) => {
      onClose = handler;
      return () => {};
    },
    onError: (handler) => {
      onError = handler;
      return () => {};
    },
  };

  return {
    transport,
    sent,
    triggerOpen: (options?: {
      preserveSent?: boolean;
      features?: Record<string, boolean>;
      skipServerInfo?: boolean;
      serverId?: string;
    }) => {
      onOpen();
      if (!options?.preserveSent) {
        // Ignore HELLO handshake payloads in assertions.
        sent.length = 0;
      }
      if (options?.skipServerInfo) {
        return;
      }
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: options?.serverId ?? `srv_test_${serverInfoOrdinal++}`,
              hostname: null,
              version: null,
              features: options?.features ?? { ownedSubscriptions: true },
            },
          },
        }),
      );
    },
    triggerClose: (event?: unknown) => onClose(event),
    triggerError: (event?: unknown) => onError(event),
    triggerMessage: (data: unknown) => onMessage(data),
  };
}

function wrapSessionMessage(message: unknown): string {
  return JSON.stringify({
    type: "session",
    message,
  });
}

function assertStr(data: string | Uint8Array | ArrayBuffer | undefined): string {
  if (typeof data !== "string") throw new Error("Expected string frame");
  return data;
}

function assertUint8Array(data: string | Uint8Array | ArrayBuffer | undefined): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new Error("Expected binary frame");
}

function parseSentFrame(
  data: string | Uint8Array | ArrayBuffer | undefined,
): Record<string, unknown> {
  return z
    .object({
      type: z.literal("session"),
      message: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(assertStr(data))).message;
}

function respondToScheduleRequest(
  mock: ReturnType<typeof createMockTransport>,
  request: Record<string, unknown>,
): void {
  const responseType =
    request.type === "schedule/create" ? "schedule/create/response" : "schedule/update/response";

  mock.triggerMessage(
    wrapSessionMessage({
      type: responseType,
      payload: {
        requestId: request.requestId,
        schedule: null,
        error: null,
      },
    }),
  );
}

const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  clients.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

type PongMode = { kind: "answer"; delayMs: number } | { kind: "silent" };

class FakeDaemon {
  private onMessage: (data: unknown) => void = () => {};
  private onOpen: () => void = () => {};
  private onClose: (event?: unknown) => void = () => {};
  private onError: (event?: unknown) => void = () => {};
  private pongMode: PongMode = { kind: "answer", delayMs: 0 };
  private withheldPongs = 0;
  private pingsSentAt: number[] = [];
  private closeEvents: Array<{ code?: number; reason?: string }> = [];

  readonly transport: DaemonTransport = {
    send: (data) => {
      if (typeof data !== "string") {
        return;
      }
      const frame = JSON.parse(data) as {
        type?: string;
        message?: { type?: string; requestId: string; clientSentAt: number };
      };
      const sessionPing =
        frame.type === "session" && frame.message?.type === "ping" ? frame.message : null;
      if (frame.type !== "ping" && !sessionPing) {
        return;
      }
      this.pingsSentAt.push(performance.now());
      if (this.withheldPongs > 0) {
        this.withheldPongs -= 1;
        return;
      }
      if (this.pongMode.kind === "silent") {
        return;
      }
      const pong = sessionPing
        ? wrapSessionMessage({
            type: "pong",
            payload: { ...sessionPing, serverReceivedAt: Date.now(), serverSentAt: Date.now() },
          })
        : JSON.stringify({ type: "pong" });
      if (this.pongMode.delayMs === 0) {
        this.onMessage(pong);
        return;
      }
      setTimeout(() => {
        this.onMessage(pong);
      }, this.pongMode.delayMs);
    },
    close: (code?: number, reason?: string) => {
      this.closeEvents.push({ code, reason });
    },
    onMessage: (handler) => {
      this.onMessage = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen: (handler) => {
      this.onOpen = handler;
      return () => {};
    },
    onClose: (handler) => {
      this.onClose = handler;
      return () => {};
    },
    onError: (handler) => {
      this.onError = handler;
      return () => {};
    },
  };

  finishTransfer(): void {
    // Four MiB of JSON whitespace precedes this valid application message.
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "srv_heartbeat_test",
            hostname: null,
            version: null,
            features: { binaryChunkingV1: true },
          },
        },
      }),
    );
    const frame = new Uint8Array(bytes.length + 4);
    frame.set([0x31, 1, 0, 2]);
    frame.set(bytes, 4);
    this.onMessage(frame);
    this.onMessage(JSON.stringify({ type: "pong" }));
    this.daemonAnswersPingsAfter("fast");
  }

  receiveChunk(start: boolean): void {
    const frame = new Uint8Array(1024 * 1024 + 4);
    frame.set([0x31, 1, 0, start ? 1 : 0]);
    frame.fill(32, 4);
    this.onMessage(frame);
  }

  openConnection(): void {
    this.onOpen();
    this.onMessage(
      JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "srv_heartbeat_test",
            features: { binaryChunkingV1: true },
            hostname: null,
            version: null,
          },
        },
      }),
    );
  }

  socketFailsOnHello(): void {
    this.transport.send = () => {
      throw new Error("WebSocket not open");
    };
    this.onOpen();
  }

  daemonAnswersPingsAfter(delay: "fast" | `${number}s`): void {
    this.pongMode = {
      kind: "answer",
      delayMs: delay === "fast" ? 0 : Number.parseFloat(delay) * 1000,
    };
  }

  daemonGoesSilent(): void {
    this.pongMode = { kind: "silent" };
  }

  daemonWithholdsNextPongThenAnswersFast(): void {
    this.withheldPongs += 1;
    this.daemonAnswersPingsAfter("fast");
  }

  daemonClosesWith(reason: string): void {
    this.onClose({ reason });
  }

  daemonEvicts(reason: string): void {
    this.onClose({ code: 4401, reason });
  }

  daemonRefusesHello(rejection: { reason: string; closeReason: string }): void {
    this.onOpen();
    this.onMessage(JSON.stringify({ type: "hello.rejected", reason: rejection.reason }));
    this.daemonEvicts(rejection.closeReason);
  }

  daemonSendsPong(): void {
    this.onMessage(JSON.stringify({ type: "pong" }));
  }

  triggerError(event?: unknown): void {
    this.onError(event);
  }

  pingTimestamps(): string[] {
    return this.pingsSentAt.map((timestamp) => `${timestamp / 1000}s`);
  }

  teardownCount(): number {
    return this.closeEvents.filter((event) => event.reason === "Liveness check timed out").length;
  }

  closesFromClient(): Array<{ code?: number; reason?: string }> {
    return this.closeEvents;
  }
}

class DaemonClientSession {
  private readonly daemon = new FakeDaemon();
  private readonly client: DaemonClient;

  constructor(options: { livenessHeartbeat?: boolean } = {}) {
    this.client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_heartbeat_test",
      logger: noopLogger,
      reconnect: { enabled: false },
      transportFactory: () => this.daemon.transport,
      ...options,
    });
    clients.push(this.client);
  }

  async connect(): Promise<void> {
    const connection = this.client.connect();
    this.daemon.openConnection();
    await connection;
  }

  async advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  daemonAnswersPingsAfter(delay: "fast" | `${number}s`): void {
    this.daemon.daemonAnswersPingsAfter(delay);
  }

  daemonGoesSilent(): void {
    this.daemon.daemonGoesSilent();
  }

  daemonWithholdsNextPongThenAnswersFast(): void {
    this.daemon.daemonWithholdsNextPongThenAnswersFast();
  }

  daemonClosesWith(reason: string): void {
    this.daemon.daemonClosesWith(reason);
  }

  pingTimestamps(): string[] {
    return this.daemon.pingTimestamps();
  }

  state(): ReturnType<DaemonClient["getConnectionState"]> {
    return this.client.getConnectionState();
  }

  lastError(): string | null {
    return this.client.lastError;
  }

  teardownCount(): number {
    return this.daemon.teardownCount();
  }

  closesFromClient(): Array<{ code?: number; reason?: string }> {
    return this.daemon.closesFromClient();
  }
}

function useHeartbeatClock(): void {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
}

test("dedupes in-flight checkout status requests per agentId", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const p1 = client.getCheckoutStatus("/tmp/project");
  const p2 = client.getCheckoutStatus("/tmp/project");

  expect(mock.sent).toHaveLength(1);

  const request = parseSentFrame(mock.sent[0]);

  const response = {
    type: "session",
    message: {
      type: "checkout_status_response",
      payload: {
        cwd: "/tmp/project",
        error: null,
        requestId: request.requestId,
        isGit: false,
        isRenOwnedWorktree: false,
        repoRoot: null,
        currentBranch: null,
        isDirty: null,
        baseRef: null,
        aheadBehind: null,
        aheadOfOrigin: null,
        behindOfOrigin: null,
        hasRemote: false,
        remoteUrl: null,
      },
    },
  };

  mock.triggerMessage(JSON.stringify(response));
  const [r1, r2] = await Promise.all([p1, p2]);
  expect(r1).toMatchObject({
    cwd: "/tmp/project",
    requestId: request.requestId,
    isGit: false,
  });
  expect(r2).toMatchObject({
    cwd: "/tmp/project",
    requestId: request.requestId,
    isGit: false,
  });

  // After completion, a new call should issue a new request.
  const p3 = client.getCheckoutStatus("/tmp/project");
  expect(mock.sent).toHaveLength(2);

  const request2 = parseSentFrame(mock.sent[1]);

  mock.triggerMessage(
    JSON.stringify({
      ...response,
      message: {
        ...response.message,
        payload: { ...response.message.payload, requestId: request2.requestId },
      },
    }),
  );

  await expect(p3).resolves.toMatchObject({
    cwd: "/tmp/project",
    requestId: request2.requestId,
    isGit: false,
  });
});

test("passes password as HTTP bearer header and WebSocket subprotocol", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const transportFactory = vi.fn(() => mock.transport);

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    password: "shared-secret",
    logger,
    reconnect: { enabled: false },
    transportFactory,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  expect(transportFactory).toHaveBeenCalledWith({
    url: "ws://test",
    headers: { Authorization: "Bearer shared-secret" },
    protocols: ["ren.bearer.shared-secret"],
  });
});

test("stops reconnecting after a password rejection on an established connection", async () => {
  const socket = createMockTransport();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_reconnect_auth_test",
    password: "old-secret",
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
    transportFactory: () => {
      attempts += 1;
      return socket.transport;
    },
  });
  clients.push(client);
  const connected = client.connect();
  socket.triggerOpen();
  await connected;
  socket.triggerMessage(JSON.stringify({ type: "hello.rejected", reason: "incorrect_password" }));
  socket.triggerClose({ code: 4003, reason: "Incorrect password" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(client.authFailureReason).toBe("incorrect_password");
  expect(client.helloRejection).toEqual({
    reason: "incorrect_password",
    accepts: [],
  });
  expect(attempts).toBe(1);
});

test("normalizeHelloRejection sanitizes, bounds, deduplicates, and clears legacy incompatible_protocol accepts", () => {
  const sanitized = normalizeHelloRejection({
    reason: `  ${"r".repeat(80)}  `,
    accepts: [
      " password ",
      "password",
      "",
      "   ",
      "invite",
      ...Array.from({ length: 20 }, (_, i) => `kind_${i}_${"x".repeat(70)}`),
    ],
    message:
      "Line 1\n\t\u001b[31mVisit https://evil.test\u001b[0m \u202E\u200B\u061C\uFEFF\u0007  now",
  });

  expect([...sanitized.reason]).toHaveLength(64);
  expect(sanitized.accepts).toHaveLength(16);
  expect(sanitized.accepts[0]).toBe("password");
  expect(sanitized.accepts[1]).toBe("invite");
  expect([...sanitized.accepts[2]]).toHaveLength(64);
  expect(sanitized.message).toBe("Line 1 Visit https://evil.test now");

  const truncated = normalizeHelloRejection({
    reason: "maintenance",
    accepts: [],
    message: "🚀".repeat(250),
  });
  expect(truncated.message).toBeDefined();
  expect([...truncated.message!]).toHaveLength(200);
  expect(truncated.message!.endsWith("…")).toBe(true);

  const blankMessage = normalizeHelloRejection({
    reason: "maintenance",
    message: "  \u202E\u200B\n\r\t  ",
  });
  expect(blankMessage.message).toBeUndefined();

  const legacyIncompatible = normalizeHelloRejection({
    reason: "incompatible_protocol",
    accepts: ["password"],
    message: "ignored or kept",
  });
  expect(legacyIncompatible.accepts).toEqual([]);

  const safeAction = normalizeHelloRejection({
    reason: "sso_required",
    action: { type: "open_url", url: "https://idp.example.com/auth", label: "Continue with SSO" },
  });
  expect(safeAction.action).toEqual({
    type: "open_url",
    url: "https://idp.example.com/auth",
    label: "Continue with SSO",
  });
  for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///tmp/a"]) {
    expect(
      normalizeHelloRejection({
        reason: "sso_required",
        action: { type: "open_url", url },
      }).action,
    ).toBeUndefined();
  }
});

test("stops reconnecting and rejects connect() on incompatible_protocol even with legacy accepts", async () => {
  const socket = createMockTransport();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_incompatible_protocol_test",
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
    transportFactory: () => {
      attempts += 1;
      return socket.transport;
    },
  });
  clients.push(client);

  const connectPromise = client.connect();
  socket.triggerOpen({ skipServerInfo: true });
  socket.triggerMessage(
    JSON.stringify({
      type: "hello.rejected",
      reason: "incompatible_protocol",
      accepts: ["password"],
    }),
  );
  socket.triggerClose({ code: 4003, reason: "Incompatible protocol version" });

  const error = await connectPromise.catch((caught: unknown) => caught);
  await new Promise((resolve) => setTimeout(resolve, 30));

  expect(error).toBeInstanceOf(DaemonHelloRejectedError);
  expect(error).not.toBeInstanceOf(DaemonAuthenticationError);
  expect(getDaemonAuthFailureReason(error)).toBeNull();
  expect(getDaemonHelloRejection(error)).toEqual({
    reason: "incompatible_protocol",
    accepts: [],
  });
  expect(client.authFailureReason).toBeNull();
  expect(client.helloRejection).toEqual({
    reason: "incompatible_protocol",
    accepts: [],
  });
  expect(attempts).toBe(1);
});

test("stops reconnecting and surfaces sanitized rejection for unknown future reasons", async () => {
  const socket = createMockTransport();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_future_reason_test",
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
    transportFactory: () => {
      attempts += 1;
      return socket.transport;
    },
  });
  clients.push(client);

  const connectPromise = client.connect();
  socket.triggerOpen({ skipServerInfo: true });
  socket.triggerMessage(
    JSON.stringify({
      type: "hello.rejected",
      reason: "pairing_required",
      accepts: ["invite"],
      message: "Re-pair\nvia QR \u202E",
    }),
  );
  socket.triggerClose({ code: 4401, reason: "Pairing required" });

  const error = await connectPromise.catch((caught: unknown) => caught);
  await new Promise((resolve) => setTimeout(resolve, 30));

  expect(error).toBeInstanceOf(DaemonHelloRejectedError);
  expect(getDaemonHelloRejection(error)).toEqual({
    reason: "pairing_required",
    accepts: ["invite"],
    message: "Re-pair via QR",
  });
  expect(client.helloRejection).toEqual({
    reason: "pairing_required",
    accepts: ["invite"],
    message: "Re-pair via QR",
  });
  expect(client.authFailureReason).toBeNull();
  expect(attempts).toBe(1);
});

test("synthesizes helloRejection from legacy incompatible protocol close frame and halts reconnect", async () => {
  const socket = createMockTransport();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_legacy_close_incompatible",
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
    transportFactory: () => {
      attempts += 1;
      return socket.transport;
    },
  });
  clients.push(client);

  const connectPromise = client.connect();
  socket.triggerOpen({ skipServerInfo: true });
  socket.triggerClose({ code: 4003, reason: "Incompatible protocol version" });

  const error = await connectPromise.catch((caught: unknown) => caught);
  await new Promise((resolve) => setTimeout(resolve, 30));

  expect(error).toBeInstanceOf(DaemonHelloRejectedError);
  expect(getDaemonHelloRejection(error)).toEqual({
    reason: "incompatible_protocol",
    accepts: [],
  });
  expect(client.helloRejection).toEqual({
    reason: "incompatible_protocol",
    accepts: [],
  });
  expect(attempts).toBe(1);
});

test("sends a password containing spaces in hello without an invalid WebSocket subprotocol", async () => {
  const mock = createMockTransport();
  const transportFactory = vi.fn(() => mock.transport);
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    password: "two words",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ preserveSent: true });
  await connected;
  expect(transportFactory).toHaveBeenCalledWith({
    url: "ws://test",
    headers: {},
  });
  expect(JSON.parse(assertStr(mock.sent[0]))).toMatchObject({
    type: "hello",
    auth: { kind: "password", password: "two words" },
  });
});

test("uses the saved host password", async () => {
  const mock = createMockTransport();
  const transportFactory = vi.fn(() => mock.transport);
  const client = new DaemonClient({
    url: "ws://remote-host",
    clientId: "remote-saved-host",
    password: "saved-password",
    reconnect: { enabled: false },
    transportFactory,
  });
  clients.push(client);
  const connected = client.connect();
  await vi.waitFor(() => expect(transportFactory).toHaveBeenCalled());
  mock.triggerOpen({ preserveSent: true });
  await connected;
  expect(JSON.parse(assertStr(mock.sent[0]))).toMatchObject({
    type: "hello",
    auth: { kind: "password", password: "saved-password" },
  });
});

test("advertises client capabilities in hello", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ preserveSent: true });
  await connectPromise;

  expect(mock.sent).toHaveLength(1);
  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "hello",
    clientId: "clsk_unit_test",
    clientType: "cli",
    protocolVersion: 1,
    capabilities: {
      agent_active_turn_behaviors: true,
      selective_agent_timeline: true,
      timeline_replacement_invalidation: true,
      timeline_rewind_operations: true,
      bounded_timeline_pages: true,
      provider_snapshot_references: true,
      explicit_event_subscriptions: true,
      owned_subscriptions: true,
      binary_chunking_v1: true,
      compact_provider_snapshots: true,
      custom_mode_icons: true,
      project_updates: true,
      provider_subagents: true,
      projected_subagent_timeline: true,
      reasoning_merge_enum: true,
      terminal_reflowable_snapshot: true,
      terminal_chunked_replay: true,
      timeline_notifications: true,
      timeline_provider_switches: true,
      plugin_timeline_items: true,
      plugin_binary_payloads: true,
      workspace_setup_blocked: true,
      workspace_setup_observation: true,
      workspace_waiting_status: true,
      hello_rejection: true,
      evolvable_hello_rejection: true,
      background_agents: true,
      keeps_host_password: true,
    },
  });
});

test("allows callers to disable default client capabilities", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_capability_override_test",
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
    capabilities: {
      [CLIENT_CAPS.projectUpdates]: false,
    },
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ preserveSent: true });
  await connectPromise;

  const hello = z
    .object({
      type: z.literal("hello"),
      capabilities: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(assertStr(mock.sent[0])));
  expect(hello.capabilities[CLIENT_CAPS.projectUpdates]).toBe(false);
});

test("sends new-agent run options when creating schedules", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.scheduleCreate({
    requestId: "request-1",
    prompt: "Run the task",
    cadence: { type: "cron", expression: "* * * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: "claude",
        cwd: "/tmp/project",
        thinkingOptionId: "think-hard",
        archiveOnFinish: false,
        isolation: "worktree",
      },
    },
  });

  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "schedule/create",
    requestId: "request-1",
    prompt: "Run the task",
    cadence: { type: "cron", expression: "* * * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: "claude",
        cwd: "/tmp/project",
        thinkingOptionId: "think-hard",
        archiveOnFinish: false,
        isolation: "worktree",
      },
    },
  });

  respondToScheduleRequest(mock, request);
  await expect(createPromise).resolves.toEqual({
    requestId: "request-1",
    schedule: null,
    error: null,
  });
});

test("sends new-agent run options when updating schedules", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const updatePromise = client.scheduleUpdate({
    id: "schedule-1",
    requestId: "request-1",
    newAgentConfig: {
      thinkingOptionId: "think-hard",
      archiveOnFinish: false,
      isolation: "worktree",
    },
  });

  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "schedule/update",
    requestId: "request-1",
    scheduleId: "schedule-1",
    newAgentConfig: {
      thinkingOptionId: "think-hard",
      archiveOnFinish: false,
      isolation: "worktree",
    },
  });

  respondToScheduleRequest(mock, request);
  await expect(updatePromise).resolves.toEqual({
    requestId: "request-1",
    schedule: null,
    error: null,
  });
});

test("does not reconnect after close when ensureConnected is called", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;
  expect(client.getConnectionState().status).toBe("connected");

  await client.close();
  expect(client.getConnectionState().status).toBe("disposed");

  client.ensureConnected();
  expect(client.getConnectionState().status).toBe("disposed");
});

test("ensureConnected reconnects immediately without leaving the scheduled retry armed", async () => {
  useHeartbeatClock();
  try {
    const first = createMockTransport();
    const second = createMockTransport();
    const third = createMockTransport();
    const transports = [first, second, third];
    let transportIndex = 0;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_immediate_reconnect",
      reconnect: { enabled: true, baseDelayMs: 1_500, maxDelayMs: 1_500 },
      transportFactory: () => {
        const transport = transports[transportIndex];
        if (!transport) throw new Error("unexpected extra reconnect");
        transportIndex += 1;
        return transport.transport;
      },
    });
    clients.push(client);

    const initialConnect = client.connect();
    first.triggerOpen();
    await initialConnect;
    first.triggerClose({ code: 1001, reason: "app resumed" });
    expect(client.getConnectionState().status).toBe("disconnected");

    client.ensureConnected();
    expect(client.getConnectionState().status).toBe("connecting");
    expect(transportIndex).toBe(2);

    second.triggerOpen();
    expect(client.getConnectionState().status).toBe("connected");
    await vi.advanceTimersByTimeAsync(1_500);

    expect(client.getConnectionState().status).toBe("connected");
    expect(transportIndex).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("connect during a scheduled retry reconnects immediately without leaving the retry armed", async () => {
  useHeartbeatClock();
  try {
    const first = createMockTransport();
    const second = createMockTransport();
    const third = createMockTransport();
    const transports = [first, second, third];
    let transportIndex = 0;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_explicit_reconnect",
      reconnect: { enabled: true, baseDelayMs: 1_500, maxDelayMs: 1_500 },
      transportFactory: () => {
        const transport = transports[transportIndex];
        if (!transport) throw new Error("unexpected extra reconnect");
        transportIndex += 1;
        return transport.transport;
      },
    });
    clients.push(client);

    const initialConnect = client.connect();
    first.triggerOpen();
    await initialConnect;
    first.triggerClose({ code: 1001, reason: "daemon restarted" });
    expect(client.getConnectionState().status).toBe("disconnected");

    const reconnect = client.connect();
    expect(client.getConnectionState().status).toBe("connecting");
    expect(transportIndex).toBe(2);

    second.triggerOpen();
    await reconnect;
    expect(client.getConnectionState().status).toBe("connected");
    await vi.advanceTimersByTimeAsync(1_500);

    expect(client.getConnectionState().status).toBe("connected");
    expect(transportIndex).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("disabling reconnect cancels a pending retry until explicitly resumed", async () => {
  useHeartbeatClock();
  try {
    const first = createMockTransport();
    const second = createMockTransport();
    const transports = [first, second];
    let transportIndex = 0;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_paused_reconnect",
      reconnect: { enabled: true, baseDelayMs: 1_500, maxDelayMs: 1_500 },
      transportFactory: () => {
        const transport = transports[transportIndex];
        if (!transport) throw new Error("unexpected extra reconnect");
        transportIndex += 1;
        return transport.transport;
      },
    });
    clients.push(client);

    const initialConnect = client.connect();
    first.triggerOpen();
    await initialConnect;
    first.triggerClose({ code: 1001, reason: "app backgrounded" });

    client.setReconnectEnabled(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(client.getConnectionState().status).toBe("disconnected");
    expect(transportIndex).toBe(1);

    client.setReconnectEnabled(true);
    client.ensureConnected();
    expect(client.getConnectionState().status).toBe("connecting");
    expect(transportIndex).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("keeps the transport connected when a session RPC ping times out", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;
  expect(client.getConnectionState().status).toBe("connected");

  await expect(client.ping({ timeoutMs: 1 })).rejects.toThrow("No response to ping after");

  expect(client.getConnectionState().status).toBe("connected");
});

test("identifies the request when marking an agent as read times out", async () => {
  useHeartbeatClock();
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_attention_timeout",
    reconnect: { enabled: false },
    transportFactory: () => transport.transport,
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen();
  await connected;

  const outcome = client.clearAgentAttention("agent-1").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await outcome).toMatchObject({
    name: "DaemonConnectionError",
    code: "DAEMON_REQUEST_TIMEOUT",
    message: "No response to clear_agent_attention after 60000ms",
  });
  expect(client.isConnected).toBe(true);
});

test("defaults session RPC waiters to sixty seconds", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgent({
    agentId: "agent-1",
    requestId: "req-agent-1",
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "fetch_agent_request",
    requestId: "req-agent-1",
    agentId: "agent-1",
  });

  await vi.advanceTimersByTimeAsync(59_999);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("No response to fetch_agent_request after 60000ms");
});

test.each([
  [
    "archive_workspace_request",
    (client: DaemonClient) => client.archiveWorkspace("workspace-1"),
    (requestId: string) => ({
      type: "archive_workspace_response" as const,
      payload: {
        requestId,
        workspaceId: "workspace-1",
        archivedAt: "2026-01-01T00:00:00.000Z",
        error: null,
      },
    }),
  ],
  [
    "workspace.recovery.restore.request",
    (client: DaemonClient) => client.restoreWorkspace("workspace-1"),
    (requestId: string) => ({
      type: "workspace.recovery.restore.response" as const,
      payload: { requestId, workspaceId: "workspace-1", accepted: true, error: null },
    }),
  ],
  [
    "open_project_request",
    (client: DaemonClient) => client.openProject("/repo/worktree"),
    (requestId: string) => ({
      type: "open_project_response" as const,
      payload: { requestId, workspace: null, error: null },
    }),
  ],
] as const)(
  "waits on %s across queued and bounded daemon stages until response or disconnect",
  async (_type, run, buildResponse) => {
    useHeartbeatClock();
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "worktree-lifecycle-wait-test",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => transport.transport,
    });
    clients.push(client);

    const connecting = client.connect();
    transport.triggerOpen();
    await connecting;

    const pending = run(client);
    const sentFrame = JSON.parse(assertStr(transport.sent.at(-1))) as {
      message: { requestId: string };
    };
    let settled = false;
    void pending.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await vi.advanceTimersByTimeAsync(200_000);
    await Promise.resolve();
    expect(settled).toBe(false);

    transport.triggerMessage(wrapSessionMessage(buildResponse(sentFrame.message.requestId)));
    await expect(pending).resolves.not.toThrow();

    const disconnected = run(client);
    transport.triggerClose({ code: 1006, reason: "gone" });
    await expect(disconnected).rejects.toMatchObject({ code: "DAEMON_CONNECTION_LOST" });
  },
);

test("honors explicit fetchAgent timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgent({
    agentId: "agent-1",
    requestId: "req-agent-1",
    timeout: 5_000,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "fetch_agent_request",
    requestId: "req-agent-1",
    agentId: "agent-1",
  });

  await vi.advanceTimersByTimeAsync(4_999);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("No response to fetch_agent_request after 5000ms");
});

test("preserves legacy fetchAgent id overload", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgent("agent-1", "req-agent-legacy");

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "fetch_agent_request",
    requestId: "req-agent-legacy",
    agentId: "agent-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "fetch_agent_response",
      payload: {
        requestId: "req-agent-legacy",
        agent: null,
        project: null,
        error: "legacy fetch sentinel",
      },
    }),
  );

  await expect(responsePromise).rejects.toThrow("legacy fetch sentinel");
});

test.each([undefined, false, true])(
  "loads history with whole-turn support advertised as %s",
  async (wholeTurnTimeline) => {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "history-compatibility",
      reconnect: { enabled: false },
      transportFactory: () => transport.transport,
    });
    clients.push(client);
    const connected = client.connect();
    transport.triggerOpen({
      features: wholeTurnTimeline === undefined ? {} : { wholeTurnTimeline },
    });
    await connected;

    const requests = [
      { direction: "tail" as const },
      { direction: "before" as const, cursor: { epoch: "epoch-1", seq: 50 } },
      { direction: "after" as const, cursor: { epoch: "epoch-1", seq: 50 } },
      { direction: "before" as const, cursor: { epoch: "epoch-1", seq: 80 }, mergeWindow: true },
    ];
    for (const [index, request] of requests.entries()) {
      const requestId = `history-${index}`;
      const result = client.fetchAgentTimeline("agent-1", {
        ...request,
        requestId,
        wholeTurns: true,
        limit: 40,
        projection: "projected",
      });
      // Attach immediately so the old rejection is captured by the regression.
      const completed = expect(result).resolves.toMatchObject({ requestId, entries: [] });
      expect(parseSentFrame(transport.sent.at(-1))).toEqual({
        type: "fetch_agent_timeline_request",
        agentId: "agent-1",
        requestId,
        ...request,
        limit: 40,
        projection: "projected",
        ...(wholeTurnTimeline === true ? { wholeTurns: true } : {}),
      });
      transport.triggerMessage(
        wrapSessionMessage({
          type: "fetch_agent_timeline_response",
          payload: {
            requestId,
            agentId: "agent-1",
            agent: null,
            direction: request.direction,
            projection: "projected",
            epoch: "epoch-1",
            reset: false,
            staleCursor: false,
            gap: false,
            window: { minSeq: 0, maxSeq: 0, nextSeq: 1 },
            startCursor: null,
            endCursor: null,
            hasOlder: false,
            hasNewer: false,
            entries: [],
            error: null,
          },
        }),
      );
      await completed;
    }
  },
);

test("honors explicit fetchAgentTimeline timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgentTimeline("agent-1", {
    requestId: "req-timeline-1",
    direction: "tail",
    limit: 0,
    projection: "projected",
    timeout: 2_000,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "fetch_agent_timeline_request",
    requestId: "req-timeline-1",
    agentId: "agent-1",
    direction: "tail",
    limit: 0,
    projection: "projected",
  });

  await vi.advanceTimersByTimeAsync(1_999);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow(
    "No response to fetch_agent_timeline_request after 2000ms",
  );
});

test("honors explicit fetchAgents timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgents({
    requestId: "req-agents-1",
    scope: "active",
    timeout: 1_200,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "fetch_agents_request",
    requestId: "req-agents-1",
    scope: "active",
  });

  await vi.advanceTimersByTimeAsync(1_199);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("No response to fetch_agents_request after 1200ms");
});

test("honors explicit shutdownServer timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.shutdownServer({
    requestId: "req-shutdown-1",
    timeout: 1_500,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "shutdown_server_request",
    requestId: "req-shutdown-1",
  });

  await vi.advanceTimersByTimeAsync(1_499);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow(
    "No response to shutdown_server_request after 1500ms",
  );
});

test("honors explicit getDaemonStatus timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { daemonStatusRpc: true } });
  await connectPromise;

  const responsePromise = client.getDaemonStatus({
    requestId: "req-daemon-status-1",
    timeout: 1_500,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "daemon.get_status.request",
    requestId: "req-daemon-status-1",
  });

  await vi.advanceTimersByTimeAsync(1_499);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow(
    "No response to daemon.get_status.request after 1500ms",
  );
});

test("forwards forceRefresh in getDaemonStatus", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    client: { type: "cli" },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { daemonStatusRpc: true } });
  await connectPromise;

  const pending = client.getDaemonStatus({
    requestId: "req-daemon-status-force",
    forceRefresh: true,
    includeProviders: true,
  });

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "daemon.get_status.request",
    requestId: "req-daemon-status-force",
    forceRefresh: true,
    includeProviders: true,
  });

  await client.close();
  await expect(pending).rejects.toThrow("Daemon client closed");
});

test("gates config reload on the daemon capability", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  await expect(client.reloadDaemonConfig("reload-old-host")).rejects.toThrow(
    "Update the host to reload daemon configuration.",
  );
  expect(mock.sent).toEqual([]);
});

test("sends and parses daemon config reload", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen({ features: { daemonConfigReload: true } });
  await connectPromise;

  const response = client.reloadDaemonConfig("reload-new-host");
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "daemon.config.reload.request",
    requestId: "reload-new-host",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "daemon.config.reload.response",
      payload: {
        requestId: "reload-new-host",
        appliedPaths: ["daemon.tools.enabled"],
        restartRequiredPaths: ["daemon.listen"],
        overrideControlledPaths: [],
      },
    }),
  );

  await expect(response).resolves.toEqual({
    requestId: "reload-new-host",
    appliedPaths: ["daemon.tools.enabled"],
    restartRequiredPaths: ["daemon.listen"],
    overrideControlledPaths: [],
  });
});

test("gets a structured plugin log snapshot", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen({ features: { pluginLogs: true } });
  await connectPromise;

  const response = client.getPluginLogs("example");
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({ type: "plugin.logs.get.request", pluginId: "example" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "plugin.logs.get.response",
      payload: {
        requestId: request.requestId,
        pluginId: "example",
        entries: [
          {
            sequence: 3,
            timestamp: "2026-08-16T12:00:00.000Z",
            stream: "stdout",
            message: "ready",
          },
        ],
      },
    }),
  );

  await expect(response).resolves.toEqual([
    {
      sequence: 3,
      timestamp: "2026-08-16T12:00:00.000Z",
      stream: "stdout",
      message: "ready",
    },
  ]);
});

test("keeps a plugin reload pending past the session RPC deadline", async () => {
  useHeartbeatClock();
  try {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen();
    await connectPromise;

    const reload = client.reloadPlugin("example");
    let settled: "pending" | "resolved" | "rejected" = "pending";
    void reload.then(
      () => {
        settled = "resolved";
        return null;
      },
      () => {
        settled = "rejected";
        return null;
      },
    );

    const request = parseSentFrame(mock.sent[0]);
    expect(request).toEqual({
      type: "plugin.reload.request",
      requestId: expect.any(String),
      pluginId: "example",
    });

    // A daemon that reloads for almost two minutes is still reloading, not a failed request.
    await vi.advanceTimersByTimeAsync(114_034);
    expect(settled).toBe("pending");

    // Another plugin's reload finishing early must not settle this request.
    mock.triggerMessage(
      wrapSessionMessage({
        type: "plugin.reload.response",
        payload: {
          requestId: "req-other-plugin",
          plugin: { id: "other", path: "/plugins/other", enabled: true, status: "running" },
        },
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe("pending");

    mock.triggerMessage(
      wrapSessionMessage({
        type: "plugin.reload.response",
        payload: {
          requestId: request.requestId,
          plugin: { id: "example", path: "/plugins/example", enabled: true, status: "running" },
        },
      }),
    );

    await expect(reload).resolves.toEqual({
      id: "example",
      path: "/plugins/example",
      enabled: true,
      status: "running",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("keeps enable and disable inside the session RPC deadline", async () => {
  useHeartbeatClock();
  try {
    for (const action of ["enable", "disable"] as const) {
      const mock = createMockTransport();
      const client = new DaemonClient({
        url: "ws://test",
        clientId: "clsk_unit_test",
        logger: createMockLogger(),
        reconnect: { enabled: false },
        transportFactory: () => mock.transport,
      });
      clients.push(client);

      const connectPromise = client.connect();
      mock.triggerOpen();
      await connectPromise;

      const pending =
        action === "enable" ? client.enablePlugin("example") : client.disablePlugin("example");
      let settled = false;
      void pending.then(
        () => {
          settled = true;
          return null;
        },
        () => {
          settled = true;
          return null;
        },
      );

      expect(parseSentFrame(mock.sent[0])).toEqual({
        type: `plugin.${action}.request`,
        requestId: expect.any(String),
        pluginId: "example",
      });

      await vi.advanceTimersByTimeAsync(59_999);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).rejects.toThrow(
        `No response to plugin.${action}.request after 60000ms`,
      );
    }
  } finally {
    vi.useRealTimers();
  }
});

test("reports a plugin reload failure that arrives after the session RPC deadline", async () => {
  useHeartbeatClock();
  try {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen();
    await connectPromise;

    const reload = client.reloadPlugin("example");
    const request = parseSentFrame(mock.sent[0]);

    await vi.advanceTimersByTimeAsync(114_034);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "rpc_error",
        payload: {
          requestId: request.requestId,
          requestType: "plugin.reload.request",
          error: "Request failed: Plugin failed to start: example",
          code: "handler_error",
        },
      }),
    );

    await expect(reload).rejects.toMatchObject({
      name: "DaemonRpcError",
      message: "Request failed: Plugin failed to start: example",
      requestType: "plugin.reload.request",
      code: "handler_error",
    });
    // Logs print the stack, so it keeps which request failed and why.
    await expect(reload).rejects.toHaveProperty(
      "stack",
      expect.stringMatching(
        /^DaemonRpcError: Request failed: Plugin failed to start: example requestType=plugin\.reload\.request code=handler_error\n\s+at /,
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});

// The host words these messages, so one can be empty or read like part of the error's own name.
test.each(["Error", ""])("keeps the error's stack header whole when the host says %j", (said) => {
  const error = new DaemonRpcError({
    requestId: "r1",
    requestType: "daemon.reload.request",
    error: said,
    code: "handler_error",
  });

  const header = `DaemonRpcError: ${said ? `${said} ` : ""}requestType=daemon.reload.request code=handler_error`;
  expect(error.stack?.split("\n")[0]).toBe(header);
  expect(error.stack?.split("\n")[1]).toMatch(/^\s+at /);
});

test("rejects a pending plugin reload when the connection closes", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const reload = client.reloadPlugin("example");
  expect(parseSentFrame(mock.sent[0])).toMatchObject({ type: "plugin.reload.request" });

  mock.triggerClose({ code: 1006, reason: "network lost" });

  await expect(reload).rejects.toThrow(/network lost|disconnected|closed/i);

  // Reconnecting must not resend the lost reload: only the caller decides to reload again.
  const reconnecting = client.connect();
  mock.triggerOpen();
  await reconnecting;
  expect(mock.sent).toEqual([]);
});

test("toggles plugin required state when host advertises pluginRequired", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { pluginRequired: true } });
  await connectPromise;

  const pending = client.setPluginRequired("example", true);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "plugin.set_required.request",
    requestId: expect.any(String),
    pluginId: "example",
    required: true,
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "plugin.set_required.response",
      payload: {
        requestId: request.requestId,
        plugin: {
          id: "example",
          path: "/plugins/example",
          enabled: true,
          required: true,
          status: "running",
        },
      },
    }),
  );

  await expect(pending).resolves.toMatchObject({ id: "example", required: true });
});

test("rejects setPluginRequired when host predates pluginRequired", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { pluginManagement: true } });
  await connectPromise;

  await expect(client.setPluginRequired("example", true)).rejects.toThrow(
    "Update the host to configure required plugins.",
  );
  expect(mock.sent).toEqual([]);
});

test("keeps default connect timeout shorter than session RPC waiters", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    let settled = false;
    const pendingConnect = client.connect().then(
      () => {
        settled = true;
        return { ok: true as const };
      },
      (error) => {
        settled = true;
        return { ok: false as const, error };
      },
    );

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    expect(client.getConnectionState().status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(1);
    const result = await pendingConnect;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(Error);
      if (result.error instanceof Error) {
        expect(result.error.message).toContain("Connection timed out");
      }
    }
    expect(client.getConnectionState().status).toBe("disconnected");
  } finally {
    vi.useRealTimers();
  }
});

test("foreground tears down a silently dead socket after two 1.5-second windows and reconnects at once", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "foreground-recovery",
    logger: noopLogger,
    transportFactory: () => (++attempts === 1 ? first : second).transport,
  });
  clients.push(client);
  const connection = client.connect();
  first.openConnection();
  await connection;

  const states: ConnectionState[] = [];
  client.subscribeConnectionStatus((state) => states.push(state));
  client.ensureConnected({ verify: true });
  expect(first.pingTimestamps()).toEqual(["0s"]);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(first.pingTimestamps()).toEqual(["0s", "1.5s"]);
  expect(first.closesFromClient()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_499);
  expect(first.closesFromClient()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(first.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
  // The reconnect is immediate: no 1.5s backoff after a foreground liveness teardown.
  expect(attempts).toBe(2);
  expect(states).not.toContainEqual(expect.objectContaining({ nextRetryAt: expect.anything() }));
  second.openConnection();
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  // The replacement runs the normal heartbeat cadence.
  await vi.advanceTimersByTimeAsync(10_000);
  expect(second.pingTimestamps()).toEqual(["13s"]);
  expect(second.closesFromClient()).toEqual([]);
});

test("foreground tolerates a slow 2.2-second cellular wake without tearing down", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonAnswersPingsAfter("2.2s");
  const { client, attempts } = connectThroughReplacements("slow-cellular-wake", [daemon]);
  const connection = client.connect();
  daemon.openConnection();
  await connection;

  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(1_500);
  expect(daemon.pingTimestamps()).toEqual(["0s", "1.5s"]);
  expect(daemon.closesFromClient()).toEqual([]);
  await vi.advanceTimersByTimeAsync(700);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(daemon.closesFromClient()).toEqual([]);
  expect(attempts()).toBe(1);
});

test("honors a tighter custom connectTimeoutMs for browser clients", async () => {
  useHeartbeatClock();
  const stalled = new FakeDaemon();
  const healthy = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements(
    "browser-connect-timeout",
    [stalled, healthy],
    { connectTimeoutMs: 8_000 },
  );
  const connection = client.connect();
  void connection.catch(() => undefined);

  await vi.advanceTimersByTimeAsync(7_999);
  expect(stalled.closesFromClient()).toEqual([]);
  expect(attempts()).toBe(1);

  await vi.advanceTimersByTimeAsync(1);
  expect(stalled.closesFromClient()).toEqual([{ code: 1001, reason: "Connection timed out" }]);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(attempts()).toBe(2);
  healthy.openConnection();
  await connection;
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});

test("foreground replaces a stale connect attempt and retries at the base delay if it fails", async () => {
  useHeartbeatClock();
  const stalled = new FakeDaemon();
  const replacement = new FakeDaemon();
  const healthy = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements("foreground-stalled", [
    stalled,
    replacement,
    healthy,
  ]);
  const connection = client.connect();
  void connection.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(client.getConnectionState().status).toBe("connecting");

  client.ensureConnected({ verify: true });
  expect(attempts()).toBe(2);
  expect(stalled.closesFromClient()).toHaveLength(1);

  replacement.daemonClosesWith("network still waking");
  await vi.advanceTimersByTimeAsync(1_499);
  expect(attempts()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts()).toBe(3);
  healthy.openConnection();
  await connection;
  expect(client.getConnectionState().status).toBe("connected");
});

test("foreground preserves RPCs waiting for a pending handshake", async () => {
  useHeartbeatClock();
  const stalled = new FakeDaemon();
  const replacement = new FakeDaemon();
  const { client } = connectThroughReplacements("foreground-queued", [stalled, replacement]);
  const connection = client.connect();
  void connection.catch(() => undefined);
  const ping = client.ping({ requestId: "queued-ping", timeoutMs: 10_000 });
  void ping.catch(() => undefined);

  await vi.advanceTimersByTimeAsync(5_000);
  client.ensureConnected({ verify: true });
  replacement.openConnection();

  await connection;
  await expect(ping).resolves.toMatchObject({ requestId: "queued-ping" });
});

test("a failed hello retires the deadline of the foreground replacement", async () => {
  useHeartbeatClock();
  const stalled = new FakeDaemon();
  const closing = new FakeDaemon();
  const healthy = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements(
    "foreground-failed-hello",
    [stalled, closing, healthy],
    { connectTimeoutMs: 4_000 },
  );
  const connection = client.connect();
  void connection.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(3_100);
  client.ensureConnected({ verify: true });
  expect(attempts()).toBe(2);
  await vi.advanceTimersByTimeAsync(3_900);
  closing.socketFailsOnHello();

  await vi.advanceTimersByTimeAsync(1_499);
  expect(client.lastError).toBe("WebSocket not open");
  expect(attempts()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts()).toBe(3);
  healthy.openConnection();
  await connection;
});

test("foreground keeps a connect attempt that just started", async () => {
  useHeartbeatClock();
  const pending = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements("foreground-fresh", [pending]);
  const connection = client.connect();
  await vi.advanceTimersByTimeAsync(500);

  client.ensureConnected({ verify: true });
  expect(attempts()).toBe(1);
  expect(pending.closesFromClient()).toEqual([]);

  pending.openConnection();
  await connection;
  expect(client.getConnectionState().status).toBe("connected");
});

test("a handshake error followed by a close consumes one reconnect attempt", async () => {
  useHeartbeatClock();
  const [first, failed, recovered] = [
    new FakeDaemon(),
    new FakeDaemon(),
    new FakeDaemon(),
  ] as const;
  const { client, attempts } = connectThroughReplacements("error-and-close", [
    first,
    failed,
    recovered,
  ]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  first.daemonClosesWith("connection lost");
  await vi.advanceTimersByTimeAsync(1_500);
  expect(attempts()).toBe(2);
  failed.triggerError(new Error("read ECONNRESET"));
  failed.daemonClosesWith("abnormal closure");
  await vi.advanceTimersByTimeAsync(2_999);
  expect(attempts()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts()).toBe(3);
  recovered.openConnection();
  expect(client.getConnectionState().status).toBe("connected");
});

test("foreground resets the retry delay after failed connections in the background", async () => {
  useHeartbeatClock();
  const daemons = Array.from({ length: 7 }, () => new FakeDaemon());
  const { client, attempts } = connectThroughReplacements("foreground-backoff", daemons);
  const connection = client.connect();
  daemons[0]!.openConnection();
  await connection;

  daemons[0]!.daemonClosesWith("network suspended");
  for (let retry = 0; retry < 4; retry += 1) {
    await vi.advanceTimersByTimeAsync(1_500 * 2 ** retry);
    expect(attempts()).toBe(retry + 2);
    daemons[retry + 1]!.daemonClosesWith("network suspended");
  }

  client.ensureConnected({ verify: true });
  expect(attempts()).toBe(6);
  daemons[5]!.daemonClosesWith("network still waking");
  await vi.advanceTimersByTimeAsync(1_499);
  expect(attempts()).toBe(6);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts()).toBe(7);
  daemons[6]!.openConnection();
  expect(client.getConnectionState().status).toBe("connected");
});

test("foreground verification preserves a healthy socket and deduplicates simultaneous checks", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonAnswersPingsAfter("0.1s");
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "healthy-resume",
    logger: noopLogger,
    transportFactory: () => daemon.transport,
  });
  clients.push(client);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(daemon.pingTimestamps()).toEqual(["0s"]);
  expect(daemon.closesFromClient()).toEqual([]);
});

test("chunks prevent heartbeat misses until silence causes two misses", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonGoesSilent();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "bulk-resume",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => daemon.transport,
  });
  clients.push(client);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  // Chunks complete every four seconds from the first second to the 33rd; no pong ever arrives.
  for (let index = 0; index < 9; index++) {
    await vi.advanceTimersByTimeAsync(index === 0 ? 1_000 : 4_000);
    daemon.receiveChunk(index === 0);
    expect(daemon.closesFromClient()).toEqual([]);
  }
  // Progress inside the foreground window returned the heartbeat to its normal cadence.
  expect(daemon.pingTimestamps()).toEqual(["0s", "11s", "27s"]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(daemon.closesFromClient()).toEqual([]);
  expect(daemon.pingTimestamps()).toEqual(["0s", "11s", "27s", "43s"]);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(daemon.closesFromClient()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(daemon.pingTimestamps()).toEqual(["0s", "11s", "27s", "43s", "50.5s"]);
  expect(daemon.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
});

test("bounds silent-drop detection to 25 seconds after a chunk arrives early in a heartbeat window", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonGoesSilent();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "early-chunk-drop",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => daemon.transport,
  });
  clients.push(client);
  const connection = client.connect();
  daemon.openConnection();
  await connection;

  await vi.advanceTimersByTimeAsync(10_100);
  daemon.receiveChunk(true);
  await vi.advanceTimersByTimeAsync(24_999);
  expect(daemon.closesFromClient()).toEqual([]);
  expect(daemon.pingTimestamps()).toEqual(["10s", "20.1s", "27.6s"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(daemon.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
});

test("foreground preserves a multi-MB transfer with its pong queued behind chunks", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonGoesSilent();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "bulk-resume",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => daemon.transport,
  });
  clients.push(client);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  for (let index = 0; index < 5; index++) {
    await vi.advanceTimersByTimeAsync(index === 0 ? 1_000 : 4_000);
    daemon.receiveChunk(index === 0);
    expect(daemon.closesFromClient()).toEqual([]);
  }
  // The first chunk landed inside the window, so the cadence is normal again.
  expect(daemon.pingTimestamps()).toEqual(["0s", "11s"]);
  daemon.finishTransfer();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(daemon.closesFromClient()).toEqual([]);
});

test("chunk progress beyond the daemon lease keeps sending heartbeat pings", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonGoesSilent();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "long-download",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => daemon.transport,
  });
  clients.push(client);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  for (let index = 0; index < 12; index++) {
    await vi.advanceTimersByTimeAsync(index === 0 ? 1_000 : 4_000);
    daemon.receiveChunk(index === 0);
    // Each completed window starts the next ping ten seconds later,
    // even though the response and all queued pongs are still in flight.
    const now = 1 + index * 4;
    const expected = ["0s"];
    if (now >= 11) expected.push("11s");
    if (now >= 27) expected.push("27s");
    if (now >= 43) expected.push("43s");
    expect(daemon.pingTimestamps()).toEqual(expected);
    expect(daemon.closesFromClient()).toEqual([]);
  }
  daemon.finishTransfer();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(daemon.closesFromClient()).toEqual([]);
});

function connectThroughReplacements(
  clientId: string,
  daemons: FakeDaemon[],
  options?: { reconnect?: { enabled: boolean }; connectTimeoutMs?: number },
): { client: DaemonClient; attempts: () => number } {
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId,
    logger: noopLogger,
    ...options,
    transportFactory: () => {
      const daemon = daemons[Math.min(attempts, daemons.length - 1)]!;
      attempts += 1;
      return daemon.transport;
    },
  });
  clients.push(client);
  return { client, attempts: () => attempts };
}

test("foreground supersedes a heartbeat that straddled the suspension without counting a miss", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements("resume-before-expiry", [first, second]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  first.daemonGoesSilent();
  await vi.advanceTimersByTimeAsync(10_000); // heartbeat ping outstanding when the OS suspends JS
  await vi.advanceTimersByTimeAsync(7_490); // resume: AppState lands before the stale timer
  client.ensureConnected({ verify: true });
  expect(first.pingTimestamps()).toEqual(["10s", "17.49s"]);
  await vi.advanceTimersByTimeAsync(10); // the stale deadline passes without a miss
  await vi.advanceTimersByTimeAsync(2_989);
  expect(first.closesFromClient()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(first.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
  expect(attempts()).toBe(2);
});

test("foreground allows its full two windows after a miss recorded before the app was suspended", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements("resume-after-expiry", [first, second]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  first.daemonGoesSilent();
  await vi.advanceTimersByTimeAsync(17_500); // ping at 10s missed at 17.5s, before or during suspension
  client.ensureConnected({ verify: true });
  expect(first.pingTimestamps()).toEqual(["10s", "17.5s", "17.5s"]);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(first.closesFromClient()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(first.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
  expect(attempts()).toBe(2);
});

test("a slow but healthy socket survives foreground after a miss before the suspension", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements("resume-slow-pong", [daemon]);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  daemon.daemonGoesSilent();
  await vi.advanceTimersByTimeAsync(17_500); // one miss
  daemon.daemonAnswersPingsAfter("2.2s");
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(daemon.closesFromClient()).toEqual([]);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(attempts()).toBe(1);
});

test("a pong late in the foreground window keeps the connection and restores the cadence", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonAnswersPingsAfter("1.4s");
  const { client, attempts } = connectThroughReplacements("slow-pong", [daemon]);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(daemon.closesFromClient()).toEqual([]);
  expect(attempts()).toBe(1);
  // After the pong the heartbeat runs ten seconds after each settled probe again.
  expect(daemon.pingTimestamps()).toEqual(["0s", "11.4s", "22.8s"]);
});

// Fake timers cannot suspend: a suspension is modelled as the wall clock jumping forward while
// the pending window timer stays queued, then firing late on resume.
async function suspendFor(ms: number): Promise<void> {
  vi.setSystemTime(Date.now() + ms);
}

test.each([501, 60_000])("a foreground window whose timer fires %i ms late is discarded", async (lateMs) => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("suspended-mid-cycle-timer", [daemon]);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(500);
  await suspendFor(lateMs);
  daemon.daemonAnswersPingsAfter("fast"); // the socket is healthy on resume
  await vi.advanceTimersByTimeAsync(1_000); // the window's timer fires late
  client.ensureConnected({ verify: true }); // then AppState lands
  await vi.advanceTimersByTimeAsync(1_000);
  expect(daemon.closesFromClient()).toEqual([]);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(attempts()).toBe(1);
});

test("a foreground window that spanned a second suspension is discarded when AppState fires first", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("suspended-mid-cycle-appstate", [daemon]);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(500);
  await suspendFor(60_000);
  daemon.daemonAnswersPingsAfter("fast");
  client.ensureConnected({ verify: true }); // AppState lands before the queued timer
  await vi.advanceTimersByTimeAsync(1_000); // the window's timer fires late
  await vi.advanceTimersByTimeAsync(1_000);
  expect(daemon.closesFromClient()).toEqual([]);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(attempts()).toBe(1);
});

test("a dead socket after a second suspension mid-check still gets two fresh windows", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("suspended-mid-cycle-dead", [
    first,
    second,
  ]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(500);
  first.receiveChunk(true); // a frame before the second suspension is not evidence after it
  await suspendFor(60_000);
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(1_000); // the late timer discards the window and starts over
  expect(first.pingTimestamps()).toEqual(["0s", "1.5s"]);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(first.closesFromClient()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(first.pingTimestamps()).toEqual(["0s", "1.5s", "3s"]);
  expect(first.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
  expect(attempts()).toBe(2);
});

test("repeated foreground events share one check and do not restart its window", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("repeated-foreground", [first, second]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  for (let elapsedMs = 100; elapsedMs < 3_000; elapsedMs += 100) {
    await vi.advanceTimersByTimeAsync(100);
    client.ensureConnected({ verify: true });
    expect(first.closesFromClient()).toEqual([]);
  }
  expect(first.pingTimestamps()).toEqual(["0s", "1.5s"]);
  await vi.advanceTimersByTimeAsync(100);
  expect(first.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
  expect(attempts()).toBe(2);
  second.openConnection();
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});

test("a late pong from the replaced socket does not count for the replacement", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  second.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("late-pong", [first, second]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(attempts()).toBe(2);
  second.openConnection();
  client.ensureConnected({ verify: true });
  expect(second.pingTimestamps()).toEqual(["3s"]);
  await vi.advanceTimersByTimeAsync(1_000);
  first.daemonSendsPong();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(second.pingTimestamps()).toEqual(["3s", "4.5s"]);
  expect(second.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
  expect(first.closesFromClient()).toEqual([{ code: 1001, reason: "Liveness check timed out" }]);
});

test("closing the client in the middle of a foreground cycle stops it", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("close-mid-cycle", [first, second]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(500);
  expect(first.pingTimestamps()).toEqual(["0s"]);
  await client.close();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(first.pingTimestamps()).toEqual(["0s"]);
  expect(first.closesFromClient()).toEqual([{ code: 1000, reason: "Client closed" }]);
  expect(attempts()).toBe(1);
  expect(client.getConnectionState()).toEqual({ status: "disposed" });
});

test("a foreground teardown with reconnect disabled reports the timeout and stays down", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("no-reconnect", [daemon], {
    reconnect: { enabled: false },
  });
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(client.getConnectionState()).toEqual({
    status: "disconnected",
    reason: "Liveness check timed out (1500ms)",
  });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts()).toBe(1);
});

test("the immediate reconnect after a foreground teardown backs off normally if it fails", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  const third = new FakeDaemon();
  first.daemonGoesSilent();
  const { client, attempts } = connectThroughReplacements("no-storm", [first, second, third]);
  const connection = client.connect();
  first.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(attempts()).toBe(2);
  second.daemonClosesWith("connection refused");
  await vi.advanceTimersByTimeAsync(1_499);
  expect(attempts()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts()).toBe(3);
  third.openConnection();
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});

test("a routed client recovers as soon as its origin reconnects", async () => {
  useHeartbeatClock();
  const originDaemons = [new FakeDaemon(), new FakeDaemon()] as const;
  const routedDaemons = [new FakeDaemon(), new FakeDaemon(), new FakeDaemon()] as const;
  const origin = connectThroughReplacements("origin", [...originDaemons]);
  const routed = connectThroughReplacements("routed", [...routedDaemons]);
  const connections = [origin.client.connect(), routed.client.connect()];
  originDaemons[0].openConnection();
  routedDaemons[0].openConnection();
  await Promise.all(connections);
  const stop = reconnectWithOrigin(origin.client, routed.client);
  expect(routedDaemons[0].pingTimestamps()).toEqual([]);

  routedDaemons[0].daemonClosesWith("route closed");
  await vi.advanceTimersByTimeAsync(1_500);
  routedDaemons[1].daemonClosesWith("route closed");
  originDaemons[0].daemonClosesWith("network changed");
  await vi.advanceTimersByTimeAsync(1_500);
  expect([origin.attempts(), routed.attempts()]).toEqual([2, 2]);
  originDaemons[1].openConnection();
  expect(routed.attempts()).toBe(3);
  routedDaemons[2].openConnection();
  expect(routed.client.getConnectionState()).toEqual({ status: "connected" });
  stop();
});

function connectToEvictingDaemon(options?: { reconnect?: { enabled: boolean } }) {
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  const { client, attempts } = connectThroughReplacements("eviction", [first, second], options);
  const connection = client.connect();
  void connection.catch(() => undefined);
  return { client, attempts, connection, first, second };
}

test("an evicted session redials at once and reports only the daemon's refusal", async () => {
  useHeartbeatClock();
  const { client, attempts, connection, first, second } = connectToEvictingDaemon();
  first.openConnection();
  await connection;
  const states: ConnectionState[] = [];
  client.subscribeConnectionStatus((state) => states.push(state));
  const inFlight = expect(client.fetchAgents()).rejects.toThrow("Connection lost");

  first.daemonEvicts("Credential revoked");

  await inFlight;
  expect(attempts()).toBe(2);
  expect(states).toStrictEqual([
    { status: "connected" },
    { status: "disconnected" },
    { status: "connecting", attempt: 0 },
  ]);
  expect(client.lastError).toBeNull();

  second.daemonRefusesHello({ reason: "credential_revoked", closeReason: "Device access revoked" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(attempts()).toBe(2);
  expect(client.getConnectionState()).toStrictEqual({
    status: "disconnected",
    reason: "Device access revoked",
  });
  expect(client.lastError).toBe("Device access revoked");
  expect(client.helloRejection).toEqual({ reason: "credential_revoked", accepts: [] });
});

test("a password change eviction reports its close reason and does not redial", async () => {
  useHeartbeatClock();
  const { client, attempts, connection, first } = connectToEvictingDaemon();
  first.openConnection();
  await connection;
  const inFlight = expect(client.fetchAgents()).rejects.toThrow("Password required");

  first.daemonEvicts("Password required");

  await inFlight;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(attempts()).toBe(1);
  expect(client.getConnectionState()).toStrictEqual({
    status: "disconnected",
    reason: "Password required",
  });
  expect(client.lastError).toBe("Password required");
});

test("a 4401 close before admission waits for the backoff", async () => {
  useHeartbeatClock();
  const { client, attempts, first } = connectToEvictingDaemon();

  first.daemonEvicts("Credential revoked");

  expect(client.getConnectionState()).toStrictEqual({
    status: "disconnected",
    reason: "Credential revoked",
    nextRetryAt: new Date(Date.now() + 1_500).toISOString(),
  });
  await vi.advanceTimersByTimeAsync(1_499);
  expect(attempts()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts()).toBe(2);
});

test("a redial that is closed with 4401 before admission backs off", async () => {
  useHeartbeatClock();
  const { attempts, connection, first, second } = connectToEvictingDaemon();
  first.openConnection();
  await connection;
  first.daemonEvicts("Credential revoked");

  second.daemonEvicts("Credential revoked");

  await vi.advanceTimersByTimeAsync(1_499);
  expect(attempts()).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts()).toBe(3);
});

test("an evicted session stays disconnected when reconnect is disabled", async () => {
  useHeartbeatClock();
  const { client, attempts, connection, first } = connectToEvictingDaemon({
    reconnect: { enabled: false },
  });
  first.openConnection();
  await connection;

  first.daemonEvicts("Credential revoked");

  await vi.advanceTimersByTimeAsync(60_000);
  expect(attempts()).toBe(1);
  expect(client.getConnectionState()).toStrictEqual({
    status: "disconnected",
    reason: "Credential revoked",
  });
  expect(client.lastError).toBe("Credential revoked");
});

test("an obsolete heartbeat cannot close a replacement connection", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "resume-race",
    logger: noopLogger,
    transportFactory: () => (++attempts === 1 ? first : second).transport,
  });
  clients.push(client);
  const connection = client.connect();
  first.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  first.daemonClosesWith("network changed");
  client.ensureConnected();
  second.openConnection();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(attempts).toBe(2);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(second.closesFromClient()).toEqual([]);
});

test("stays online through ten minutes of pongs that arrive five seconds late", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("5.5s");

  await session.connect();
  await session.advance(10 * 60 * 1000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.teardownCount()).toBe(0);
  expect(session.lastError()).toBeNull();
  expect(session.pingTimestamps().length).toBeGreaterThan(0);
});

test("tears down and reports a liveness timeout after two immediate cycles on a silent daemon", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonGoesSilent();

  await session.connect();
  await session.advance(24_999);
  expect(session.state()).toEqual({ status: "connected" });
  expect(session.pingTimestamps()).toEqual(["10s", "17.5s"]);
  await session.advance(1);

  expect(session.state()).toEqual({
    status: "disconnected",
    reason: "Liveness check timed out (7500ms)",
  });
  expect(session.teardownCount()).toBe(1);
});

test("tears down and reconnects immediately when a heartbeat ping fails on a closed socket", async () => {
  useHeartbeatClock();
  const first = createMockTransport();
  const second = new FakeDaemon();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "closed-socket-ping",
    logger: noopLogger,
    transportFactory: () => (++attempts === 1 ? first.transport : second.transport),
  });
  clients.push(client);
  const connection = client.connect();
  first.triggerOpen();
  await connection;

  first.transport.send = () => {
    throw new DaemonConnectionError("WebSocket not open (readyState=3)", "DAEMON_CONNECTION_LOST");
  };
  await vi.advanceTimersByTimeAsync(10_000);

  expect(attempts).toBe(2);
  second.openConnection();
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});

test("survives a single missed pong when answers resume", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonWithholdsNextPongThenAnswersFast();

  await session.connect();
  await session.advance(40_000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.teardownCount()).toBe(0);
});

test("keeps the connection proven online from heartbeats alone when no other traffic flows", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("fast");

  await session.connect();
  await session.advance(35_000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.pingTimestamps()).toEqual(["10s", "20s", "30s"]);
});

test("starts pinging one interval after connecting and holds the cadence", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("fast");

  await session.connect();
  await session.advance(9_999);
  expect(session.pingTimestamps()).toEqual([]);

  await session.advance(20_001);
  expect(session.pingTimestamps()).toEqual(["10s", "20s", "30s"]);
});

test("a client with the liveness heartbeat off never pings on its own", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession({ livenessHeartbeat: false });
  session.daemonAnswersPingsAfter("fast");

  await session.connect();
  await session.advance(60_000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.pingTimestamps()).toEqual([]);
});

test("stops pinging once the connection is gone", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("fast");

  await session.connect();
  await session.advance(10_000);
  session.daemonClosesWith("daemon shutting down");
  await session.advance(30_000);

  expect(session.pingTimestamps()).toEqual(["10s"]);
});

test("sends only one ping while a slow pong is still outstanding", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("7.6s");

  await session.connect();
  await session.advance(15_000);

  expect(session.pingTimestamps()).toEqual(["10s"]);
});

test("treats a pong just under the timeout as alive and just over as a miss", async () => {
  useHeartbeatClock();
  const alive = new DaemonClientSession();
  alive.daemonAnswersPingsAfter("7.4s");

  await alive.connect();
  await alive.advance(17_400);

  expect(alive.state()).toEqual({ status: "connected" });
  expect(alive.pingTimestamps()).toEqual(["10s"]);

  const missed = new DaemonClientSession();
  missed.daemonAnswersPingsAfter("7.6s");

  await missed.connect();
  await missed.advance(17_500);

  expect(missed.state()).toEqual({ status: "connected" });
  expect(missed.pingTimestamps()).toEqual(["27.4s", "34.9s"]);
});

test("goes red with the daemon's reason when the connection is closed", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();

  await session.connect();
  session.daemonClosesWith("Control unresponsive");

  expect(session.state()).toEqual({
    status: "disconnected",
    reason: "Control unresponsive",
  });
  expect(session.lastError()).toBe("Control unresponsive");
  expect(session.closesFromClient()).toEqual([]);
});

test("sends plugin source identifiers unchanged for daemon-host resolution", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_plugin_source",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { pluginSourceInstallation: true } });
  await connectPromise;

  const installPromise = client.installPluginSource({
    source: "owner/repository:plugins/review",
  });
  const request = parseSentFrame(mock.sent.at(-1));
  expect(request).toEqual({
    type: "plugin.source.install.request",
    requestId: expect.any(String),
    source: "owner/repository:plugins/review",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "plugin.source.install.response",
      payload: {
        requestId: request.requestId,
        plugin: {
          id: "review",
          path: "/plugins/review",
          enabled: true,
          status: "running",
        },
      },
    }),
  );

  await expect(installPromise).resolves.toMatchObject({ id: "review", status: "running" });
});

test("a connection loss rejects an in-flight request", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_context_disconnect",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const pending = client.listDirectory("/tmp/project", "src");
  mock.triggerClose({ code: 1006, reason: "network lost" });

  await expect(pending).rejects.toThrow(/network lost|disconnected|closed/i);
});

test("listDirectory sends a list file explorer request and returns directory entries", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.listDirectory("/tmp/project", "src", "req-list");

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "file_explorer_request",
      cwd: "/tmp/project",
      path: "src",
      mode: "list",
      requestId: "req-list",
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "file_explorer_response",
      payload: {
        cwd: "/tmp/project",
        path: "src",
        mode: "list",
        directory: {
          path: "src",
          entries: [
            {
              name: "index.ts",
              path: "src/index.ts",
              kind: "file",
              size: 12,
              modifiedAt: "2026-05-02T00:00:00.000Z",
            },
          ],
        },
        error: null,
        requestId: "req-list",
      },
    }),
  );

  await expect(responsePromise).resolves.toEqual({
    path: "src",
    entries: [
      {
        name: "index.ts",
        path: "src/index.ts",
        kind: "file",
        size: 12,
        modifiedAt: "2026-05-02T00:00:00.000Z",
      },
    ],
  });
});

test("readFile resolves from binary file frames", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.readFile("/tmp/project", "logo.png", "req-binary");

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "file_explorer_request",
      cwd: "/tmp/project",
      path: "logo.png",
      mode: "file",
      requestId: "req-binary",
    },
  });

  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "req-binary",
      metadata: {
        mime: "image/png",
        size: 5,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
      },
    }),
  );
  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-binary",
      payload: new TextEncoder().encode("hello"),
    }),
  );
  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileEnd,
      requestId: "req-binary",
    }),
  );

  const result = await responsePromise;
  expect(result).toMatchObject({
    mime: "image/png",
    size: 5,
    path: "logo.png",
    kind: "image",
    modifiedAt: "2026-05-02T00:00:00.000Z",
  });
  expect(new TextDecoder().decode(result.bytes)).toBe("hello");
});

async function connectTestClient(clientId: string) {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId,
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;
  return { mock, client };
}

function sendBinaryFile(
  mock: ReturnType<typeof createMockTransport>,
  requestId: string,
  announcedSize: number,
  chunks: string[],
) {
  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId,
      metadata: {
        mime: "application/octet-stream",
        size: announcedSize,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
      },
    }),
  );
  for (const chunk of chunks) {
    mock.triggerMessage(
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileChunk,
        requestId,
        payload: new TextEncoder().encode(chunk),
      }),
    );
  }
}

test("readFile with timeout 0 outlives the default request timeout", async () => {
  useHeartbeatClock();
  const { mock, client } = await connectTestClient("clsk_file_no_timeout");

  const responsePromise = client.readFile("/tmp/project", "slow.bin", "req-slow", undefined, 0);
  await vi.advanceTimersByTimeAsync(60_001);

  sendBinaryFile(mock, "req-slow", 5, ["hello"]);
  mock.triggerMessage(
    encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "req-slow" }),
  );

  const result = await responsePromise;
  expect(result.size).toBe(5);
  expect(new TextDecoder().decode(result.bytes)).toBe("hello");
});

test("readFile rejects a transfer announced above the requested limit before buffering chunks", async () => {
  const { mock, client } = await connectTestClient("clsk_file_limit");
  const read = client.readFile("/tmp/project", "large.bin", "req-limit", 8);
  sendBinaryFile(mock, "req-limit", 9, []);
  await expect(read).rejects.toThrow("File exceeds requested size limit.");
});

test("readFile rejects a binary transfer that ends before the announced size", async () => {
  const { mock, client } = await connectTestClient("clsk_file_short");

  const responsePromise = client.readFile("/tmp/project", "short.bin", "req-short");
  sendBinaryFile(mock, "req-short", 10, ["hello"]);
  mock.triggerMessage(
    encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "req-short" }),
  );

  await expect(responsePromise).rejects.toThrow(
    "File transfer incomplete: expected 10 bytes, received 5.",
  );
});

test("readFile rejects a binary transfer that exceeds the announced size", async () => {
  const { mock, client } = await connectTestClient("clsk_file_long");

  const responsePromise = client.readFile("/tmp/project", "long.bin", "req-long");
  sendBinaryFile(mock, "req-long", 4, ["hel", "lo!"]);

  // Rejected as soon as the chunk pushes received bytes past the announced size,
  // before any FileEnd arrives; the late FileEnd is then ignored.
  await expect(responsePromise).rejects.toThrow(
    "File transfer exceeds announced size: expected 4 bytes, received 6.",
  );
  expect(() =>
    mock.triggerMessage(
      encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "req-long" }),
    ),
  ).not.toThrow();
});

test("readFile treats a zero byte limit as omitted", async () => {
  const { mock, client } = await connectTestClient("clsk_zero_limit");
  const read = client.readFile("/tmp/project", "file", "zero", 0);
  sendBinaryFile(mock, "zero", 2, ["ok"]);
  mock.triggerMessage(
    encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "zero" }),
  );
  expect((await read).size).toBe(2);
});

test("readFile accepts empty chunks between data chunks", async () => {
  const { mock, client } = await connectTestClient("clsk_empty");
  const read = client.readFile("/tmp/project", "file", "empty");
  sendBinaryFile(mock, "empty", 2, ["", "o", "", "k", ""]);
  mock.triggerMessage(
    encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "empty" }),
  );
  expect(new TextDecoder().decode((await read).bytes)).toBe("ok");
});

test("readFile rejects a 1 MiB chunk against a 10-byte announced size without waiting for FileEnd", async () => {
  const { mock, client } = await connectTestClient("clsk_file_oversize_chunk");

  const responsePromise = client.readFile("/tmp/project", "oversize.bin", "req-oversize");
  sendBinaryFile(mock, "req-oversize", 10, ["x".repeat(1024 * 1024)]);

  await expect(responsePromise).rejects.toThrow(
    "File transfer exceeds announced size: expected 10 bytes, received 1048576.",
  );
  expect(() =>
    mock.triggerMessage(
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileEnd,
        requestId: "req-oversize",
      }),
    ),
  ).not.toThrow();
});

test("uploadFile sends metadata request and file bytes as binary chunks", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.uploadFile({
    fileName: "notes.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("hello world"),
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId: "req-upload",
    chunkSize: 5,
  });

  // Other tasks must run before a multi-chunk upload has queued all its bytes.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const framesDuringUpload = mock.sent.slice(1).map(assertUint8Array).map(decodeFileTransferFrame);
  expect(framesDuringUpload.some((frame) => frame.opcode === FileTransferOpcode.FileEnd)).toBe(
    false,
  );
  await vi.waitFor(() => {
    const frames = mock.sent.slice(1).map(assertUint8Array).map(decodeFileTransferFrame);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
  });

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    },
  });
  expect(mock.sent.slice(1).map(assertUint8Array).map(decodeFileTransferFrame)).toEqual([
    {
      opcode: FileTransferOpcode.FileBegin,
      requestId: "req-upload",
      metadata: {
        mime: "text/plain",
        size: 11,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
        fileName: "notes.txt",
      },
      payload: new Uint8Array(),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-upload",
      payload: new TextEncoder().encode("hello"),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-upload",
      payload: new TextEncoder().encode(" worl"),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-upload",
      payload: new TextEncoder().encode("d"),
    },
    {
      opcode: FileTransferOpcode.FileEnd,
      requestId: "req-upload",
      payload: new Uint8Array(),
    },
  ]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "file.upload.response",
      payload: {
        requestId: "req-upload",
        file: {
          type: "uploaded_file",
          id: "upload_req-upload",
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path: "/tmp/ren-uploads/upload_req-upload/notes.txt",
        },
        error: null,
      },
    }),
  );

  await expect(responsePromise).resolves.toEqual({
    requestId: "req-upload",
    file: {
      type: "uploaded_file",
      id: "upload_req-upload",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      path: "/tmp/ren-uploads/upload_req-upload/notes.txt",
    },
    error: null,
  });
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
  "uploadFile rejects invalid chunkSize %s without sending any frame",
  async (chunkSize) => {
    const { mock, client } = await connectTestClient("clsk_upload_bad_chunk_size");

    await expect(
      client.uploadFile({
        fileName: "notes.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("hello world"),
        modifiedAt: "2026-05-02T00:00:00.000Z",
        requestId: "req-upload-bad-chunk",
        chunkSize,
      }),
    ).rejects.toThrow("Invalid chunkSize: expected a positive integer.");

    expect(mock.sent).toEqual([]);
  },
);

test("normalizes workspace_setup_progress into a workspace-scoped daemon event", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const events: Array<Parameters<Parameters<typeof client.subscribe>[0]>[0]> = [];
  client.subscribe((event) => {
    events.push(event);
  });

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace_setup_progress",
      payload: {
        workspaceId: "ws-feature-a",
        status: "running",
        detail: {
          type: "worktree_setup",
          worktreePath: "/tmp/project/.ren-daemon/worktrees/feature-a",
          branchName: "feature-a",
          log: "phase-one\n",
          commands: [
            {
              index: 1,
              command: "npm install",
              cwd: "/tmp/project/.ren-daemon/worktrees/feature-a",
              log: "phase-one\n",
              status: "running",
              exitCode: null,
            },
          ],
        },
        error: null,
      },
    }),
  );

  expect(events).toContainEqual({
    type: "workspace_setup_progress",
    workspaceId: "ws-feature-a",
    payload: {
      workspaceId: "ws-feature-a",
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/tmp/project/.ren-daemon/worktrees/feature-a",
        branchName: "feature-a",
        log: "phase-one\n",
        commands: [
          {
            index: 1,
            command: "npm install",
            cwd: "/tmp/project/.ren-daemon/worktrees/feature-a",
            log: "phase-one\n",
            status: "running",
            exitCode: null,
          },
        ],
      },
      error: null,
    },
  });
});

test("sends agent.create.request with workspace and caller identity", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: {} });
  await connectPromise;

  const createPromise = client.createAgent({
    idempotencyKey: "one-creation",
    provider: "codex",
    cwd: "/tmp/project/.ren-daemon/worktrees/feature-a",
    workspaceId: "ws-feature-a",
    callerAgentId: "parent-agent",
    title: "Compat agent",
    modeId: "default",
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual(
    expect.objectContaining({
      type: "agent.create.request",
      idempotencyKey: "one-creation",
      workspaceId: "ws-feature-a",
      callerAgentId: "parent-agent",
    }),
  );

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: { requestId: request.requestId, agent: null, error: "compat test sentinel" },
    }),
  );

  await expect(createPromise).rejects.toThrow("compat test sentinel");
});

test("sends internal in agent.create.request when the host advertises internal agents", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { backgroundWorkspaces: true } });
  await connectPromise;

  const createPromise = client.createAgent({
    provider: "codex",
    cwd: "/tmp/project",
    background: true,
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual(
    expect.objectContaining({
      type: "agent.create.request",
      config: { provider: "codex", cwd: "/tmp/project" },
      background: true,
    }),
  );

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: { requestId: request.requestId, agent: null, error: "internal agent sentinel" },
    }),
  );

  await expect(createPromise).rejects.toThrow("internal agent sentinel");
});

test("rejects an internal create before sending when the host predates internal agents", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: {} });
  await connectPromise;

  await expect(
    client.createAgent({ provider: "codex", cwd: "/tmp/project", background: true }),
  ).rejects.toThrow("Update the host to use background workspaces.");
  expect(mock.sent).toHaveLength(0);
});

test.each([
  ["refusing unmatched requests", { preapproved: [], unmatched: "deny" as const }],
  ["a native tool approval", { preapproved: [{ kind: "tool" as const, name: "Bash" }] }],
])("a host that cannot evaluate tool policies is not sent %s", async (_label, toolPolicy) => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen({ features: {} });
  await connectPromise;

  const update = "Update the host to use this tool policy.";
  await expect(
    client.createAgent({ config: { provider: "codex", cwd: "/tmp/project", toolPolicy } }),
  ).rejects.toThrow(update);
  await expect(
    client.resumeAgent({ provider: "codex", sessionId: "session-1" }, { toolPolicy }),
  ).rejects.toThrow(update);
  expect(mock.sent).toHaveLength(0);
});

test("metadata needs a host that advertises entityMetadata and sends nothing to one that does not", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen({ features: {} });
  await connectPromise;

  const update = "Update the host to use metadata.";
  await expect(
    client.createAgent({ provider: "codex", cwd: "/tmp/project", metadata: { key: "value" } }),
  ).rejects.toThrow(update);
  await expect(
    client.createWorkspace({
      source: { kind: "directory", path: "/tmp/project" },
      metadata: { key: "value" },
    }),
  ).rejects.toThrow(update);
  await expect(client.setAgentMetadata("agent-1", { key: null })).rejects.toThrow(update);
  await expect(client.setWorkspaceMetadata("workspace-1", { key: null })).rejects.toThrow(update);
  expect(mock.sent).toHaveLength(0);
});

test("sends internal workspace creation and internal listings only to hosts that support them", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  // workspaceMultiplicity keeps the fetch on the real workspace directory RPC.
  mock.triggerOpen({
    features: { workspaceMultiplicity: true, backgroundWorkspaces: true },
  });
  await connectPromise;

  void client
    .createWorkspace({ source: { kind: "directory", path: "/tmp/project" }, background: true })
    .catch(() => undefined);
  void client.fetchWorkspaces({ filter: { includeBackground: true } }).catch(() => undefined);
  void client.fetchAgents({ filter: { includeBackground: true } }).catch(() => undefined);

  expect(mock.sent.map((frame) => parseSentFrame(frame))).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "workspace.create.request", background: true }),
      expect.objectContaining({
        type: "fetch_workspaces_request",
        filter: { includeBackground: true },
      }),
      expect.objectContaining({
        type: "fetch_agents_request",
        filter: { includeBackground: true },
      }),
    ]),
  );
});

test("rejects internal workspace creation and internal listings before sending on older hosts", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: {} });
  await connectPromise;

  await expect(
    client.createWorkspace({
      source: { kind: "directory", path: "/tmp/project" },
      background: true,
    }),
  ).rejects.toThrow("Update the host to use background workspaces.");
  await expect(client.fetchWorkspaces({ filter: { includeBackground: true } })).rejects.toThrow(
    "Update the host to use background workspaces.",
  );
  expect(mock.sent).toHaveLength(0);

  // Agent listings gate on the older internalAgents feature.
  const olderMock = createMockTransport();
  const olderClient = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => olderMock.transport,
  });
  clients.push(olderClient);
  const olderConnect = olderClient.connect();
  olderMock.triggerOpen({ features: {} });
  await olderConnect;
  await expect(olderClient.fetchAgents({ filter: { includeBackground: true } })).rejects.toThrow(
    "Update the host to use background workspaces.",
  );
  expect(olderMock.sent).toHaveLength(0);
});

test("sends structured attachments with agent.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createAgent({
    provider: "codex",
    cwd: "/tmp/project",
    initialPrompt: "Review this PR",
    attachments: [
      {
        type: "forge_change_request",
        mimeType: "application/ren-forge-change-request",
        forge: "github",
        number: 123,
        title: "Fix race in worktree setup",
        url: "https://github.com/acme/ren/pull/123",
        baseRefName: "main",
        headRefName: "fix/worktree-race",
      },
    ],
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.attachments).toEqual([
    {
      type: "forge_change_request",
      mimeType: "application/ren-forge-change-request",
      forge: "github",
      number: 123,
      title: "Fix race in worktree setup",
      url: "https://github.com/acme/ren/pull/123",
      baseRefName: "main",
      headRefName: "fix/worktree-race",
    },
  ]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: { requestId: request.requestId, agent: null, error: "attachment test sentinel" },
    }),
  );

  await expect(createPromise).rejects.toThrow("attachment test sentinel");
});

test("sends project.add.request without creating a workspace", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const addPromise = client.addProject("/tmp/project", "req-add-project");

  expect(mock.sent).toHaveLength(1);
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "project.add.request",
    requestId: "req-add-project",
    cwd: "/tmp/project",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.add.response",
      payload: {
        requestId: "req-add-project",
        project: {
          projectId: "/tmp/project",
          projectDisplayName: "project",
          projectCustomName: null,
          projectRootPath: "/tmp/project",
          projectKind: "git",
        },
        error: null,
      },
    }),
  );

  await expect(addPromise).resolves.toEqual({
    requestId: "req-add-project",
    project: {
      projectId: "/tmp/project",
      projectDisplayName: "project",
      projectCustomName: null,
      projectRootPath: "/tmp/project",
      projectKind: "git",
    },
    error: null,
  });
});

test.each([
  {
    name: "with a reason and a code",
    reply: { error: "Directory not found: /tmp/gone", errorCode: "directory_not_found" },
    rejection: {
      message: "Directory not found: /tmp/gone",
      reason: "Directory not found: /tmp/gone",
      errorCode: "directory_not_found",
    },
  },
  {
    name: "without either",
    reply: { error: null },
    rejection: { message: "Project creation failed", reason: null, errorCode: null },
  },
])("addProject rejects a refusal $name", async ({ reply, rejection }) => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const refused = client
    .addProject("/tmp/gone", "req-add-refused")
    .catch((error: unknown) => error);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.add.response",
      payload: { requestId: "req-add-refused", project: null, ...reply },
    }),
  );

  const error = await refused;
  expect(error).toBeInstanceOf(ProjectAddError);
  expect(error).toMatchObject(rejection);
});

test("WebSocket transport throws DAEMON_CONNECTION_LOST when closing or draining during addProject", async () => {
  const logger = createMockLogger();
  let wsOpen: (() => void) | null = null;
  let wsMessage: ((event: { data: string }) => void) | null = null;
  const fakeWs = {
    readyState: 1,
    bufferedAmount: 0,
    send: () => undefined,
    close: () => {
      fakeWs.readyState = 3;
    },
    addEventListener: (event: string, listener: (ev?: unknown) => void) => {
      if (event === "open") wsOpen = () => listener();
      if (event === "message") wsMessage = listener as (ev: { data: string }) => void;
    },
    removeEventListener: () => undefined,
  };

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    webSocketFactory: () => fakeWs,
  });
  clients.push(client);

  const connectPromise = client.connect();
  wsOpen?.();
  wsMessage?.({
    data: wrapSessionMessage({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "srv_ws_close_test",
        hostname: null,
        version: null,
        features: { projectAdd: true, stableProjectIdentity: true },
      },
    }),
  });
  await connectPromise;

  fakeWs.readyState = 2;
  let syncFailure: unknown;
  try {
    await client.addProject("/tmp/project-closing", "req-add-closing");
  } catch (error) {
    syncFailure = error;
  }
  expect(syncFailure).toBeInstanceOf(DaemonConnectionError);
  expect((syncFailure as DaemonConnectionError).code).toBe("DAEMON_CONNECTION_LOST");
  expect((syncFailure as DaemonConnectionError).message).toBe("WebSocket not open (readyState=2)");

  fakeWs.readyState = 1;
  fakeWs.bufferedAmount = 2 * 1024 * 1024;
  const drainPromise = client.addProject("/tmp/project-draining", "req-add-draining");
  fakeWs.readyState = 3;
  let drainFailure: unknown;
  try {
    await drainPromise;
  } catch (error) {
    drainFailure = error;
  }
  expect(drainFailure).toBeInstanceOf(DaemonConnectionError);
  expect((drainFailure as DaemonConnectionError).code).toBe("DAEMON_CONNECTION_LOST");
  expect((drainFailure as DaemonConnectionError).message).toBe("WebSocket closed while draining");
});

test("searches GitHub repositories through the dotted RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const searchPromise = client.searchGithubRepositories(
    { query: "ren", limit: 10 },
    "req-repositories",
  );
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "workspace.github.search_repositories.request",
    query: "ren",
    limit: 10,
    requestId: "req-repositories",
  });

  mock.triggerMessage(
    wrapSessionMessage({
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
    }),
  );

  await expect(searchPromise).resolves.toEqual({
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
  });
});

test("creates and registers a project directory through the dotted RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createProjectDirectory(
    { parentPath: "/tmp/projects", name: "new-project" },
    "req-create-project-directory",
  );
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "project.create_directory.request",
    parentPath: "/tmp/projects",
    name: "new-project",
    requestId: "req-create-project-directory",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.create_directory.response",
      payload: {
        requestId: "req-create-project-directory",
        directoryPath: "/tmp/projects/new-project",
        project: {
          projectId: "directory:/tmp/projects/new-project",
          projectDisplayName: "new-project",
          projectCustomName: null,
          projectRootPath: "/tmp/projects/new-project",
          projectKind: "non_git",
        },
        error: null,
        errorCode: null,
      },
    }),
  );

  await expect(createPromise).resolves.toEqual({
    requestId: "req-create-project-directory",
    directoryPath: "/tmp/projects/new-project",
    project: {
      projectId: "directory:/tmp/projects/new-project",
      projectDisplayName: "new-project",
      projectCustomName: null,
      projectRootPath: "/tmp/projects/new-project",
      projectKind: "non_git",
    },
    error: null,
    errorCode: null,
  });
});

test("sends first-agent prompt context with workspace.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createWorkspace(
    {
      source: {
        kind: "directory",
        path: "/tmp/project",
        projectId: "local:/tmp/project",
      },
      firstAgentContext: {
        prompt: "Fix login bug",
        attachments: [],
      },
    },
    "req-local-title",
  );

  expect(mock.sent).toHaveLength(1);
  expect(parseSentFrame(mock.sent[0])).toMatchObject({
    type: "workspace.create.request",
    requestId: "req-local-title",
    source: {
      kind: "directory",
      path: "/tmp/project",
      projectId: "local:/tmp/project",
    },
    firstAgentContext: {
      prompt: "Fix login bug",
      attachments: [],
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.create.response",
      payload: {
        requestId: "req-local-title",
        workspace: null,
        error: "local title sentinel",
        setupTerminalId: null,
      },
    }),
  );

  await expect(createPromise).resolves.toEqual({
    requestId: "req-local-title",
    workspace: null,
    error: "local title sentinel",
    setupTerminalId: null,
  });
});

test("sends project.remove.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const removePromise = client.removeProject("remote:github.com/acme/app", "req-remove-project");

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "project.remove.request",
    requestId: "req-remove-project",
    projectId: "remote:github.com/acme/app",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.remove.response",
      payload: {
        requestId: "req-remove-project",
        projectId: "remote:github.com/acme/app",
        accepted: true,
        removedWorkspaceIds: ["ws-main"],
        error: null,
      },
    }),
  );

  await expect(removePromise).resolves.toEqual({ removedWorkspaceIds: ["ws-main"] });
});

test("sends force on project.remove.request and throws ProjectRemoveBlockedError when blocked", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const blockedPromise = client.removeProject("remote:github.com/acme/app", {
    force: false,
    requestId: "req-remove-blocked",
  });

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "project.remove.request",
    requestId: "req-remove-blocked",
    projectId: "remote:github.com/acme/app",
  });

  const blockedEntries = [
    {
      workspaceId: "ws-dirty",
      warnings: [
        {
          code: "worktree.uncommitted_changes",
          params: { files: 1, additions: 2, deletions: 0 },
          message: "1 file has uncommitted changes that will be deleted.",
        },
      ],
    },
  ];
  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.remove.response",
      payload: {
        requestId: "req-remove-blocked",
        projectId: "remote:github.com/acme/app",
        accepted: false,
        removedWorkspaceIds: [],
        error: "1 file has uncommitted changes that will be deleted.",
        blocked: blockedEntries,
      },
    }),
  );

  await expect(blockedPromise).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(ProjectRemoveBlockedError);
    const blockedError = error as ProjectRemoveBlockedError;
    expect(blockedError.message).toBe("1 file has uncommitted changes that will be deleted.");
    expect(blockedError.projectId).toBe("remote:github.com/acme/app");
    expect(blockedError.blocked).toEqual(blockedEntries);
    expect(blockedError.removedWorkspaceIds).toEqual([]);
    return true;
  });

  const forcedPromise = client.removeProject("remote:github.com/acme/app", {
    force: true,
    requestId: "req-remove-forced",
  });

  expect(parseSentFrame(mock.sent[1])).toEqual({
    type: "project.remove.request",
    requestId: "req-remove-forced",
    projectId: "remote:github.com/acme/app",
    force: true,
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.remove.response",
      payload: {
        requestId: "req-remove-forced",
        projectId: "remote:github.com/acme/app",
        accepted: true,
        removedWorkspaceIds: ["ws-dirty"],
        error: null,
      },
    }),
  );

  await expect(forcedPromise).resolves.toEqual({ removedWorkspaceIds: ["ws-dirty"] });
});

test("sends explicit shutdown_server_request via shutdownServer", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  expect(typeof client.shutdownServer).toBe("function");
  const promise = client.shutdownServer({ requestId: "req-shutdown-1" });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "shutdown_server_request",
    requestId: "req-shutdown-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "status",
      payload: {
        status: "shutdown_requested",
        clientId: "clsk_unit_test",
        requestId: "req-shutdown-1",
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    status: "shutdown_requested",
    clientId: "clsk_unit_test",
    requestId: "req-shutdown-1",
  });
});

test("restartServer remains restart-only and sends restart_server_request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.restartServer("settings_update", "req-restart-1");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "restart_server_request",
    reason: "settings_update",
    requestId: "req-restart-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "status",
      payload: {
        status: "restart_requested",
        clientId: "clsk_unit_test",
        reason: "settings_update",
        requestId: "req-restart-1",
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    status: "restart_requested",
    clientId: "clsk_unit_test",
    reason: "settings_update",
    requestId: "req-restart-1",
  });
});

test("transitions out of connecting when connect timeout elapses", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      connectTimeoutMs: 100,
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const pendingConnect = client.connect().then(
      () => ({ ok: true as const }),
      (error) => ({ ok: false as const, error }),
    );
    expect(client.getConnectionState().status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(120);
    const result = await pendingConnect;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(Error);
      if (result.error instanceof Error) {
        expect(result.error.message).toContain("Connection timed out");
      }
    }
    expect(client.getConnectionState().status).toBe("disconnected");
  } finally {
    vi.useRealTimers();
  }
});

test("reconnects after a close with replaced-by-new-connection reason", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const first = createMockTransport();
    const second = createMockTransport();
    const transports = [first, second];
    let transportIndex = 0;

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_test",
      logger,
      reconnect: {
        enabled: true,
        baseDelayMs: 5,
        maxDelayMs: 5,
      },
      transportFactory: () => {
        const next = transports[Math.min(transportIndex, transports.length - 1)];
        transportIndex += 1;
        return next.transport;
      },
    });
    clients.push(client);

    const connectPromise = client.connect();
    first.triggerOpen({ serverId: "srv_test" });
    await connectPromise;
    expect(client.getConnectionState().status).toBe("connected");

    first.triggerClose({ code: 1008, reason: "Replaced by new connection" });
    expect(client.getConnectionState().status).toBe("disconnected");

    await vi.advanceTimersByTimeAsync(10);
    expect(client.getConnectionState().status).toBe("connecting");

    second.triggerOpen({ serverId: "srv_test" });
    expect(client.getConnectionState().status).toBe("connected");
  } finally {
    vi.useRealTimers();
  }
});

test("requires non-empty clientId", () => {
  expect(() => {
    const _client = new DaemonClient({
      url: "ws://test",
      clientId: "",
      reconnect: { enabled: false },
    });
    void _client;
  }).toThrow("Daemon client requires a non-empty clientId");
});

test("requires non-empty clientId for direct connections", () => {
  expect(() => {
    const _client = new DaemonClient({
      url: "ws://127.0.0.1:6767/ws",
      clientId: "   ",
      reconnect: { enabled: false },
    });
    void _client;
  }).toThrow("Daemon client requires a non-empty clientId");
});

test("logs configured runtime generation in connection transition events", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    runtimeGeneration: 7,
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const transitionPayloads = logger.debug.mock.calls.filter(
    ([, message]) => message === "DaemonClientTransition",
  );
  expect(transitionPayloads.length).toBeGreaterThan(0);
  for (const [payload] of transitionPayloads) {
    expect(
      z.object({ generation: z.number().nullable().optional() }).parse(payload).generation,
    ).toBe(7);
  }
});

test("closing a client while subscription releases are in flight reports only the disposal", async () => {
  const mock = createMockTransport();
  let transportsCreated = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
    transportFactory: () => {
      transportsCreated += 1;
      return mock.transport;
    },
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const subscriptions = ["/tmp/one", "/tmp/two"].map((cwd) =>
    client.observeDiff({
      cwd,
      base: { kind: "rev", rev: "HEAD" },
      head: { kind: "worktree" },
    }),
  );
  await vi.waitFor(() => expect(mock.sent).toHaveLength(2));
  for (const [index, frame] of [...mock.sent].entries()) {
    const request = parseSentFrame(frame);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "diff.subscribe.response",
        payload: {
          subscriptionId: `diff-sub-${index}`,
          slot: index + 1,
          error: null,
          requestId: request.requestId,
        },
      }),
    );
  }
  expect(subscriptions.map((subscription) => subscription.subscriptionId)).toEqual([
    "diff-sub-0",
    "diff-sub-1",
  ]);

  // The host runtime releases its handlers and closes the previous client without waiting.
  const releases = subscriptions.map((subscription) =>
    subscription.release().catch(() => undefined),
  );
  await vi.waitFor(() => expect(mock.sent).toHaveLength(4));

  const statuses: string[] = [];
  client.subscribeConnectionStatus((state) => statuses.push(state.status));
  statuses.length = 0;

  await client.close();
  await Promise.all(releases);
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(statuses).toEqual(["disposed"]);
  expect(client.lastError).toBeNull();
  expect(transportsCreated).toBe(1);
});

test("transitions out of connected synchronously when close() starts", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;
  expect(client.isConnected).toBe(true);

  const closePromise = client.close();

  // Synchronously — before awaiting close() — connectionState must no longer report "connected"
  // while the transport is already disposed.
  expect(client.isConnected).toBe(false);
  expect(client.getConnectionState()).toEqual({ status: "disposed" });

  const observed: string[] = [];
  client.subscribeConnectionStatus((state) => observed.push(state.status));
  expect(observed).toEqual(["disposed"]);

  await closePromise;
});

test("requests branch suggestions via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getBranchSuggestions(
    { cwd: "/tmp/project", query: "mai", limit: 5 },
    "req-branches",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("branch_suggestions_request");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.query).toBe("mai");
  expect(request.limit).toBe(5);
  expect(request.requestId).toBe("req-branches");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "branch_suggestions_response",
        payload: {
          branches: ["main"],
          error: null,
          requestId: "req-branches",
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    branches: ["main"],
    error: null,
    requestId: "req-branches",
  });
});

test("reads project config via correlated RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.readProjectConfig("/repo/app", "read-project-config-1");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "read_project_config_request",
    requestId: "read-project-config-1",
    repoRoot: "/repo/app",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "read_project_config_response",
      payload: {
        requestId: "read-project-config-1",
        repoRoot: "/repo/app",
        ok: true,
        config: { worktree: { setup: "npm install" } },
        revision: { mtimeMs: 10, size: 20 },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: "read-project-config-1",
    repoRoot: "/repo/app",
    ok: true,
    config: { worktree: { setup: "npm install" } },
    revision: { mtimeMs: 10, size: 20 },
  });
});

test("writes project config via correlated RPC and returns inline failures", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.writeProjectConfig({
    requestId: "write-project-config-1",
    repoRoot: "/repo/app",
    config: { worktree: { setup: ["npm install"] } },
    expectedRevision: { mtimeMs: 10, size: 20 },
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "write_project_config_request",
    requestId: "write-project-config-1",
    repoRoot: "/repo/app",
    config: { worktree: { setup: ["npm install"] } },
    expectedRevision: { mtimeMs: 10, size: 20 },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "write_project_config_response",
      payload: {
        requestId: "write-project-config-1",
        repoRoot: "/repo/app",
        ok: false,
        error: {
          code: "stale_project_config",
          currentRevision: { mtimeMs: 11, size: 21 },
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: "write-project-config-1",
    repoRoot: "/repo/app",
    ok: false,
    error: {
      code: "stale_project_config",
      currentRevision: { mtimeMs: 11, size: 21 },
    },
  });
});

test("requests directory suggestions via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getDirectorySuggestions(
    { query: "proj", limit: 10 },
    "req-directories",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("directory_suggestions_request");
  expect(request.query).toBe("proj");
  expect(request.limit).toBe(10);
  expect(request.requestId).toBe("req-directories");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "directory_suggestions_response",
        payload: {
          directories: ["/Users/test/projects/ren"],
          error: null,
          requestId: "req-directories",
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    directories: ["/Users/test/projects/ren"],
    error: null,
    requestId: "req-directories",
  });
});

test("fetches agents via RPC with filters, sort, and pagination", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchAgents({
    filter: { labels: { surface: "workspace" } },
    sort: [
      { key: "status_priority", direction: "asc" },
      { key: "created_at", direction: "desc" },
    ],
    page: { limit: 25, cursor: "cursor-1" },
    subscribe: {},
  });

  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("fetch_agents_request");
  expect(request.sort).toEqual([
    { key: "status_priority", direction: "asc" },
    { key: "created_at", direction: "desc" },
  ]);
  expect(request.page).toEqual({ limit: 25, cursor: "cursor-1" });
  expect(request.subscribe).toEqual({});

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "fetch_agents_response",
        payload: {
          requestId: request.requestId,
          subscriptionId: "sub-1",
          entries: [],
          pageInfo: {
            nextCursor: null,
            prevCursor: "cursor-1",
            hasMore: false,
          },
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: request.requestId,
    subscriptionId: "sub-1",
    subscription: expect.objectContaining({
      subscriptionId: "sub-1",
      release: expect.any(Function),
    }),
    entries: [],
    pageInfo: {
      nextCursor: null,
      prevCursor: "cursor-1",
      hasMore: false,
    },
  });
});

test("detaches an agent through the namespaced detach RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.detachAgent("child-agent");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "agent.detach.request",
    agentId: "child-agent",
  });
  expect(typeof request.requestId).toBe("string");

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.detach.response",
      payload: {
        requestId: request.requestId,
        agentId: "child-agent",
        accepted: true,
        error: null,
      },
    }),
  );

  await expect(promise).resolves.toBeUndefined();
});

test("sends active-scoped fetch_agents_request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchAgents({
    scope: "active",
    page: { limit: 50 },
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "fetch_agents_request",
    scope: "active",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "fetch_agents_response",
        payload: {
          requestId: request.requestId,
          entries: [],
          pageInfo: {
            nextCursor: null,
            prevCursor: null,
            hasMore: false,
          },
        },
      },
    }),
  );

  await expect(promise).resolves.toMatchObject({
    requestId: request.requestId,
    entries: [],
  });
});

test("fetches paginated agent history separately from active agents", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchAgentHistory({
    page: { limit: 25, cursor: "cursor-1" },
    sort: [{ key: "updated_at", direction: "desc" }],
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("fetch_agent_history_request");
  expect(request.page).toEqual({ limit: 25, cursor: "cursor-1" });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "fetch_agent_history_response",
        payload: {
          requestId: request.requestId,
          entries: [],
          pageInfo: {
            nextCursor: null,
            prevCursor: "cursor-1",
            hasMore: false,
          },
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: request.requestId,
    entries: [],
    pageInfo: {
      nextCursor: null,
      prevCursor: "cursor-1",
      hasMore: false,
    },
  });
});

test("fetches scoped recent provider sessions", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchRecentProviderSessions({
    cwd: "/tmp/repo",
    providers: ["my-claude"],
    since: "2026-04-30T00:00:00.000Z",
    limit: 25,
    query: "invoice",
  });

  expect(mock.sent).toHaveLength(1);
  const request = JSON.parse(String(mock.sent[0])) as {
    type: "session";
    message: {
      type: "fetch_recent_provider_sessions_request";
      requestId: string;
      cwd?: string;
      providers?: string[];
      since?: string;
      limit?: number;
      query?: string;
    };
  };
  expect(request.message).toMatchObject({
    type: "fetch_recent_provider_sessions_request",
    cwd: "/tmp/repo",
    providers: ["my-claude"],
    since: "2026-04-30T00:00:00.000Z",
    limit: 25,
    query: "invoice",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "fetch_recent_provider_sessions_response",
        payload: {
          requestId: request.message.requestId,
          entries: [
            {
              providerId: "codex",
              providerLabel: "Codex",
              providerHandleId: "thread-1",
              cwd: "/tmp/repo",
              title: "Import me",
              firstPromptPreview: "first prompt",
              lastPromptPreview: "last prompt",
              lastActivityAt: "2026-04-30T12:34:56.000Z",
            },
          ],
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: request.message.requestId,
    entries: [
      {
        providerId: "codex",
        providerLabel: "Codex",
        providerHandleId: "thread-1",
        cwd: "/tmp/repo",
        title: "Import me",
        firstPromptPreview: "first prompt",
        lastPromptPreview: "last prompt",
        lastActivityAt: "2026-04-30T12:34:56.000Z",
      },
    ],
  });
});

test.each([
  {
    scenario: "successful rows after the default RPC deadline",
    delayMs: 61_000,
    payload: {
      requestId: "recent-listing-deadline",
      entries: [
        {
          providerId: "slow-acp",
          providerLabel: "Slow ACP",
          providerHandleId: "slow-session",
          cwd: "/tmp/import-listing",
          title: "Slow provider session",
          firstPromptPreview: null,
          lastPromptPreview: null,
          lastActivityAt: "2026-04-30T12:34:56.000Z",
        },
      ],
    },
  },
  {
    scenario: "the server's provider timeout after ninety seconds",
    delayMs: 90_001,
    payload: {
      requestId: "recent-listing-deadline",
      entries: [],
      providerErrors: [
        {
          provider: "slow-acp",
          message: "Timed out listing importable sessions for provider 'slow-acp' after 90000ms",
        },
      ],
    },
  },
])("recent provider listing receives $scenario", async ({ delayMs, payload }) => {
  useHeartbeatClock();
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_import_listing_deadline",
    reconnect: { enabled: false },
    transportFactory: () => transport.transport,
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen();
  await connected;

  const outcome = client
    .fetchRecentProviderSessions({
      requestId: "recent-listing-deadline",
      providers: ["slow-acp"],
      limit: 1,
    })
    .then(
      (response) => ({ status: "success", response }),
      (error: unknown) => ({ status: "error", error }),
    );

  await vi.advanceTimersByTimeAsync(delayMs);
  transport.triggerMessage(
    wrapSessionMessage({ type: "fetch_recent_provider_sessions_response", payload }),
  );

  expect(await outcome).toEqual({ status: "success", response: payload });
  expect(client.isConnected).toBe(true);
});

test("recent provider listing still expires when the daemon never answers", async () => {
  useHeartbeatClock();
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_import_listing_no_response",
    reconnect: { enabled: false },
    transportFactory: () => transport.transport,
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen();
  await connected;

  const errors: unknown[] = [];
  const listing = client
    .fetchRecentProviderSessions({ providers: ["slow-acp"] })
    .catch((error: unknown) => {
      errors.push(error);
    });

  await vi.advanceTimersByTimeAsync(90_001);
  expect(errors).toEqual([]);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(errors).toEqual([
    expect.objectContaining({
      name: "DaemonConnectionError",
      code: "DAEMON_REQUEST_TIMEOUT",
    }),
  ]);
  await listing;
  expect(client.isConnected).toBe(true);
});

test("imports an agent by provider handle id", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.importAgent({
    providerId: "custom-codex",
    providerHandleId: "thread-1",
    cwd: "/tmp/repo",
  });

  expect(mock.sent).toHaveLength(1);
  const request = JSON.parse(String(mock.sent[0])) as {
    type: "session";
    message: {
      type: "import_agent_request";
      requestId: string;
      providerId?: string;
      providerHandleId?: string;
      cwd?: string;
    };
  };
  expect(request.message).toMatchObject({
    type: "import_agent_request",
    providerId: "custom-codex",
    providerHandleId: "thread-1",
    cwd: "/tmp/repo",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "status",
      payload: {
        status: "agent_resumed",
        requestId: request.message.requestId,
        agentId: "agent-1",
        timelineSize: 0,
        agent: {
          id: "agent-1",
          provider: "custom-codex",
          cwd: "/tmp/repo",
          model: null,
          features: [],
          thinkingOptionId: null,
          effectiveThinkingOptionId: null,
          createdAt: "2026-04-30T00:00:00.000Z",
          updatedAt: "2026-04-30T00:00:00.000Z",
          lastUserMessageAt: null,
          status: "idle",
          capabilities: {
            supportsStreaming: false,
            supportsSessionPersistence: false,
            supportsDynamicModes: false,
            supportsMcpServers: false,
            supportsReasoningStream: false,
            supportsToolInvocations: false,
          },
          currentModeId: null,
          availableModes: [],
          pendingPermissions: [],
          persistence: {
            provider: "custom-codex",
            sessionId: "thread-1",
            nativeHandle: "thread-1",
          },
          title: null,
          labels: {},
          requiresAttention: false,
          attentionReason: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toMatchObject({
    id: "agent-1",
    provider: "custom-codex",
  });
});

test("uses server-provided dictation finish timeout budget", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const finishPromise = client.finishDictationStream("dict-1", 0);
  const finishError = finishPromise.then(
    () => null,
    (error) => error,
  );

  expect(mock.sent).toHaveLength(1);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_finish_accepted",
      payload: {
        dictationId: "dict-1",
        timeoutMs: 100,
      },
    }),
  );

  await vi.advanceTimersByTimeAsync(5_101);
  const error = await finishError;
  expect(error).toBeInstanceOf(DictationStreamError);
  if (error instanceof DictationStreamError) {
    expect(error.retryable).toBe(true);
    expect(error.message).toContain("Timeout waiting for dictation finalization (5100ms)");
  }

  vi.useRealTimers();
});

test.each([
  { label: "custom timeoutMs", options: { timeoutMs: 250 }, expectedMs: 250 },
  { label: "default 30000ms timeout", options: undefined, expectedMs: 30_000 },
])(
  "startDictationStream enforces $label and rejects with retryable DictationStreamError",
  async ({ options, expectedMs }) => {
    useHeartbeatClock();
    try {
      const { client } = await connectTestClient("clsk_unit_test");

      let settled = false;
      const startPromise = options
        ? client.startDictationStream("dict-timeout", "pcm", options)
        : client.startDictationStream("dict-timeout", "pcm");
      const startError = startPromise.then(
        () => {
          settled = true;
          return null;
        },
        (error) => {
          settled = true;
          return error;
        },
      );

      await vi.advanceTimersByTimeAsync(expectedMs - 1);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      const error = await startError;
      expect(error).toBeInstanceOf(DictationStreamError);
      expect(error).toMatchObject({
        retryable: true,
        cause: expect.any(DaemonConnectionError),
      });
    } finally {
      vi.useRealTimers();
    }
  },
);

test("startDictationStream preserves dictation_stream_error metadata", async () => {
  const { mock, client } = await connectTestClient("clsk_unit_test");

  const nonRetryablePromise = client.startDictationStream("dict-err-1", "pcm");
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_error",
      payload: {
        dictationId: "dict-err-1",
        error: "Missing STT model",
        retryable: false,
        reasonCode: "model_missing",
        missingModelIds: ["sherpa-en"],
      },
    }),
  );

  const nonRetryable = await nonRetryablePromise.then(
    () => null,
    (error) => error,
  );
  expect(nonRetryable).toBeInstanceOf(DictationStreamError);
  expect(nonRetryable).toMatchObject({
    name: "DictationStreamError",
    message: "Missing STT model",
    retryable: false,
    reasonCode: "model_missing",
    missingModelIds: ["sherpa-en"],
  });

  const retryablePromise = client.startDictationStream("dict-err-2", "pcm");
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_error",
      payload: {
        dictationId: "dict-err-2",
        error: "STT warming up",
        retryable: true,
      },
    }),
  );

  const retryable = await retryablePromise.then(
    () => null,
    (error) => error,
  );
  expect(retryable).toBeInstanceOf(DictationStreamError);
  expect(retryable).toMatchObject({
    message: "STT warming up",
    retryable: true,
  });
  expect((retryable as DictationStreamError).reasonCode).toBeUndefined();
  expect((retryable as DictationStreamError).missingModelIds).toBeUndefined();
});

test("startDictationStream rejects with retryable DictationStreamError on disconnect", async () => {
  const offlineMock = createMockTransport();
  const offlineClient = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test_offline",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => offlineMock.transport,
  });
  clients.push(offlineClient);

  const alreadyOfflineError = await offlineClient.startDictationStream("dict-offline", "pcm").then(
    () => null,
    (error) => error,
  );
  expect(alreadyOfflineError).toBeInstanceOf(DictationStreamError);
  expect(alreadyOfflineError).toMatchObject({ retryable: true });

  const { mock, client } = await connectTestClient("clsk_unit_test");
  const startPromise = client.startDictationStream("dict-drop", "pcm");
  mock.triggerClose({ code: 1006, reason: "network lost" });

  const dropError = await startPromise.then(
    () => null,
    (error) => error,
  );
  expect(dropError).toBeInstanceOf(DictationStreamError);
  expect(dropError).toMatchObject({
    retryable: true,
    cause: expect.any(DaemonConnectionError),
  });
});

test("sendDictationStreamChunk surfaces async send rejections and sync disconnects", async () => {
  const mock = createMockTransport();
  const baseSend = mock.transport.send;
  let rejectNext = false;
  mock.transport.send = (frame) => {
    if (rejectNext) {
      rejectNext = false;
      return Promise.reject(new Error("chunk write failed"));
    }
    return baseSend(frame);
  };

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  // Sync throw preserves existing DictationStreamSender try/catch handling until T3.
  expect(() => client.sendDictationStreamChunk("dict-chunk", 0, "AQID", "pcm")).toThrow(
    DaemonConnectionError,
  );

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  rejectNext = true;
  const chunkPromise = client.sendDictationStreamChunk("dict-chunk", 0, "AQID", "pcm");
  expect(chunkPromise).toBeInstanceOf(Promise);
  await expect(chunkPromise).rejects.toThrow("chunk write failed");
});

test("finishDictationStream preserves dictation_stream_error metadata before and after accept", async () => {
  const { mock, client } = await connectTestClient("clsk_unit_test");

  const beforeAcceptPromise = client.finishDictationStream("dict-fin-1", 0);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_error",
      payload: {
        dictationId: "dict-fin-1",
        error: "Missing STT model",
        retryable: false,
        reasonCode: "model_missing",
        missingModelIds: ["sherpa-en"],
      },
    }),
  );

  const beforeAccept = await beforeAcceptPromise.then(
    () => null,
    (error) => error,
  );
  expect(beforeAccept).toBeInstanceOf(DictationStreamError);
  expect(beforeAccept).toMatchObject({
    message: "Missing STT model",
    retryable: false,
    reasonCode: "model_missing",
    missingModelIds: ["sherpa-en"],
  });

  const afterAcceptPromise = client.finishDictationStream("dict-fin-2", 1);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_finish_accepted",
      payload: {
        dictationId: "dict-fin-2",
        timeoutMs: 1000,
      },
    }),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_error",
      payload: {
        dictationId: "dict-fin-2",
        error: "Temporary decoder error",
        retryable: true,
        reasonCode: "decoder_busy",
      },
    }),
  );

  const afterAccept = await afterAcceptPromise.then(
    () => null,
    (error) => error,
  );
  expect(afterAccept).toBeInstanceOf(DictationStreamError);
  expect(afterAccept).toMatchObject({
    message: "Temporary decoder error",
    retryable: true,
    reasonCode: "decoder_busy",
  });
  expect((afterAccept as DictationStreamError).missingModelIds).toBeUndefined();
});

test("finishDictationStream falls back to final wait after finish acceptance times out", async () => {
  useHeartbeatClock();
  try {
    const { mock, client } = await connectTestClient("clsk_unit_test");

    const finishPromise = client.finishDictationStream("dict-fin-fallback", 1);
    await vi.advanceTimersByTimeAsync(60_000);

    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_final",
        payload: {
          dictationId: "dict-fin-fallback",
          text: "late hello",
        },
      }),
    );

    await expect(finishPromise).resolves.toEqual({
      dictationId: "dict-fin-fallback",
      text: "late hello",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("finishDictationStream rejects with retryable DictationStreamError on disconnect", async () => {
  const offlineMock = createMockTransport();
  const offlineClient = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test_offline",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => offlineMock.transport,
  });
  clients.push(offlineClient);

  const offlineError = await offlineClient.finishDictationStream("dict-fin-offline", 0).then(
    () => null,
    (error) => error,
  );
  expect(offlineError).toBeInstanceOf(DictationStreamError);
  expect(offlineError).toMatchObject({ retryable: true });

  const { mock, client } = await connectTestClient("clsk_unit_test");
  const beforeAcceptPromise = client.finishDictationStream("dict-fin-drop-1", 0);
  mock.triggerClose({ code: 1006, reason: "network lost" });

  const beforeAcceptError = await beforeAcceptPromise.then(
    () => null,
    (error) => error,
  );
  expect(beforeAcceptError).toBeInstanceOf(DictationStreamError);
  expect(beforeAcceptError).toMatchObject({
    retryable: true,
    cause: expect.any(DaemonConnectionError),
  });

  const { mock: reconnectMock, client: client2 } = await connectTestClient("clsk_unit_test_2");
  const afterAcceptPromise = client2.finishDictationStream("dict-fin-drop-2", 0);
  reconnectMock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_finish_accepted",
      payload: {
        dictationId: "dict-fin-drop-2",
        timeoutMs: 1000,
      },
    }),
  );
  reconnectMock.triggerClose({ code: 1006, reason: "network lost" });

  const afterAcceptError = await afterAcceptPromise.then(
    () => null,
    (error) => error,
  );
  expect(afterAcceptError).toBeInstanceOf(DictationStreamError);
  expect(afterAcceptError).toMatchObject({
    retryable: true,
    cause: expect.any(DaemonConnectionError),
  });
});

test("resolves dictation finish when final arrives after finish accepted", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const finishPromise = client.finishDictationStream("dict-2", 1);
  expect(mock.sent).toHaveLength(1);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_finish_accepted",
      payload: {
        dictationId: "dict-2",
        timeoutMs: 1000,
      },
    }),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation_stream_final",
      payload: {
        dictationId: "dict-2",
        text: "hello",
      },
    }),
  );

  await expect(finishPromise).resolves.toEqual({
    dictationId: "dict-2",
    text: "hello",
  });
});

test("finishDictationStream resets inactivity timeout on ack and partial for matching dictationId", async () => {
  useHeartbeatClock();
  try {
    const { mock, client } = await connectTestClient("clsk_unit_test");

    const finishPromise = client.finishDictationStream("dict-progress", 10);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_finish_accepted",
        payload: {
          dictationId: "dict-progress",
          timeoutMs: 1_000, // 1000 + 5000 grace = 6000ms inactivity window
        },
      }),
    );

    // Advance 5_000ms (< 6_000ms) and send ack for matching dictationId -> resets window
    await vi.advanceTimersByTimeAsync(5_000);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_ack",
        payload: { dictationId: "dict-progress", ackSeq: 5 },
      }),
    );

    // Advance another 5_000ms (10s total > 6s initial window) and send partial -> resets window
    await vi.advanceTimersByTimeAsync(5_000);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_partial",
        payload: { dictationId: "dict-progress", text: "first segment" },
      }),
    );

    // Advance another 5_000ms (15s total > 6s) and deliver final transcript
    await vi.advanceTimersByTimeAsync(5_000);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_final",
        payload: { dictationId: "dict-progress", text: "first segment second segment" },
      }),
    );

    await expect(finishPromise).resolves.toEqual({
      dictationId: "dict-progress",
      text: "first segment second segment",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("finishDictationStream ignores progress for other dictationIds and enforces hard ceiling", async () => {
  useHeartbeatClock();
  try {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test_ceiling",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      livenessHeartbeat: false,
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connectPromise = client.connect();
    mock.triggerOpen();
    await connectPromise;

    // 1. Progress for a different dictationId must not extend our inactivity timeout
    const finishOther = client.finishDictationStream("dict-a", 1);
    const finishOtherErr = finishOther.then(
      () => null,
      (error) => error,
    );
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_finish_accepted",
        payload: { dictationId: "dict-a", timeoutMs: 100 }, // 5_100ms inactivity window
      }),
    );

    await vi.advanceTimersByTimeAsync(3_000);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_partial",
        payload: { dictationId: "dict-other", text: "unrelated" },
      }),
    );
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_ack",
        payload: { dictationId: "dict-other", ackSeq: 1 },
      }),
    );

    await vi.advanceTimersByTimeAsync(2_101);
    const otherErr = await finishOtherErr;
    expect(otherErr).toBeInstanceOf(DictationStreamError);
    expect(otherErr).toMatchObject({
      retryable: true,
      message: "Timeout waiting for dictation finalization (5100ms)",
    });

    // 2. Continuous progress for matching dictationId stays alive past 5 minutes and stops at 30-minute hard ceiling
    const finishCeiling = client.finishDictationStream("dict-ceiling", 1);
    const finishCeilingErr = finishCeiling.then(
      () => null,
      (error) => error,
    );
    mock.triggerMessage(
      wrapSessionMessage({
        type: "dictation_stream_finish_accepted",
        payload: { dictationId: "dict-ceiling", timeoutMs: 60_000 }, // 65_000ms inactivity window
      }),
    );

    let settled = false;
    void finishCeilingErr.then(() => {
      settled = true;
      return undefined;
    });

    for (let minute = 1; minute <= 29; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      mock.triggerMessage(
        wrapSessionMessage({
          type: "dictation_stream_partial",
          payload: { dictationId: "dict-ceiling", text: `seg ${minute}` },
        }),
      );
    }
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).toBe(false);

    // 30-minute hard ceiling fires at 1_800_000ms even with progress arriving every 60s
    await vi.advanceTimersByTimeAsync(1);

    const ceilingErr = await finishCeilingErr;
    expect(ceilingErr).toBeInstanceOf(DictationStreamError);
    expect(ceilingErr).toMatchObject({
      retryable: true,
      message: "Timeout waiting for dictation finalization (1800000ms)",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("cancels waiters when send fails (no leaked timeouts)", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();
  let sendCount = 0;

  const transportFactory = () => ({
    ...mock.transport,
    send: () => {
      sendCount += 1;
      if (sendCount > 1) {
        throw new Error("boom");
      }
    },
  });

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getCheckoutStatus("/tmp/project");
  await expect(promise).rejects.toThrow("boom");

  // Ensure we didn't leave a waiter behind that will reject later.
  const internal = client as unknown as { waiters: Set<unknown> };
  expect(internal.waiters.size).toBe(0);

  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
});

test("requests provider snapshots conditionally and expands the compact response", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_provider_snapshot_test",
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getProvidersSnapshot({
    cwd: "/repo",
    ifNoneMatch: "previous-hash",
    knownHashes: ["previous-hash", "another-directory-hash"],
  });
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "get_providers_snapshot_request",
    cwd: "/repo",
    ifNoneMatch: "previous-hash",
    knownHashes: ["previous-hash", "another-directory-hash"],
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "get_providers_snapshot_response",
      payload: {
        entries: [],
        compactSnapshot: {
          entries: [
            {
              provider: "pi",
              status: "ready",
              enabled: true,
              models: [
                { id: "model-a", label: "Model A", thinkingSet: 0 },
                { id: "model-b", label: "Model B", thinkingSet: 0 },
              ],
            },
          ],
          thinkingSets: [
            {
              options: [{ id: "high", label: "High", isDefault: true }],
              defaultOptionId: "high",
            },
          ],
        },
        snapshotHash: "next-hash",
        generatedAt: "2026-08-04T00:00:00.000Z",
        requestId: request.requestId,
      },
    }),
  );

  const response = await promise;
  expect(response.entries[0]?.models).toEqual([
    {
      provider: "pi",
      id: "model-a",
      label: "Model A",
      thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
      defaultThinkingOptionId: "high",
    },
    {
      provider: "pi",
      id: "model-b",
      label: "Model B",
      thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
      defaultThinkingOptionId: "high",
    },
  ]);
  expect(response.entries[0]?.models?.[0]?.thinkingOptions).toBe(
    response.entries[0]?.models?.[1]?.thinkingOptions,
  );
});

test("lists commands with draft config via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands({
    agentId: "__new_agent__",
    draftConfig: {
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "bypassPermissions",
      model: "gpt-5",
      thinkingOptionId: "off",
    },
  });
  expect(mock.sent).toHaveLength(1);

  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("list_commands_request");
  expect(request.agentId).toBe("__new_agent__");
  expect(request.draftConfig).toEqual({
    provider: "codex",
    cwd: "/tmp/project",
    modeId: "bypassPermissions",
    model: "gpt-5",
    thinkingOptionId: "off",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "list_commands_response",
        payload: {
          agentId: "__new_agent__",
          commands: [{ name: "help", description: "Show help", argumentHint: "" }],
          error: null,
          requestId: request.requestId,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "__new_agent__",
    commands: [{ name: "help", description: "Show help", argumentHint: "" }],
    error: null,
    requestId: request.requestId,
  });
});

test("lists commands with explicit requestId via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands({
    agentId: "agent-1",
    requestId: "req-commands",
  });
  expect(mock.sent).toHaveLength(1);

  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("list_commands_request");
  expect(request.agentId).toBe("agent-1");
  expect(request.requestId).toBe("req-commands");
  expect(request.draftConfig).toBeUndefined();

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "list_commands_response",
        payload: {
          agentId: "agent-1",
          commands: [],
          error: null,
          requestId: "req-commands",
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "agent-1",
    commands: [],
    error: null,
    requestId: "req-commands",
  });
});

test("preserves legacy listCommands id overload", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands("agent-1", "req-commands-legacy");

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "list_commands_request",
    requestId: "req-commands-legacy",
    agentId: "agent-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "list_commands_response",
      payload: {
        agentId: "agent-1",
        commands: [],
        error: null,
        requestId: "req-commands-legacy",
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "agent-1",
    commands: [],
    error: null,
    requestId: "req-commands-legacy",
  });
});

test("preserves legacy listCommands options overload", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands("__new_agent__", {
    requestId: "req-commands-draft-legacy",
    draftConfig: {
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "bypassPermissions",
      model: "gpt-5",
      thinkingOptionId: "off",
    },
  });

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "list_commands_request",
    requestId: "req-commands-draft-legacy",
    agentId: "__new_agent__",
    draftConfig: {
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "bypassPermissions",
      model: "gpt-5",
      thinkingOptionId: "off",
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "list_commands_response",
      payload: {
        agentId: "__new_agent__",
        commands: [{ name: "help", description: "Show help", argumentHint: "" }],
        error: null,
        requestId: "req-commands-draft-legacy",
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "__new_agent__",
    commands: [{ name: "help", description: "Show help", argumentHint: "" }],
    error: null,
    requestId: "req-commands-draft-legacy",
  });
});

test.each([
  ["Uint8Array", (bytes: Uint8Array) => bytes],
  ["ArrayBuffer", (bytes: Uint8Array) => new Uint8Array(bytes).buffer],
  // A relay peer without binary ciphertext decodes a UTF-8-valid binary frame to text.
  ["string", (bytes: Uint8Array) => new TextDecoder().decode(bytes)],
])("emits output events from a terminal frame delivered as %s", async (_kind, deliver) => {
  const { client, mock } = await connectTestClient("clsk_unit_test");

  const seen: string[] = [];
  const subscription = client.observeTerminal(
    "term-1",
    (event) => {
      if (event.type !== "output") {
        return;
      }
      seen.push(new TextDecoder().decode(event.data));
    },
    { requestId: "sub-1" },
  );
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscribe_terminal_request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscribe_terminal_response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 11,
        error: null,
        requestId: "sub-1",
      },
    }),
  );
  await subscription.ready;

  mock.triggerMessage(
    deliver(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Output,
        slot: 11,
        payload: "hello 界🙂",
      }),
    ),
  );

  expect(seen).toEqual(["hello 界🙂"]);
  expect(mock.sent).toHaveLength(1);
});

function emptyAgentsResponse(requestId: string): string {
  return wrapSessionMessage({
    type: "fetch_agents_response",
    payload: {
      requestId,
      entries: [],
      pageInfo: { nextCursor: "界🙂", prevCursor: null, hasMore: false },
    },
  });
}

test("parses a JSON text frame without encoding it to bytes", async () => {
  const { client, mock } = await connectTestClient("clsk_unit_test");
  const response = client.fetchAgents({ requestId: "text-frame", scope: "active" });
  const frame = emptyAgentsResponse("text-frame");

  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  onTestFinished(() => encode.mockRestore());
  mock.triggerMessage(frame);

  expect(encode.mock.calls.map(([input]) => input)).not.toContain(frame);
  await expect(response).resolves.toMatchObject({ pageInfo: { nextCursor: "界🙂" } });
});

test.each([
  ["Uint8Array", (bytes: Uint8Array) => bytes],
  ["ArrayBuffer", (bytes: Uint8Array) => new Uint8Array(bytes).buffer],
])("parses a JSON frame delivered as %s", async (_kind, deliver) => {
  const { client, mock } = await connectTestClient("clsk_unit_test");
  const response = client.fetchAgents({ requestId: "binary-json", scope: "active" });

  mock.triggerMessage(deliver(new TextEncoder().encode(emptyAgentsResponse("binary-json"))));

  await expect(response).resolves.toMatchObject({ pageInfo: { nextCursor: "界🙂" } });
});

test.each([5, 500, 10000])(
  "preserves explicit %s history demand on an old ANSI host and normalizes restore",
  async (history) => {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen();
    await connectPromise;

    const events: unknown[] = [];
    const replayEvents: unknown[] = [];
    const subscription = client.observeTerminal(
      "term-1",
      (event) => {
        if (event.type === "replay") replayEvents.push(event.replay);
        events.push(event);
      },
      {
        requestId: "sub-2",
        restore: { mode: "visible-snapshot", scrollbackLines: history },
      },
    );
    await vi.waitFor(() =>
      expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscribe_terminal_request"),
    );
    expect(parseSentFrame(mock.sent.at(-1)).restore).toEqual({
      mode: "visible-snapshot",
      scrollbackLines: history,
    });
    mock.triggerMessage(
      wrapSessionMessage({
        type: "subscribe_terminal_response",
        payload: {
          subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
          terminalId: "term-1",
          slot: 12,
          error: null,
          requestId: "sub-2",
        },
      }),
    );
    await subscription.ready;

    const state = {
      rows: 1,
      cols: 5,
      grid: [[{ char: "h" }, { char: "e" }, { char: "l" }, { char: "l" }, { char: "o" }]],
      scrollback: [],
      cursor: { row: 0, col: 5 },
    };
    mock.triggerMessage(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Snapshot,
        slot: 12,
        payload: encodeTerminalSnapshotPayload(state),
      }),
    );

    expect(events).toEqual([]);
    const data = new TextEncoder().encode("\x1b[31mold ANSI host界🙂");
    mock.triggerMessage(
      encodeTerminalStreamFrame({ opcode: TerminalStreamOpcode.Restore, slot: 12, payload: data }),
    );
    expect(replayEvents).toEqual([{ type: "begin" }, { type: "data", data }, { type: "end" }]);
  },
);

test("sends explicit terminal input and resize commands", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const subscription = client.observeTerminal("term-1", () => {}, { requestId: "sub-3" });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscribe_terminal_request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscribe_terminal_response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 13,
        error: null,
        requestId: "sub-3",
      },
    }),
  );
  await subscription.ready;
  mock.sent.length = 0;

  client.sendTerminalInput("term-1", {
    type: "input",
    data: "echo hello\r",
  });
  client.sendTerminalInput("term-1", {
    type: "resize",
    rows: 24,
    cols: 80,
    intent: "update",
  });

  expect(mock.sent.map(parseSentFrame)).toEqual([
    {
      type: "terminal_input",
      terminalId: "term-1",
      message: { type: "input", data: "echo hello\r" },
    },
    {
      type: "terminal_input",
      terminalId: "term-1",
      message: { type: "resize", rows: 24, cols: 80, intent: "update" },
    },
  ]);
});

test("routes concurrent terminal stream frames by slot", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const seen: string[] = [];
  const recordOutput = (event: { type: string; terminalId: string; data?: Uint8Array }) => {
    if (event.type !== "output" || !event.data) {
      return;
    }
    seen.push(`${event.terminalId}:${new TextDecoder().decode(event.data)}`);
  };

  const firstSubscription = client.observeTerminal("term-1", recordOutput, {
    requestId: "sub-multi-1",
  });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscribe_terminal_request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscribe_terminal_response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 21,
        error: null,
        requestId: "sub-multi-1",
      },
    }),
  );
  await firstSubscription.ready;

  const secondSubscription = client.observeTerminal("term-2", recordOutput, {
    requestId: "sub-multi-2",
  });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscribe_terminal_request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscribe_terminal_response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-2",
        slot: 22,
        error: null,
        requestId: "sub-multi-2",
      },
    }),
  );
  await secondSubscription.ready;
  mock.sent.length = 0;

  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 22,
      payload: new TextEncoder().encode("beta"),
    }),
  );
  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 21,
      payload: new TextEncoder().encode("alpha"),
    }),
  );

  client.sendTerminalInput("term-2", {
    type: "input",
    data: "echo beta\r",
  });
  client.sendTerminalInput("term-1", {
    type: "resize",
    rows: 10,
    cols: 20,
  });

  expect(seen).toEqual(["term-2:beta", "term-1:alpha"]);
  expect(mock.sent.map(parseSentFrame)).toEqual([
    {
      type: "terminal_input",
      terminalId: "term-2",
      message: { type: "input", data: "echo beta\r" },
    },
    {
      type: "terminal_input",
      terminalId: "term-1",
      message: { type: "resize", rows: 10, cols: 20 },
    },
  ]);
});

test("ignores terminal stream frames after terminal_stream_exit", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const seen: string[] = [];
  const subscription = client.observeTerminal(
    "term-1",
    (event) => {
      if (event.type !== "output") {
        return;
      }
      seen.push(new TextDecoder().decode(event.data));
    },
    { requestId: "sub-4" },
  );
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscribe_terminal_request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscribe_terminal_response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 14,
        error: null,
        requestId: "sub-4",
      },
    }),
  );
  await subscription.ready;

  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 14,
      payload: new TextEncoder().encode("before-exit"),
    }),
  );
  expect(seen).toEqual(["before-exit"]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal_stream_exit",
      payload: {
        subscriptionId: "server-sub-4",
        terminalId: "term-1",
      },
    }),
  );

  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 14,
      payload: new TextEncoder().encode("after-exit"),
    }),
  );

  expect(seen).toEqual(["before-exit"]);
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscription.release.request"),
  );
  const release = parseSentFrame(mock.sent.at(-1));
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscription.release.response",
      payload: {
        requestId: release.requestId,
        subscriptionId: "server-sub-4",
        released: true,
      },
    }),
  );
  await Promise.resolve();
});

test("parses canonical agent_stream tool_call payloads without crashing", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const received: unknown[] = [];
  const unsubscribe = client.on("agent_stream", (msg) => {
    received.push(msg);
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent_stream",
      payload: {
        agentId: "agent_cli",
        timestamp: "2026-02-08T20:20:00.000Z",
        event: {
          type: "timeline",
          provider: "codex",
          item: {
            type: "tool_call",
            callId: "call_cli_stream",
            name: "shell",
            status: "running",
            detail: {
              type: "shell",
              command: "pwd",
            },
            error: null,
          },
        },
      },
    }),
  );

  unsubscribe();

  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({
    payload: {
      event: {
        item: {
          status: "running",
          error: null,
          detail: { type: "shell" },
        },
      },
    },
  });
  expect(logger.warn).not.toHaveBeenCalled();
});

test.each([false, true])(
  "parses canonical timeline responses with chunking=%s",
  async (chunked) => {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen({ features: { ownedSubscriptions: true, binaryChunkingV1: chunked } });
    await connectPromise;

    const received: unknown[] = [];
    const unsubscribe = client.on("fetch_agent_timeline_response", (msg) => {
      received.push(msg);
    });

    const command = chunked ? "x".repeat(50 * 1024 * 1024) : "pwd";
    const sender = new FrameTransport({
      frameBytes: 24 * 1024 * 1024,
      send: (frame) => mock.triggerMessage(frame),
      deliver: () => {},
    });
    sender.enabled = chunked;
    await sender.send(
      wrapSessionMessage({
        type: "fetch_agent_timeline_response",
        payload: {
          requestId: "req-1",
          agentId: "agent_cli",
          agent: null,
          direction: "tail",
          projection: "projected",
          epoch: "epoch-1",
          reset: false,
          staleCursor: false,
          gap: false,
          window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
          startCursor: { epoch: "epoch-1", seq: 1 },
          endCursor: { epoch: "epoch-1", seq: 1 },
          hasOlder: false,
          hasNewer: false,
          entries: [
            {
              timestamp: "2026-02-08T20:20:00.000Z",
              provider: "codex",
              seqStart: 1,
              seqEnd: 1,
              sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
              collapsed: [],
              item: {
                type: "tool_call",
                callId: "call_cli_snapshot",
                name: "shell",
                status: "running",
                detail: {
                  type: "shell",
                  command,
                },
                error: null,
              },
            },
          ],
          error: null,
        },
      }),
    );

    unsubscribe();

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      payload: {
        entries: [
          {
            item: {
              type: "tool_call",
              status: "running",
              error: null,
              detail: { type: "shell", command },
            },
          },
        ],
      },
    });
    expect(logger.warn).not.toHaveBeenCalled();
  },
);

test("does not reject a request for an invalid correlated event", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { agentConfigApply: true } });
  await connectPromise;

  const response = client.setAgentOptions("agent-1", { sandbox_mode: "x" });
  const { requestId } = parseSentFrame(mock.sent[0]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.update",
      payload: { requestId, phase: "unknown" },
    }),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.config.apply.response",
      payload: { requestId, agentId: "agent-1", accepted: true, error: null },
    }),
  );

  await expect(response).resolves.toBeNull();
});

test("sends subscribe/unsubscribe terminals messages", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const observation = client.observeTerminals({ cwd: "/tmp/project" });
  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({ type: "subscribe_terminals_request", cwd: "/tmp/project" });
  expect(request.subscriptionId).toBeUndefined();
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminals_changed",
      payload: {
        requestId: request.requestId,
        subscriptionId: "server-terminals",
        cwd: "/tmp/project",
        terminals: [],
      },
    }),
  );
  const snapshot = vi.fn();
  const update = vi.fn();
  observation.subscribe({ snapshot, update });
  await observation.ready;
  const changed = {
    subscriptionId: "server-terminals",
    cwd: "/tmp/project",
    terminals: [{ id: "term-1", name: "Terminal", cwd: "/tmp/project" }],
  };
  mock.triggerMessage(wrapSessionMessage({ type: "terminals_changed", payload: changed }));
  expect(snapshot).toHaveBeenCalledWith(expect.objectContaining({ terminals: [] }));
  expect(update).toHaveBeenCalledWith(expect.objectContaining(changed));
  const release = observation.release();
  await vi.waitFor(() => expect(mock.sent).toHaveLength(2));
  const requestRelease = parseSentFrame(mock.sent[1]);
  expect(requestRelease).toMatchObject({
    type: "subscription.release.request",
    subscriptionId: "server-terminals",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscription.release.response",
      payload: {
        requestId: requestRelease.requestId,
        subscriptionId: "server-terminals",
        released: true,
      },
    }),
  );
  await release;
});

test("dispatches terminals_changed events to typed listeners", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const received: Array<{ cwd: string; names: string[] }> = [];
  const unsubscribe = client.on("terminals_changed", (message) => {
    received.push({
      cwd: message.payload.cwd,
      names: message.payload.terminals.map((terminal) => terminal.name),
    });
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminals_changed",
      payload: {
        cwd: "/tmp/project",
        terminals: [
          {
            id: "term-1",
            name: "Dev Server",
          },
        ],
      },
    }),
  );

  unsubscribe();

  expect(received).toEqual([
    {
      cwd: "/tmp/project",
      names: ["Dev Server"],
    },
  ]);
});

test("waitForFinish with timeout=0 omits timeoutMs and has no client deadline", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen();
    await connectPromise;

    const waitPromise = client.waitForFinish("agent-wait-zero-timeout", 0);

    expect(mock.sent).toHaveLength(1);
    const request = parseSentFrame(mock.sent[0]);
    expect(request.type).toBe("wait_for_finish_request");
    expect(request.agentId).toBe("agent-wait-zero-timeout");
    expect(request).not.toHaveProperty("timeoutMs");

    let settled: "pending" | "resolved" | "rejected" = "pending";
    void waitPromise.then(
      () => {
        settled = "resolved";
        return null;
      },
      () => {
        settled = "rejected";
        return null;
      },
    );

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(settled).toBe("pending");

    mock.triggerMessage(
      wrapSessionMessage({
        type: "wait_for_finish_response",
        payload: {
          requestId: request.requestId,
          status: "idle",
          final: null,
          error: null,
          lastMessage: null,
        },
      }),
    );

    await expect(waitPromise).resolves.toEqual({
      status: "idle",
      final: null,
      error: null,
      lastMessage: null,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("wire snapshot callers own expansion and receive hash references unchanged", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "wire-catalog",
    providerSnapshots: "wire",
    reconnect: { enabled: false },
    transportFactory: () => transport.transport,
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen({ preserveSent: true });
  await connected;
  expect(JSON.parse(assertStr(transport.sent[0])).capabilities.provider_snapshot_references).toBe(
    true,
  );
  const received: unknown[] = [];
  client.on("providers_snapshot_update", (message) => received.push(message.payload));
  const payload = {
    entries: [],
    snapshotHash: "content",
    fetchedAt: { codex: "2026-09-06T12:00:00.000Z" },
    generatedAt: "2026-09-06T12:00:00.000Z",
  };
  transport.triggerMessage(wrapSessionMessage({ type: "providers_snapshot_update", payload }));
  expect(received).toEqual([payload]);
  const request = client.getProvidersSnapshot();
  const sent = parseSentFrame(transport.sent.at(-1)!);
  const body = {
    ...payload,
    compactSnapshot: {
      entries: [
        {
          provider: "codex",
          enabled: true,
          status: "ready",
          models: [{ id: "astra", label: "Astra" }],
        },
      ],
      thinkingSets: [],
    },
    requestId: sent.requestId,
  };
  transport.triggerMessage(
    wrapSessionMessage({ type: "get_providers_snapshot_response", payload: body }),
  );
  expect(await request).toEqual(body);
});

test("creation lifecycle sends the keyed agent and initial prompt as one intent", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "creation-contract",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen({ features: {} });
  await connected;
  const creation = client.createAgent({
    idempotencyKey: "draft-one",
    provider: "codex",
    cwd: "/project",
    workspaceId: "wks_0123456789abcdef",
    initialPrompt: "Start once",
    clientMessageId: "first-message",
  });
  void creation.catch(() => undefined);
  const request = parseSentFrame(transport.sent[0]);
  expect(request).toMatchObject({
    type: "agent.create.request",
    idempotencyKey: "draft-one",
    initialPrompt: "Start once",
    clientMessageId: "first-message",
  });
  transport.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: { requestId: request.requestId, agent: null, error: "provider unavailable" },
    }),
  );
  await expect(creation).rejects.toThrow("provider unavailable");
  expect(transport.sent).toHaveLength(1);
});

test("creation lifecycle acknowledgement reaches the observer before the final response", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "creation-progress",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen({ features: {} });
  await connected;
  const phases: string[] = [];
  const creation = client.createAgent({
    provider: "codex",
    cwd: "/project",
    idempotencyKey: "observe-one",
    onEvent: (snapshot) => phases.push(snapshot.phase),
  });
  void creation.catch(() => undefined);
  const request = parseSentFrame(transport.sent[0]);
  transport.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.update",
      payload: {
        kind: "agent",
        idempotencyKey: "observe-one",
        revision: 0,
        phase: "accepted",
        workspaceId: null,
        agentId: "00000000-0000-4000-8000-000000000001",
        error: null,
      },
    }),
  );
  expect(phases).toEqual(["accepted"]);
  transport.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: { requestId: request.requestId, agent: null, error: "provider unavailable" },
    }),
  );
  await expect(creation).rejects.toThrow("provider unavailable");
});

test("creation reconnect observation uses connection-owned subscriptions and releases on completion", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "creation-reconnect",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const features = { ownedSubscriptions: true };
  const connect = client.connect();
  transport.triggerOpen({ features });
  await connect;
  const phases: string[] = [];
  const creation = client.createWorkspace({
    idempotencyKey: "reconnect-one",
    source: { kind: "directory", path: "/project" },
    onEvent: (snapshot) => phases.push(snapshot.phase),
  });
  void creation.catch(() => undefined);
  const snapshot = {
    kind: "workspace",
    idempotencyKey: "reconnect-one",
    phase: "accepted",
    revision: 0,
    workspaceId: "wks_0123456789abcdef",
    agentId: null,
    error: null,
  };
  for (const subscriptionId of ["first-connection", "second-connection"]) {
    transport.triggerClose();
    const reconnected = client.connect();
    transport.triggerOpen({ features });
    await reconnected;
    await expect.poll(() => transport.sent.length).toBe(1);
    const request = parseSentFrame(transport.sent[0]);
    expect(request).toMatchObject({
      type: "creation.subscribe.request",
      idempotencyKey: "reconnect-one",
    });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "creation.subscribe.response",
        payload: {
          requestId: request.requestId,
          subscriptionId,
          snapshot,
          error: null,
        },
      }),
    );
  }
  transport.triggerMessage(
    wrapSessionMessage({
      type: "workspace.create.update",
      payload: {
        ...snapshot,
        subscriptionId: "second-connection",
        revision: 1,
        phase: "failed",
        error: "Provisioning failed",
      },
    }),
  );
  expect(await creation).toMatchObject({ error: "Provisioning failed" });
  await expect.poll(() => transport.sent.length).toBe(2);
  const release = parseSentFrame(transport.sent.at(-1));
  expect(release).toMatchObject({
    type: "subscription.release.request",
    subscriptionId: "second-connection",
  });
  transport.triggerMessage(
    wrapSessionMessage({
      type: "subscription.release.response",
      payload: {
        requestId: release.requestId,
        subscriptionId: "second-connection",
      },
    }),
  );
  expect(phases).toEqual(["accepted", "failed"]);
});

test("uploadFile started while connecting waits for the connection and uploads", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "upload-while-connecting",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    suppressSendErrors: true,
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connection = client.connect();
  expect(client.getConnectionState().status).toBe("connecting");

  const upload = client.uploadFile({
    fileName: "notes.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("hello world"),
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId: "req-upload-connecting",
    chunkSize: 5,
  });
  void upload.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
  mock.triggerOpen();
  await connection;

  await vi.waitFor(() => {
    const frames = mock.sent
      .filter((frame) => typeof frame !== "string")
      .map(assertUint8Array)
      .map(decodeFileTransferFrame);
    expect(frames.map((frame) => frame.opcode)).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
      FileTransferOpcode.FileChunk,
      FileTransferOpcode.FileChunk,
      FileTransferOpcode.FileEnd,
    ]);
  });
  const requestIndex = mock.sent.findIndex(
    (frame) =>
      typeof frame === "string" && parseSentFrame(frame).requestId === "req-upload-connecting",
  );
  expect(parseSentFrame(mock.sent[requestIndex])).toMatchObject({ type: "file.upload.request" });
  expect(requestIndex).toBeLessThan(mock.sent.findIndex((frame) => typeof frame !== "string"));

  const file = {
    type: "uploaded_file" as const,
    id: "upload_req-upload-connecting",
    fileName: "notes.txt",
    mimeType: "text/plain",
    size: 11,
    path: "/tmp/ren-uploads/upload_req-upload-connecting/notes.txt",
  };
  mock.triggerMessage(
    wrapSessionMessage({
      type: "file.upload.response",
      payload: { requestId: "req-upload-connecting", file, error: null },
    }),
  );
  await expect(upload).resolves.toEqual({ requestId: "req-upload-connecting", file, error: null });
});

test("uploadFile stops sending chunks when the connection closes between sends", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "upload-interrupted",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connection = client.connect();
  mock.triggerOpen();
  await connection;
  const upload = client.uploadFile({
    fileName: "test.bin",
    mimeType: "application/octet-stream",
    bytes: new Uint8Array(1024 * 1024),
  });
  const rejection = expect(upload).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const beforeClose = mock.sent.length;
  mock.triggerClose();
  await rejection;
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(mock.sent).toHaveLength(beforeClose);
  expect(
    mock.sent
      .filter((frame) => typeof frame !== "string")
      .map(assertUint8Array)
      .map(decodeFileTransferFrame)
      .some((frame) => frame.opcode === FileTransferOpcode.FileEnd),
  ).toBe(false);
});

test("uploadFile outlives the 60s RPC deadline while chunks are still streaming", async () => {
  vi.useFakeTimers();
  try {
    const mock = createMockTransport();
    let releaseSecondChunk: (() => void) | null = null;
    const baseSend = mock.transport.send;
    let chunkCount = 0;
    mock.transport.send = (data) => {
      const result = baseSend(data);
      if (typeof data !== "string") {
        const frame = decodeFileTransferFrame(assertUint8Array(data));
        if (frame.opcode === FileTransferOpcode.FileChunk) {
          chunkCount += 1;
          if (chunkCount === 1) {
            return new Promise<void>((resolve) => {
              releaseSecondChunk = resolve;
            });
          }
        }
      }
      return result;
    };

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "upload-slow-uplink",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      livenessHeartbeat: false,
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connection = client.connect();
    mock.triggerOpen();
    await connection;

    const upload = client.uploadFile({
      fileName: "large.jpg",
      mimeType: "image/jpeg",
      bytes: new Uint8Array(10),
      chunkSize: 5,
      requestId: "req-slow-uplink",
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(releaseSecondChunk).not.toBeNull();

    // Exceed the 60s default session RPC timeout while the first chunk is still draining.
    await vi.advanceTimersByTimeAsync(75_000);
    releaseSecondChunk?.();
    await vi.advanceTimersByTimeAsync(10);

    const file = {
      type: "uploaded_file" as const,
      id: "upload_req-slow-uplink",
      fileName: "large.jpg",
      mimeType: "image/jpeg",
      size: 10,
      path: "/tmp/ren/uploads/upload_req-slow-uplink/large.jpg",
    };
    mock.triggerMessage(
      wrapSessionMessage({
        type: "file.upload.response",
        payload: { requestId: "req-slow-uplink", file, error: null },
      }),
    );

    await expect(upload).resolves.toEqual({
      requestId: "req-slow-uplink",
      file,
      error: null,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("uploadFile times out 60s after FileEnd if the daemon never responds", async () => {
  vi.useFakeTimers();
  try {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "upload-post-end-timeout",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      livenessHeartbeat: false,
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connection = client.connect();
    mock.triggerOpen();
    await connection;

    const upload = client.uploadFile({
      fileName: "hang.jpg",
      mimeType: "image/jpeg",
      bytes: new Uint8Array(10),
      chunkSize: 5,
      requestId: "req-hang",
    });
    const caught = upload.catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(10);
    // FileEnd has now been sent; waiting 60s without file.upload.response must time out.
    await vi.advanceTimersByTimeAsync(60_000);

    const error = await caught;
    expect(error).toBeInstanceOf(DaemonConnectionError);
    expect((error as DaemonConnectionError).code).toBe("DAEMON_REQUEST_TIMEOUT");
  } finally {
    vi.useRealTimers();
  }
});

test("uploadFile flushes unpaced transports (supportsDrain=false) via session ping/pong every 1 MiB", async () => {
  const mock = createMockTransport();
  mock.transport.supportsDrain = false;

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "upload-unpaced-android",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    livenessHeartbeat: false,
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connection = client.connect();
  mock.triggerOpen();
  await connection;

  const totalBytes = 2 * 1024 * 1024 + 256 * 1024; // 2.25 MiB -> 2 flush barriers at 1 MiB and 2 MiB
  const upload = client.uploadFile({
    fileName: "photo.png",
    mimeType: "image/png",
    bytes: new Uint8Array(totalBytes),
    requestId: "req-unpaced",
  });

  const sentChunkBytes = () =>
    mock.sent
      .filter((frame) => typeof frame !== "string")
      .map(assertUint8Array)
      .map(decodeFileTransferFrame)
      .filter((frame) => frame.opcode === FileTransferOpcode.FileChunk)
      .reduce((sum, frame) => sum + frame.payload.byteLength, 0);

  const findPingRequests = () =>
    mock.sent
      .filter((frame): frame is string => typeof frame === "string")
      .map((raw) => JSON.parse(raw))
      .filter((env) => env.type === "session" && env.message?.type === "ping")
      .map((env) => env.message.requestId as string);

  // First 1 MiB window must pause and emit a session ping before queuing more chunks.
  await vi.waitFor(() => {
    expect(findPingRequests()).toHaveLength(1);
  });
  expect(sentChunkBytes()).toBe(1024 * 1024);

  // Answer first flush ping -> second 1 MiB window streams and pauses at 2 MiB.
  mock.triggerMessage(
    wrapSessionMessage({
      type: "pong",
      payload: {
        requestId: findPingRequests()[0],
        serverReceivedAt: Date.now(),
        serverSentAt: Date.now(),
      },
    }),
  );

  await vi.waitFor(() => {
    expect(findPingRequests()).toHaveLength(2);
  });
  expect(sentChunkBytes()).toBe(2 * 1024 * 1024);

  // Answer second flush ping -> final 256 KiB and FileEnd are sent.
  mock.triggerMessage(
    wrapSessionMessage({
      type: "pong",
      payload: {
        requestId: findPingRequests()[1],
        serverReceivedAt: Date.now(),
        serverSentAt: Date.now(),
      },
    }),
  );

  await vi.waitFor(() => {
    const frames = mock.sent
      .filter((frame) => typeof frame !== "string")
      .map(assertUint8Array)
      .map(decodeFileTransferFrame);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
  });
  expect(sentChunkBytes()).toBe(totalBytes);

  const file = {
    type: "uploaded_file" as const,
    id: "upload_req-unpaced",
    fileName: "photo.png",
    mimeType: "image/png",
    size: totalBytes,
    path: "/tmp/ren/uploads/upload_req-unpaced/photo.png",
  };
  mock.triggerMessage(
    wrapSessionMessage({
      type: "file.upload.response",
      payload: { requestId: "req-unpaced", file, error: null },
    }),
  );
  await expect(upload).resolves.toEqual({ requestId: "req-unpaced", file, error: null });
});

test("sendAgentMessage and createAgent forward uploaded image attachments with role='image' without leaking into config", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "uploaded-images-wire",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    livenessHeartbeat: false,
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connection = client.connect();
  mock.triggerOpen({ features: {} });
  await connection;

  const uploadedImageAttachment = {
    type: "uploaded_file" as const,
    id: "upload_1",
    fileName: "photo.jpg",
    mimeType: "image/jpeg",
    size: 2048,
    path: "/tmp/ren/uploads/upload_1/photo.jpg",
    role: "image" as const,
  };

  const sendPromise = client.sendAgentMessage("agent-1", "Describe", {
    messageId: "msg-1",
    attachments: [uploadedImageAttachment],
  });
  const sendMsg = parseSentFrame(mock.sent.at(-1)!);
  expect(sendMsg).toMatchObject({
    type: "send_agent_message_request",
    agentId: "agent-1",
    text: "Describe",
    attachments: [uploadedImageAttachment],
  });
  expect(sendMsg.images).toBeUndefined();
  mock.triggerMessage(
    wrapSessionMessage({
      type: "send_agent_message_response",
      payload: {
        requestId: sendMsg.requestId as string,
        agentId: "agent-1",
        accepted: true,
        error: null,
      },
    }),
  );
  await sendPromise;

  const createPromise = client.createAgent({
    provider: "claude",
    cwd: "/tmp/repo",
    workspaceId: "ws-1",
    initialPrompt: "Inspect",
    attachments: [uploadedImageAttachment],
  });
  await vi.waitFor(() => {
    expect(parseSentFrame(mock.sent.at(-1)!).type).toBe("agent.create.request");
  });
  const createMsg = parseSentFrame(mock.sent.at(-1)!);
  expect(createMsg).toMatchObject({
    type: "agent.create.request",
    attachments: [uploadedImageAttachment],
  });
  expect((createMsg.config as Record<string, unknown>).attachments).toBeUndefined();
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: {
        requestId: createMsg.requestId as string,
        agent: null,
        error: "done",
      },
    }),
  );
  await expect(createPromise).rejects.toThrow("done");
});

test("rejects source installation on an older host before sending a request", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "source-gate",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => transport.transport,
  });
  clients.push(client);
  const connecting = client.connect();
  transport.triggerOpen({ features: { pluginGitManagement: true } });
  await connecting;
  const sentBefore = transport.sent.length;
  await expect(client.installPluginSource({ source: "npm:review" })).rejects.toThrow(
    "Update the host",
  );
  expect(transport.sent.length).toBe(sentBefore);
});

test("reviewed plugin updates gate before requests and preserve exact proposal data", async () => {
  for (const supported of [false, true]) {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "reviewed-updates",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => transport.transport,
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({
      features: {
        pluginGitManagement: true,
        pluginSourceInstallation: true,
        pluginSourceUpdates: supported,
      },
    });
    await connecting;
    const proposal = {
      id: "review",
      expected: {
        identity: { kind: "npm" as const, packageName: "review", pluginPath: "." },
        installationRoot: "/plugins/review/version-root",
        revision: "1.0.0",
      },
      target: {
        kind: "npm" as const,
        version: "1.1.0",
        resolved: "https://registry.npmjs.org/review/-/review-1.1.0.tgz",
        integrity: "sha512-test",
      },
    };
    if (!supported) {
      const sent = transport.sent.length;
      await expect(client.previewPluginUpdates()).rejects.toThrow("Update the host");
      await expect(client.applyPluginUpdates([proposal])).rejects.toThrow("Update the host");
      expect(transport.sent.length).toBe(sent);
      continue;
    }
    const checking = client.previewPluginUpdates({ pluginId: "review" });
    const check = parseSentFrame(transport.sent.at(-1));
    expect(check).toMatchObject({
      type: "plugin.source.update.preview.request",
      pluginId: "review",
    });
    const preview = { id: "review", outcome: "update", links: [], proposal };
    transport.triggerMessage(
      wrapSessionMessage({
        type: "plugin.source.update.preview.response",
        payload: { requestId: check.requestId, plugins: [preview] },
      }),
    );
    await expect(checking).resolves.toEqual([preview]);
    const applying = client.applyPluginUpdates([proposal]);
    const apply = parseSentFrame(transport.sent.at(-1));
    expect(apply).toEqual({
      type: "plugin.source.update.apply.request",
      requestId: expect.any(String),
      proposals: [proposal],
    });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "plugin.source.update.apply.response",
        payload: {
          requestId: apply.requestId,
          plugins: [{ id: "review", outcome: "error", error: "changed since review" }],
        },
      }),
    );
    await expect(applying).resolves.toEqual([
      { id: "review", outcome: "error", error: "changed since review" },
    ]);
  }
});

test.each([
  [undefined, false],
  [{}, false],
  [{ usageSources: false }, false],
  [{ usageSources: true }, true],
] as const)("usage support for features %j is %s", (features, expected) => {
  expect(supportsUsageReports(features)).toBe(expected);
});

test("uses modern usage RPC when both capabilities are advertised", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { usageSources: true, providerUsageList: true } });
  await connected;
  const updates: unknown[] = [];
  const result = client.listUsageReports(
    {
      requestId: "modern-usage",
      reportIds: ["claude:work"],
      forceRefresh: true,
    },
    (report) => updates.push(report),
  );
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "usage.list_reports.request",
    requestId: "modern-usage",
    reportIds: ["claude:work"],
    forceRefresh: true,
  });
  const payload = {
    requestId: "modern-usage",
    reports: [
      {
        id: "claude:work",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: { label: "Work" },
        fetchedAt: "2026-09-30T00:00:00.000Z",
        report: { status: "available", windows: [] },
      },
    ],
  };
  const report = payload.reports[0];
  mock.triggerMessage(
    wrapSessionMessage({
      type: "usage.list_reports.update",
      payload: { requestId: "foreign", report },
    }),
  );
  expect(updates).toEqual([]);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "usage.list_reports.update",
      payload: { requestId: payload.requestId, report },
    }),
  );
  expect(updates).toEqual([report]);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "usage.list_reports.response",
      payload: { requestId: payload.requestId, error: null },
    }),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "usage.list_reports.update",
      payload: { requestId: payload.requestId, report },
    }),
  );
  expect(await result).toStrictEqual(payload);
  expect(updates).toEqual([report]);
});

test("rejects usage requests when the host has neither capability", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: {} });
  await connected;
  await expect(client.listUsageReports()).rejects.toThrow("Update the host to see usage.");
  expect(mock.sent).toEqual([]);
});

test("usage request timeout detaches its update listener", async () => {
  vi.useFakeTimers();
  try {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen({ features: { usageSources: true } });
    await connected;
    const updates: unknown[] = [];
    const result = client.listUsageReports({ requestId: "timeout-usage" }, (report) =>
      updates.push(report),
    );
    const rejected = expect(result).rejects.toThrow(
      "No response to usage.list_reports.request after 60000ms",
    );
    await vi.advanceTimersByTimeAsync(60_001);
    await rejected;
    mock.triggerMessage(
      wrapSessionMessage({
        type: "usage.list_reports.update",
        payload: {
          requestId: "timeout-usage",
          report: {
            id: "source:late",
            account: {},
            sourceId: "source",
            sourceLabel: "Source",
            fetchedAt: "2026-01-01T00:00:00.000Z",
            report: { status: "available", windows: [] },
          },
        },
      }),
    );
    expect(updates).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("sending a message waits for slow run startup and sends once", async () => {
  useHeartbeatClock();
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "slow_agent_start",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  transport.triggerOpen();
  await connecting;

  const send = client.sendAgentMessage("recipient", "continue", { messageId: "slow-start" });
  const request = parseSentFrame(transport.sent[0]);
  let settled = false;
  const markSettled = () => {
    settled = true;
  };
  void send.then(markSettled, markSettled);

  await vi.advanceTimersByTimeAsync(60_001);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(34_999);
  transport.triggerMessage(
    wrapSessionMessage({
      type: "send_agent_message_response",
      payload: {
        requestId: request.requestId,
        agentId: "recipient",
        accepted: true,
        error: null,
      },
    }),
  );
  await expect(send).resolves.toEqual({});
  expect(client.isConnected).toBe(true);
  const requests = transport.sent.filter(
    (frame) => JSON.parse(assertStr(frame)).type === "session",
  );
  expect(requests.map(parseSentFrame)).toEqual([request]);
});

test("sending a message preserves the daemon's run-start error", async () => {
  useHeartbeatClock();
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "agent_start_error",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  transport.triggerOpen();
  await connecting;

  const send = client.sendAgentMessage("recipient", "continue");
  const request = parseSentFrame(transport.sent[0]);
  const error = "codex run did not start within 120 seconds (phase: run start)";
  const rejected = expect(send).rejects.toThrow(error);
  await vi.advanceTimersByTimeAsync(120_001);
  transport.triggerMessage(
    wrapSessionMessage({
      type: "send_agent_message_response",
      payload: { requestId: request.requestId, agentId: "recipient", accepted: false, error },
    }),
  );
  await rejected;
  expect(client.isConnected).toBe(true);
});

test("sending a message times out after 150 seconds without a response", async () => {
  useHeartbeatClock();
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "agent_message_timeout",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  transport.triggerOpen();
  await connecting;

  let settled = false;
  const outcome = client.sendAgentMessage("recipient", "continue").catch((error: unknown) => error);
  void outcome.then(() => {
    settled = true;
    return undefined;
  });
  await vi.advanceTimersByTimeAsync(149_999);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await outcome).toMatchObject({
    name: "DaemonConnectionError",
    code: "DAEMON_REQUEST_TIMEOUT",
    message: "No response to send_agent_message_request after 150000ms",
  });
  expect(client.isConnected).toBe(true);
});

test.each([false, true])(
  "agent provenance requires host support=%s while human sends remain compatible",
  async (supported) => {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "provenance",
      transportFactory: () => transport.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({ features: { agentMessageProvenance: supported } });
    await connecting;
    if (!supported) {
      await expect(
        client.sendAgentMessage("recipient", "review", { sourceAgentId: "server::sender" }),
      ).rejects.toThrow("Update the ren host");
      expect(transport.sent).toHaveLength(0);
    }
    const send = client.sendAgentMessage("recipient", "review", {
      messageId: "delivery",
      ...(supported ? { sourceAgentId: "server::sender" } : {}),
    });
    const request = parseSentFrame(transport.sent[0]);
    expect(request).toMatchObject({
      type: "send_agent_message_request",
      text: "review",
      messageId: "delivery",
    });
    expect(request.sourceAgentId).toBe(supported ? "server::sender" : undefined);
    transport.triggerMessage(
      wrapSessionMessage({
        type: "send_agent_message_response",
        payload: {
          requestId: request.requestId,
          agentId: "recipient",
          accepted: true,
          error: null,
        },
      }),
    );
    await send;
  },
);

describe("agent sender active-turn behaviors", () => {
  async function connect(features: Record<string, boolean>) {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "agent-behaviors",
      transportFactory: () => transport.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({ features: { agentMessageProvenance: true, ...features } });
    await connecting;
    return { client, transport };
  }

  function respond(
    transport: ReturnType<typeof createMockTransport>,
    payload: Record<string, unknown> = {},
  ) {
    const request = parseSentFrame(transport.sent.at(-1));
    transport.triggerMessage(
      wrapSessionMessage({
        type: "send_agent_message_response",
        payload: {
          requestId: request.requestId,
          agentId: "recipient",
          accepted: true,
          error: null,
          ...payload,
        },
      }),
    );
    return request;
  }

  test("a capable host gets the behavior as asked and returns the applied behavior with guidance", async () => {
    const { client, transport } = await connect({ agentActiveTurnBehaviors: true });
    const send = client.sendAgentMessage("recipient", "review", {
      sourceAgentId: "sender",
      activeTurnBehavior: "steer",
    });
    const request = respond(transport, {
      disposition: "steered",
      activeTurnBehavior: "steer",
      guidance:
        "Steered the running turn. The agent reads your message at its next step and keeps working.",
    });
    expect(request.activeTurnBehavior).toBe("steer");
    await expect(send).resolves.toEqual({
      disposition: "steered",
      activeTurnBehavior: "steer",
      guidance:
        "Steered the running turn. The agent reads your message at its next step and keeps working.",
    });
  });

  test("an older host gets its own agent default for queue and refuses a steer", async () => {
    const { client, transport } = await connect({});
    const queued = client.sendAgentMessage("recipient", "review", {
      sourceAgentId: "sender",
      activeTurnBehavior: "queue",
    });
    const request = respond(transport, { deliveryStatus: "queued" });
    expect("activeTurnBehavior" in request).toBe(false);
    await expect(queued).resolves.toEqual({ deliveryStatus: "queued" });

    const interrupt = client.sendAgentMessage("recipient", "stop", {
      sourceAgentId: "sender",
      activeTurnBehavior: "interrupt",
    });
    expect(respond(transport, { deliveryStatus: "queued" }).activeTurnBehavior).toBe("interrupt");
    await interrupt;

    const sentBefore = transport.sent.length;
    await expect(
      client.sendAgentMessage("recipient", "now", {
        sourceAgentId: "sender",
        activeTurnBehavior: "steer",
      }),
    ).rejects.toThrow("Update the ren host to steer a running turn from an agent");
    expect(transport.sent).toHaveLength(sentBefore);
  });

  test("non-agent queue is sent to hosts advertising nonAgentMessageQueue", async () => {
    const { client, transport } = await connect({ nonAgentMessageQueue: true });
    const send = client.sendAgentMessage("recipient", "review", { activeTurnBehavior: "queue" });
    const request = respond(transport, {
      deliveryStatus: "queued",
      activeTurnBehavior: "queue",
      guidance: "Queued, not delivered yet.",
      messageId: "msg-queued-1",
    });
    expect(request.activeTurnBehavior).toBe("queue");
    expect("sourceAgentId" in request).toBe(false);
    await expect(send).resolves.toEqual({
      deliveryStatus: "queued",
      activeTurnBehavior: "queue",
      guidance: "Queued, not delivered yet.",
      messageId: "msg-queued-1",
    });
  });

  test("non-agent queue fails before sending against older hosts without nonAgentMessageQueue", async () => {
    const { client, transport } = await connect({ agentActiveTurnBehaviors: true });
    await expect(
      client.sendAgentMessage("recipient", "review", { activeTurnBehavior: "queue" }),
    ).rejects.toThrow(
      "Update the ren host to queue a message behind a running turn without an agent sender.",
    );
    expect(transport.sent).toHaveLength(0);
  });
});

test.each([
  [
    "sendAgentMessage queue",
    (client: DaemonClient) =>
      client.sendAgentMessage("agent", "hi", { activeTurnBehavior: "queue" }),
  ],
  [
    "sendAgentMessage provenance",
    (client: DaemonClient) => client.sendAgentMessage("agent", "hi", { sourceAgentId: "source" }),
  ],
  [
    "switchAgentProvider",
    (client: DaemonClient) => client.switchAgentProvider("agent", { provider: "codex" }),
  ],
  ["listHosts", (client: DaemonClient) => client.listHosts()],
  ["fetchAgents", (client: DaemonClient) => client.fetchAgents()],
  ["setPluginRequired", (client: DaemonClient) => client.setPluginRequired("plugin", true)],
  ["listUsageReports", (client: DaemonClient) => client.listUsageReports()],
  [
    "createWorkspace with a workspace ID",
    (client: DaemonClient) =>
      client.createWorkspace({
        source: { kind: "directory", path: "/tmp" },
        workspaceId: "wks_chosen",
      }),
  ],
  [
    "createAgent with an agent ID",
    (client: DaemonClient) =>
      client.createAgent({ provider: "codex", cwd: "/tmp", agentId: "agent_chosen" }),
  ],
])("%s on a closed client reports the closed client", async (_name, call) => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "closed_client_unit_test",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  const connectPromise = client.connect();
  mock.triggerOpen({ features: { ownedSubscriptions: true } });
  await connectPromise;
  await client.close();

  await expect(async () => call(client)).rejects.toThrow("Daemon client is disposed");
});

test("connecting a closed client raises its closed message", async () => {
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "closed_client_unit_test",
    transportFactory: () => createMockTransport().transport,
    reconnect: { enabled: false },
    closedMessage: "The call that owned this client has ended.",
  });
  await client.close();

  await expect(client.connect()).rejects.toThrow("The call that owned this client has ended.");
});

test("measures an outbound message in UTF-8 bytes against the daemon's message limit", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "message_limit_unit_test",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;
  const mib = 1024 * 1024;

  // "é" is one UTF-16 unit but two UTF-8 bytes, so this text is ~98 MiB on the wire.
  void client.sendMessage("agent-1", "é".repeat(49 * mib)).catch(() => undefined);
  expect(mock.sent).toHaveLength(1);

  // ~60M characters is under the 100 MiB limit; ~120 MiB of UTF-8 is over it.
  await expect(client.sendMessage("agent-1", "é".repeat(60 * mib))).rejects.toThrow(
    "Message is too large to send (120.0 MiB). The limit is 100.0 MiB",
  );
  expect(mock.sent).toHaveLength(1);
  expect(client.getConnectionState().status).toBe("connected");
});

test("sends worktree target and autoArchive in agent.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createAgent({
    provider: "codex",
    cwd: "/tmp/project",
    worktree: {
      mode: "branch-off",
      newBranch: "agent-lifecycle-dispatch",
      base: "main",
    },
    autoArchive: true,
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual(
    expect.objectContaining({
      type: "agent.create.request",
      worktree: {
        mode: "branch-off",
        newBranch: "agent-lifecycle-dispatch",
        base: "main",
      },
      autoArchive: true,
    }),
  );

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: {
        requestId: request.requestId,
        agent: null,
        error: "worktree auto archive sentinel",
      },
    }),
  );

  await expect(createPromise).rejects.toThrow("worktree auto archive sentinel");
});

test("ordinary lifecycle queues new calls, distinguishes submitted outcomes, and never resends lost requests", async () => {
  const transports = [createMockTransport(), createMockTransport(), createMockTransport()];
  let attempt = 0;
  const client = new DaemonClient({
    url: "ws://transport",
    clientId: "ordinary-lifecycle",
    reconnect: { enabled: false },
    transportFactory: () => transports[attempt++]!.transport,
  });
  clients.push(client);
  const first = transports[0]!;
  const connecting = client.connect();
  const initial = client.getDaemonConfig("initial").catch((error: unknown) => error);
  expect(first.sent).toEqual([]);
  first.triggerOpen();
  await connecting;
  expect(parseSentFrame(first.sent[0]).requestId).toBe("initial");
  first.triggerMessage(
    wrapSessionMessage({
      type: "rpc_error",
      payload: { requestId: "initial", error: "Denied", code: "access_denied" },
    }),
  );
  expect(await initial).toMatchObject({ code: "access_denied", serverId: "srv_test_1" });
  const submitted = client
    .patchDaemonConfig({ pluginsEnabled: false }, "submitted")
    .catch((error: unknown) => error);
  first.triggerClose({ code: 1001, reason: "physical loss" });
  const unknown = await submitted;
  expect(unknown).toBeInstanceOf(DaemonConnectionError);
  expect(unknown).toMatchObject({
    code: "DAEMON_CONNECTION_LOST",
    outcome: "unknown",
    serverId: "srv_test_1",
  });

  expect(() => client.ensureConnected()).not.toThrow();
  const second = transports[1]!;
  const neverSent = client
    .patchDaemonConfig({ pluginsEnabled: true }, "never-sent")
    .catch((error: unknown) => error);
  expect(second.sent).toEqual([]);
  second.triggerClose({ code: 1001, reason: "handshake lost" });
  const unavailable = await neverSent;
  expect(unavailable).toBeInstanceOf(DaemonConnectionError);
  expect(unavailable).toMatchObject({ code: "DAEMON_CONNECTION_LOST", serverId: "srv_test_1" });
  expect((unavailable as DaemonConnectionError).outcome).toBeUndefined();

  client.ensureConnected();
  const third = transports[2]!;
  const recovery = client.getDaemonConfig("recovery").catch((error: unknown) => error);
  expect(third.sent).toEqual([]);
  third.triggerOpen();
  expect(third.sent.map(parseSentFrame).map((frame) => frame.requestId)).toEqual(["recovery"]);
  third.triggerMessage(
    wrapSessionMessage({
      type: "rpc_error",
      payload: { requestId: "recovery", error: "Denied", code: "access_denied" },
    }),
  );
  expect(await recovery).toMatchObject({ code: "access_denied" });
});

test.each([false, true])(
  "synchronous send rejection leaves no unknown outcome after close (close during handoff: %s)",
  async (closeDuringSend) => {
    const first = createMockTransport();
    const second = createMockTransport();
    const rejected = Object.assign(new Error("Transport rejected this send"), {
      code: "resource_limit",
    });
    const originalSend = first.transport.send;
    first.transport.send = (data) => {
      if (typeof data === "string" && data.includes("set_daemon_config_request")) {
        if (closeDuringSend) first.triggerClose({ code: 1001, reason: "closed during send" });
        throw rejected;
      }
      originalSend(data);
    };
    let attempt = 0;
    const client = new DaemonClient({
      url: "ws://transport",
      clientId: "rejected-send",
      reconnect: { enabled: false },
      transportFactory: () => [first, second][attempt++]!.transport,
    });
    clients.push(client);
    const connected = client.connect();
    first.triggerOpen();
    await connected;
    await expect(client.patchDaemonConfig({ pluginsEnabled: false }, "rejected")).rejects.toBe(
      rejected,
    );
    first.triggerClose({ code: 1001, reason: "lost connection" });
    client.ensureConnected();
    const queued = client.getDaemonConfig("not-submitted").catch((error: unknown) => error);
    second.triggerClose({ code: 1001, reason: "lost handshake" });
    const failure = (await queued) as DaemonConnectionError;
    expect(failure).toBeInstanceOf(DaemonConnectionError);
    expect(failure.outcome).toBeUndefined();
    expect((rejected as Error & { outcome?: string }).outcome).toBeUndefined();
  },
);

test("initial acquisition preserves structured transport failures and ordinary offline errors retain their cause", async () => {
  const transport = createMockTransport();
  const failure = Object.assign(new Error("Destination identity changed"), {
    code: "server_id_mismatch",
    serverId: "srv_expected",
  });
  const client = new DaemonClient({
    url: "ws://transport",
    clientId: "structured-acquisition",
    reconnect: { enabled: false },
    transportFactory: () => transport.transport,
  });
  clients.push(client);
  const connecting = client.connect();
  const rejected = expect(connecting).rejects.toBe(failure);
  transport.triggerError(failure);
  await rejected;
  await expect(client.getDaemonConfig()).rejects.toMatchObject({
    code: "DAEMON_CONNECTION_LOST",
    cause: failure,
  });
});

test.each([
  { chunked: false, transportChunked: false },
  { chunked: true, transportChunked: false },
  { chunked: false, transportChunked: true },
  { chunked: true, transportChunked: true },
])(
  "default terminal observation requests ANSI replay (replay=$chunked, transport=$transportChunked)",
  async ({ chunked, transportChunked }) => {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => transport.transport,
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({
      preserveSent: true,
      features: {
        ownedSubscriptions: true,
        "terminal-restore-modes": true,
        binaryChunkingV1: transportChunked,
      },
    });
    await connecting;
    const hello = JSON.parse(transport.sent[0] as string);
    expect(hello.capabilities[CLIENT_CAPS.terminalChunkedReplay]).toBe(true);
    expect(hello.capabilities[CLIENT_CAPS.binaryChunkingV1]).toBe(true);
    const wire: Uint8Array[] = [];
    const sender = new FrameTransport({
      frameBytes: 17,
      send: (frame) => {
        if (typeof frame === "string") throw new Error("Expected binary terminal frame");
        wire.push(frame);
        transport.triggerMessage(frame);
      },
      deliver: () => {},
    });
    sender.enabled = transportChunked;
    const events: import("./terminal-stream-router").TerminalStreamEvent[] = [];
    const observation = client.observeTerminal("default-terminal", (event) => events.push(event));
    await vi.waitFor(() =>
      expect(parseSentFrame(transport.sent.at(-1)).type).toBe("subscribe_terminal_request"),
    );
    const request = parseSentFrame(transport.sent.at(-1));
    expect(request.restore).toEqual({ mode: "full-snapshot" });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "subscribe_terminal_response",
        payload: {
          terminalId: "default-terminal",
          requestId: request.requestId,
          subscriptionId: "default-subscription",
          slot: 2,
          error: null,
        },
      }),
    );
    await observation.ready;
    const data = new TextEncoder().encode("\x1b[31mretained 界🙂\x1b[0m");
    const metadata = { rows: 24, cols: 80, retainedHistoryLines: 1000 };
    if (chunked) {
      await sender.send(
        encodeTerminalStreamFrame({
          opcode: TerminalStreamOpcode.ReplayBegin,
          slot: 2,
          payload: JSON.stringify(metadata),
        }),
      );
      await sender.send(
        encodeTerminalStreamFrame({
          opcode: TerminalStreamOpcode.ReplayData,
          slot: 2,
          payload: data,
        }),
      );
      await sender.send(
        encodeTerminalStreamFrame({ opcode: TerminalStreamOpcode.ReplayEnd, slot: 2 }),
      );
    } else {
      // An ANSI-era host selects its existing Restore path for this explicit request.
      await sender.send(
        encodeTerminalStreamFrame({ opcode: TerminalStreamOpcode.Restore, slot: 2, payload: data }),
      );
    }
    if (transportChunked) {
      expect(wire.length).toBeGreaterThan(chunked ? 3 : 1);
      expect(wire.some((frame) => frame[0] === 0x31)).toBe(true);
      expect(wire.every((frame) => frame.length <= 17)).toBe(true);
    } else {
      expect(wire.map((frame) => frame[0])).toEqual(chunked ? [6, 7, 8] : [5]);
    }
    expect(events).toEqual([
      {
        terminalId: "default-terminal",
        subscriptionId: "default-subscription",
        type: "replay",
        replay: chunked ? { type: "begin", ...metadata } : { type: "begin" },
      },
      {
        terminalId: "default-terminal",
        subscriptionId: "default-subscription",
        type: "replay",
        replay: { type: "data", data },
      },
      {
        terminalId: "default-terminal",
        subscriptionId: "default-subscription",
        type: "replay",
        replay: { type: "end" },
      },
    ]);
    const live = new TextEncoder().encode("live after replay 界🙂");
    await sender.send(
      encodeTerminalStreamFrame({ opcode: TerminalStreamOpcode.Output, slot: 2, payload: live }),
    );
    expect(events.at(-1)).toEqual({
      terminalId: "default-terminal",
      subscriptionId: "default-subscription",
      type: "output",
      data: live,
    });
  },
);

test("uses the frame budget selected by an asynchronously opened transport", async () => {
  const mock = createMockTransport();
  mock.transport.maxFrameBytes = 1024;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "dynamic-budget",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.transport.maxFrameBytes = 16;
  mock.triggerOpen({ features: { binaryChunkingV1: true } });
  await connecting;
  client.sendHostFrame("route", new Uint8Array(100));
  await vi.waitFor(() => expect(mock.sent.length).toBeGreaterThan(1));
  expect(mock.sent.every((frame) => typeof frame !== "string" && frame.byteLength <= 16)).toBe(
    true,
  );
});

test.each([false, true])("routed sends wait for origin drain (binary=%s)", async (binary) => {
  const mock = createMockTransport();
  let drain!: () => void;
  let blocked = false;
  const send = mock.transport.send;
  mock.transport.send = (frame) => {
    send(frame);
    if (blocked)
      return new Promise<void>((resolve) => {
        drain = resolve;
      });
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "routed-drain",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen({ features: { binaryChunkingV1: true } });
  await connecting;
  blocked = true;
  let finished = false;
  const write = Promise.resolve(
    client.sendHostFrame("route", binary ? new Uint8Array([1]) : "hello"),
  ).then(() => {
    finished = true;
    return undefined;
  });
  await Promise.resolve();
  expect(finished).toBe(false);
  drain();
  await write;
  expect(finished).toBe(true);
});

test("a queued admission failure rejects its RPC without closing the client", async () => {
  const mock = createMockTransport();
  const send = mock.transport.send;
  let block = false;
  let drain!: () => void;
  mock.transport.send = (frame) => {
    if (!block) return send(frame);
    if (typeof frame !== "string")
      return new Promise<void>((resolve) => {
        drain = resolve;
      });
    throw new Error("capacity");
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "queued-admission",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen();
  await connecting;
  block = true;
  const first = client.sendHostFrame("route", new Uint8Array([1]));
  const ping = client.ping({ timeoutMs: 1000 });
  void ping.catch(() => {});
  drain();
  await first;
  await expect(ping).rejects.toThrow("capacity");
  expect(client.isConnected).toBe(true);
});

test("RPC deadlines remain active while a preceding frame waits for drain", async () => {
  const mock = createMockTransport();
  const send = mock.transport.send;
  let blocked = false;
  let drain!: () => void;
  mock.transport.send = (frame) => {
    if (!blocked) return send(frame);
    if (typeof frame !== "string")
      return new Promise<void>((resolve) => {
        drain = resolve;
      });
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "drain-deadline",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen();
  await connecting;
  blocked = true;
  const first = client.sendHostFrame("route", new Uint8Array([1]));
  try {
    await expect(client.ping({ timeoutMs: 20 })).rejects.toThrow("No response to ping after");
    expect(client.isConnected).toBe(true);
  } finally {
    drain();
    await first;
  }
});

test.each([false, true])(
  "event listener errors do not close the transport (chunked=%s)",
  async (chunked) => {
    const mock = createMockTransport();
    const closed = vi.fn();
    mock.transport.close = closed;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "listener-error",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    mock.triggerOpen({ features: { binaryChunkingV1: chunked } });
    await connecting;
    const unsubscribe = client.subscribe(() => {
      throw new Error("listener failed");
    });
    const text = wrapSessionMessage({
      type: "agent_deleted",
      payload: { agentId: "agent-test", requestId: "listener-test" },
    });
    const payload = new TextEncoder().encode(text);
    const frame = chunked ? new Uint8Array([0x31, 1, 0, 3, ...payload]) : text;
    expect(() => mock.triggerMessage(frame)).toThrow("listener failed");
    expect(closed).not.toHaveBeenCalled();
    unsubscribe();
    const events: string[] = [];
    client.subscribe((event) => {
      events.push(event.type);
    });
    mock.triggerMessage(frame);
    expect(events).toEqual(["agent_deleted"]);
    await client.sendHostFrame("route", "still connected");
    expect(client.isConnected).toBe(true);
  },
);

test("event listener TypeError propagates after later listeners and correlated waiters run", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "listener-typeerror",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen();
  await connecting;

  const seen: string[] = [];
  client.subscribe(() => {
    seen.push("first");
    throw new TypeError("listener type failed");
  });
  client.subscribe((event) => {
    seen.push(`second:${event.type}`);
  });

  const deletePromise = client.deleteAgent("agent-test");
  const deleteFrame = JSON.parse(assertStr(mock.sent.at(-1))) as {
    message: { requestId: string };
  };

  expect(() =>
    mock.triggerMessage(
      wrapSessionMessage({
        type: "agent_deleted",
        payload: { agentId: "agent-test", requestId: deleteFrame.message.requestId },
      }),
    ),
  ).toThrow(TypeError);

  expect(seen).toEqual(["first", "second:agent_deleted"]);
  await expect(deletePromise).resolves.toBeUndefined();
});

test("malformed chunk metadata still closes the client transport", async () => {
  const mock = createMockTransport();
  const closed = vi.fn();
  mock.transport.close = closed;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "malformed-chunk",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen({ features: { binaryChunkingV1: true } });
  await connecting;
  mock.triggerMessage(new Uint8Array([0x31, 2, 0, 3, 65]));
  expect(closed).toHaveBeenCalledWith(4003, "Invalid frame transport");
});

test("advertises host-supplied frameCodecs in hello and omits frame_codecs on explicit opt-out", async () => {
  const { createNodeDeflateRawCodec } = await import("@ren/protocol/node-frame-codec");
  const mockWithCodec = createMockTransport();
  const clientWithCodec = new DaemonClient({
    url: "ws://test",
    clientId: "codec-advertised",
    frameCodecs: [createNodeDeflateRawCodec()],
    transportFactory: () => mockWithCodec.transport,
    reconnect: { enabled: false },
  });
  clients.push(clientWithCodec);
  const c1 = clientWithCodec.connect();
  mockWithCodec.triggerOpen({
    preserveSent: true,
    features: { binaryChunkingV1: true, frameCodecs: ["deflate-raw"] },
  });
  await c1;
  const hello1 = JSON.parse(assertStr(mockWithCodec.sent[0]));
  expect(hello1.capabilities.frame_codecs).toEqual(["deflate-raw"]);

  const mockOptOut = createMockTransport();
  const clientOptOut = new DaemonClient({
    url: "ws://test",
    clientId: "codec-opt-out",
    frameCodecs: [createNodeDeflateRawCodec()],
    capabilities: { frame_codecs: false },
    transportFactory: () => mockOptOut.transport,
    reconnect: { enabled: false },
  });
  clients.push(clientOptOut);
  const c2 = clientOptOut.connect();
  mockOptOut.triggerOpen({
    preserveSent: true,
    features: { binaryChunkingV1: true, frameCodecs: ["deflate-raw"] },
  });
  await c2;
  const hello2 = JSON.parse(assertStr(mockOptOut.sent[0]));
  expect(hello2.capabilities).not.toHaveProperty("frame_codecs");

  // Explicit empty array override must keep client and server in agreement (no compression negotiated)
  const mockEmptyOverride = createMockTransport();
  const clientEmptyOverride = new DaemonClient({
    url: "ws://test",
    clientId: "codec-empty-override",
    frameCodecs: [createNodeDeflateRawCodec()],
    capabilities: { frame_codecs: [] },
    transportFactory: () => mockEmptyOverride.transport,
    reconnect: { enabled: false },
  });
  clients.push(clientEmptyOverride);
  const c3 = clientEmptyOverride.connect();
  mockEmptyOverride.triggerOpen({
    preserveSent: true,
    features: { binaryChunkingV1: true, frameCodecs: ["deflate-raw"] },
  });
  await c3;
  const hello3 = JSON.parse(assertStr(mockEmptyOverride.sent[0]));
  expect(hello3.capabilities.frame_codecs).toEqual([]);
  mockEmptyOverride.sent.length = 0;
  await clientEmptyOverride.sendHostFrame("route-1", "a".repeat(4096));
  expect(mockEmptyOverride.sent).toHaveLength(1);
  // Must stay uncompressed (not wrapped in 0x31 ENCODED) because frame_codecs was overridden to []
  const sentFrame = mockEmptyOverride.sent[0];
  expect(
    sentFrame instanceof Uint8Array && sentFrame[0] === 0x31 && (sentFrame[3]! & 0x04) !== 0,
  ).toBe(false);
});

test("a local transport advertises no frame codecs unless the caller lists them explicitly", async () => {
  const { createNodeDeflateRawCodec } = await import("@ren/protocol/node-frame-codec");
  const codec = createNodeDeflateRawCodec();
  const connectLocal = async (capabilities?: Record<string, unknown>) => {
    const mock = createMockTransport();
    mock.transport.local = true;
    const client = new DaemonClient({
      url: "ws://127.0.0.1:6767/ws",
      clientId: "codec-local",
      frameCodecs: [codec],
      ...(capabilities ? { capabilities } : {}),
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    mock.triggerOpen({
      preserveSent: true,
      features: { binaryChunkingV1: true, frameCodecs: ["deflate-raw"] },
    });
    await connecting;
    const hello = JSON.parse(assertStr(mock.sent[0]));
    mock.sent.length = 0;
    await client.sendHostFrame("route-1", "a".repeat(4096));
    const sent = mock.sent[0];
    return {
      client,
      advertised: hello.capabilities.frame_codecs,
      compressed: sent instanceof Uint8Array && sent[0] === 0x31 && (sent[3]! & 0x04) !== 0,
    };
  };

  const local = await connectLocal();
  expect(local.advertised).toBeUndefined();
  expect(local.compressed).toBe(false);
  // Routed hosts reached through this client still get the installed codecs.
  expect(local.client.getFrameCodecs()).toEqual([codec]);

  const explicit = await connectLocal({ frame_codecs: ["deflate-raw"] });
  expect(explicit.advertised).toEqual(["deflate-raw"]);
  expect(explicit.compressed).toBe(true);
});

test("async codec protocol error closes the client transport with 4003", async () => {
  const mock = createMockTransport();
  const closed = vi.fn();
  mock.transport.close = closed;
  const failingAsyncCodec = {
    id: "deflate-raw",
    encode: async (input: Uint8Array) => input,
    decode: async () => {
      throw new Error("corrupt async payload");
    },
  };
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "async-codec-error",
    frameCodecs: [failingAsyncCodec],
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen({
    features: { binaryChunkingV1: true, frameCodecs: ["deflate-raw"] },
  });
  await connecting;
  mock.triggerMessage(new Uint8Array([0x31, 1, 0, 0x07, 1, 2, 3]));
  await expect.poll(() => closed.mock.calls[0]).toEqual([4003, "Invalid frame transport"]);
});

test.each([FileTransferOpcode.FileBegin, FileTransferOpcode.FileChunk, FileTransferOpcode.FileEnd])(
  "upload stops at a queued pre-write rejection (opcode=%s)",
  async (opcode) => {
    const mock = createMockTransport();
    const send = mock.transport.send;
    let drain!: () => void;
    let blocked = false;
    const attempts: number[] = [];
    mock.transport.send = (frame) => {
      if (typeof frame !== "string") {
        const decoded = decodeFileTransferFrame(assertUint8Array(frame));
        if (decoded) {
          attempts.push(decoded.opcode);
          if (decoded.opcode === opcode) throw new Error("upload capacity");
        } else if (blocked)
          return new Promise<void>((resolve) => {
            drain = resolve;
          });
      }
      return send(frame);
    };
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "upload-admission",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    mock.triggerOpen();
    await connecting;
    blocked = true;
    const first = client.sendHostFrame("route", new Uint8Array([1]));
    const upload = client.uploadFile({
      fileName: "file.bin",
      mimeType: "application/octet-stream",
      bytes: new Uint8Array([1, 2]),
      chunkSize: 1,
    });
    let rejected: unknown;
    void upload.catch((error) => {
      rejected = error;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    drain();
    await first;
    await vi.waitFor(() => expect(rejected).toMatchObject({ message: "upload capacity" }), {
      timeout: 500,
    });
    expect(attempts.at(-1)).toBe(opcode);
    expect(client.isConnected).toBe(true);
  },
);

test.each(["dictation start", "dictation chunk", "dictation finish"])(
  "queued control send rejection reaches its caller (%s)",
  async (operation) => {
    const mock = createMockTransport();
    const send = mock.transport.send;
    let blocked = false;
    let drain!: () => void;
    mock.transport.send = (frame) => {
      if (!blocked) return send(frame);
      if (typeof frame !== "string")
        return new Promise<void>((resolve) => {
          drain = resolve;
        });
      throw new Error("control capacity");
    };
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "control-admission",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    mock.triggerOpen();
    await connecting;
    blocked = true;
    const first = client.sendHostFrame("route", new Uint8Array([1]));
    let result: Promise<unknown>;
    if (operation === "dictation start")
      result = client.startDictationStream("dictation", "pcm");
    else if (operation === "dictation chunk")
      result = client.sendDictationStreamChunk("dictation", 0, "AQID", "pcm");
    else result = client.finishDictationStream("dictation", 0);
    const rejected = expect(result).rejects.toThrow("control capacity");
    drain();
    await first;
    await rejected;
    expect(client.isConnected).toBe(true);
  },
);

test("routed channels inherit an origin without drain support", async () => {
  const mock = createMockTransport();
  mock.transport.supportsDrain = false;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "unpaced-route",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen();
  await connecting;
  const route = createHostChannelTransport(
    client,
    "srv_destination",
    "scope",
    "route",
  )({ url: "ws://route" });
  expect(route.supportsDrain).toBe(false);
  route.close();
});

describe("provider options", () => {
  async function connect(features: Record<string, boolean>) {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "provider_options",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    mock.triggerOpen({ features });
    await connecting;
    const sentMessages = () =>
      mock.sent.map(
        (frame) => (JSON.parse(frame as string) as { message: Record<string, unknown> }).message,
      );
    return { mock, client, sentMessages };
  }

  test("a current daemon takes option writes as one options patch", async () => {
    const { client, sentMessages, mock } = await connect({
      agentConfigApply: true,
    });
    const write = client.setAgentOptions("agent-1", { service_tier: null, sandbox_mode: "x" });
    const [request] = sentMessages();
    expect(request).toMatchObject({
      type: "agent.config.apply.request",
      agentId: "agent-1",
      config: { options: { service_tier: null, sandbox_mode: "x" } },
    });
    mock.triggerMessage(
      wrapSessionMessage({
        type: "agent.config.apply.response",
        payload: { requestId: request.requestId, agentId: "agent-1", accepted: true, error: null },
      }),
    );
    await write;
  });
});

test.each([
  { name: "route", initialRouteId: null, link: false },
  { name: "link", initialRouteId: null, link: true },
  { name: "initial route", initialRouteId: "route", link: false },
])(
  "$name fails promptly when its origin is offline during initialization",
  async ({ initialRouteId, link }) => {
    vi.useFakeTimers();
    const origin = new DaemonClient({
      url: "ws://origin",
      clientId: "offline-origin",
      transportFactory: () => createMockTransport().transport,
      reconnect: { enabled: false },
      logger: createMockLogger(),
    });
    clients.push(origin);
    const unsubscribe = vi.fn();
    const subscribe = origin.subscribeConnectionStatus.bind(origin);
    vi.spyOn(origin, "subscribeConnectionStatus").mockImplementation((listener) => {
      const release = subscribe(listener);
      return () => {
        release();
        unsubscribe();
      };
    });
    const child = new DaemonClient({
      url: "ws://routed-host/ws",
      clientId: "offline-origin-child",
      transportFactory: createHostChannelTransport(origin, "child", "scope", initialRouteId, link),
      reconnect: { enabled: false },
      logger: createMockLogger(),
    });
    clients.push(child);
    const rejected = expect(child.connect()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(child.getConnectionState().status).toBe("disconnected");
    await rejected;
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  },
);

test("disposing a route before its deferred close does not reopen it on origin recovery", async () => {
  vi.useFakeTimers();
  const mock = createMockTransport();
  const origin = new DaemonClient({
    url: "ws://origin",
    clientId: "disposed-route-origin",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(origin);
  const route = createHostChannelTransport(origin, "child", "scope", null)({ url: "ws://route" });
  const opened = vi.fn();
  const closed = vi.fn();
  route.onOpen(opened);
  route.onClose(closed);
  route.close();
  const connecting = origin.connect();
  mock.triggerOpen({ features: { ownedSubscriptions: true, connectedHosts: true } });
  await connecting;
  await vi.advanceTimersByTimeAsync(0);
  expect(opened).not.toHaveBeenCalled();
  expect(closed).toHaveBeenCalledTimes(1);
});

describe("findWorkspace", () => {
  function makeWorkspaceEntry(id: string, overrides?: Partial<Record<string, unknown>>) {
    return {
      id,
      projectId: "prj_1",
      projectDisplayName: "Project 1",
      projectRootPath: "/tmp/project",
      workspaceDirectory: `/tmp/project/${id}`,
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: id,
      archivingAt: null,
      status: "done",
      activityAt: null,
      diffStat: null,
      gitRuntime: null,
      ...overrides,
    };
  }

  test("sends filter.query with includeBackground when supported and paginates to the exact id match", async () => {
    const logger = createMockLogger();
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen({
      features: { workspaceMultiplicity: true, backgroundWorkspaces: true },
    });
    await connectPromise;

    const targetId = "wks_target";
    const finding = client.findWorkspace(targetId, { requestId: "req-find-1" });

    const firstRequest = parseSentFrame(mock.sent[0]);
    expect(firstRequest).toMatchObject({
      type: "fetch_workspaces_request",
      requestId: "req-find-1",
      filter: { query: targetId, includeBackground: true },
      page: { limit: 200 },
    });

    // First page returns a workspace whose name contains targetId, plus a next cursor.
    mock.triggerMessage(
      wrapSessionMessage({
        type: "fetch_workspaces_response",
        payload: {
          requestId: "req-find-1",
          entries: [makeWorkspaceEntry("wks_other", { name: `notes-${targetId}` })],
          emptyProjects: [],
          pageInfo: { nextCursor: "cursor-page-2", prevCursor: null, hasMore: true },
        },
      }),
    );

    await vi.waitFor(() => expect(mock.sent).toHaveLength(2));
    const secondRequest = parseSentFrame(mock.sent[1]);
    expect(secondRequest).toMatchObject({
      type: "fetch_workspaces_request",
      filter: { query: targetId, includeBackground: true },
      page: { limit: 200, cursor: "cursor-page-2" },
    });
    expect(secondRequest.requestId).not.toBe("req-find-1");

    const targetEntry = makeWorkspaceEntry(targetId, { background: true });
    mock.triggerMessage(
      wrapSessionMessage({
        type: "fetch_workspaces_response",
        payload: {
          requestId: secondRequest.requestId,
          entries: [targetEntry],
          emptyProjects: [],
          pageInfo: { nextCursor: null, prevCursor: "cursor-page-2", hasMore: false },
        },
      }),
    );

    const found = await finding;
    expect(found).toMatchObject({ id: targetId, background: true });
  });

  test("sends filter.query without includeBackground on hosts that lack backgroundWorkspaces", async () => {
    const logger = createMockLogger();
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen({
      features: { workspaceMultiplicity: true },
    });
    await connectPromise;

    const targetId = "wks_older";
    const finding = client.findWorkspace(targetId);

    const request = parseSentFrame(mock.sent[0]);
    expect(request).toMatchObject({
      type: "fetch_workspaces_request",
      filter: { query: targetId },
      page: { limit: 200 },
    });
    expect(request.filter).not.toHaveProperty("includeBackground");

    mock.triggerMessage(
      wrapSessionMessage({
        type: "fetch_workspaces_response",
        payload: {
          requestId: request.requestId,
          entries: [makeWorkspaceEntry(targetId)],
          emptyProjects: [],
          pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
        },
      }),
    );

    await expect(finding).resolves.toMatchObject({ id: targetId });
  });
});

describe("agent queue RPCs and observation", () => {
  const QUEUED_ITEM = {
    id: "msg-1",
    seq: 1,
    enqueuedAt: "2026-11-30T08:00:00.000Z",
    text: "Check tests",
    sender: { kind: "user" as const },
    held: false,
    state: "queued" as const,
  };

  async function connectQueueClient(features: Record<string, boolean>) {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "queue-client",
      transportFactory: () => transport.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({ features });
    await connecting;
    return { client, transport };
  }

  test("gates queue methods when host lacks agentMessageQueue", async () => {
    const { client, transport } = await connectQueueClient({ ownedSubscriptions: true });
    await expect(client.listAgentQueue("agent-a")).rejects.toThrow("Update the host");
    await expect(client.withdrawAgentQueueItem("agent-a", "msg-1")).rejects.toThrow(
      "Update the host",
    );
    await expect(client.promoteAgentQueueItem("agent-a", "msg-1", "steer")).rejects.toThrow(
      "Update the host",
    );
    expect(() => client.agentQueue("agent-a")).toThrow("Update the host");
    expect(transport.sent).toHaveLength(0);
  });

  test("lists, withdraws, promotes, and syncs the agent queue", async () => {
    const { client, transport } = await connectQueueClient({
      ownedSubscriptions: true,
      agentMessageQueue: true,
    });

    const listPromise = client.listAgentQueue("agent-a");
    const listReq = await vi.waitFor(() => {
      const sent = parseSentFrame(transport.sent.at(-1));
      expect(sent).toEqual({
        type: "agent.queue.sync.request",
        requestId: expect.any(String),
        args: { agentId: "agent-a" },
      });
      return sent;
    });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.sync.response",
        payload: {
          requestId: listReq.requestId,
          sync: { mode: "snapshot", epoch: "epoch-1", headSeq: 2, reason: "no_cursor" },
          snapshot: { items: [{ seq: 1, value: QUEUED_ITEM }], meta: { held: true } },
          error: null,
        },
      }),
    );
    await expect(listPromise).resolves.toEqual({ held: true, items: [QUEUED_ITEM] });

    const withdrawOk = client.withdrawAgentQueueItem("agent-a", "msg-1");
    const withdrawReq1 = parseSentFrame(transport.sent.at(-1));
    expect(withdrawReq1).toMatchObject({
      type: "agent.queue.withdraw.request",
      agentId: "agent-a",
      messageId: "msg-1",
    });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.withdraw.response",
        payload: {
          requestId: withdrawReq1.requestId,
          agentId: "agent-a",
          messageId: "msg-1",
          withdrawn: true,
          item: QUEUED_ITEM,
          reason: null,
          error: null,
        },
      }),
    );
    await expect(withdrawOk).resolves.toEqual({ withdrawn: true, item: QUEUED_ITEM });

    const withdrawMiss = client.withdrawAgentQueueItem("agent-a", "msg-2");
    const withdrawReq2 = parseSentFrame(transport.sent.at(-1));
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.withdraw.response",
        payload: {
          requestId: withdrawReq2.requestId,
          agentId: "agent-a",
          messageId: "msg-2",
          withdrawn: false,
          item: null,
          reason: "already_dispatching",
          error: null,
        },
      }),
    );
    await expect(withdrawMiss).resolves.toEqual({
      withdrawn: false,
      reason: "already_dispatching",
    });

    const promoteOk = client.promoteAgentQueueItem("agent-a", "msg-1", "interrupt");
    const promoteReq1 = parseSentFrame(transport.sent.at(-1));
    expect(promoteReq1).toMatchObject({
      type: "agent.queue.promote.request",
      agentId: "agent-a",
      messageId: "msg-1",
      activeTurnBehavior: "interrupt",
    });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.promote.response",
        payload: {
          requestId: promoteReq1.requestId,
          agentId: "agent-a",
          messageId: "msg-1",
          promoted: true,
          reason: null,
          error: null,
        },
      }),
    );
    await expect(promoteOk).resolves.toEqual({ promoted: true });

    const promoteWithDispatched = client.promoteAgentQueueItem("agent-a", "msg-2", "steer");
    const promoteReqDispatched = parseSentFrame(transport.sent.at(-1));
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.promote.response",
        payload: {
          requestId: promoteReqDispatched.requestId,
          agentId: "agent-a",
          messageId: "msg-2",
          promoted: true,
          dispatchedIds: ["msg-1", "msg-2"],
          reason: null,
          error: null,
        },
      }),
    );
    await expect(promoteWithDispatched).resolves.toEqual({
      promoted: true,
      dispatchedIds: ["msg-1", "msg-2"],
    });

    const promoteMiss = client.promoteAgentQueueItem("agent-a", "msg-9", "steer");
    const promoteReq2 = parseSentFrame(transport.sent.at(-1));
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.promote.response",
        payload: {
          requestId: promoteReq2.requestId,
          agentId: "agent-a",
          messageId: "msg-9",
          promoted: false,
          reason: "not_found",
          error: null,
        },
      }),
    );
    await expect(promoteMiss).resolves.toEqual({ promoted: false, reason: "not_found" });

    // Listing left nothing behind: the store asks for its own snapshot.
    const store = client.agentQueue("agent-a");
    const unsubscribe = store.subscribe(() => {});
    expect(store.getSnapshot()).toMatchObject({ status: "loading", data: null });
    const subReq = await vi.waitFor(() => {
      const sent = parseSentFrame(transport.sent.at(-1));
      expect(sent).toEqual({
        type: "agent.queue.sync.request",
        requestId: expect.any(String),
        args: { agentId: "agent-a" },
        subscribe: {},
      });
      return sent;
    });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.sync.response",
        payload: {
          requestId: subReq.requestId,
          subscriptionId: "sub-q",
          sync: { mode: "snapshot", epoch: "epoch-1", headSeq: 3, reason: "no_cursor" },
          snapshot: { items: [], meta: { held: true } },
          error: null,
        },
      }),
    );
    await vi.waitFor(() =>
      expect(store.getSnapshot()).toMatchObject({
        status: "ready",
        data: { items: [], meta: { held: true } },
        error: null,
      }),
    );
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.queue.update",
        payload: {
          subscriptionId: "sub-q",
          epoch: "epoch-1",
          prevSeq: 3,
          seq: 4,
          event: {
            upserts: [{ seq: 4, value: { ...QUEUED_ITEM, state: "dispatching" } }],
            removals: [],
            meta: { held: false },
          },
        },
      }),
    );
    await vi.waitFor(() =>
      expect(store.getSnapshot()).toMatchObject({
        status: "ready",
        data: { items: [{ ...QUEUED_ITEM, state: "dispatching" }], meta: { held: false } },
      }),
    );
    unsubscribe();
    await vi.waitFor(() =>
      expect(parseSentFrame(transport.sent.at(-1))).toMatchObject({
        type: "subscription.release.request",
        subscriptionId: "sub-q",
      }),
    );
  });

  test("listArchivedWorkspaces aborts pre-aborted and in-flight requests via AbortSignal", async () => {
    const { client, transport } = await connectQueueClient({ workspaceArchiveList: true });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      client.listArchivedWorkspaces({ limit: 20, query: "billing", signal: preAborted.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(transport.sent).toHaveLength(0);

    const controller = new AbortController();
    const pending = client.listArchivedWorkspaces({
      limit: 20,
      query: "billing",
      includeBackground: true,
      signal: controller.signal,
    });
    const sentFrame = await vi.waitFor(() => {
      const sent = parseSentFrame(transport.sent.at(-1));
      expect(sent).toEqual({
        type: "workspace.archive.list.request",
        requestId: expect.any(String),
        limit: 20,
        query: "billing",
        includeBackground: true,
      });
      return sent;
    });

    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    // A late wire response after abort is harmlessly ignored.
    transport.triggerMessage(
      wrapSessionMessage({
        type: "workspace.archive.list.response",
        payload: { requestId: sentFrame.requestId, workspaces: [], hasMore: false },
      }),
    );
  });
});

test("gates managed_directory creation on features.projectlessWorkspaces and keeps capability opt-in", async () => {
  const mock = createMockTransport();
  const defaultClient = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(defaultClient);

  const connectPromise = defaultClient.connect();
  mock.triggerOpen({ preserveSent: true, features: {} });
  await connectPromise;

  const helloFrame = JSON.parse(assertStr(mock.sent[0])) as {
    type: string;
    capabilities?: Record<string, unknown>;
  };
  expect(helloFrame.type).toBe("hello");
  expect(helloFrame.capabilities?.[CLIENT_CAPS.projectlessWorkspaces]).toBeUndefined();

  await expect(
    defaultClient.createWorkspace({ source: { kind: "managed_directory" } }),
  ).rejects.toThrow("Update the host to use projectless workspaces.");

  const capableMock = createMockTransport();
  const capableClient = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_capable",
    capabilities: { [CLIENT_CAPS.projectlessWorkspaces]: true },
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => capableMock.transport,
  });
  clients.push(capableClient);

  const capableConnect = capableClient.connect();
  capableMock.triggerOpen({ preserveSent: true, features: { projectlessWorkspaces: true } });
  await capableConnect;

  const capableHello = JSON.parse(assertStr(capableMock.sent[0])) as {
    capabilities?: Record<string, unknown>;
  };
  expect(capableHello.capabilities?.[CLIENT_CAPS.projectlessWorkspaces]).toBe(true);

  const sentBeforeCreate = capableMock.sent.length;
  const pending = capableClient.createWorkspace({
    requestId: "req-managed-1",
    source: { kind: "managed_directory" },
    title: "Standalone",
  });
  expect(parseSentFrame(capableMock.sent[sentBeforeCreate])).toMatchObject({
    type: "workspace.create.request",
    requestId: "req-managed-1",
    source: { kind: "managed_directory" },
    title: "Standalone",
  });

  capableMock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.create.response",
      payload: {
        requestId: "req-managed-1",
        error: null,
        setupTerminalId: null,
        workspace: {
          id: "wks_1234567890abcdef",
          projectId: null,
          projectDisplayName: null,
          projectRootPath: null,
          workspaceDirectory: "/tmp/ren/workspaces/wks_1234567890abcdef",
          projectKind: null,
          workspaceKind: "directory",
          name: "Standalone",
          archivingAt: null,
          status: "done",
          statusEnteredAt: null,
          activityAt: null,
          diffStat: { additions: 0, deletions: 0 },
          gitRuntime: null,
        },
      },
    }),
  );

  await expect(pending).resolves.toMatchObject({
    error: null,
    workspace: {
      id: "wks_1234567890abcdef",
      projectId: null,
      projectDisplayName: null,
    },
  });
});

test("starts the first agent of a managed_directory workspace in the directory the host allocates", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_managed_agent",
    capabilities: { [CLIENT_CAPS.projectlessWorkspaces]: true },
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen({
    preserveSent: true,
    features: { projectlessWorkspaces: true },
  });
  await connecting;

  const sentBeforeCreate = mock.sent.length;
  void client
    .createWorkspace({
      requestId: "req-managed-agent",
      source: { kind: "managed_directory" },
      agent: { config: { provider: "mock", cwd: "" }, initialPrompt: "Sketch a parser" },
    })
    .catch(() => undefined);

  await vi.waitFor(() => expect(mock.sent.length).toBeGreaterThan(sentBeforeCreate));
  expect(parseSentFrame(mock.sent[sentBeforeCreate])).toMatchObject({
    type: "workspace.create.request",
    source: { kind: "managed_directory" },
    agent: { config: { provider: "mock", cwd: "" }, initialPrompt: "Sketch a parser" },
  });
});

test.each([
  { kind: "directory" as const, path: "/work/api", projectId: "api" },
  { kind: "worktree" as const, cwd: "/work/api", projectId: "api", worktreeSlug: "calm-otter" },
])("still requires a cwd for the first agent of a $kind workspace", async (source) => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: `clsk_unit_${source.kind}_agent`,
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen({ preserveSent: true, features: {} });
  await connecting;
  const sentBeforeCreate = mock.sent.length;

  await expect(
    client.createWorkspace({
      requestId: `req-${source.kind}-agent`,
      source,
      agent: { config: { provider: "mock", cwd: "" }, initialPrompt: "Sketch a parser" },
    }),
  ).rejects.toThrow("createAgent requires provider and cwd");
  expect(mock.sent.length).toBe(sentBeforeCreate);
});
test.each([
  {
    local: false,
    expectedDefault: {
      type: "authentication.start.request",
      sourceId: "demo-source",
      methodId: "default",
      isLocalClient: false,
    },
    expectDefaultHasKey: true,
    expectedForced: { isLocalClient: false },
  },
  {
    local: true,
    expectedDefault: {
      type: "authentication.start.request",
      sourceId: "demo-source",
      methodId: "default",
    },
    expectDefaultHasKey: false,
    expectedForced: { isLocalClient: true },
  },
])(
  "authentication.start forwards locality correctly when transport.local=$local",
  async ({ local, expectedDefault, expectDefaultHasKey, expectedForced }) => {
    const mock = createMockTransport();
    mock.transport.local = local;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: `clsk_unit_auth_local_${String(local)}`,
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connecting = client.connect();
    mock.triggerOpen({ preserveSent: true, features: { pluginAuthentication: true } });
    await connecting;

    const sentBeforeDefault = mock.sent.length;
    void client.authentication.start("demo-source", "default").catch(() => undefined);
    await vi.waitFor(() => expect(mock.sent.length).toBeGreaterThan(sentBeforeDefault));
    const defaultPayload = parseSentFrame(mock.sent[sentBeforeDefault]) as {
      type?: string;
      sourceId?: string;
      methodId?: string;
      isLocalClient?: boolean;
    };
    expect(defaultPayload).toMatchObject(expectedDefault);
    expect("isLocalClient" in defaultPayload).toBe(expectDefaultHasKey);

    // Even if a caller passes { isLocalClient: true } on a non-local transport, client still sends false.
    const sentBeforeForced = mock.sent.length;
    void client.authentication
      .start("demo-source", "default", { isLocalClient: true })
      .catch(() => undefined);
    await vi.waitFor(() => expect(mock.sent.length).toBeGreaterThan(sentBeforeForced));
    const forcedPayload = parseSentFrame(mock.sent[sentBeforeForced]) as {
      isLocalClient?: boolean;
    };
    expect(forcedPayload).toMatchObject(expectedForced);
  },
);

interface GatedCall {
  call: (client: DaemonClient) => unknown;
  /** Features the older host does have, to get past an earlier gate. */
  has?: Record<string, boolean>;
  /** Set for gates that reject with HostFeatureUnsupportedError. */
  feature?: string;
}

const cursor = { epoch: "epoch-1", seq: 1 };
const agentInput = { provider: "claude", cwd: "/repo" };
const backgroundWorkItem: Parameters<DaemonClient["stopAgentBackgroundWork"]>[1] = {
  id: "bash-1",
  kind: "shell",
  description: "sleep 20",
  startedAt: "2026-10-06T10:00:00.000Z",
  canStop: true,
  stopToken: "token",
};
const persistence = { provider: "claude", sessionId: "session" };
const directory = { kind: "directory" as const, path: "/repo" };

const gatedCalls: Record<string, GatedCall> = {
  inspectWorkspaceArchive: { call: (c) => c.inspectWorkspaceArchive(["w"]) },
  "createAgent in the background": {
    call: (c) => c.createAgent({ ...agentInput, background: true }),
  },
  "createAgent in the background of a workspace": {
    call: (c) => c.createAgent({ ...agentInput, background: true, workspaceId: "w" }),
  },
  "createAgent with metadata": { call: (c) => c.createAgent({ ...agentInput, metadata: {} }) },
  "createAgent with a tool policy": {
    call: (c) =>
      c.createAgent({ ...agentInput, toolPolicy: { preapproved: [], unmatched: "deny" } }),
  },
  "createWorkspace in a managed directory": {
    call: (c) => c.createWorkspace({ source: { kind: "managed_directory" } }),
  },
  "createWorkspace in the background": {
    call: (c) => c.createWorkspace({ source: directory, background: true }),
  },
  "createWorkspace with metadata": {
    call: (c) => c.createWorkspace({ source: directory, metadata: {} }),
  },
  "observeAgents with background": { call: (c) => c.observeAgents({ includeBackground: true }) },
  "observeWorkspaces with background": {
    call: (c) => c.observeWorkspaces({ includeBackground: true }),
  },
  "fetchAgents with background": { call: (c) => c.fetchAgents({ includeBackground: true }) },
  "fetchWorkspaces with background": {
    call: (c) => c.fetchWorkspaces({ includeBackground: true }),
  },
  "fetchAgentHistory with background": {
    call: (c) => c.fetchAgentHistory({ filter: { includeBackground: true } }),
  },
  setAgentMetadata: { call: (c) => c.setAgentMetadata("a", {}) },
  setWorkspaceMetadata: { call: (c) => c.setWorkspaceMetadata("w", {}) },
  "resumeAgent with a tool policy": {
    call: (c) => c.resumeAgent(persistence, { toolPolicy: { preapproved: [], unmatched: "deny" } }),
  },
  listProviderSubagents: {
    call: (c) => c.listProviderSubagents("a"),
    feature: "providerSubagents",
  },
  listRunningProviderSubagents: {
    call: (c) => c.listRunningProviderSubagents(),
    feature: "renProviderSubagentsRunning",
  },
  listProviderSubagentsBatch: {
    call: (c) => c.listProviderSubagentsBatch(["a"]),
    feature: "renProviderSubagentsRunning",
  },
  listAgentBackgroundWork: { call: (c) => c.listAgentBackgroundWork("a") },
  stopAgentBackgroundWork: { call: (c) => c.stopAgentBackgroundWork("a", backgroundWorkItem) },
  listAgentQueue: { call: (c) => c.listAgentQueue("a"), feature: "agentMessageQueue" },
  agentQueue: { call: (c) => c.agentQueue("a"), feature: "agentMessageQueue" },
  withdrawAgentQueueItem: {
    call: (c) => c.withdrawAgentQueueItem("a", "m"),
    feature: "agentMessageQueue",
  },
  promoteAgentQueueItem: {
    call: (c) => c.promoteAgentQueueItem("a", "m", "steer"),
    feature: "agentMessageQueue",
  },
  fetchProviderSubagentTimeline: {
    call: (c) => c.fetchProviderSubagentTimeline("a", "s"),
    feature: "projectedSubagentTimeline",
  },
  buildAgentForkContext: {
    call: (c) => c.buildAgentForkContext("a"),
    feature: "agentForkContext",
  },
  "buildAgentForkContext from a cursor": {
    call: (c) => c.buildAgentForkContext("a", { boundaryCursor: cursor }),
    has: { agentForkContext: true },
    feature: "agentForkContextCursor",
  },
  "sendAgentMessage from an agent": {
    call: (c) => c.sendAgentMessage("a", "hi", { sourceAgentId: "b" }),
  },
  "sendAgentMessage from a qualified agent": {
    call: (c) => c.sendAgentMessage("a", "hi", { sourceAgentServerId: "s" }),
  },
  "sendAgentMessage queued": {
    call: (c) => c.sendAgentMessage("a", "hi", { activeTurnBehavior: "queue" }),
  },
  "sendAgentMessage steered by an agent": {
    call: (c) => c.sendAgentMessage("a", "hi", { sourceAgentId: "b", activeTurnBehavior: "steer" }),
    has: { agentMessageProvenance: true },
  },
  "sendAgentMessage with a provider switch": {
    call: (c) =>
      c.sendAgentMessage("a", "hi", {
        activeTurnBehavior: "queue",
        providerSwitch: { provider: "claude" },
      }),
    feature: "imperativeProviderSwitch",
  },
  "sendAgentMessage from an agent with a provider switch": {
    call: (c) =>
      c.sendAgentMessage("a", "hi", {
        sourceAgentId: "b",
        activeTurnBehavior: "queue",
        providerSwitch: { provider: "claude" },
      }),
    has: { providerSwitching: true, agentMessageQueue: true, agentMessageProvenance: true },
    feature: "imperativeProviderSwitch",
  },
  "sendAgentMessage with an unqueued provider switch": {
    call: (c) => c.sendAgentMessage("a", "hi", { providerSwitch: { provider: "claude" } }),
    has: { providerSwitching: true, agentMessageQueue: true },
    feature: "imperativeProviderSwitch",
  },
  switchAgentProvider: {
    call: (c) => c.switchAgentProvider("a", { provider: "claude" }),
    has: { providerSwitching: true },
    feature: "imperativeProviderSwitch",
  },
  switchAgentProviderAndSendLegacy: {
    call: (c) => c.switchAgentProviderAndSendLegacy("a", { provider: "claude", text: "go" }),
    feature: "providerSwitching",
  },
  "switchAgentProviderAndSendLegacy queued": {
    call: (c) =>
      c.switchAgentProviderAndSendLegacy("a", {
        provider: "claude",
        text: "go",
        activeTurnBehavior: "queue",
      }),
    has: { providerSwitching: true },
    feature: "agentMessageQueue",
  },
  rewindAgent: { call: (c) => c.rewindAgent("a", "m", "files"), feature: "rewind" },
  applyAgentConfig: {
    call: (c) => c.applyAgentConfig("a", { modeId: "plan" }),
    feature: "agentConfigApply",
  },
  getDaemonStatus: { call: (c) => c.getDaemonStatus() },
  reloadDaemonConfig: { call: (c) => c.reloadDaemonConfig() },
  setDaemonPassword: { call: (c) => c.setDaemonPassword({ password: null }) },
  getAccessStatus: { call: (c) => c.getAccessStatus() },
  setAccessPolicy: { call: (c) => c.setAccessPolicy({}) },
  listAccessAccounts: { call: (c) => c.listAccessAccounts() },
  updateAccessAccount: { call: (c) => c.updateAccessAccount({ accountId: "id" }) },
  revokeAccessAccount: { call: (c) => c.revokeAccessAccount("id") },
  revokeAccessCredential: { call: (c) => c.revokeAccessCredential("id") },
  setAccessAccountAvatar: { call: (c) => c.setAccessAccountAvatar({ source: { kind: "none" } }) },
  getAccessAccountAvatar: { call: (c) => c.getAccessAccountAvatar("id") },
  createAccessInvitation: { call: (c) => c.createAccessInvitation({ targetKind: "self" }) },
  listAccessInvitations: { call: (c) => c.listAccessInvitations() },
  revokeAccessInvitation: { call: (c) => c.revokeAccessInvitation("id") },
  upsertExternalAccessAccount: {
    call: (c) =>
      c.upsertExternalAccessAccount({ issuer: "i", subject: "s", label: "l", permissions: [] }),
  },
  evictAccessSessions: { call: (c) => c.evictAccessSessions({ sessionId: "id" }) },
  setAccessSessionScope: { call: (c) => c.setAccessSessionScope("id", null) },
  listUsageReports: { call: (c) => c.listUsageReports() },
  "authentication.listSources": { call: (c) => c.authentication.listSources() },
  "authentication.start": { call: (c) => c.authentication.start("s", "m") },
  "authentication.input": { call: (c) => c.authentication.input("a", "p", "v") },
  "authentication.cancel": { call: (c) => c.authentication.cancel("a") },
  "authentication.disconnect": { call: (c) => c.authentication.disconnect("s") },
  "authentication.revoke": { call: (c) => c.authentication.revoke("s") },
  "authentication.observeSources": { call: (c) => c.authentication.observeSources() },
  "authentication.observeAttempt": { call: (c) => c.authentication.observeAttempt("a") },
  installPluginSource: { call: (c) => c.installPluginSource({ source: "s" }) },
  previewPluginUpdates: { call: (c) => c.previewPluginUpdates() },
  applyPluginUpdates: { call: (c) => c.applyPluginUpdates([]) },
  setPluginRequired: { call: (c) => c.setPluginRequired("p", true) },
  "invokePluginRpc with bytes": { call: (c) => c.invokePluginRpc("p", "m", new Uint8Array()) },
  assertPermissionConfirmationSupported: {
    call: (c) => c.assertPermissionConfirmationSupported(),
    feature: "ownedSubscriptions",
  },
  "observeTerminals across workspaces": { call: (c) => c.observeTerminals({}) },
  requireTerminalKeepCapability: { call: (c) => requireTerminalKeepCapability(c, "the host") },
};

function createGatedClient() {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_feature_gates",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  return { client, mock };
}

const hostless: Record<string, (gated: ReturnType<typeof createGatedClient>) => Promise<void>> = {
  "before connecting": async () => {},
  "while waiting for server_info": async ({ client, mock }) => {
    void client.connect().catch(() => {});
    mock.triggerOpen({ skipServerInfo: true });
  },
  "after losing the connection": async ({ client, mock }) => {
    const connected = client.connect();
    mock.triggerOpen({ features: {} });
    await connected;
    mock.triggerClose({ code: 1006, reason: "network lost" });
  },
};

describe.each(Object.entries(hostless))("feature gates %s", (_state, reach) => {
  test.each(Object.entries(gatedCalls))(
    "%s reports the transport, not the host",
    async (_name, { call }) => {
      const gated = createGatedClient();
      await reach(gated);

      await expect(async () => call(gated.client)).rejects.toMatchObject({
        name: "DaemonConnectionError",
        message: "Transport not connected",
        code: "DAEMON_CONNECTION_LOST",
      });
    },
  );
});

test.each(Object.entries(gatedCalls))(
  "%s asks to update a connected older host",
  async (_name, { call, has, feature }) => {
    const { client, mock } = createGatedClient();
    const connected = client.connect();
    mock.triggerOpen({ features: has ?? {} });
    await connected;

    const rejection = feature
      ? { name: "HostFeatureUnsupportedError", feature }
      : { name: expect.not.stringContaining("HostFeatureUnsupportedError") };
    await expect(async () => call(client)).rejects.toMatchObject({
      ...rejection,
      message: expect.stringMatching(/Update (the|it)/),
    });
    expect(mock.sent).toEqual([]);
  },
);
