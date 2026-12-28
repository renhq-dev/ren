import { randomUUID } from "node:crypto";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  ReverseHostRouteSchema,
  SessionOutboundMessageSchema,
  WSHelloMessageSchema,
  type DaemonPermission,
} from "@ren/protocol/messages";
import { safeParseSkippingUnknownVariants } from "@ren/protocol/validation/unknown-variants";
import type { ConnectedHostsOptions } from "../../connected-hosts/index.js";
import { VirtualHostSocket } from "../../connected-hosts/link.js";
import { decodeFrame, encodeFrame, MAX_ROUTES } from "./frames.js";

export function registerReverseHost(
  self: ConnectedHostsOptions["self"],
  peerId: string,
  client: DaemonClient,
  admit: (socket: VirtualHostSocket, permissions: readonly DaemonPermission[]) => Promise<void>,
) {
  const requestId = randomUUID();
  const sockets = new Map<string, VirtualHostSocket>();
  let registration: "pending" | "accepted" | "rejected" = "pending";
  let buffered = 0;
  const reject = (routeId: string, code: "resource_limit" | "host_offline") => {
    void client
      .sendReverseHostMessage({ type: "ren.reverse_host.close.request", routeId, code })
      .catch(() => {});
  };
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
      registration = "rejected";
      unsubscribe();
      return;
    }
    if (
      message.type === "ren.reverse_host.register.response" &&
      message.payload.requestId === requestId
    )
      registration = "accepted";
    if (registration !== "accepted") return;
    if (message.type === "ren.reverse_host.open") {
      const { routeId, permissions } = message.payload;
      if (sockets.has(routeId)) return;
      if (sockets.size >= MAX_ROUTES) {
        reject(routeId, "resource_limit");
        return;
      }
      const socket = new VirtualHostSocket(
        async (data) => {
          const frame = encodeFrame(routeId, data, buffered);
          if (!frame) {
            socket.close(1009);
            throw new Error("Reverse host output limit reached");
          }
          buffered += frame.bytes;
          try {
            await client.sendReverseHostMessage({
              type: "ren.reverse_host.frame.request",
              ...frame.payload,
            });
          } catch (error) {
            socket.close();
            throw error;
          } finally {
            buffered -= frame.bytes;
          }
        },
        (code) => {
          if (sockets.delete(routeId))
            reject(routeId, code === 1009 ? "resource_limit" : "host_offline");
        },
        () => buffered,
        (data) => {
          const hello = safeParseSkippingUnknownVariants(WSHelloMessageSchema, JSON.parse(data));
          if (!hello.success) throw hello.error;
          return JSON.stringify({
            ...hello.data,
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
    .catch(unsubscribe);
  return async (reason: "disconnect" | "unregister") => {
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
