import { flush, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenAgent } from "@ren/client";
import {
  createThreadLookup,
  createThreadPeek,
  MAX_PEEK_DEPTH,
  pushPeekEntry,
  resolvePeekTarget,
  routeThreadLink,
} from "./threadPeek";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { stubFrames } from "../../test/domStubs";

const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-2222-4222-8222-222222222222";
const C = "cccccccc-3333-4333-8333-333333333333";

describe("threadPeek", () => {
  it("caps peek stack depth and routes thread links across peek/open/close/unknown", () => {
    const stack = Array.from({ length: MAX_PEEK_DEPTH }, (_, i) => ({
      kind: "thread" as const,
      threadId: `t${i}`,
    }));
    const capped = pushPeekEntry(stack, { kind: "thread", threadId: C });
    expect(capped).toHaveLength(MAX_PEEK_DEPTH);
    expect(capped.at(-1)).toEqual({ kind: "thread", threadId: C });
    const pair = [
      { kind: "thread" as const, threadId: A },
      { kind: "thread" as const, threadId: B },
    ];
    expect(pushPeekEntry(pair, { kind: "thread", threadId: B })).toEqual(pair);
    const harnessStack = [{ kind: "harness" as const, parentThreadId: A, subagentId: "s1" }];
    expect(
      pushPeekEntry(harnessStack, { kind: "harness", parentThreadId: A, subagentId: "s1" }),
    ).toEqual(harnessStack);

    const base = { isSelectable: () => true, stageThreadId: A, peeking: false };
    expect(routeThreadLink({ ...base, threadId: B, intent: "peek" })).toEqual({
      kind: "peek",
      threadId: B,
    });
    expect(routeThreadLink({ ...base, threadId: B, intent: "open" })).toEqual({
      kind: "open",
      threadId: B,
    });
    expect(
      routeThreadLink({ ...base, threadId: C, intent: "open", isSelectable: (id) => id !== C }),
    ).toEqual({ kind: "peek", threadId: C });
    expect(routeThreadLink({ ...base, threadId: A, intent: "peek" })).toEqual({ kind: "none" });
    expect(routeThreadLink({ ...base, threadId: A, intent: "peek", peeking: true })).toEqual({
      kind: "close",
    });
    expect(
      routeThreadLink({
        ...base,
        threadId: "dddddddd-4444-4444-8444-444444444444",
        intent: "peek",
      }),
    ).toEqual({ kind: "peek", threadId: "dddddddd-4444-4444-8444-444444444444" });
  });

  it("tracks stack navigation and presence only on ready topmost panel", () => {
    const { peek, dispose } = createRoot((dispose) => ({ peek: createThreadPeek(), dispose }));
    const panel = {} as HTMLElement;
    peek.peek(A);
    flush();
    peek.peek(B);
    flush();
    expect([peek.threadId(), peek.previousThreadId(), peek.depth()]).toEqual([B, A, 2]);
    peek.setPanel(panel);
    flush();
    const [atBottom, setAtBottom] = createSignal(true);
    peek.setTimeline({ atBottom });
    flush();
    expect(peek.presence(() => panel)?.atBottom).toBe(false);
    peek.setReadyThreadId(B);
    flush();
    expect(peek.presence(() => panel)).toEqual({ threadId: B, atBottom: true, topmost: true });
    setAtBottom(false);
    flush();
    expect(peek.presence(() => panel)?.atBottom).toBe(false);
    setAtBottom(true);
    flush();
    peek.back();
    flush();
    expect([peek.threadId(), peek.presence(() => panel)?.atBottom]).toEqual([A, false]);
    peek.close();
    flush();
    expect(peek.depth()).toBe(0);
    dispose();
  });

  it("unifies thread and harness subagent entries on one back-stack with depth cap", () => {
    const { peek, dispose } = createRoot((dispose) => ({ peek: createThreadPeek(), dispose }));
    peek.peek(A);
    flush();
    peek.peekHarness(A, "sub-1");
    flush();
    peek.peekHarness(A, "sub-1");
    flush();
    expect(peek.open()).toBe(true);
    expect(peek.depth()).toBe(2);
    expect(peek.threadId()).toBeNull();
    expect(peek.entry()).toEqual({ kind: "harness", parentThreadId: A, subagentId: "sub-1" });
    peek.stepHarness(A, "sub-2", true);
    flush();
    expect(peek.depth()).toBe(2);
    expect(peek.previousThreadId()).toBe(A);
    expect(peek.entry()).toEqual({ kind: "harness", parentThreadId: A, subagentId: "sub-2" });
    peek.back();
    flush();
    expect(peek.threadId()).toBe(A);
    expect(peek.depth()).toBe(1);
    for (let i = 0; i < MAX_PEEK_DEPTH + 4; i++) {
      peek.peek(`t-${i}`);
      flush();
    }
    expect(peek.depth()).toBe(MAX_PEEK_DEPTH);
    peek.stepHarness(A, "sub-3", true);
    flush();
    expect(peek.depth()).toBe(1);
    expect(peek.entry()).toEqual({ kind: "harness", parentThreadId: A, subagentId: "sub-3" });
    dispose();
  });

  describe("promote handoff", () => {
    let frames: ReturnType<typeof stubFrames>;
    beforeEach(() => {
      frames = stubFrames();
    });
    afterEach(() => vi.unstubAllGlobals());

    it("defers close/focus by 2 rAFs, deduplicates, cancels on reopen/dispose, and resets on commit throw", () => {
      const { peek, dispose } = createRoot((dispose) => ({ peek: createThreadPeek(), dispose }));
      const events: string[] = [];
      peek.peek(A);
      flush();
      expect(
        peek.promote(
          () => events.push("commit"),
          () => events.push("land"),
        ),
      ).toBe(true);
      expect(peek.promote(() => events.push("dup"))).toBe(false);
      frames.flush();
      flush();
      expect([peek.threadId(), events]).toEqual([A, ["commit"]]);
      frames.flush();
      flush();
      expect([peek.threadId(), peek.exitVariant(), peek.restoreFocus(), events]).toEqual([
        null,
        "promote",
        false,
        ["commit", "land"],
      ]);

      peek.peek(B);
      flush();
      peek.promote(() => {});
      flush();
      peek.back();
      flush();
      expect([frames.pending(), peek.promoting()]).toEqual([0, false]);

      peek.peek(C);
      flush();
      expect(() =>
        peek.promote(() => {
          throw new Error("boom");
        }),
      ).toThrow("boom");
      expect([peek.promoting(), peek.threadId()]).toEqual([false, C]);
      dispose();
    });
  });

  it("retries a failed peer lookup after reconnect without caching a miss", async () => {
    const id = `gpu:${A}`;
    let online = true;
    const pending = Promise.withResolvers<RenAgent | null>();
    const fetch = vi
      .fn(async (): Promise<RenAgent | null> => null)
      .mockReturnValueOnce(pending.promise);
    const lookup = createThreadLookup(fetch, () => online);
    lookup.request(id);
    online = false;
    pending.reject(new Error("disconnected"));
    await Promise.resolve();
    await Promise.resolve();
    expect(lookup.get(id)).toBeUndefined();
    lookup.request(id);
    expect(fetch).toHaveBeenCalledOnce();
    online = true;
    lookup.request(id);
    await Promise.resolve();
    await Promise.resolve();
    expect(lookup.get(id)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refreshes a cached background peer without dropping the current preview", async () => {
    const fetch = vi.fn(async () => ({ id: A, requiresAttention: false }) as RenAgent);
    const lookup = createThreadLookup(fetch);
    lookup.request(A);
    await vi.waitFor(() => expect(lookup.get(A)?.requiresAttention).toBe(false));
    fetch.mockResolvedValueOnce({ id: A, requiresAttention: true } as RenAgent);
    lookup.request(A, true);
    expect(lookup.get(A)?.requiresAttention).toBe(false);
    await vi.waitFor(() => expect(lookup.get(A)?.requiresAttention).toBe(true));
  });

  it("evicts old thread lookups and misses while keeping recently read previews", async () => {
    const lookup = createThreadLookup(async (id) => (id === A ? ({ id } as RenAgent) : null));
    lookup.request(A);
    lookup.request(B);
    for (let i = 0; i < 126; i++) lookup.request(String(i));
    await Promise.resolve();
    await Promise.resolve();
    expect(lookup.get(B)).toBeNull();
    expect(lookup.get(A)?.id).toBe(A);
    lookup.request(C);
    lookup.request("extra");
    await Promise.resolve();
    await Promise.resolve();
    expect(lookup.get("0")).toBeUndefined();
    expect(lookup.get(A)?.id).toBe(A);
    expect(lookup.get(B)).toBeNull();
  });

  it("caches lookups/misses, drops pre-reset replies, and resolves remote Default tag before catalog loads", async () => {
    await createRoot(async (dispose) => {
      const replies = new Map<string, (t: RenAgent | null) => void>();
      const fetchThread = vi.fn(
        (id: string) => new Promise<RenAgent | null>((r) => replies.set(id, r)),
      );
      const lookup = createThreadLookup(fetchThread);
      lookup.request(A);
      lookup.request(A);
      replies.get(A)?.({ id: A } as RenAgent);
      await Promise.resolve();
      await Promise.resolve();
      expect([fetchThread.mock.calls.length, lookup.get(A)?.id]).toEqual([1, A]);

      lookup.request(B);
      lookup.reset();
      replies.get(B)?.(null);
      await Promise.resolve();
      await Promise.resolve();
      expect(lookup.get(B)).toBeUndefined();
      dispose();
    });

    const accounts = [
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ];
    const alt: HarnessCatalogEntry = {
      provider: "claude-alt",
      label: "Claude Alt",
      parentProvider: "claude",
      accountLabel: "Alternate",
      models: [{ id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [] }],
      modes: [],
    };
    expect(
      resolvePeekTarget({
        harnessId: "claude",
        modelId: "claude-opus-5-5",
        isPrimary: false,
        catalog: [],
        alternateAccounts: accounts,
      }),
    ).toEqual({ modelLabel: "claude-opus-5-5", accountTag: "Default" });
    expect(
      resolvePeekTarget({
        harnessId: "claude",
        modelId: "claude-opus-5-5",
        isPrimary: false,
        catalog: [alt],
        alternateAccounts: accounts,
      }),
    ).toEqual({ modelLabel: "claude-opus-5-5", accountTag: null });
    expect(
      resolvePeekTarget({
        harnessId: "claude-alt",
        modelId: "claude-opus-5-5",
        isPrimary: false,
        catalog: [alt],
        alternateAccounts: accounts,
      }),
    ).toEqual({ modelLabel: "Opus 5.5", accountTag: "Alternate" });
  });
});
