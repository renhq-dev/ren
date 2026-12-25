import type { PluginHookAgent, PluginServerContext, PluginTurnOutcome } from "@ren/plugin/server";
import { describe, expect, it, vi } from "vitest";
import { contributeAutoModel } from "../auto-rpc.js";
import { createLimitSkips, type LimitSkips } from "../warm-helper/limits.js";
import type * as PredictorModule from "./predictor.js";

const generatePromptPredictions = vi.hoisted(() => vi.fn());
vi.mock("./predictor.js", async (load) => ({
  ...(await load<typeof PredictorModule>()),
  generatePromptPredictions,
}));

const { createPromptPredictions } = await import("./contribute.js");

type BeforeHook = (event: { agent: PluginHookAgent; turnId: string | null }) => Promise<void>;
type AfterHook = (
  event: { agent: PluginHookAgent; turnId: string | null; outcome: PluginTurnOutcome },
  context: { ren: unknown },
) => Promise<void>;

type RpcHandler = (input: unknown, context: { ren: unknown }) => Promise<unknown>;

const autoSnapshot = {
  entries: [
    {
      provider: "claude",
      enabled: true,
      models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5" }],
      modes: [],
    },
  ],
};
const snapshotRen = {
  providers: { waitForReady: async () => autoSnapshot, snapshot: async () => autoSnapshot },
};

function mount(limits?: LimitSkips) {
  let beforeHook: BeforeHook | null = null;
  let afterHook: AfterHook | null = null;
  const removeBefore = vi.fn();
  const removeAfter = vi.fn();
  const rpcs = new Map<string, RpcHandler>();
  const server = {
    handle: (rpc: { name: string }, handler: RpcHandler) => {
      rpcs.set(rpc.name, handler);
      return () => undefined;
    },
    addHook: (name: string, handler: unknown) => {
      if (name === "agent.turn.before") {
        beforeHook = handler as BeforeHook;
        return removeBefore;
      }
      if (name === "agent.turn.after") {
        afterHook = handler as AfterHook;
        return removeAfter;
      }
      throw new Error(`unexpected hook ${name}`);
    },
  } as unknown as PluginServerContext;
  const dispose = createPromptPredictions({ deleteThread: async () => undefined }, limits)(server);
  const disposeAuto = contributeAutoModel(limits)(server);
  const makeAgent = (agent: Partial<PluginHookAgent> = {}): PluginHookAgent => ({
    id: "t1",
    workspaceId: "w1",
    parentAgentId: null,
    provider: "claude",
    cwd: "/repo",
    title: "test",
    background: false,
    metadata: {},
    ...agent,
  });
  return {
    fireBefore: (agent: Partial<PluginHookAgent> = {}) =>
      beforeHook!({ agent: makeAgent(agent), turnId: "turn-2" }),
    fireAfter: (
      agent: Partial<PluginHookAgent> = {},
      outcome: PluginTurnOutcome = { kind: "completed" },
    ) => afterHook!({ agent: makeAgent(agent), turnId: "turn-1", outcome }, { ren: {} }),
    dispose: async () => {
      disposeAuto();
      await dispose();
    },
    removeBefore,
    removeAfter,
    rpcs,
  };
}

describe("prompt predictions plugin hooks", () => {
  it("shares cooldowns with ren-auto-model in fallback order", async () => {
    generatePromptPredictions.mockReset();
    let capturedHelper: {
      run: (
        ren: unknown,
        spec: Record<string, unknown>,
        prompt: string,
        signal: AbortSignal,
        validate: (raw: string | null) => boolean,
      ) => Promise<unknown>;
    } | null = null;
    generatePromptPredictions.mockImplementation(async (_agent, _turnId, _ren, helper) => {
      capturedHelper = helper;
    });
    const multiSnapshot = {
      entries: [
        {
          provider: "claude",
          enabled: true,
          models: [
            { id: "claude-haiku-5-5", label: "Haiku 5.5" },
            { id: "claude-haiku-4-5", label: "Haiku 4.5" },
          ],
          modes: [],
        },
        {
          provider: "claude-alt",
          enabled: true,
          models: [{ id: "claude-haiku-4-5", label: "Haiku 4.5" }],
          modes: [],
        },
        {
          provider: "codex",
          enabled: true,
          models: [{ id: "gpt-5.4-mini", label: "GPT 5.4 Mini" }],
          modes: [],
        },
      ],
    };
    const multiRen = {
      providers: { waitForReady: async () => multiSnapshot, snapshot: async () => multiSnapshot },
    };
    const limits = createLimitSkips();
    const { rpcs, fireAfter, dispose } = mount(limits);
    expect(await rpcs.get("auto")!({}, { ren: snapshotRen })).toEqual({
      kind: "model",
      provider: "claude",
      model: "claude-haiku-5-5",
    });

    await fireAfter({});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await capturedHelper!.run(
      {
        agents: {
          create: async () => ({
            id: "h1",
            waitForFinish: async () => ({
              status: "error",
              lastMessage: null,
              error:
                "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due",
            }),
            archive: async () => ({}),
          }),
        },
      },
      {
        key: "k",
        provider: "claude/claude-haiku-5-5",
        systemPrompt: "sys",
        cwd: "/repo",
        title: "prompt predictor",
        metadata: {},
        outputSchema: {},
      },
      "p",
      new AbortController().signal,
      () => true,
    );
    logSpy.mockRestore();

    expect(await rpcs.get("auto")!({}, { ren: multiRen })).toEqual({
      kind: "model",
      provider: "codex",
      model: "gpt-5.4-mini",
    });
    await dispose();
  });

  it("skips background, subagent, and non-completed turns", async () => {
    generatePromptPredictions.mockReset();
    const { fireAfter } = mount();
    await fireAfter({ background: true });
    await fireAfter({ parentAgentId: "parent-1" });
    await fireAfter({}, { kind: "canceled", reason: "user" });
    expect(generatePromptPredictions).not.toHaveBeenCalled();
  });

  it("aborts stale in-flight predictions when a newer turn starts and tears down on dispose", async () => {
    generatePromptPredictions.mockReset();
    const signals: AbortSignal[] = [];
    const staleChecks: Array<() => boolean> = [];
    generatePromptPredictions.mockImplementation(
      (_agent, _turnId, _ren, _helper, _store, signal: AbortSignal, isStale: () => boolean) => {
        signals.push(signal);
        staleChecks.push(isStale);
        return new Promise(() => {});
      },
    );
    const { fireBefore, fireAfter, dispose, removeBefore, removeAfter } = mount();

    await fireAfter({});
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(staleChecks[0]?.()).toBe(false);

    await fireBefore({});
    expect(signals[0]?.aborted).toBe(true);
    expect(staleChecks[0]?.()).toBe(true);

    await fireAfter({});
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);

    await expect(dispose()).resolves.toBeUndefined();
    expect(removeBefore).toHaveBeenCalled();
    expect(removeAfter).toHaveBeenCalled();
    expect(signals[1]?.aborted).toBe(true);
  });
});
