import { randomUUID } from "node:crypto";
import type { HostSummary } from "@ren/protocol/hosts";
import {
  WSOutboundMessageSchema,
  parseServerInfoStatusPayload,
  type SessionInboundMessage,
} from "@ren/protocol/messages";
import { HostError, type ConnectedHosts } from "../../connected-hosts/index.js";
import type {
  OwnedSubscription,
  SessionDelivery,
} from "../../session/owned-subscriptions/index.js";
import { decodeFrame, encodeFrame, MAX_ROUTES } from "./frames.js";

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
  buffered(): number | null;
  routes: Map<string, Route>;
};

export class ReverseHosts {
  private readonly peers = new Map<string, { summary: HostSummary; link?: Link }>();
  private readonly links = new Map<object, Link>();

  constructor(private readonly selfId: string) {}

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
      if (reason === "permission_denied") this.peers.delete(serverId);
      else
        this.peers.set(serverId, {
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
    direct: boolean,
    buffered: () => number | null,
  ): void {
    const fail = (error: string) =>
      delivery.protocolFailure(socket, {
        ...("requestId" in message && message.requestId ? { requestId: message.requestId } : {}),
        requestType: message.type,
        code: "invalid_message",
        error,
      });
    if (!direct) {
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
      if (!previous && this.peers.size >= 128) {
        fail("Reverse host limit reached");
        return;
      }
      const owner = delivery.begin("reverse-host", undefined, () => this.disconnect(socket));
      if (previous?.link) this.disconnect(previous.link.owner.source);
      const next = { serverId, owner, buffered, routes: new Map<string, Route>() };
      this.links.set(socket, next);
      const now = new Date().toISOString();
      this.peers.set(serverId, {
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

function openRoute(link: Link, input: RouteInput) {
  input.signal.throwIfAborted();
  if (link.routes.size >= MAX_ROUTES)
    throw new HostError("resource_limit", "Too many reverse routes", input.serverId);
  const routeId = randomUUID();
  const abort = () => close();
  const close = (code: CloseCode = "host_offline") => {
    if (!link.routes.delete(routeId)) return;
    input.signal.removeEventListener("abort", abort);
    link.owner.emit({ type: "ren.reverse_host.close", payload: { routeId, code } });
    input.ended(code, `Reverse host channel closed (${code})`);
  };
  let verified = false;
  link.routes.set(routeId, {
    close,
    receive(data): void {
      if (!verified) {
        try {
          const envelope = WSOutboundMessageSchema.parse(JSON.parse(String(data)));
          const info =
            envelope.type === "session" && envelope.message.type === "status"
              ? parseServerInfoStatusPayload(envelope.message.payload)
              : null;
          verified = info?.serverId === link.serverId;
        } catch {
          verified = false;
        }
        if (!verified) {
          close("server_id_mismatch");
          return;
        }
      }
      void input.frame(data);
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
      const frame = encodeFrame(routeId, data, link.buffered() ?? Infinity);
      if (!frame) {
        close("resource_limit");
        throw new HostError("resource_limit", "Reverse host output limit reached");
      }
      void link.owner
        .emitAndWait({ type: "ren.reverse_host.frame", payload: frame.payload })
        .catch(abort);
    },
  };
}
