import type { PluginServerContext } from "@ren/plugin/server";

export const THREAD_LINK_NUDGE =
  "When referring to another ren thread or agent, link it as [@<title>](thread://<agent-id>) using its full agent ID.";

export function contributeThreadLinks(server: PluginServerContext) {
  return server.addHook("agent.open.before", async ({ request }) => {
    if (
      request.background ||
      request.purpose !== "interactive" ||
      !request.capabilities.appendSystemPrompt
    ) {
      return undefined;
    }
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), THREAD_LINK_NUDGE],
    };
  });
}
