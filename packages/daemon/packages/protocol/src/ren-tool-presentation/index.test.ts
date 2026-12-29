import { describe, expect, it } from "vitest";

import { buildRenToolDisplay, getRenToolCreatedAgentModel, MAX_SUMMARY_CHARS, REN_TOOL_NAMES } from "./index.js";

function display(toolName: string, input: unknown) {
  return buildRenToolDisplay({
    toolName,
    detail: { type: "unknown", input, output: null },
  });
}

describe("ren tool display", () => {
  it.each([
    [
      "send_agent_prompt",
      { agentId: "agt_1", prompt: "Fix the failing test" },
      "Send message",
      "Fix the failing test",
    ],
    ["create_agent", { title: "Reviewer", initialPrompt: "Review it" }, "Create agent", "Reviewer"],
    ["create_agent", { initialPrompt: "Review it" }, "Create agent", "Review it"],
    ["get_agent_status", { agentId: "agt_1" }, "Check agent", "agt_1"],
    ["update_agent", { agentId: "agt_1", name: "Renamed" }, "Update agent", "Renamed"],
    ["create_workspace", { path: "/tmp/repo/feature-x" }, "Create workspace", "feature-x"],
    ["create_workspace", { title: "Docs", branchName: "docs" }, "Create workspace", "Docs"],
    ["update_workspace", { title: "Payments" }, "Update workspace", "Payments"],
    [
      "update_workspace",
      { workspaceId: "wks_1", metadata: { issues: ["#42"] } },
      "Update workspace",
      "wks_1",
    ],
    ["send_terminal_keys", { terminalId: "t1", keys: "npm test" }, "Send keys", "npm test"],
    ["create_schedule", { prompt: "Check CI", cron: "0 9 * * 1" }, "Create schedule", "0 9 * * 1"],
  ])("presents %s with a fixed label and its context", (tool, input, label, summary) => {
    expect(display(`mcp__ren__${tool}`, input)).toEqual({ displayName: label, summary });
  });

  it("omits the summary when a call has no context", () => {
    expect(display("mcp__ren__list_agents", {})).toEqual({ displayName: "List agents" });
  });

  it("recognizes every ren namespace format", () => {
    for (const name of ["mcp__ren__kill_agent", "ren.kill_agent", "ren_remote.kill_agent"]) {
      expect(display(name, { agentId: "agt_1" })?.displayName).toBe("Kill agent");
    }
  });

  it("returns null outside the ren namespace, including speak", () => {
    expect(display("Bash", {})).toBeNull();
    expect(display("mcp__ren__speak", { text: "hi" })).toBeNull();
  });

  it("humanizes a ren tool that has no catalog entry", () => {
    expect(display("mcp__ren__brand_new_tool", {})).toEqual({ displayName: "Brand new tool" });
  });

  it("truncates a massive single-line prompt and collapses whitespace", () => {
    const prompt = `Line one\n\n   line two ${"x".repeat(1_000_000)}`;
    const summary = display("mcp__ren__send_agent_prompt", { agentId: "a", prompt })?.summary;
    expect(summary).toHaveLength(MAX_SUMMARY_CHARS);
    expect(summary?.startsWith("Line one line two xxx")).toBe(true);
    expect(summary?.endsWith("…")).toBe(true);
  });

  it("bounds the scan even when the prompt opens with a wall of whitespace", () => {
    const prompt = `${" ".repeat(10_000)}hidden`;
    const summary = display("mcp__ren__send_agent_prompt", { agentId: "a", prompt })?.summary;
    expect(summary).toBeUndefined();
  });

  it("keeps a short prompt intact", () => {
    expect(
      display("mcp__ren__send_agent_prompt", { agentId: "a", prompt: " hi\nthere " })?.summary,
    ).toBe("hi there");
  });

  it("catalogs tool names as lowercase leaf names", () => {
    for (const name of REN_TOOL_NAMES) {
      expect(name).toMatch(/^[a-z_]+$/);
    }
  });
});

describe("the model a call creates an agent with", () => {
  function createdAgentModel(toolName: string, input: unknown, output: unknown = null) {
    return getRenToolCreatedAgentModel(toolName, { type: "unknown", input, output });
  }

  it("reads the same while the call runs and after it returns", () => {
    const input = { title: "Reviewer", provider: "codex/gpt-6.3-astra" };
    const running = createdAgentModel("mcp__ren__create_agent", input);
    expect(running).toEqual({ provider: "codex", model: "gpt-6.3-astra", serverId: null });
    expect(
      createdAgentModel("mcp__ren__create_agent", input, { agentId: "agt_1", type: "codex" }),
    ).toEqual(running);
  });

  it("names the host of an agent created elsewhere", () => {
    const input = { provider: "codex", serverId: "srv_remote" };
    expect(createdAgentModel("mcp__ren__create_agent", input)).toEqual({
      provider: "codex",
      model: null,
      serverId: "srv_remote",
    });
  });

  it("is null without a usable provider", () => {
    for (const input of [null, {}, { provider: 7 }, { provider: "/gpt" }]) {
      expect(createdAgentModel("mcp__ren__create_agent", input)).toBeNull();
    }
  });

  it("is null for calls that create no agent", () => {
    const input = { provider: "codex/gpt-6.3-astra" };
    expect(createdAgentModel("mcp__ren__inspect_provider", input)).toBeNull();
    expect(createdAgentModel("mcp__other__create_agent", input)).toBeNull();
    expect(getRenToolCreatedAgentModel("mcp__ren__create_agent", undefined)).toBeNull();
  });
});
