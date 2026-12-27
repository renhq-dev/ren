import type { PluginSessionOpenRequest } from "@ren/plugin/server";

export const THREAD_LINK_NUDGE =
  "Link ren threads and agents by full ID as [@<title>](thread://<agent-id>) on your host or [@<title>](thread://<server-id>:<agent-id>) on another host. To read a remote thread, pass both serverId and agentId to get_agent_activity or get_agent_status.";

export function threadLinksPromptNudge(request: PluginSessionOpenRequest): string | null {
  if (
    request.background ||
    request.purpose !== "interactive" ||
    !request.capabilities.appendSystemPrompt
  ) {
    return null;
  }
  return THREAD_LINK_NUDGE;
}
