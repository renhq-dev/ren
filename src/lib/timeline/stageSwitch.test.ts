import { batch, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStageSwitch, STAGE_SETTLE_MS } from "./stageSwitch";

let dispose = () => {};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

function scene(start: string | null = "a") {
  return createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [draftOpen, setDraftOpen] = createSignal(false);
    const [selectedId, setSelectedId] = createSignal<string | null>(start);
    const [pending, setPending] = createSignal<readonly string[]>([]);
    const [sentThreadId, setSentThreadId] = createSignal<string | null>(null);
    const [hasBooted, setHasBooted] = createSignal(true);
    const [offline, setOffline] = createSignal<readonly string[]>([]);
    const [cold, setCold] = createSignal<readonly string[]>([]);
    const [slot, setSlot] = createSignal(start);
    const stage = createStageSwitch({
      newThreadOpen: draftOpen,
      selectedId,
      isPending: (id) => pending().includes(id),
      sentThreadId,
      hasBooted,
      reachable: () => !offline().includes(selectedId() ?? ""),
      settled: () => !cold().includes(selectedId() ?? ""),
    });
    const shownSlot = stage.createHeld(slot);
    const go = (id: string | null) =>
      batch(() => {
        setDraftOpen(false);
        setSelectedId(id);
        setSlot(id);
      });
    const shown = () => {
      const { kind, threadId } = stage.presented();
      return threadId ? `${kind}:${threadId}` : kind;
    };
    const load = (id: string) => {
      const run = vi.fn(() => stage.gate.commit(id));
      stage.gate.whenOpen(run);
      return run;
    };
    return {
      stage,
      go,
      shown,
      shownSlot,
      load,
      setDraftOpen,
      setSelectedId,
      setPending,
      setSentThreadId,
      setHasBooted,
      setOffline,
      setCold,
    };
  });
}

describe("createStageSwitch", () => {
  it("keeps the previous thread and its details until the next one commits, then flips them together", () => {
    const s = scene();
    s.go("b");
    expect([s.stage.target().threadId, s.shown(), s.shownSlot(), s.stage.holding()]).toEqual([
      "b",
      "thread:a",
      "a",
      true,
    ]);
    vi.advanceTimersByTime(1000);
    expect([s.shown(), s.shownSlot()]).toEqual(["thread:a", "a"]);
    s.load("b");
    expect([s.shown(), s.shownSlot(), s.stage.holding()]).toEqual(["thread:b", "b", false]);
  });

  it("waits for cold details up to the settle limit, counted from the switch and not from the timeline", () => {
    const s = scene();
    s.setCold(["b", "c"]);
    s.go("b");
    vi.advanceTimersByTime(100);
    const ready = s.load("b");
    expect([ready.mock.calls.length, s.shown()]).toEqual([0, "thread:a"]);
    vi.advanceTimersByTime(STAGE_SETTLE_MS - 101);
    expect(s.shown()).toBe("thread:a");
    vi.advanceTimersByTime(1);
    expect(s.shown()).toBe("thread:b");

    s.go("c");
    vi.advanceTimersByTime(40);
    s.load("c");
    expect(s.shown()).toBe("thread:b");
    s.setCold([]);
    expect(s.shown()).toBe("thread:c");
  });

  it("stays on the first thread through a quick second switch and never commits the skipped one", () => {
    const s = scene();
    s.setCold(["b", "c"]);
    s.go("b");
    const skipped = s.load("b");
    vi.advanceTimersByTime(STAGE_SETTLE_MS - 10);
    s.go("c");
    s.stage.gate.commit("b");
    s.load("c");
    vi.advanceTimersByTime(STAGE_SETTLE_MS - 1);
    expect([s.shown(), skipped.mock.calls.length]).toEqual(["thread:a", 0]);
    vi.advanceTimersByTime(1);
    expect([s.shown(), skipped.mock.calls.length]).toEqual(["thread:c", 0]);
  });

  it("returns to the shown thread without a commit, holding its details while they reload", () => {
    const s = scene();
    s.go("b");
    s.setCold(["a"]);
    s.go(null);
    expect(s.shown()).toBe("none");

    s.go("a");
    s.go("b");
    s.go("a");
    expect([s.shown(), s.stage.holding(), s.stage.held(), s.shownSlot()]).toEqual([
      "thread:a",
      false,
      true,
      "a",
    ]);
    s.setCold([]);
    s.setCold(["a"]);
    expect(s.stage.held()).toBe(false);
  });

  it("flips at once for drafts, launches, an empty stage, boot, and unreachable threads", () => {
    const s = scene();
    s.setDraftOpen(true);
    expect(s.shown()).toBe("draft");
    batch(() => {
      s.setPending(["new"]);
      s.setSentThreadId("new");
      s.go("new");
    });
    expect(s.shown()).toBe("pending:new");
    s.setPending([]);
    expect([s.shown(), s.stage.holding()]).toEqual(["thread:new", false]);

    s.go("b");
    s.setOffline(["b"]);
    expect(s.shown()).toBe("thread:b");
    s.go(null);
    s.go("c");
    expect(s.shown()).toBe("thread:c");
    s.setHasBooted(false);
    s.go("d");
    expect(s.shown()).toBe("thread:d");
  });

  it("follows a launch that lands under another id, but holds a later switch back to it", () => {
    const s = scene();
    s.setPending(["temp"]);
    s.go("temp");
    batch(() => {
      s.setSentThreadId("real");
      s.setSelectedId("real");
    });
    expect(s.shown()).toBe("thread:real");
    s.go("b");
    s.load("b");
    s.go("real");
    expect(s.shown()).toBe("thread:b");
  });

  it("keeps holding when a launch the reader switched away from finishes", () => {
    const s = scene();
    batch(() => {
      s.setPending(["new"]);
      s.setSentThreadId("new");
      s.go("new");
    });
    s.go("b");
    s.setPending([]);
    expect([s.shown(), s.stage.holding()]).toEqual(["pending:new", true]);
    s.go("c");
    expect([s.shown(), s.stage.holding()]).toEqual(["pending:new", true]);
    s.load("c");
    expect(s.shown()).toBe("thread:c");
  });

  it("moves on at once from a launch that was dismissed", () => {
    const s = scene();
    s.setPending(["failed"]);
    s.go("failed");
    batch(() => {
      s.setPending([]);
      s.go("b");
    });
    expect(s.shown()).toBe("thread:b");
  });

  it("holds a draft for a live thread and keeps what a removed thread last showed", () => {
    const s = scene();
    s.setDraftOpen(true);
    s.go("b");
    expect([s.shown(), s.stage.holding()]).toEqual(["draft", true]);
    s.load("b");
    expect(s.shown()).toBe("thread:b");

    const [name, setName] = createSignal<string | null>("B");
    const kept = createRoot(() => s.stage.createRetained(name));
    batch(() => {
      setName(null);
      s.go("c");
    });
    expect(kept()).toBe("B");
    s.load("c");
    expect(kept()).toBeNull();
  });

  it("runs follow-up work once the last switch lands", async () => {
    const s = scene();
    const run = vi.fn();
    s.go("b");
    s.stage.afterSwitch(run);
    s.go("c");
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    s.load("c");
    await Promise.resolve();
    expect(run).toHaveBeenCalledOnce();
  });

  it("holds selected accessor keys together via holdRecord", () => {
    const s = scene();
    const [alpha, setAlpha] = createSignal("a1");
    const [beta, setBeta] = createSignal(1);
    const held = createRoot(() =>
      s.stage.holdRecord({ alpha, beta, label: "raw" }, ["alpha", "beta"]),
    );
    expect([held.alpha(), held.beta()]).toEqual(["a1", 1]);
    batch(() => {
      setAlpha("b1");
      setBeta(2);
      s.go("b");
    });
    expect([held.alpha(), held.beta()]).toEqual(["a1", 1]);
    s.load("b");
    expect([held.alpha(), held.beta()]).toEqual(["b1", 2]);
  });
});
