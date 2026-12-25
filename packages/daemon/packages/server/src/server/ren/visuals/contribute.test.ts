import type { PluginServerContext, PluginSessionOpenRequest } from "@ren/plugin/server";
import { describe, expect, it, vi } from "vitest";
import { contributeVisuals } from "./contribute.js";
import { VISUAL_NUDGE } from "./guide.js";

type OpenHook = (
  payload: { request: PluginSessionOpenRequest },
  context: unknown,
) => Promise<PluginSessionOpenRequest | undefined>;

function mount() {
  let hook: OpenHook | null = null;
  const removeHook = vi.fn();
  const server = {
    addHook: (name: string, handler: OpenHook) => {
      expect(name).toBe("agent.open.before");
      hook = handler;
      return removeHook;
    },
  } as unknown as PluginServerContext;
  const dispose = contributeVisuals(server);
  const open = (overrides: Partial<PluginSessionOpenRequest> = {}) => {
    const { capabilities, ...rest } = overrides;
    const request: PluginSessionOpenRequest = {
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
    return hook!({ request }, {});
  };
  return { open, dispose, removeHook };
}

describe("visuals open hook", () => {
  it("appends the short nudge after earlier instructions and leaves the native tools to the daemon", async () => {
    const result = await mount().open();
    expect(result?.tools).toEqual([]);
    expect(result?.appendSystemPrompt).toEqual(["Earlier plugin instructions.", VISUAL_NUDGE]);
    expect(VISUAL_NUDGE.split(/\s+/).length).toBeLessThan(35);
    expect(VISUAL_NUDGE).toContain("visual_guide");
    expect(VISUAL_NUDGE).toContain("render_visual");
  });

  it("stays quiet when the harness ignores appended instructions", async () => {
    const result = await mount().open({
      capabilities: {
        tools: true,
        disabledTools: [],
        appendSystemPrompt: false,
        mcpServers: false,
      },
    });
    expect(result).toBeUndefined();
  });

  it("leaves background helpers, history reads, and tool-less or blocked sessions alone", async () => {
    const { open } = mount();
    expect(await open({ background: true })).toBeUndefined();
    expect(await open({ purpose: "history" })).toBeUndefined();
    expect(
      await open({
        capabilities: {
          tools: false,
          disabledTools: [],
          appendSystemPrompt: true,
          mcpServers: true,
        },
      }),
    ).toBeUndefined();
    expect(
      await open({
        capabilities: {
          tools: true,
          disabledTools: ["render_visual"],
          appendSystemPrompt: true,
          mcpServers: true,
        },
      }),
    ).toBeUndefined();
  });

  it("removes the hook on dispose", () => {
    const { dispose, removeHook } = mount();
    dispose();
    expect(removeHook).toHaveBeenCalled();
  });
});
