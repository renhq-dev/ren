import type { PluginHookAgent, PluginServerContext } from "@ren/plugin/server";
import { describe, expect, it, vi } from "vitest";
import type * as TitleGeneratorModule from "./title-generator.js";

const generateThreadTitle = vi.hoisted(() => vi.fn());
vi.mock("./title-generator.js", async (load) => ({
  ...(await load<typeof TitleGeneratorModule>()),
  generateThreadTitle,
}));

const { createThreadTitles } = await import("./contribute.js");

type Hook = (
  event: { agent: PluginHookAgent; turnId: string | null },
  context: { ren: unknown },
) => Promise<void>;

function mount() {
  const hooks = new Map<string, Hook>();
  const removeHook = vi.fn();
  const server = {
    addHook: (name: string, handler: Hook) => {
      hooks.set(name, handler);
      return removeHook;
    },
  } as unknown as PluginServerContext;
  const dispose = createThreadTitles({
    renameThread: async () => undefined,
    deleteThread: async () => undefined,
  })(server);
  const fire = (agent: Partial<PluginHookAgent>, name = "agent.turn.before") =>
    hooks.get(name)!(
      {
        agent: {
          id: "t1",
          workspaceId: null,
          parentAgentId: null,
          provider: "claude",
          cwd: "/repo",
          title: null,
          background: false,
          metadata: {},
          ...agent,
        },
        turnId: "turn-1",
      },
      { ren: {} },
    );
  return { fire, dispose, removeHook };
}

describe("thread titles hook", () => {
  it("skips background threads and threads already titled", async () => {
    generateThreadTitle.mockReset();
    const { fire } = mount();
    await fire({ background: true });
    await fire({ metadata: { "ren-thread-titles.done": true } });
    expect(generateThreadTitle).not.toHaveBeenCalled();
  });

  it("runs once per thread while a title is in flight, and aborts it on dispose", async () => {
    generateThreadTitle.mockReset();
    let signal: AbortSignal | null = null;
    generateThreadTitle.mockImplementation((_agent, _turn, _ren, next: AbortSignal) => {
      signal = next;
      return new Promise(() => {});
    });
    const { fire, dispose, removeHook } = mount();
    await fire({});
    await fire({});
    expect(generateThreadTitle).toHaveBeenCalledTimes(1);
    await expect(dispose()).resolves.toBeUndefined();
    expect(removeHook).toHaveBeenCalled();
    expect(signal!.aborted).toBe(true);
  });

  it.each(["agent.close.after", "agent.archive.after"])(
    "stops a title in flight when its thread ends (%s), and titles its next turn again",
    async (ended) => {
      generateThreadTitle.mockReset();
      const signals: AbortSignal[] = [];
      generateThreadTitle.mockImplementation((_agent, _turn, _ren, next: AbortSignal) => {
        signals.push(next);
        return new Promise(() => {});
      });
      const { fire, dispose } = mount();
      await fire({});
      await fire({ id: "t2" });
      await fire({}, ended);
      expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
      await fire({});
      expect(generateThreadTitle).toHaveBeenCalledTimes(3);
      await dispose();
    },
  );

  it("logs a failure without throwing into the turn", async () => {
    generateThreadTitle.mockReset();
    generateThreadTitle.mockRejectedValue(new Error("boom"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { fire } = mount();
    await fire({});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toHaveBeenCalledWith(
      "[ren-thread-titles] Failed for thread t1:",
      expect.any(Error),
    );
    log.mockRestore();
  });
});
