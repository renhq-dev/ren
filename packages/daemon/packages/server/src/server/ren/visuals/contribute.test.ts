import type { PluginSessionOpenRequest } from "@ren/plugin/server";
import { describe, expect, it } from "vitest";
import { visualsPromptNudge } from "./contribute.js";
import { VISUAL_NUDGE } from "./guide.js";

function makeRequest(overrides: Partial<PluginSessionOpenRequest> = {}): PluginSessionOpenRequest {
  const { capabilities, ...rest } = overrides;
  return {
    agentId: "t1",
    workspaceId: "w1",
    provider: "claude",
    cwd: "/repo",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    capabilities: {
      tools: true,
      disabledTools: [],
      appendSystemPrompt: true,
      mcpServers: true,
      ...capabilities,
    },
    appendSystemPrompt: ["Earlier plugin instructions."],
    tools: [],
    env: {},
    mcpServers: {},
    ...rest,
  };
}

describe("visuals prompt nudge", () => {
  it("returns the short nudge for interactive sessions with visual tools enabled", () => {
    expect(visualsPromptNudge(makeRequest())).toBe(VISUAL_NUDGE);
    expect(VISUAL_NUDGE.split(/\s+/).length).toBeLessThan(35);
    expect(VISUAL_NUDGE).toContain("visual_guide");
    expect(VISUAL_NUDGE).toContain("render_visual");
  });

  it("stays quiet when the harness ignores appended instructions", () => {
    expect(
      visualsPromptNudge(
        makeRequest({
          capabilities: {
            tools: true,
            disabledTools: [],
            appendSystemPrompt: false,
            mcpServers: false,
          },
        }),
      ),
    ).toBeNull();
  });

  it("leaves background helpers, history reads, and tool-less or blocked sessions alone", () => {
    expect(visualsPromptNudge(makeRequest({ background: true }))).toBeNull();
    expect(visualsPromptNudge(makeRequest({ purpose: "history" }))).toBeNull();
    expect(
      visualsPromptNudge(
        makeRequest({
          capabilities: {
            tools: false,
            disabledTools: [],
            appendSystemPrompt: true,
            mcpServers: true,
          },
        }),
      ),
    ).toBeNull();
    expect(
      visualsPromptNudge(
        makeRequest({
          capabilities: {
            tools: true,
            disabledTools: ["render_visual"],
            appendSystemPrompt: true,
            mcpServers: true,
          },
        }),
      ),
    ).toBeNull();
  });
});
