import { batch, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenAgent, RenAgentBackgroundWorkItem } from "@ren/client";
import type { LocationDiffStore } from "../git/locationDiff";
import type { DraftDetails } from "../locations/newThreadSidebar";
import { createRightSidebarState } from "./stageDetails";
import { createStageSwitch, STAGE_SETTLE_MS } from "../timeline/stageSwitch";
import type { ThreadActivityStore, ThreadRelations } from "./threadActivity";

let dispose = () => {};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

const loop = {
  id: "loop",
  kind: "heartbeat",
  label: "Nightly check",
} as unknown as RenAgentBackgroundWorkItem;

const diff = {
  files: () => [],
  error: () => null,
  loading: () => false,
  settled: () => true,
  source: () => ({ hostId: null, cwd: null, baseRef: null }),
  retry: () => {},
};
const locationDiff = {
  hostId: () => null,
  baseRef: () => null,
  uncommitted: diff,
  branch: diff,
} as unknown as LocationDiffStore;

function scene() {
  return createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [selectedId, setSelectedId] = createSignal("a");
    const [shown, setShown] = createSignal(true);
    const [bgKnown, setBgKnown] = createSignal(true);
    const [applied, setApplied] = createSignal<Readonly<Record<string, null>>>({ a: null });
    const [host, setHost] = createSignal<string | null>(null);
    const loadApplied = vi.fn(async (_id: string) => {});
    const stopWork = vi.fn(async (_id: string, _item: RenAgentBackgroundWorkItem) => {});
    const [loaded, setLoaded] = createSignal(true);
    const target = () =>
      ({
        id: selectedId(),
        provider: "claude",
        model: "opus",
        status: loaded() ? "idle" : "closed",
        ...(loaded() ? { backgroundWork: { runningCount: 0 } } : {}),
      }) as unknown as RenAgent;
    const stage = createStageSwitch({
      newThreadOpen: () => false,
      selectedId,
      isPending: () => false,
      sentThreadId: () => null,
      hasBooted: () => true,
      reachable: () => true,
      settled: () => rightSidebarState.settled(),
    });
    const rightSidebarState = createRightSidebarState({
      stage,
      thread: target,
      shown,
      locationGit: {
        location: () => null,
        locationDiff,
        draft: () => ({ projectLabel: `draft-${selectedId()}` }) as unknown as DraftDetails,
        draftTarget: () => ({ provider: "claude", model: `model-${selectedId()}` }),
        host: host as never,
        remote: () => host() !== null,
      },
      activity: {
        bgItems: () => (bgKnown() ? [{ ...loop, id: `loop-${selectedId()}` }] : []),
        bgKnown,
        stoppingIds: () => new Set<string>(),
        stopError: () => null,
        stopWork,
        clearStopError: () => {},
      } as unknown as ThreadActivityStore,
      relations: {
        subagentHostLabel: () => `host-${stage.presented().threadId}`,
      } as unknown as ThreadRelations,
      instructions: {
        status: () => "ready",
        file: () => null,
        applied: (id) => applied()[id],
        loadApplied,
      },
      prWatch: () => null,
    });
    const go = (id: string, opts: { known?: boolean; host?: string } = {}) =>
      batch(() => {
        setSelectedId(id);
        setBgKnown(opts.known ?? true);
        setHost(opts.host ?? null);
      });
    const { rightSidebar } = rightSidebarState;
    const shownIds = () => [
      stage.presented().threadId,
      rightSidebar.draft()?.projectLabel,
      rightSidebar.draftTarget()?.model,
      rightSidebar.activity.bgItems()[0]?.id,
      rightSidebar.activity.subagentHostLabel("x"),
      rightSidebar.host(),
    ];
    const land = () => {
      const id = selectedId();
      stage.gate.whenOpen(() => stage.gate.commit(id));
    };
    return {
      stage,
      rightSidebarState,
      go,
      land,
      shownIds,
      setShown,
      setLoaded,
      setBgKnown,
      setApplied,
      loadApplied,
    };
  });
}

describe("createRightSidebarState", () => {
  it("prefetches the next thread's right sidebar state and keeps every shown value, host included, on the previous one", () => {
    const s = scene();
    expect(s.loadApplied.mock.lastCall).toEqual(["a"]);
    s.go("b", { known: false });
    expect(s.loadApplied.mock.lastCall).toEqual(["b"]);
    s.land();
    expect(s.shownIds()).toEqual(["a", "draft-a", "model-a", "loop-a", "host-a", null]);
    s.setBgKnown(true);
    expect([s.rightSidebarState.settled(), s.stage.presented().threadId]).toEqual([false, "a"]);
    s.setApplied({ a: null, b: null });
    expect(s.shownIds()).toEqual(["b", "draft-b", "model-b", "loop-b", "host-b", null]);

    s.go("srv_gpu:c", { known: false, host: "GPU Box" });
    s.land();
    expect(s.shownIds()).toEqual(["b", "draft-b", "model-b", "loop-b", "host-b", null]);
    vi.advanceTimersByTime(STAGE_SETTLE_MS);
    expect(s.shownIds()).toEqual([
      "srv_gpu:c",
      "draft-srv_gpu:c",
      "model-srv_gpu:c",
      undefined,
      "host-srv_gpu:c",
      "GPU Box",
    ]);
    expect(s.loadApplied).not.toHaveBeenCalledWith("srv_gpu:c");
  });

  it("doesn't wait for background work on a thread that hasn't loaded, because its host has none to list", () => {
    const s = scene();
    s.setApplied({ a: null, b: null });
    s.setLoaded(false);
    s.go("b", { known: false });
    s.land();
    expect(s.stage.presented().threadId).toBe("b");
  });

  it("doesn't wait for details nothing shows", () => {
    const s = scene();
    s.setShown(false);
    s.loadApplied.mockClear();
    s.go("b", { known: false });
    expect(s.rightSidebarState.settled()).toBe(true);
    s.land();
    expect(s.stage.presented().threadId).toBe("b");
    expect(s.loadApplied).not.toHaveBeenCalled();
  });
});
