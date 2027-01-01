import { createRenderEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTitleReveal, DEFAULT_UNTITLED_FALLBACK, TITLE_REVEAL_IN_MS } from "./titleReveal";

const mount = (
  opts: {
    id?: string;
    title?: string | null;
    reduced?: boolean;
    display?: (t: string | null | undefined, id: string) => string;
  } = {},
) => {
  const result = createRoot((dispose) => {
    const [threadId, setThreadId] = createSignal(opts.id ?? "t1");
    const [rawTitle, setRawTitle] = createSignal<string | null | undefined>(opts.title ?? null);
    const state = createTitleReveal({
      threadId,
      rawTitle,
      displayTitle: opts.display ? () => opts.display!(rawTitle(), threadId()) : undefined,
      reducedMotion: () => opts.reduced ?? false,
    });
    const frames: unknown[] = [];
    createRenderEffect(
      () => [rawTitle(), state.outgoing(), state.revealing()],
      (frame) => {
        frames.push(frame);
      },
    );
    return { setThreadId, setRawTitle, state, dispose, frames };
  });
  flush();
  return result;
};

describe("titleReveal contract", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reveals only on untitled -> titled transition, settles after 220ms, and supports custom display fallbacks", () => {
    const c = mount();
    expect(c.state.revealing()).toBe(false);
    c.setRawTitle("Fix login");
    flush();
    expect(c.frames.slice(1)).toEqual([["Fix login", DEFAULT_UNTITLED_FALLBACK, true]]);
    expect(c.state.revealing()).toBe(true);
    expect(c.state.outgoing()).toBe(DEFAULT_UNTITLED_FALLBACK);
    vi.advanceTimersByTime(TITLE_REVEAL_IN_MS - 1);
    flush();
    expect(c.state.revealing()).toBe(true);
    vi.advanceTimersByTime(1);
    flush();
    expect(c.state.revealing()).toBe(false);
    c.setRawTitle("Manual rename");
    flush();
    expect(c.state.revealing()).toBe(false);
    c.dispose();

    const custom = mount({
      id: "abcdef123456",
      title: "   ",
      display: (t, id) => t?.trim() || id.slice(0, 8),
    });
    custom.setRawTitle("");
    flush();
    expect(custom.state.revealing()).toBe(false);
    custom.setRawTitle("Audit");
    flush();
    expect(custom.state.outgoing()).toBe("abcdef12");
    custom.dispose();
  });

  it("cancels on thread switch, subsequent edit, or unmount, and skips timers under reduced motion", () => {
    const c = mount();
    c.setRawTitle("Auto");
    flush();
    vi.advanceTimersByTime(60);
    c.setThreadId("t2");
    c.setRawTitle("Other");
    flush();
    expect(c.state.revealing()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    c.setThreadId("t3");
    c.setRawTitle(null);
    flush();
    c.setRawTitle("Auto 2");
    flush();
    c.setRawTitle("Edit");
    flush();
    expect(c.state.revealing()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    c.setThreadId("t4");
    c.setRawTitle(null);
    flush();
    c.setRawTitle("Auto 3");
    flush();
    c.dispose();
    expect(vi.getTimerCount()).toBe(0);

    const reduced = mount({ reduced: true });
    reduced.setRawTitle("Instant");
    flush();
    expect(reduced.state.revealing()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    reduced.dispose();
  });
});
