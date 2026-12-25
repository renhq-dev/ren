import type { PluginServerContext, PluginSessionOpenRequest } from "@ren/plugin/server";
import { describe, expect, it, vi } from "vitest";
import { contributeThreadLinks, THREAD_LINK_NUDGE } from "./contribute.js";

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
  const dispose = contributeThreadLinks(server);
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

describe("thread links open hook", () => {
  it("appends one nudge after earlier instructions and leaves tools alone", async () => {
    const result = await mount().open();
    expect(result?.appendSystemPrompt).toEqual(["Earlier plugin instructions.", THREAD_LINK_NUDGE]);
    expect(result?.tools).toEqual([]);
    expect(THREAD_LINK_NUDGE).toBe(
      "When referring to another ren thread or agent, link it as [@<title>](thread://<agent-id>) using its full agent ID.",
    );
  });

  it("nudges harnesses without tools, since it only needs appended instructions", async () => {
    const result = await mount().open({
      capabilities: {
        tools: false,
        disabledTools: [],
        appendSystemPrompt: true,
        mcpServers: false,
      },
    });
    expect(result?.appendSystemPrompt).toEqual(["Earlier plugin instructions.", THREAD_LINK_NUDGE]);
  });

  it("starts the list when no earlier plugin appended instructions", async () => {
    const result = await mount().open({ appendSystemPrompt: undefined });
    expect(result?.appendSystemPrompt).toEqual([THREAD_LINK_NUDGE]);
  });

  it("leaves background helpers, history reads, and harnesses that ignore appended instructions alone", async () => {
    const { open } = mount();
    expect(await open({ background: true })).toBeUndefined();
    expect(await open({ purpose: "history" })).toBeUndefined();
    expect(
      await open({
        capabilities: {
          tools: true,
          disabledTools: [],
          appendSystemPrompt: false,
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
