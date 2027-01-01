import type { PluginSessionOpenRequest } from "@ren/plugin/server";
import { VISUAL_NUDGE } from "./guide.js";

const VISUAL_TOOL_NAMES = ["render_visual", "visual_guide"];

export function visualsPromptNudge(request: PluginSessionOpenRequest): string | null {
  const { capabilities } = request;
  if (request.background || request.purpose !== "interactive" || !capabilities.tools) return null;
  if (VISUAL_TOOL_NAMES.some((name) => capabilities.disabledTools.includes(name))) return null;
  if (!capabilities.appendSystemPrompt) return null;
  return VISUAL_NUDGE;
}
