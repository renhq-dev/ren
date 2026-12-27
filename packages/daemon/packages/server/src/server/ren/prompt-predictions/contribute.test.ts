import type { RenApi } from "@ren/client";
import type { PluginHookAgent, PluginServerContext, PluginTurnOutcome } from "@ren/plugin/server";
import { describe, expect, it, vi } from "vitest";
import { contributeAutoModel } from "../auto-rpc.js";
import { createLimitSkips, type LimitSkips } from "../warm-helper/limits.js";
import type * as HabitsModule from "./habits.js";
import type * as PredictorModule from "./predictor.js";

vi.mock("./habits.js", async (load) => ({
  ...(await load<typeof HabitsModule>()),
  readHabits: async () => [],
}));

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
  const hooks = new Map<string, BeforeHook>();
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
      if (name === "agent.turn.after") {
        afterHook = handler as AfterHook;
        return removeAfter;
      }
      hooks.set(name, handler as BeforeHook);
      return removeBefore;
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
    fireBefore: (agent: Partial<PluginHookAgent> = {}, name = "agent.turn.before") =>
      hooks.get(name)!({ agent: makeAgent(agent), turnId: "turn-2" }),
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

  it.each(["agent.close.after", "agent.archive.after"])(
    "cancels predictions only for the ending thread on %s",
    async (event) => {
      const gate = Promise.withResolvers<void>();
      generatePromptPredictions.mockReset().mockReturnValue(gate.promise);
      const { fireBefore, fireAfter, dispose } = mount();
      await fireAfter();
      await fireAfter({ id: "t2" });
      await fireBefore({}, event);
      expect(generatePromptPredictions.mock.calls.map((call) => call[5].aborted)).toEqual([
        true,
        false,
      ]);
      gate.resolve();
      await dispose();
    },
  );

  it("keeps the replacement cancellable after the previous prediction finishes", async () => {
    const first = Promise.withResolvers<void>();
    const next = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    generatePromptPredictions
      .mockReset()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise)
      .mockReturnValueOnce(last.promise);
    const { fireBefore, fireAfter, dispose, removeBefore, removeAfter } = mount();

    await fireAfter();
    const original: AbortSignal = generatePromptPredictions.mock.lastCall![5];
    expect(original.aborted).toBe(false);
    await fireAfter();
    expect(original.aborted).toBe(true);
    const replacement: AbortSignal = generatePromptPredictions.mock.lastCall![5];
    first.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await fireBefore({ background: true });
    expect(replacement.aborted).toBe(false);
    await fireBefore();
    expect(replacement.aborted).toBe(true);
    next.resolve();

    await fireAfter();
    const pending: AbortSignal = generatePromptPredictions.mock.lastCall![5];
    expect(pending.aborted).toBe(false);
    await dispose();
    expect(removeBefore).toHaveBeenCalled();
    expect(removeAfter).toHaveBeenCalled();
    expect(pending.aborted).toBe(true);
    last.resolve();
  });

  it.each(["fallback", "helper success", "final refresh"] as const)(
    "cancels during %s without trying another candidate or saving a prediction",
    async (stage) => {
      const { fireBefore, fireAfter, dispose } = mount();
      const { generatePromptPredictions: predict } =
        await vi.importActual<typeof PredictorModule>("./predictor.js");
      const agent = { id: "t1", cwd: "/repo", status: "idle", labels: {}, metadata: {} };
      const refresh = vi.fn(async () => {
        if (refresh.mock.calls.length === 2) await fireBefore();
        return { agent };
      });
      const ren = {
        config: { get: async () => ({ config: { ren: { promptPredictions: {} } } }) },
        agents: {
          ref: () => ({
            refresh,
            timeline: {
              refetch: async () => ({
                epoch: "ep",
                entries: [
                  { seqStart: 1, seqEnd: 1, item: { type: "user_message", text: "Check status" } },
                  {
                    seqStart: 2,
                    seqEnd: 2,
                    item: { type: "assistant_message", text: "Deploy now?" },
                  },
                ],
              }),
            },
          }),
        },
        providers: {
          waitForReady: async () => ({
            entries: [
              ...autoSnapshot.entries,
              {
                provider: "codex",
                enabled: true,
                models: [{ id: "gpt-5.4-mini", label: "mini" }],
                modes: [],
              },
            ],
          }),
        },
      } as unknown as RenApi;
      const run = vi.fn(async () => {
        if (stage !== "final refresh") await fireBefore();
        if (stage === "fallback") return null;
        return { status: "idle", lastMessage: '{"predictions":["ship it"]}' };
      });
      const write = vi.fn();
      generatePromptPredictions
        .mockReset()
        .mockImplementation((agent, turn, _ren, helper, store, signal) =>
          predict(agent, turn, ren, { ...helper, run }, { ...store, write }, signal),
        );
      await fireAfter();
      await generatePromptPredictions.mock.results.at(-1)!.value;
      expect(run).toHaveBeenCalledOnce();
      expect(refresh).toHaveBeenCalledTimes(stage === "final refresh" ? 2 : 1);
      expect(write).not.toHaveBeenCalled();
      await dispose();
    },
  );
});
