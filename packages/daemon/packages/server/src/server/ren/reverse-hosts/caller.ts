import { randomUUID } from "node:crypto";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  ReverseHostRouteSchema,
  SessionOutboundMessageSchema,
  type DaemonPermission,
} from "@ren/protocol/messages";
import { safeParseSkippingUnknownVariants } from "@ren/protocol/validation/unknown-variants";
import type { ConnectedHostsOptions } from "../../connected-hosts/index.js";
import { VirtualHostSocket } from "../../connected-hosts/link.js";
import {
  createReverseHostFrameRequestSerializer,
  decodeFrame,
  HANDSHAKE_TIMEOUT_MS,
  MAX_ROUTES,
  parseHostHello,
  PendingFrames,
} from "./frames.js";

export function registerReverseHost(
  self: ConnectedHostsOptions["self"],
  peerId: string,
  client: DaemonClient,
  admit: (socket: VirtualHostSocket, permissions: readonly DaemonPermission[]) => Promise<void>,
  ceiling: readonly DaemonPermission[],
) {
  const requestId = randomUUID();
  const sockets = new Map<string, VirtualHostSocket>();
  let registration: "pending" | "accepted" | "rejected" = "pending";
  const pending = new PendingFrames();
  const reject = (routeId: string, code: "resource_limit" | "host_offline") => {
    void client
      .sendReverseHostMessage({ type: "ren.reverse_host.close.request", routeId, code })
      .catch(() => {});
  };
  const rejectRegistration = () => {
    if (registration !== "pending") return;
    registration = "rejected";
    clearTimeout(timer);
    unsubscribe();
  };
  const timer = setTimeout(rejectRegistration, HANDSHAKE_TIMEOUT_MS);
  timer.unref();
  const unsubscribe = client.subscribeRawMessages((raw) => {
    if (!raw.type.startsWith("ren.reverse_host.") && raw.type !== "rpc_error") return;
    const result = safeParseSkippingUnknownVariants(SessionOutboundMessageSchema, raw);
    if (!result.success) {
      const route = ReverseHostRouteSchema.safeParse(raw.payload);
      if (route.success) {
        const socket = sockets.get(route.data.routeId);
        if (socket) socket.close(1008);
        else reject(route.data.routeId, "host_offline");
      }
      return;
    }
    const message = result.data;
    if (message.type === "rpc_error" && message.payload.requestId === requestId) {
      rejectRegistration();
      return;
    }
    if (
      message.type === "ren.reverse_host.register.response" &&
      message.payload.requestId === requestId
    ) {
      clearTimeout(timer);
      registration = "accepted";
    }
    if (registration !== "accepted") return;
    if (message.type === "ren.reverse_host.open") {
      const { routeId } = message.payload;
      const permissions = ceiling.filter((permission) =>
        message.payload.permissions.includes(permission),
      );
      if (sockets.has(routeId)) return;
      if (sockets.size >= MAX_ROUTES) {
        reject(routeId, "resource_limit");
        return;
      }
      const serializeRequest = createReverseHostFrameRequestSerializer(routeId);
      const socket = new VirtualHostSocket(
        async (data) => {
          const frame = serializeRequest(data, pending.bytes);
          const release = frame && pending.reserve(frame.bytes);
          if (!frame || !release) {
            socket.close(1009);
            throw new Error("Reverse host output limit reached");
          }
          try {
            await client.sendReverseHostMessage(frame.message, frame.serialized);
          } catch (error) {
            socket.close();
            throw error;
          } finally {
            release();
          }
        },
        (code) => {
          if (sockets.delete(routeId))
            reject(routeId, code === 1009 ? "resource_limit" : "host_offline");
        },
        () => pending.bytes,
        (data) => {
          return JSON.stringify({
            ...parseHostHello(data),
            clientId: `reverse-${randomUUID()}`,
            auth: undefined,
            hostLink: false,
            routed: true,
            sessionPermissions: permissions,
            producer: { serverId: peerId, sourceId: "mcp" },
          });
        },
      );
      sockets.set(routeId, socket);
      void admit(socket, permissions).catch(() => socket.close());
    } else if (message.type === "ren.reverse_host.frame") {
      const socket = sockets.get(message.payload.routeId);
      if (!socket) return;
      const data = decodeFrame(message.payload);
      if (data === null) socket.close(1009);
      else socket.feed(data);
    } else if (message.type === "ren.reverse_host.close") {
      const { routeId } = message.payload;
      const socket = sockets.get(routeId);
      sockets.delete(routeId);
      socket?.close();
    }
  });
  void client
    .sendReverseHostMessage({
      type: "ren.reverse_host.register.request",
      requestId,
      serverId: self.serverId,
      label: self.label,
      version: self.version ?? null,
    })
    .catch(rejectRegistration);
  return async (reason: "disconnect" | "unregister") => {
    clearTimeout(timer);
    unsubscribe();
    for (const [id, socket] of sockets) {
      sockets.delete(id);
      socket.close();
    }
    if (reason === "disconnect" || registration === "rejected" || !client.isConnected) return;
    await client
      .sendReverseHostMessage({
        type: "ren.reverse_host.unregister.request",
        requestId: randomUUID(),
      })
      .catch(() => {});
  };
}
