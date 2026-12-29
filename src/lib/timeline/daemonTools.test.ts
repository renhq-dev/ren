import { describe, expect, it } from "vitest";
import { makeModel } from "../../test/builders";
import { createAgentModelLabel, describeDaemonTool } from "./daemonTools";
import type { TimelineItem } from "./timeline";

const THREAD_ID = "f84e0ba7-38ff-460e-b5e6-c3814fab8bd3";
const threadNames = new Map([[THREAD_ID, "captain"]]);

const call = (
  name: string,
  input: Record<string, unknown> = {},
  rest: Partial<TimelineItem> = {},
): TimelineItem => ({
  key: "k",
  type: "tool_call",
  name,
  status: "completed",
  detail: { type: "unknown", input, output: null },
  ...rest,
});

describe("ren_ underscore names", () => {
  it("describes known tools exactly like their MCP names", () => {
    const inputs: Record<string, Record<string, unknown>> = {
      archive_agent: { agentId: THREAD_ID },
      create_agent: { title: "label review" },
      send_agent_prompt: { agentId: THREAD_ID, prompt: "Ship it" },
      get_agent_activity: { agentId: THREAD_ID },
      get_agent_status: { agentId: "f84e0ba7" },
      create_workspace: { branchName: "w67-labels" },
      archive_workspace: { workspaceId: "wks_5c945a402c3a7808" },
      update_workspace: { title: "labels" },
      list_profiles: {},
      list_agents: {},
    };
    for (const [tool, input] of Object.entries(inputs)) {
      const described = describeDaemonTool(call(`ren_${tool}`, input), threadNames);
      expect(described, tool).not.toBeNull();
      expect(described, tool).toEqual(
        describeDaemonTool(call(`mcp__ren__${tool}`, input), threadNames),
      );
    }
    expect(
      describeDaemonTool(call("ren_send_agent_prompt", inputs.send_agent_prompt), threadNames),
    ).toMatchObject({
      verbs: ["Messaged", "Messaging"],
      target: "captain",
      icon: "message",
    });
  });

  it("names thread subscription tools by the thread they follow", () => {
    expect(
      describeDaemonTool(call("mcp__ren__subscribe_agent", { agentId: THREAD_ID }), threadNames),
    ).toMatchObject({
      verbs: ["Subscribed to", "Subscribing to"],
      target: "captain",
      icon: "subagent",
    });
    expect(
      describeDaemonTool(call("ren_unsubscribe_agent", { agentId: "f84e0ba7" }), threadNames),
    ).toMatchObject({
      verbs: ["Unsubscribed from", "Unsubscribing from"],
      target: "captain",
    });
    expect(describeDaemonTool(call("mcp__ren__list_agent_subscriptions"))).toMatchObject({
      verbs: ["Listed subscriptions", "Listing subscriptions"],
      target: "",
    });
  });

  it("tells subagents from detached threads and flags non-default wake-ups", () => {
    const create = (input: Record<string, unknown>) =>
      describeDaemonTool(call("mcp__ren__create_agent", { title: "labels", ...input }));
    expect(create({})).toMatchObject({
      verbs: ["Started subagent", "Starting subagent"],
      target: "labels",
      icon: "subagent",
    });
    expect(create({}), "default").not.toHaveProperty("tag");
    expect(create({ subscribe: false })).toMatchObject({ icon: "subagent", tag: "No updates" });
    expect(create({ detached: true })).toMatchObject({
      verbs: ["Started thread", "Starting thread"],
      icon: "thread",
    });
    expect(create({ detached: true }), "detached").not.toHaveProperty("tag");
    expect(create({ detached: true, subscribe: true })).toMatchObject({
      icon: "thread",
      tag: "Subscribed",
    });
  });

  it("resolves combined and separate create_agent models without splitting nested model IDs", () => {
    const catalog = [
      { provider: "pi", label: "Pi", modes: [], models: [makeModel("vendor/one", "One")] },
    ];
    const label = (input: Record<string, unknown>) =>
      createAgentModelLabel(
        call("mcp__ren__create_agent", { title: "review", ...input }),
        () => catalog,
      );

    expect(label({ provider: "pi/vendor/one" })).toBe("One");
    expect(label({ provider: "pi", model: "vendor/one" })).toBe("One");
    expect(label({ provider: "pi", settings: { model: "vendor/one" } })).toBe("One");
    expect(label({ model: "pi/vendor/one" })).toBe("One");
    expect(label({ model: "vendor/one" })).toBe("One");
    expect(label({ settings: { model: "vendor/one" } })).toBe("One");
    expect(label({ model: "vendor/unlisted" })).toBe("vendor/unlisted");
    expect(label({ provider: "claude" })).toBe("Claude Code");
    expect(label({ model: "uncatalogued" })).toBe("uncatalogued");
    expect(label({})).toBeNull();
    catalog.push({
      provider: "other",
      label: "Other",
      modes: [],
      models: [makeModel("vendor/one")],
    });
    expect(label({ provider: "pi/vendor/one" })).toBe("Pi One");
  });

  it("counts alternate accounts as one harness for model-only and explicit targets", () => {
    const models = [makeModel("claude-opus", "Claude Opus")];
    const catalog = [
      { provider: "claude", label: "Claude Code", modes: [], models },
      { provider: "work", parentProvider: "claude", label: "Work", modes: [], models },
    ];
    for (const provider of ["claude", "work", undefined]) {
      const item = call("ren_create_agent", { title: "review", provider, model: "claude-opus" });
      expect(createAgentModelLabel(item, () => catalog)).toBe("Claude Opus");
    }
  });

  it("keeps untitled fallback targets and unrelated MCP calls free of duplicate model pills", () => {
    const input = { provider: "codex/gpt-5.4" };
    const untitled = call("ren_create_agent", input);
    expect(describeDaemonTool(untitled)?.target).toBe(input.provider);
    expect(createAgentModelLabel(untitled, () => [])).toBeNull();
    const other = call("mcp__other__create_agent", { ...input, title: "review" });
    expect(createAgentModelLabel(other, () => [])).toBeNull();
  });

  it("claims no unknown, inherited, or other server's name", () => {
    for (const name of [
      "ren_set_task_eta",
      "ren_constructor",
      "ren_",
      "set_task_eta",
      "list_agents",
    ]) {
      expect(describeDaemonTool(call(name)), name).toBeNull();
    }
    const other = call(
      "ren_list_agents",
      {},
      { mcp: { server: "shared", tool: "ren_list_agents" } },
    );
    expect(describeDaemonTool(other)).toBeNull();
  });

  it("describes sidebar tools with canonical Thread and Folder labels", () => {
    expect(describeDaemonTool(call("mcp__ren__get_sidebar"))).toMatchObject({
      verbs: ["Read sidebar", "Reading sidebar"],
      icon: "catalog",
    });
    expect(
      describeDaemonTool(
        call("mcp__ren__organize_thread", { threadId: THREAD_ID, folder: "Ops" }),
        threadNames,
      ),
    ).toMatchObject({
      verbs: ["Organized thread", "Organizing thread"],
      target: "captain",
      icon: "catalog",
    });
    expect(
      describeDaemonTool(call("mcp__ren__manage_folder", { action: "create", name: "Acme" })),
    ).toMatchObject({
      verbs: ["Created folder", "Creating folder"],
      target: "Acme",
      icon: "catalog",
    });
    expect(
      describeDaemonTool(
        call("ren_manage_folder", { action: "rename", folder: "f1", name: "Infra" }),
      ),
    ).toMatchObject({
      verbs: ["Renamed folder", "Renaming folder"],
      target: "Infra",
      icon: "catalog",
    });
    expect(
      describeDaemonTool(call("ren_manage_folder", { action: "delete", folder: "Ops" })),
    ).toMatchObject({
      verbs: ["Deleted folder", "Deleting folder"],
      target: "Ops",
      icon: "catalog",
    });
  });
});
