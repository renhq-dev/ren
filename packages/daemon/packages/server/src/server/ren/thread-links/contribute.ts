import type { PluginSessionOpenRequest } from "@ren/plugin/server";

export const THREAD_LINK_NUDGE =
  "When referring to another ren thread or agent, link it as [@<title>](thread://<agent-id>) using its full agent ID.";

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
