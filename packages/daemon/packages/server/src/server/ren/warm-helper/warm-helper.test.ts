import type { RenApi } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asRecord } from "@ren/protocol/ren/records";
import { readJsonReply, runJsonHelperWithFallback } from "./json-helper.js";
import { createLimitSkips, LIMIT_COOLDOWN_MS } from "./limits.js";
import { createWarmHelper, filterUnskipped, IDLE_MS, SKIPPED_STATUS } from "./warm-helper.js";

const MAX_USES = 15;
const NOW = Date.parse("2026-12-19T05:39:00.000Z");
const anyOutput = () => true;

const deleteThread = vi.fn(async (_threadId: string): Promise<void> => undefined);

function makeSpec(key = "claude/haiku") {
  return {
    key,
    provider: key,
    modeId: "plan",
    thinkingOptionId: "off",
    systemPrompt: "sys",
    cwd: "/tmp",
    title: "prompt predictor",
    metadata: { "ren.helper": "prompt-predictions" },
    outputSchema: { type: "object" },
  };
}

type FakeOutcome =
  | { status: string; lastMessage: string | null; error?: string }
  | { throw: Error }
  | (() => Promise<{ status: string; lastMessage: string | null; error?: string }>);

function fakeRen(outcomes: FakeOutcome[]) {
  let count = 0;
  const archived: string[] = [];
  const createCalls: unknown[] = [];
  const runCalls: Array<{ id: string; prompt: string }> = [];

  const next = async () => {
    const item = outcomes.shift() ?? { status: "idle", lastMessage: '{"predictions":["Next"]}' };
    if (typeof item === "function") return item();
    if ("throw" in item) throw item.throw;
    return item;
  };

  const create = vi.fn(async (input: unknown) => {
    createCalls.push(input);
    const id = `warm-${++count}`;
    return {
      id,
      waitForFinish: () => next(),
      run: (prompt: string) => {
        runCalls.push({ id, prompt });
        return next();
      },
      archive: async () => {
        archived.push(id);
        return { archivedAt: "2026-01-01T00:00:00.000Z" };
      },
    };
  });

  return {
    ren: { agents: { create } } as unknown as RenApi,
    create,
    createCalls,
    runCalls,
    archived,
  };
}

describe("createWarmHelper", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    deleteThread.mockReset();
    deleteThread.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("preserves helper creation invariants and reuses across 15 default uses before rotating", async () => {
    const { ren, create, createCalls, runCalls } = fakeRen([]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
    });
    const signal = new AbortController().signal;

    for (let i = 1; i < MAX_USES; i++) {
      await helper.run(ren, makeSpec(), `p${i}`, signal, anyOutput);
    }

    await helper.run(ren, makeSpec(), `p${MAX_USES}`, signal, anyOutput);
    expect(create).toHaveBeenCalledTimes(1);
    expect(runCalls).toHaveLength(MAX_USES - 1);
    expect(createCalls[0]).toMatchObject({
      background: true,
      config: {
        provider: "claude/haiku",
        modeId: "plan",
        thinkingOptionId: "off",
        toolPolicy: {
          preapproved: [],
          unmatched: "deny",
          denyMessage: "This helper may not run tools or actions.",
        },
      },
      metadata: {
        "ren.helper": "prompt-predictions",
      },
    });
    expect(deleteThread).toHaveBeenCalledWith("warm-1");

    await helper.run(ren, makeSpec(), "p16", signal, anyOutput);
    expect(create).toHaveBeenCalledTimes(2);
    await helper.dispose();
  });

  it("skips a provider at its usage limit for the cooldown without creating a doomed helper", async () => {
    const limit = "You've hit your weekly limit · resets Dec 20 at 8pm (America/New_York)";
    const { ren, create } = fakeRen([{ status: "error", lastMessage: null, error: limit }]);
    let nowMs = NOW;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
      now: () => nowMs,
    });
    const signal = new AbortController().signal;

    expect(
      await helper.run(ren, makeSpec("claude/claude-haiku-5-5"), "p1", signal, anyOutput),
    ).toMatchObject({
      status: "error",
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[test] skipping claude until 2026-12-19T05:54:00.000Z after a usage limit",
    );

    expect(
      await helper.run(ren, makeSpec("claude/claude-sonnet-5-5"), "p2", signal, anyOutput),
    ).toMatchObject({
      status: SKIPPED_STATUS,
      lastMessage: null,
    });
    expect(create).toHaveBeenCalledTimes(1);

    expect(
      await helper.run(ren, makeSpec("codex/gpt-6.1-terra"), "p3", signal, anyOutput),
    ).toMatchObject({ status: "idle" });
    expect(create).toHaveBeenCalledTimes(2);

    nowMs = NOW + LIMIT_COOLDOWN_MS;
    expect(
      await helper.run(ren, makeSpec("claude/claude-haiku-5-5"), "p4", signal, anyOutput),
    ).toMatchObject({
      status: "idle",
    });
    expect(create).toHaveBeenCalledTimes(3);
    log.mockRestore();
    await helper.dispose();
  });

  it("reports a provider's skip so Auto names the first candidate the next run would try", async () => {
    const limit = "You've hit your weekly limit · resets Dec 20 at 8pm (America/New_York)";
    const { ren } = fakeRen([{ status: "error", lastMessage: null, error: limit }]);
    let nowMs = NOW;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
      now: () => nowMs,
    });
    const candidates = [
      { provider: "claude", model: "claude-haiku-5-5" },
      { provider: "codex", model: "gpt-6.1-terra" },
    ];

    expect(helper.skippedUntil("claude")).toBeNull();
    expect(filterUnskipped(candidates, helper)).toEqual(candidates);

    await helper.run(
      ren,
      makeSpec("claude/claude-haiku-5-5"),
      "p1",
      new AbortController().signal,
      anyOutput,
    );
    expect(helper.skippedUntil("claude")).toBe(NOW + LIMIT_COOLDOWN_MS);
    expect(helper.skippedUntil("claude/claude-sonnet-5-5")).toBe(NOW + LIMIT_COOLDOWN_MS);
    expect(filterUnskipped(candidates, helper)).toEqual([candidates[1]]);
    expect(filterUnskipped(candidates.slice(0, 1), helper)).toEqual([]);

    nowMs = NOW + LIMIT_COOLDOWN_MS;
    expect(filterUnskipped(candidates, helper)).toEqual(candidates);
    log.mockRestore();
    await helper.dispose();
  });

  it("retires a reused helper that hits its usage limit without retrying the same provider", async () => {
    const limit = "You've hit your weekly limit · resets Dec 20 at 8pm (America/New_York)";
    const { ren, create } = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["Next"]}' },
      { throw: new Error(limit) },
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
      now: () => NOW,
    });
    const signal = new AbortController().signal;

    await helper.run(ren, makeSpec("claude/haiku"), "p1", signal, anyOutput);
    expect(await helper.run(ren, makeSpec("claude/haiku"), "p2", signal, anyOutput)).toMatchObject({
      status: "error",
      error: limit,
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[test] skipping claude until 2026-12-19T05:54:00.000Z after a usage limit",
    );
    expect(await helper.run(ren, makeSpec("claude/haiku"), "p3", signal, anyOutput)).toMatchObject({
      status: SKIPPED_STATUS,
    });
    expect(create).toHaveBeenCalledTimes(1);
    await helper.run(ren, makeSpec("codex/gpt-6.1-terra"), "p4", signal, anyOutput);
    await helper.run(ren, makeSpec("codex/gpt-6.1-terra"), "p5", signal, anyOutput);
    expect(create).toHaveBeenCalledTimes(2);
    log.mockRestore();
    await helper.dispose();
  });

  it("cools down a provider on billing/auth failure and does not respawn on warm reuse", async () => {
    const billingError =
      "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing";
    const { ren, create } = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["Next"]}' },
      { status: "error", lastMessage: null, error: billingError },
    ]);
    let nowMs = NOW;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
      now: () => nowMs,
    });
    const signal = new AbortController().signal;

    await helper.run(ren, makeSpec("claude/claude-haiku-5-5"), "p1", signal, anyOutput);
    expect(
      await helper.run(ren, makeSpec("claude/claude-haiku-5-5"), "p2", signal, anyOutput),
    ).toMatchObject({
      status: "error",
      error: billingError,
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[test] skipping claude until 2026-12-19T05:54:00.000Z after a billing/auth error",
    );
    expect(helper.skippedUntil("claude")).toBe(NOW + LIMIT_COOLDOWN_MS);

    expect(
      await helper.run(ren, makeSpec("claude/claude-haiku-4-5"), "p3", signal, anyOutput),
    ).toMatchObject({
      status: SKIPPED_STATUS,
      lastMessage: null,
      error: "billing/auth error until 2026-12-19T05:54:00.000Z",
    });
    expect(create).toHaveBeenCalledTimes(1);

    expect(
      await helper.run(ren, makeSpec("codex/gpt-5.4-mini"), "p4", signal, anyOutput),
    ).toMatchObject({
      status: "idle",
    });
    expect(create).toHaveBeenCalledTimes(2);

    nowMs = NOW + LIMIT_COOLDOWN_MS;
    expect(helper.skippedUntil("claude")).toBeNull();
    expect(
      await helper.run(ren, makeSpec("claude/claude-haiku-5-5"), "p5", signal, anyOutput),
    ).toMatchObject({
      status: "idle",
    });
    expect(create).toHaveBeenCalledTimes(3);
    log.mockRestore();
    await helper.dispose();
  });

  it("does not cool down a provider when an idle reply is malformed JSON containing auth phrases", async () => {
    const { ren, create } = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["fix the not logged in banner"]' },
      { status: "idle", lastMessage: '{"predictions":["fix the not logged in banner"]}' },
    ]);
    const isValidJson = (raw: string | null) => {
      if (!raw) return false;
      try {
        JSON.parse(raw);
        return true;
      } catch {
        return false;
      }
    };
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
      now: () => NOW,
    });
    const signal = new AbortController().signal;

    await helper.run(ren, makeSpec("claude/claude-haiku-5-5"), "p1", signal, isValidJson);
    expect(helper.skippedUntil("claude")).toBeNull();
    expect(
      await helper.run(ren, makeSpec("claude/claude-haiku-5-5"), "p2", signal, isValidJson),
    ).toMatchObject({
      status: "idle",
      lastMessage: '{"predictions":["fix the not logged in banner"]}',
    });
    expect(create).toHaveBeenCalledTimes(2);
    await helper.dispose();
  });

  it("keeps trying a provider whose failure isn't a usage limit", async () => {
    const { ren, create } = fakeRen([
      { status: "error", lastMessage: null, error: "Turn timed out" },
    ]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
    });
    const signal = new AbortController().signal;
    await helper.run(ren, makeSpec("claude/haiku"), "p1", signal, anyOutput);
    expect(await helper.run(ren, makeSpec("claude/haiku"), "p2", signal, anyOutput)).toMatchObject({
      status: "idle",
    });
    expect(create).toHaveBeenCalledTimes(2);
    await helper.dispose();
  });

  it("records usage-limit skips when an idle result fails validation on create or reuse", async () => {
    const idleLimit = "[System Error] RESOURCE_EXHAUSTED";
    const isJson = (raw: string | null) => Boolean(raw?.startsWith("{"));
    const nowMs = NOW;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const fresh = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["Mention RESOURCE_EXHAUSTED"]}' },
      { status: "idle", lastMessage: idleLimit },
    ]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
      now: () => nowMs,
    });
    const signal = new AbortController().signal;

    await helper.run(fresh.ren, makeSpec("antigravity/gemini-4-hydrogen"), "p1", signal, isJson);
    expect(helper.skippedUntil("antigravity")).toBeNull();

    const reused = await helper.run(
      fresh.ren,
      makeSpec("antigravity/gemini-4-hydrogen"),
      "p2",
      signal,
      isJson,
    );
    expect(reused).toMatchObject({ status: "idle", lastMessage: idleLimit });
    expect(fresh.create).toHaveBeenCalledTimes(1);
    expect(helper.skippedUntil("antigravity")).not.toBeNull();
    expect(
      await helper.run(fresh.ren, makeSpec("antigravity/gemini-4-hydrogen"), "p3", signal, isJson),
    ).toMatchObject({
      status: SKIPPED_STATUS,
    });
    expect(fresh.create).toHaveBeenCalledTimes(1);
    await helper.dispose();

    const onCreate = fakeRen([{ status: "idle", lastMessage: idleLimit }]);
    const helper2 = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
      now: () => nowMs,
    });
    const created = await helper2.run(
      onCreate.ren,
      makeSpec("antigravity/gemini-4-hydrogen"),
      "p1",
      signal,
      isJson,
    );
    expect(created).toMatchObject({ status: "idle", lastMessage: idleLimit });
    expect(helper2.skippedUntil("antigravity")).not.toBeNull();
    expect(
      await helper2.run(
        onCreate.ren,
        makeSpec("antigravity/gemini-4-hydrogen"),
        "p2",
        signal,
        isJson,
      ),
    ).toMatchObject({ status: SKIPPED_STATUS });
    expect(onCreate.create).toHaveBeenCalledTimes(1);
    log.mockRestore();
    await helper2.dispose();
  });

  it("reaps the warm helper after the 10-minute default idle timeout and resets the timer on reuse", async () => {
    const { ren } = fakeRen([]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: MAX_USES,
      deleteThread,
    });
    const signal = new AbortController().signal;

    await helper.run(ren, makeSpec(), "p1", signal, anyOutput);

    await vi.advanceTimersByTimeAsync(IDLE_MS - 1_000);

    await helper.run(ren, makeSpec(), "p2", signal, anyOutput);
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1_000);

    expect(deleteThread).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deleteThread).toHaveBeenCalledWith("warm-1");
    await helper.dispose();
  });

  it("rotates immediately when the model or config key changes", async () => {
    const { ren, create } = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["One"]}' },
      { status: "idle", lastMessage: '{"predictions":["Two"]}' },
    ]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;
    await helper.run(ren, makeSpec("claude/haiku"), "p1", signal, anyOutput);
    await helper.run(ren, makeSpec("antigravity/gemini-4-hydrogen"), "p2", signal, anyOutput);
    expect(create).toHaveBeenCalledTimes(2);
    expect(deleteThread).toHaveBeenCalledWith("warm-1");
    await helper.dispose();
    expect(deleteThread).toHaveBeenCalledWith("warm-2");
  });

  it("gives a concurrent call its own helper and keeps only one of the two warm", async () => {
    let releaseReuse!: (value: { status: string; lastMessage: string }) => void;
    const { ren, create, runCalls } = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["WarmInit"]}' },
      () =>
        new Promise((resolve) => {
          releaseReuse = resolve;
        }),
      { status: "idle", lastMessage: '{"predictions":["ConcurrentOneShot"]}' },
      { status: "idle", lastMessage: '{"predictions":["StillWarm"]}' },
    ]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;

    await helper.run(ren, makeSpec(), "p1", signal, anyOutput);

    const slowReuse = helper.run(ren, makeSpec(), "p2-reuse", signal, anyOutput);

    const concurrent = await helper.run(ren, makeSpec(), "p3-concurrent", signal, anyOutput);
    expect(concurrent?.lastMessage).toBe('{"predictions":["ConcurrentOneShot"]}');
    expect(deleteThread).not.toHaveBeenCalled();

    releaseReuse({ status: "idle", lastMessage: '{"predictions":["ReuseDone"]}' });
    const reused = await slowReuse;
    expect(reused?.lastMessage).toBe('{"predictions":["ReuseDone"]}');
    expect(deleteThread.mock.calls).toEqual([["warm-1"]]);

    const after = await helper.run(ren, makeSpec(), "p4-still-warm", signal, anyOutput);
    expect(after?.lastMessage).toBe('{"predictions":["StillWarm"]}');
    expect(create).toHaveBeenCalledTimes(2);
    expect(runCalls).toEqual([
      { id: "warm-1", prompt: "p2-reuse" },
      { id: "warm-2", prompt: "p4-still-warm" },
    ]);
    await helper.dispose();
  });

  it("retries once in a fresh helper when warm reuse fails", async () => {
    const { ren, create } = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["One"]}' },
      { throw: new Error("session dropped") },
      { status: "idle", lastMessage: '{"predictions":["Recovered"]}' },
    ]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;
    await helper.run(ren, makeSpec(), "p1", signal, anyOutput);
    const recovered = await helper.run(ren, makeSpec(), "p2", signal, anyOutput);
    expect(recovered?.lastMessage).toBe('{"predictions":["Recovered"]}');
    expect(create).toHaveBeenCalledTimes(2);
    expect(deleteThread.mock.calls).toEqual([["warm-1"]]);
    await helper.dispose();
    expect(deleteThread).toHaveBeenLastCalledWith("warm-2");
  });

  it("falls back to archive when deleting the helper fails", async () => {
    deleteThread.mockRejectedValueOnce(new Error("delete failed"));
    const { ren, archived } = fakeRen([{ status: "idle", lastMessage: '{"predictions":["One"]}' }]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    await helper.run(ren, makeSpec(), "p1", new AbortController().signal, anyOutput);
    await helper.dispose();
    expect(archived).toEqual(["warm-1"]);
  });

  it("does not retain a fresh helper when validation fails", async () => {
    const { ren, create } = fakeRen([
      { status: "idle", lastMessage: "No JSON" },
      { status: "idle", lastMessage: '{"predictions":["Valid"]}' },
    ]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;
    await helper.run(ren, makeSpec(), "p1", signal, (raw) => Boolean(raw?.startsWith("{")));
    expect(deleteThread).toHaveBeenCalledWith("warm-1");

    await helper.run(ren, makeSpec(), "p2", signal, (raw) => Boolean(raw?.startsWith("{")));
    expect(create).toHaveBeenCalledTimes(2);
    await helper.dispose();
  });

  it("recovers to empty when create or waitForFinish throws", async () => {
    const { ren, create } = fakeRen([
      { throw: new Error("wait failed") },
      { status: "idle", lastMessage: '{"predictions":["Recovered"]}' },
    ]);
    create.mockRejectedValueOnce(new Error("create failed"));
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;

    await expect(helper.run(ren, makeSpec(), "p0", signal, anyOutput)).rejects.toThrow(
      "create failed",
    );

    await expect(helper.run(ren, makeSpec(), "p1", signal, anyOutput)).rejects.toThrow(
      "wait failed",
    );
    expect(deleteThread).toHaveBeenCalledWith("warm-1");

    const ok = await helper.run(ren, makeSpec(), "p2", signal, anyOutput);
    expect(ok?.lastMessage).toBe('{"predictions":["Recovered"]}');
    await helper.dispose();
  });

  it("does not retry the one-shot fallback twice when fallback throws", async () => {
    const { ren, create } = fakeRen([
      { status: "idle", lastMessage: '{"predictions":["One"]}' },
      { status: "idle", lastMessage: "bad output" },
      { throw: new Error("fallback boom") },
    ]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;
    await helper.run(ren, makeSpec(), "p1", signal, (raw) => Boolean(raw?.startsWith("{")));
    await expect(
      helper.run(ren, makeSpec(), "p2", signal, (raw) => Boolean(raw?.startsWith("{"))),
    ).rejects.toThrow("fallback boom");
    expect(create).toHaveBeenCalledTimes(2);
    await helper.dispose();
  });

  it("skips creating a rotated helper if aborted during teardown", async () => {
    let finishDelete!: () => void;
    deleteThread.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelete = () => resolve();
        }),
    );
    const { ren, create } = fakeRen([{ status: "idle", lastMessage: '{"predictions":["One"]}' }]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    await helper.run(ren, makeSpec("claude/haiku"), "p1", new AbortController().signal, anyOutput);
    const controller = new AbortController();
    const pending = helper.run(
      ren,
      makeSpec("antigravity/gemini-4-hydrogen"),
      "p2",
      controller.signal,
      anyOutput,
    );
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    finishDelete();
    const result = await pending;
    expect(result).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    await helper.dispose();
  });

  it("blocks new work and tears down creating helpers cleanly on dispose", async () => {
    let resolveCreate!: (handle: {
      id: string;
      waitForFinish: () => Promise<{ status: string; lastMessage: string }>;
      archive: () => Promise<Record<string, never>>;
    }) => void;
    const create = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const ren = { agents: { create } } as unknown as RenApi;
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;

    const creatingRun = helper.run(ren, makeSpec(), "p1", signal, anyOutput);

    const disposing = helper.dispose();

    const blocked = await helper.run(ren, makeSpec(), "p2", signal, anyOutput);
    expect(blocked).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);

    resolveCreate({
      id: "late-1",
      waitForFinish: () => new Promise(() => {}),
      archive: async () => ({}),
    });

    expect(await creatingRun).toBeNull();
    await disposing;
    expect(deleteThread).toHaveBeenCalledWith("late-1");
  });

  it("aborts pending waitForFinish and cleans up when disposed mid-wait", async () => {
    const { ren } = fakeRen([() => new Promise(() => {})]);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 60_000,
      maxUses: 15,
      deleteThread,
    });
    const pending = helper.run(ren, makeSpec(), "p1", new AbortController().signal, anyOutput);
    await Promise.resolve();
    await Promise.resolve();

    await helper.dispose();
    expect(await pending).toBeNull();
    expect(deleteThread).toHaveBeenCalledWith("warm-1");
  });

  it("keeps runtime state strictly isolated across separate helper instances", async () => {
    const first = fakeRen([{ status: "idle", lastMessage: '{"predictions":["A"]}' }]);
    const second = fakeRen([
      { status: "idle", lastMessage: '{"title":"topic"}' },
      { status: "idle", lastMessage: '{"title":"topic 2"}' },
    ]);

    const predictionsHelper = createWarmHelper({
      logPrefix: "[predictions]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const titlesHelper = createWarmHelper({
      logPrefix: "[titles]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });
    const signal = new AbortController().signal;

    await predictionsHelper.run(first.ren, makeSpec(), "p1", signal, anyOutput);
    await titlesHelper.run(second.ren, makeSpec("claude/haiku-titles"), "t1", signal, anyOutput);
    expect(first.create).toHaveBeenCalledTimes(1);
    expect(second.create).toHaveBeenCalledTimes(1);

    await predictionsHelper.dispose();
    expect(deleteThread).toHaveBeenCalledTimes(1);

    const secondTitle = await titlesHelper.run(
      second.ren,
      makeSpec("claude/haiku-titles"),
      "t2",
      signal,
      anyOutput,
    );
    expect(secondTitle?.lastMessage).toBe('{"title":"topic 2"}');
    expect(second.create).toHaveBeenCalledTimes(1);
    expect(second.runCalls).toEqual([{ id: "warm-1", prompt: "t2" }]);

    await titlesHelper.dispose();
    expect(deleteThread).toHaveBeenCalledTimes(2);
  });

  it("handles backwards clock jumps, non-finite timestamps, prototype keys, and expired entry pruning in createLimitSkips", () => {
    const skips = createLimitSkips();
    expect(skips.record("__proto__", "429 RESOURCE_EXHAUSTED", NOW)).toBe(NOW + LIMIT_COOLDOWN_MS);
    expect(skips.skipped("__proto__", NOW + LIMIT_COOLDOWN_MS - 1)).toEqual({
      until: NOW + LIMIT_COOLDOWN_MS,
      reason: "usage limit",
    });
    expect(skips.skipped("__proto__", NOW - 1)).toBeNull();
    expect(skips.size).toBe(0);

    for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(skips.record("claude", "429 RESOURCE_EXHAUSTED", badNow)).toBeNull();
      expect(skips.skipped("claude", badNow)).toBeNull();
      expect(skips.skippedUntil("claude", badNow)).toBeNull();
    }

    skips.recordReason("ephemeral-a", "usage limit", NOW);
    skips.recordReason("ephemeral-b", "billing/auth error", NOW + 1_000);
    expect(skips.size).toBe(2);
    skips.recordReason("claude", "usage limit", NOW + LIMIT_COOLDOWN_MS + 1_000);
    expect(skips.size).toBe(1);
    expect(skips.skippedUntil("ephemeral-a", NOW + LIMIT_COOLDOWN_MS + 1_000)).toBeNull();
    expect(skips.skippedUntil("claude", NOW + LIMIT_COOLDOWN_MS + 1_000)).toBe(
      NOW + LIMIT_COOLDOWN_MS * 2 + 1_000,
    );
  });

  it("stops runJsonHelperWithFallback on pre-abort or mid-chain abort, skips cooled-down candidates, and cleans up on dispose", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const candidates = [
      { provider: "claude", model: "haiku" },
      { provider: "codex", model: "mini" },
    ];
    const readTitle = (value: unknown): string | null => {
      const rec = asRecord(value);
      return rec && typeof rec.title === "string" ? rec.title : null;
    };
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5_000,
      maxUses: 4,
      deleteThread,
      now: () => NOW,
    });

    try {
      const preAborted = new AbortController();
      preAborted.abort();
      const emptyRen = fakeRen([]);
      expect(
        await runJsonHelperWithFallback(
          emptyRen.ren,
          helper,
          {
            candidates,
            feature: "test",
            title: "helper",
            logPrefix: "[test]",
            systemPrompt: "sys",
            schema: { type: "object" },
            prompt: "p0",
            parse: (raw) => readJsonReply(raw, readTitle),
          },
          preAborted.signal,
        ),
      ).toBeNull();
      expect(emptyRen.create).not.toHaveBeenCalled();

      const midAbort = new AbortController();
      const abortingRen = fakeRen([
        async () => {
          midAbort.abort();
          return { status: "idle", lastMessage: "not json" };
        },
      ]);
      expect(
        await runJsonHelperWithFallback(
          abortingRen.ren,
          helper,
          {
            candidates,
            feature: "test",
            title: "helper",
            logPrefix: "[test]",
            systemPrompt: "sys",
            schema: { type: "object" },
            prompt: "p1",
            parse: (raw) => readJsonReply(raw, readTitle),
          },
          midAbort.signal,
        ),
      ).toBeNull();
      expect(abortingRen.create).toHaveBeenCalledTimes(1);

      const fallbackRen = fakeRen([
        { status: "error", lastMessage: null, error: "401 Unauthorized" },
        { status: "idle", lastMessage: '{"title":"codex-win"}' },
        { status: "idle", lastMessage: '{"title":"codex-reuse"}' },
      ]);
      const first = await runJsonHelperWithFallback(
        fallbackRen.ren,
        helper,
        {
          candidates,
          feature: "test",
          title: "helper",
          logPrefix: "[test]",
          systemPrompt: "sys",
          schema: { type: "object" },
          prompt: "p2",
          parse: (raw) => readJsonReply(raw, readTitle),
        },
        new AbortController().signal,
      );
      expect(first).toBe("codex-win");
      expect(helper.skippedUntil("claude")).toBe(NOW + LIMIT_COOLDOWN_MS);

      const second = await runJsonHelperWithFallback(
        fallbackRen.ren,
        helper,
        {
          candidates,
          feature: "test",
          title: "helper",
          logPrefix: "[test]",
          systemPrompt: "sys",
          schema: { type: "object" },
          prompt: "p3",
          parse: (raw) => readJsonReply(raw, readTitle),
        },
        new AbortController().signal,
      );
      expect(second).toBe("codex-reuse");
      expect(fallbackRen.create).toHaveBeenCalledTimes(2);
      expect(deleteThread).not.toHaveBeenCalledWith("warm-2");
      await helper.dispose();
      expect(deleteThread).toHaveBeenCalledWith("warm-2");
    } finally {
      consoleErr.mockRestore();
      consoleLog.mockRestore();
    }
  });
});
