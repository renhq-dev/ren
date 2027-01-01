import type { SessionInboundMessage, WSHelloMessage } from "@ren/protocol/messages";
import { HOST_UPDATE_PLUGIN_ID } from "@ren/protocol/ren/host-update";

export function isToolClient(hello: WSHelloMessage): boolean {
  return (
    hello.clientType === "mcp" ||
    hello.clientInfo?.appKind === "mcp" ||
    hello.clientInfo?.appKind === "agent"
  );
}

export function permitsHostUpdates(hello: WSHelloMessage, forwardLink: boolean): boolean {
  if (hello.hostLink || isToolClient(hello)) return false;
  if (!hello.routed) return !hello.producer;
  const source = hello.producer?.sourceId;
  return (
    forwardLink &&
    !!source &&
    source !== "mcp" &&
    source !== "agent" &&
    !source.startsWith("plugin:")
  );
}

export function isHostUpdateRpc(
  rpc: SessionInboundMessage,
): rpc is Extract<
  SessionInboundMessage,
  { type: "plugin.rpc.invoke.request" | "plugin.rpc.subscribe.request" }
> {
  return (
    (rpc.type === "plugin.rpc.invoke.request" || rpc.type === "plugin.rpc.subscribe.request") &&
    rpc.pluginId === HOST_UPDATE_PLUGIN_ID
  );
}
