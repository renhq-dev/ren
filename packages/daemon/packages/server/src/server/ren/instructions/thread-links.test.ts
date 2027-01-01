import type { PluginSessionOpenRequest } from "@ren/plugin/server";
import { describe, expect, it } from "vitest";
import { THREAD_LINK_NUDGE, threadLinksPromptNudge } from "./thread-links.js";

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

describe("thread links prompt nudge", () => {
  it("returns the nudge for interactive sessions that accept appended prompts", () => {
    expect(threadLinksPromptNudge(makeRequest())).toBe(THREAD_LINK_NUDGE);
    expect(THREAD_LINK_NUDGE).toContain("[@<title>](thread://<agent-id>)");
    expect(THREAD_LINK_NUDGE).toContain("[@<title>](thread://<server-id>:<agent-id>)");
    for (const key of ["serverId", "agentId", "get_agent_activity", "get_agent_status"])
      expect(THREAD_LINK_NUDGE).toContain(key);
  });

  it("nudges harnesses without tools, since it only needs appended instructions", () => {
    expect(
      threadLinksPromptNudge(
        makeRequest({
          capabilities: {
            tools: false,
            disabledTools: [],
            appendSystemPrompt: true,
            mcpServers: false,
          },
        }),
      ),
    ).toBe(THREAD_LINK_NUDGE);
  });

  it("leaves background helpers, history reads, and harnesses that ignore appended instructions alone", () => {
    expect(threadLinksPromptNudge(makeRequest({ background: true }))).toBeNull();
    expect(threadLinksPromptNudge(makeRequest({ purpose: "history" }))).toBeNull();
    expect(
      threadLinksPromptNudge(
        makeRequest({
          capabilities: {
            tools: true,
            disabledTools: [],
            appendSystemPrompt: false,
            mcpServers: true,
          },
        }),
      ),
    ).toBeNull();
  });
});
