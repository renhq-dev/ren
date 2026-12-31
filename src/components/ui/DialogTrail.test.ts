import { flush, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import {
  bindTrailSlide,
  createDialogTrail,
  TRAIL_FADE_MS,
  trailMove,
  type TrailStep,
} from "./DialogTrail";

describe("trailMove", () => {
  it("pushes/pops within one tab and ignores tab changes", () => {
    expect(trailMove({ tab: "general", depth: 0 }, { tab: "general", depth: 1 })).toBe("push");
    expect(trailMove({ tab: "general", depth: 2 }, { tab: "general", depth: 0 })).toBe("pop");
    expect(trailMove({ tab: "general", depth: 1 }, { tab: "hosts", depth: 0 })).toBeNull();
    expect(trailMove({ tab: "general", depth: 1 }, { tab: "general", depth: 1 })).toBeNull();
  });
});

describe("createDialogTrail", () => {
  let dispose = () => {};
  afterEach(() => dispose());
  const settle = async () => {
    flush();
    await Promise.resolve();
    flush();
  };

  function setup() {
    return createRoot((disposeRoot) => {
      dispose = disposeRoot;
      const trail = createDialogTrail();
      const calls: string[] = [];
      let rank = 0;
      const plain = (name: string) => {
        const step: TrailStep = {
          label: () => name,
          back: (kb) => (calls.push(`${name}${kb ? ":kb" : ""}`), remove()),
        };
        const remove = trail.push(step, ++rank);
        return { step, remove };
      };
      const dirty = (name: string) => {
        const [prompt, setPrompt] = createSignal(false);
        const step: TrailStep = {
          label: () => name,
          back: (kb) => (calls.push(`${name}${kb ? ":kb" : ""}`), trail.cancel(), setPrompt(true)),
          confirming: prompt,
        };
        const remove = trail.push(step, ++rank);
        return {
          prompt,
          keep: () => setPrompt(false),
          escape: () => (trail.cancel(), setPrompt(false)),
          discard: () => (setPrompt(false), calls.push(`${name}:discard`), remove()),
        };
      };
      return { trail, calls, plain, dirty, depth: () => trail.steps().length };
    });
  }

  it("finishes stepping back to target crumb after discard, preserving keyboard modality", async () => {
    const a = setup();
    a.plain("Morning sweep");
    const edit = a.dirty("Edit");
    flush();
    a.trail.backTo(0, true);
    flush();
    expect([a.depth(), edit.prompt()]).toEqual([2, true]);
    edit.discard();
    await settle();
    expect([a.depth(), a.calls]).toEqual([0, ["Edit:kb", "Edit:discard", "Morning sweep:kb"]]);
    dispose();

    const b = setup();
    b.plain("Projects");
    const proj = b.dirty("ren");
    flush();
    b.trail.backTo(1, false);
    flush();
    proj.discard();
    await settle();
    expect([b.depth(), b.calls]).toEqual([1, ["ren", "ren:discard"]]);
  });

  it("forgets pending crumb on keep/escape/cancel, never crosses tabs, and stops on busy guard", async () => {
    for (const dismiss of ["keep", "escape"] as const) {
      const ctx = setup();
      ctx.plain("Morning sweep");
      const edit = ctx.dirty("Edit");
      flush();
      ctx.trail.backTo(0, true);
      flush();
      edit[dismiss]();
      await settle();
      edit.discard();
      await settle();
      expect(ctx.depth(), dismiss).toBe(1);
      dispose();
    }

    const cross = setup();
    const d = cross.plain("Detail");
    const edit = cross.dirty("Edit");
    flush();
    cross.trail.backTo(0, false);
    flush();
    d.remove();
    edit.discard();
    cross.trail.push({ label: () => "Voice", back: () => cross.calls.push("voice") }, 50);
    await settle();
    expect(cross.depth()).toBe(1);
    dispose();

    const busy = setup();
    busy.plain("Projects");
    busy.trail.push({ label: () => "Add", back: () => busy.calls.push("busy") }, 99);
    flush();
    busy.trail.backTo(0, false);
    flush();
    await settle();
    expect([busy.depth(), busy.calls]).toEqual([2, ["busy"]]);
  });
});

describe("bindTrailSlide", () => {
  let dispose = () => {};
  let reduced = false;
  let liveOpacity = "1";
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(cb, 16));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    reduced = false;
    liveOpacity = "1";
    vi.stubGlobal("window", { matchMedia: () => ({ matches: reduced }) });
    vi.stubGlobal("getComputedStyle", () => ({ opacity: liveOpacity, getPropertyValue: () => "" }));
  });
  afterEach(() => {
    dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  type Fake = {
    frames: Keyframe[];
    options: KeyframeAnimationOptions;
    currentTime: number;
    playState: string;
    cancel: () => void;
  };

  function setup() {
    const animations: Fake[] = [];
    const content = {
      animate: (frames: Keyframe[], options: KeyframeAnimationOptions) => {
        const animation = {
          frames,
          options,
          currentTime: 0,
          playState: "running",
          cancel: () => {
            animation.playState = "idle";
          },
          addEventListener: () => {},
        };
        animations.push(animation);
        return animation;
      },
    } as unknown as HTMLElement;
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    const host = {
      addEventListener: (type: string, fn: (e: unknown) => void) =>
        (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
      removeEventListener: (type: string, fn: (e: unknown) => void) =>
        listeners.get(type)?.delete(fn),
    } as unknown as HTMLElement;
    const [place, setPlace] = createSignal({ tab: "general", depth: 0 });
    const [open, setOpen] = createSignal(true);
    createRoot((d) => {
      dispose = d;
      bindTrailSlide({ host: () => host, content: () => content, place, open });
    });
    flush();
    const go = (
      depth: number,
      kind: "pointer" | "keyboardClick" | "keydown" | null = "pointer",
    ) => {
      if (kind === "pointer") {
        for (const fn of listeners.get("click") ?? []) fn({ detail: 1, pointerType: "mouse" });
      } else if (kind === "keyboardClick") {
        for (const fn of listeners.get("click") ?? []) fn({ detail: 0, pointerType: "" });
      } else if (kind === "keydown") {
        for (const fn of listeners.get("keydown") ?? []) fn({ key: "Escape" });
      }
      setPlace({ tab: "general", depth });
      flush();
      vi.advanceTimersByTime(16);
    };
    return { animations, go, setOpen, listeners, setPlace };
  }

  it("waits one frame after mounting and cancels a pending slide on close", () => {
    const { animations, listeners, setPlace, setOpen } = setup();
    for (const fn of listeners.get("click") ?? []) fn({ detail: 1 });
    setPlace({ tab: "general", depth: 1 });
    flush();
    expect(animations).toHaveLength(0);
    setOpen(false);
    flush();
    vi.advanceTimersByTime(16);
    expect(animations).toHaveLength(0);
  });

  it("slides only pointer-initiated depth moves while open, snaps keyboard moves, and tears down cleanly", () => {
    const { animations, go, setOpen, listeners } = setup();
    go(1, null);
    expect(animations).toHaveLength(0);
    go(2, "pointer");
    expect(animations[0]?.frames[0]).toEqual({
      opacity: "0",
      transform: "translate3d(18px, 0, 0)",
    });
    expect(Number(animations[0]?.options.duration)).toBeLessThanOrEqual(280);
    go(1, "keyboardClick");
    expect(animations).toHaveLength(1);
    go(0, "keydown");
    expect(animations).toHaveLength(1);
    go(1, "pointer");
    expect(animations).toHaveLength(2);
    setOpen(false);
    flush();
    expect(animations[1]?.playState).toBe("idle");
    dispose();
    expect([listeners.get("click")?.size ?? 0, listeners.get("keydown")?.size ?? 0]).toEqual([
      0, 0,
    ]);
  });

  it("reverses a slide from where it is", () => {
    const { animations, go } = setup();
    go(1);
    must(animations[0], "first anim").currentTime = 80;
    go(0);
    expect([animations[0]?.playState, animations[1]?.playState]).toEqual(["idle", "running"]);
    const opacity = Number(animations[1]?.frames[0]?.opacity);
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(1);
  });

  it("only fades under reduced motion, and picks up a running fade", () => {
    reduced = true;
    const { animations, go } = setup();
    go(1);
    expect(animations[0]?.frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(animations[0]?.options.duration).toBe(TRAIL_FADE_MS);
    liveOpacity = "0.4";
    go(0);
    expect(animations[1]?.frames).toEqual([{ opacity: "0.4" }, { opacity: 1 }]);
  });
});
