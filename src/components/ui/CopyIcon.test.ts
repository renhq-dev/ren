import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COPY_ICON_EXIT_MS,
  createCopyIconState,
  type CopyIconState,
} from "../../lib/motion/copyIcon";
import { stubFrames } from "../../test/domStubs";

let dispose: () => void;
let frames: ReturnType<typeof stubFrames>;

beforeEach(() => {
  vi.useFakeTimers();
  dispose = () => {};
  frames = stubFrames();
});

afterEach(() => {
  dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mountState(initial = false, reduced = false) {
  const [copied, setCopied] = createSignal(initial);
  const [isReduced, setIsReduced] = createSignal(reduced);
  const state = createRoot((d) => {
    dispose = d;
    return createCopyIconState(copied, isReduced);
  });
  flush();
  const read = (s: CopyIconState = state) => ({
    engaged: s.engaged(),
    shown: s.shown(),
  });
  return {
    state,
    read,
    setCopied: (v: boolean) => {
      setCopied(v);
      flush();
    },
    setIsReduced: (v: boolean) => {
      setIsReduced(v);
      flush();
    },
  };
}

describe("createCopyIconState", () => {
  it("rests unengaged with no pending frames or timers", () => {
    const { read } = mountState(false);
    expect(read()).toEqual({ engaged: false, shown: false });
    expect(frames.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("mounts engaged on copy and flips shown after first paint so the check animates in", () => {
    const { read, setCopied } = mountState(false);
    setCopied(true);
    expect(read()).toEqual({ engaged: true, shown: false });
    frames.flush();
    flush();
    expect(read()).toEqual({ engaged: true, shown: false });
    frames.flush();
    flush();
    expect(read()).toEqual({ engaged: true, shown: true });
  });

  it("holds engagement for the exit duration after clearing copied, then returns to clean rest", () => {
    const { read, setCopied } = mountState(false);
    setCopied(true);
    frames.flush();
    frames.flush();
    flush();
    expect(read()).toEqual({ engaged: true, shown: true });

    setCopied(false);
    expect(read()).toEqual({ engaged: true, shown: false });
    vi.advanceTimersByTime(COPY_ICON_EXIT_MS - 1);
    flush();
    expect(read()).toEqual({ engaged: true, shown: false });
    vi.advanceTimersByTime(1);
    flush();
    expect(read()).toEqual({ engaged: false, shown: false });
  });

  it("cancels the pending exit unmount when re-copied mid-exit", () => {
    const { read, setCopied } = mountState(false);
    setCopied(true);
    frames.flush();
    frames.flush();
    flush();

    setCopied(false);
    vi.advanceTimersByTime(Math.floor(COPY_ICON_EXIT_MS / 2));
    flush();
    expect(read()).toEqual({ engaged: true, shown: false });

    setCopied(true);
    expect(read()).toEqual({ engaged: true, shown: true });
    vi.advanceTimersByTime(COPY_ICON_EXIT_MS * 2);
    flush();
    expect(read()).toEqual({ engaged: true, shown: true });
  });

  it("animates entry opacity cleanly and clears engagement immediately under prefers-reduced-motion", () => {
    const { read, setCopied } = mountState(false, true);
    setCopied(true);
    expect(read()).toEqual({ engaged: true, shown: false });
    frames.flush();
    flush();
    expect(read()).toEqual({ engaged: true, shown: false });
    frames.flush();
    flush();
    expect(read()).toEqual({ engaged: true, shown: true });

    setCopied(false);
    expect(read()).toEqual({ engaged: false, shown: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("mounts engaged and shown immediately when initially copied", () => {
    const { read } = mountState(true);
    expect(read()).toEqual({ engaged: true, shown: true });
    expect(frames.pending()).toBe(0);
  });

  it("cleans up pending exit timers and enter frames on unmount", () => {
    const { setCopied } = mountState(false);
    setCopied(true);
    expect(frames.pending()).toBe(1);
    dispose();
    expect(frames.pending()).toBe(0);

    const second = mountState(false);
    second.setCopied(true);
    frames.flush();
    frames.flush();
    flush();
    second.setCopied(false);
    expect(vi.getTimerCount()).toBe(1);
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
