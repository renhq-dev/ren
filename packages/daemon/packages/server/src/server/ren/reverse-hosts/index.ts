import { randomUUID } from "node:crypto";
import type { HostSummary } from "@ren/protocol/hosts";
import {
  WSOutboundMessageSchema,
  parseServerInfoStatusPayload,
  type SessionInboundMessage,
} from "@ren/protocol/messages";
import { createSerialQueue } from "../utils.js";
import { HostError, type ConnectedHosts } from "../../connected-hosts/index.js";
import type {
  OwnedSubscription,
  SessionDelivery,
} from "../../session/owned-subscriptions/index.js";
import {
  createReverseHostFrameSerializer,
  decodeFrame,
  HANDSHAKE_TIMEOUT_MS,
  MAX_ROUTES,
  parseHostHello,
  PendingFrames,
} from "./frames.js";

type Request = Extract<SessionInboundMessage, { type: `ren.reverse_host.${string}` }>;
type CloseCode = Extract<Request, { type: "ren.reverse_host.close.request" }>["code"];
type RouteInput = Parameters<ConnectedHosts["openRoute"]>[0];
type Route = {
  close(code?: CloseCode): void;
  receive(data: string | Uint8Array): void;
};
type Link = {
  serverId: string;
  owner: OwnedSubscription;
  subscriptionId: string | undefined;
  buffered(): number | null;
  routes: Map<string, Route>;
  pending: PendingFrames;
};

export class ReverseHosts {
  private readonly peers = new Map<
    string,
    { principalId: string; summary: HostSummary; link?: Link }
  >();
  private readonly links = new Map<object, Link>();

  private readonly selfId: string;

  constructor(selfId: string) {
    this.selfId = selfId;
  }

  merge(explicit: ConnectedHosts): Pick<ConnectedHosts, "list" | "openRoute"> {
    return {
      list: async () => {
        const directory = await explicit.list();
        const seen = new Set<string>();
        directory.hosts = directory.hosts.filter(({ serverId }) => {
          if (!serverId) return true;
          if (seen.has(serverId)) return false;
          seen.add(serverId);
          return true;
        });
        for (const [id, peer] of this.peers) {
          if (!seen.has(id)) directory.hosts.push(structuredClone(peer.summary));
        }
        return directory;
      },
      openRoute: async (input) => {
        try {
          return await explicit.openRoute(input);
        } catch (error) {
          const peer = this.peers.get(input.serverId);
          if (!(error instanceof HostError) || error.code !== "host_unknown" || !peer) throw error;
          if (!peer.link) throw new HostError("host_offline", "Host is offline", input.serverId);
          return openRoute(peer.link, input);
        }
      },
    };
  }

  disconnect(socket: object, reason: "host_offline" | "permission_denied" = "host_offline") {
    const link = this.links.get(socket);
    if (!link) return;
    this.links.delete(socket);
    const { serverId } = link;
    const peer = this.peers.get(serverId);
    if (peer?.link === link) {
      this.peers.delete(serverId);
      if (reason !== "permission_denied")
        this.peers.set(serverId, {
          principalId: peer.principalId,
          summary: { ...peer.summary, status: "offline", connectedAt: null },
        });
    }
    for (const route of link.routes.values()) route.close(reason);
    void link.owner.release();
  }

  dispatch(
    socket: object,
    delivery: SessionDelivery,
    message: SessionInboundMessage,
    principalId: string | null,
    buffered: () => number | null,
  ): void {
    const fail = (error: string) =>
      delivery.protocolFailure(socket, {
        ...("requestId" in message && message.requestId ? { requestId: message.requestId } : {}),
        requestType: message.type,
        code: "invalid_message",
        error,
      });
    if (principalId === null) {
      fail("Reverse hosts require a direct daemon link");
      return;
    }
    const link = this.links.get(socket);
    if (message.type === "ren.reverse_host.register.request") {
      const { serverId, label, version, requestId } = message;
      if (serverId === this.selfId) {
        fail("Cannot register this daemon as a reverse host");
        return;
      }
      if (link) {
        fail("Daemon link is already registered");
        return;
      }
      const previous = this.peers.get(serverId);
      if (previous && previous.principalId !== principalId) {
        fail("Reverse host belongs to another principal");
        return;
      }
      if (!previous && this.peers.size >= 128) {
        const offline = [...this.peers].find(([, peer]) => !peer.link);
        if (!offline) {
          fail("Reverse host limit reached");
          return;
        }
        this.peers.delete(offline[0]);
      }
      const owner = delivery.begin("reverse-host", undefined, () => this.disconnect(socket));
      if (previous?.link) this.disconnect(previous.link.owner.source);
      const next = {
        serverId,
        owner,
        subscriptionId: delivery.isModern(socket) ? owner.responseId : undefined,
        buffered,
        routes: new Map<string, Route>(),
        pending: new PendingFrames(),
      };
      this.links.set(socket, next);
      const now = new Date().toISOString();
      this.peers.set(serverId, {
        principalId,
        link: next,
        summary: {
          registrationId: previous?.summary.registrationId ?? `hst_${randomUUID()}`,
          serverId,
          label,
          source: { id: "reverse", key: serverId },
          metadata: {},
          enabled: true,
          status: "online",
          targetDescription: "Reverse daemon link",
          lastOnlineAt: now,
          nextRetryAt: null,
          error: null,
          version,
          connectedAt: now,
        },
      });
      delivery.reply({ type: "ren.reverse_host.register.response", payload: { requestId } });
      return;
    }
    if (message.type === "ren.reverse_host.unregister.request") {
      this.disconnect(socket, "permission_denied");
      delivery.reply({
        type: "ren.reverse_host.unregister.response",
        payload: { requestId: message.requestId },
      });
      return;
    }
    if (!link) return;
    if (message.type === "ren.reverse_host.close.request") {
      link.routes.get(message.routeId)?.close(message.code);
    } else if (message.type === "ren.reverse_host.frame.request") {
      const route = link.routes.get(message.routeId);
      if (!route) return;
      const data = decodeFrame(message);
      if (data === null) route.close("resource_limit");
      else route.receive(data);
    }
  }
}

function checkHandshake(data: string | Uint8Array, serverId: string) {
  if (typeof data !== "string") return "host_offline";
  try {
    const envelope = WSOutboundMessageSchema.parse(JSON.parse(data));
    if (envelope.type === "hello.rejected") return "authentication_failed";
    if (
      envelope.type !== "session" ||
      envelope.message.type !== "status" ||
      envelope.message.payload.status !== "server_info"
    )
      return "ignore";
    const info = parseServerInfoStatusPayload(envelope.message.payload);
    if (!info) return "host_offline";
    if (info.serverId !== serverId) return "server_id_mismatch";
    if (info.features?.connectedHosts !== true) return "unsupported_capability";
    return "verified";
  } catch {
    return "host_offline";
  }
}

function openRoute(link: Link, input: RouteInput) {
  input.signal.throwIfAborted();
  if (link.routes.size >= MAX_ROUTES)
    throw new HostError("resource_limit", "Too many reverse routes", input.serverId);
  const routeId = randomUUID();
  const serializeFrame = createReverseHostFrameSerializer(routeId, link.subscriptionId);
  const abort = () => close();
  const timer = setTimeout(abort, HANDSHAKE_TIMEOUT_MS);
  timer.unref();
  const close = (
    code: CloseCode | "authentication_failed" | "unsupported_capability" = "host_offline",
  ) => {
    if (!link.routes.delete(routeId)) return;
    clearTimeout(timer);
    input.signal.removeEventListener("abort", abort);
    const wireCode =
      code === "authentication_failed" || code === "unsupported_capability" ? "host_offline" : code;
    link.owner.emit({ type: "ren.reverse_host.close", payload: { routeId, code: wireCode } });
    input.ended(code, `Reverse host channel closed (${code})`);
  };
  let handshake: "hello" | "server_info" | "verified" = "hello";
  const forward = createSerialQueue();
  link.routes.set(routeId, {
    close,
    receive(data): void {
      if (handshake !== "verified") {
        const result = checkHandshake(data, link.serverId);
        if (result === "ignore") return;
        if (result !== "verified" || handshake === "hello") {
          close(result === "verified" ? "host_offline" : result);
          return;
        }
        handshake = "verified";
        clearTimeout(timer);
      }
      const release = link.pending.reserve(Buffer.byteLength(data));
      if (!release) {
        close("resource_limit");
        return;
      }
      void forward(async () => {
        try {
          if (link.routes.has(routeId)) await input.frame(data);
        } catch {
          close("resource_limit");
        } finally {
          release();
        }
      });
    },
  });
  input.signal.addEventListener("abort", abort, { once: true });
  void link.owner
    .emitAndWait({
      type: "ren.reverse_host.open",
      payload: { routeId, permissions: [...input.permissions] },
    })
    .catch(abort);
  return {
    close: abort,
    send(data: string | Uint8Array) {
      if (!link.routes.has(routeId)) throw new HostError("host_offline", "Host is offline");
      if (handshake === "hello") {
        try {
          parseHostHello(data);
        } catch {
          throw new HostError("invalid_message", "Expected hello");
        }
        handshake = "server_info";
      } else if (handshake !== "verified") {
        throw new HostError("host_offline", "Host identity has not been verified");
      }
      const frame = serializeFrame(data, link.buffered() ?? Infinity);
      if (!frame) {
        close("resource_limit");
        throw new HostError("resource_limit", "Reverse host output limit reached");
      }
      void link.owner.emitAndWait(frame.message, frame.serialized).catch(abort);
    },
  };
}
