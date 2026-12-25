import type { PluginServerContext } from "@ren/plugin/server";
import { VISUAL_NUDGE } from "./guide.js";

const VISUAL_TOOL_NAMES = ["render_visual", "visual_guide"];

export function contributeVisuals(server: PluginServerContext) {
  return server.addHook("agent.open.before", async ({ request }) => {
    const { capabilities } = request;
    if (request.background || request.purpose !== "interactive" || !capabilities.tools)
      return undefined;
    if (VISUAL_TOOL_NAMES.some((name) => capabilities.disabledTools.includes(name)))
      return undefined;
    if (!capabilities.appendSystemPrompt) return undefined;
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), VISUAL_NUDGE],
    };
  });
}
