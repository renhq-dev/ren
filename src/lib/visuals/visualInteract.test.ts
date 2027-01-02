import { describe, expect, it, vi } from "vitest";
import {
  addVisualDraft,
  bindVisualInspect,
  createVisualDialogMessageSession,
  createVisualRevealGate,
  openVisualDialog,
  sanitizeVisualDraftText,
  setVisualDialogHandler,
  setVisualDraftHandler,
  VISUAL_MAX_COPY_CHARS,
  VISUAL_MAX_DRAFT_CHARS,
  VISUAL_SRCDOC_REVEAL_FALLBACK_MS,
} from "./visualInteract";

const pe = (
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: Record<string, unknown> = {},
) =>
  Object.assign(new Event(type), {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    isPrimary: true,
    clientX: 100,
    clientY: 100,
    ...init,
  });

const ce = (detail: number, path: EventTarget[] = [], prevented = false) => {
  const e = new Event("click", { cancelable: true });
  if (prevented) e.preventDefault();
  return Object.assign(e, { detail, composedPath: () => path });
};

function fakeTimers() {
  let next = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const frames = new Map<number, () => void>();
  return {
    api: {
      setTimeout: (fn: () => void, ms: number) => (timers.set(next, { fn, ms }), next++),
      clearTimeout: (id: number) => void timers.delete(id),
      requestAnimationFrame: (fn: () => void) => (frames.set(next, fn), next++),
      cancelAnimationFrame: (id: number) => void frames.delete(id),
    },
    timers,
    frames,
    flushTimers: () => {
      const list = [...timers.values()];
      timers.clear();
      for (const t of list) t.fn();
    },
    flushFrames: () => {
      const list = [...frames.values()];
      frames.clear();
      for (const fn of list) fn();
    },
  };
}

describe("visualInteract", () => {
  it("opens on stationary touch/deferred mouse click and ignores drags, double-clicks, controls, selections, and cancels", () => {
    const win = new EventTarget();
    const card = new EventTarget();
    const summary = new EventTarget();
    let selecting = false;
    const onOpen = vi.fn();
    const clock = fakeTimers();
    const unbind = bindVisualInspect(card, {
      win,
      timers: clock.api,
      onOpen,
      opensFrom: (p) => !p.includes(summary),
      hasSelection: () => selecting,
    });

    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    card.dispatchEvent(ce(1));
    expect([onOpen.mock.calls.length, clock.timers.size]).toEqual([1, 0]);

    card.dispatchEvent(pe("pointerdown"));
    card.dispatchEvent(ce(1));
    expect([onOpen.mock.calls.length, clock.timers.size]).toEqual([1, 1]);
    clock.flushTimers();
    expect(onOpen).toHaveBeenCalledTimes(2);

    card.dispatchEvent(pe("pointerdown", { clientX: 10, clientY: 10, pointerType: "touch" }));
    win.dispatchEvent(pe("pointermove", { clientX: 15, clientY: 10, pointerType: "touch" }));
    card.dispatchEvent(ce(1));
    expect(onOpen).toHaveBeenCalledTimes(3);

    card.dispatchEvent(pe("pointerdown", { clientX: 10, clientY: 10 }));
    win.dispatchEvent(pe("pointermove", { clientX: 16, clientY: 10 }));
    card.dispatchEvent(ce(1));
    expect(clock.timers.size).toBe(0);
    clock.flushTimers();
    expect(onOpen).toHaveBeenCalledTimes(3);

    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    win.dispatchEvent(pe("pointercancel", { pointerType: "touch" }));
    card.dispatchEvent(ce(1));
    expect(onOpen).toHaveBeenCalledTimes(3);

    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    card.dispatchEvent(ce(1, [summary]));
    expect(onOpen).toHaveBeenCalledTimes(3);

    selecting = true;
    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    card.dispatchEvent(ce(1));
    expect(onOpen).toHaveBeenCalledTimes(3);

    selecting = false;
    card.dispatchEvent(pe("pointerdown"));
    card.dispatchEvent(ce(1));
    expect(clock.timers.size).toBe(1);
    card.dispatchEvent(ce(2));
    expect(clock.timers.size).toBe(0);
    clock.flushTimers();
    expect(onOpen).toHaveBeenCalledTimes(3);

    unbind();
    selecting = false;
    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    card.dispatchEvent(ce(1));
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  it("routes openVisualDialog to the active handler only", () => {
    const first = vi.fn();
    const second = vi.fn();
    const d1 = setVisualDialogHandler(first);
    openVisualDialog({ title: "Chart", path: "/tmp/c.html" });
    const d2 = setVisualDialogHandler(second);
    d1();
    openVisualDialog({ title: "Chart", path: "/tmp/c.html" });
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 1]);
    d2();
  });

  it("verifies origin/source/token in message session, validates copy/open-url/escape, and revokes on reload", () => {
    const frame = {} as MessageEventSource;
    const other = {} as MessageEventSource;
    const onReady = vi.fn();
    const onCopyText = vi.fn();
    const onOpenUrl = vi.fn();
    const onEscape = vi.fn();
    const onAddDraft = vi.fn();
    const onFocusVisibleChange = vi.fn();
    const s = createVisualDialogMessageSession("tok-1", () => frame, {
      onReady,
      onCopyText,
      onOpenUrl,
      onEscape,
      onAddDraft,
      onFocusVisibleChange,
    });

    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:escape", token: "tok-1" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:add-draft", token: "tok-1", text: "before ready" },
    });
    expect([onEscape.mock.calls.length, onAddDraft.mock.calls.length]).toEqual([0, 0]);
    s.handleMessage({
      origin: "https://evil.test",
      source: frame,
      data: { type: "ren-visual:ready", token: "tok-1" },
    });
    s.handleMessage({
      origin: "null",
      source: other,
      data: { type: "ren-visual:ready", token: "tok-1" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:resize", token: "tok-1", height: 4500 },
    });
    expect(s.isTrusted()).toBe(false);
    expect(onReady).not.toHaveBeenCalled();

    s.onFrameLoad();
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:ready", token: "tok-1" },
    });
    expect(s.isTrusted()).toBe(true);
    expect(onReady).toHaveBeenCalledOnce();

    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:copy-text", text: "x".repeat(VISUAL_MAX_COPY_CHARS + 1) },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:copy-text", text: "ok" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:open-url", url: "https://example.com" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:escape", token: "bad" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:escape", token: "tok-1" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:add-draft", token: "bad", text: "wrong token" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:add-draft", text: "missing token" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:add-draft", token: "tok-1", text: "\u0000   \u0007" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:add-draft", token: "tok-1", text: "Line 1\u0000\r\n\tLine 2" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:focus", token: "bad", focused: true },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:focus", token: "tok-1", focused: "yes" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:focus", token: "tok-1", focused: true },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:focus", token: "tok-1", focused: false },
    });
    expect([
      onCopyText.mock.calls,
      onOpenUrl.mock.calls,
      onEscape.mock.calls.length,
      onAddDraft.mock.calls,
      onFocusVisibleChange.mock.calls,
    ]).toEqual([[["ok"]], [["https://example.com"]], 1, [["Line 1\n\tLine 2"]], [[true], [false]]]);

    s.onFrameLoad();
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:ready", token: "tok-1" },
    });
    expect(onReady).toHaveBeenCalledOnce();
    expect(s.isTrusted()).toBe(false);
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:escape", token: "tok-1" },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:add-draft", token: "tok-1", text: "after reload" },
    });
    expect([onEscape.mock.calls.length, onAddDraft.mock.calls.length]).toEqual([1, 1]);
  });

  it("sanitizes visual draft payloads and routes addVisualDraft to the active handler", () => {
    expect(sanitizeVisualDraftText(null)).toBeNull();
    expect(sanitizeVisualDraftText("   \u0000\u001f\u007f  ")).toBeNull();
    expect(sanitizeVisualDraftText("  A\u0000B\r\n\tC\u0085  ")).toBe("AB\n\tC");

    const boundary = `${"a".repeat(VISUAL_MAX_DRAFT_CHARS - 1)}😀tail`;
    const capped = sanitizeVisualDraftText(boundary);
    expect(capped).toBe("a".repeat(VISUAL_MAX_DRAFT_CHARS - 1));

    const first = vi.fn();
    const second = vi.fn();
    const d1 = setVisualDraftHandler(first);
    expect(addVisualDraft({ text: "  \u0000  ", threadId: "t1" })).toBe(false);
    expect(addVisualDraft({ text: "Pick A\u0000", threadId: "t1", fromDialog: false })).toBe(true);
    const d2 = setVisualDraftHandler(second);
    d1();
    expect(addVisualDraft({ text: "Pick B", threadId: null, fromDialog: true })).toBe(true);
    expect(first.mock.calls).toEqual([[{ text: "Pick A", threadId: "t1", fromDialog: false }]]);
    expect(second.mock.calls).toEqual([[{ text: "Pick B", threadId: null, fromDialog: true }]]);
    d2();
    expect(addVisualDraft({ text: "Pick C", threadId: "t1" })).toBe(false);
  });

  it("reveals srcdoc frames via 350ms fallback, retains slow-URL loading until reveal, and cancels timers and frames on dispose", () => {
    const srcdocClock = fakeTimers();
    const onReady = vi.fn();
    const gate = createVisualRevealGate(onReady, srcdocClock.api);
    gate.onFrameMount(true);
    expect([...srcdocClock.timers.values()].map((t) => t.ms)).toEqual([
      VISUAL_SRCDOC_REVEAL_FALLBACK_MS,
    ]);
    expect(gate.isReady()).toBe(false);
    srcdocClock.flushTimers();
    expect(srcdocClock.frames.size).toBe(1);
    srcdocClock.flushFrames();
    expect([gate.isReady(), onReady.mock.calls.length]).toEqual([true, 1]);

    const urlClock = fakeTimers();
    const onUrlReady = vi.fn();
    const urlGate = createVisualRevealGate(onUrlReady, urlClock.api);
    urlGate.onFrameMount(false);
    expect(urlClock.timers.size).toBe(0);
    expect(urlGate.isReady()).toBe(false);
    urlGate.reveal();
    expect(urlClock.frames.size).toBe(1);
    urlClock.flushFrames();
    expect([urlGate.isReady(), onUrlReady.mock.calls.length]).toEqual([true, 1]);

    const disposeClock = fakeTimers();
    const onDisposedReady = vi.fn();
    const g2 = createVisualRevealGate(onDisposedReady, disposeClock.api);
    const clear = g2.onFrameMount(true);
    clear();
    g2.reveal();
    g2.dispose();
    expect([disposeClock.timers.size, disposeClock.frames.size]).toEqual([0, 0]);
    disposeClock.flushTimers();
    disposeClock.flushFrames();
    expect([g2.isReady(), onDisposedReady.mock.calls.length]).toEqual([false, 0]);

    const replaceClock = fakeTimers();
    const onReplacedReady = vi.fn();
    const replacedGate = createVisualRevealGate(onReplacedReady, replaceClock.api);
    replacedGate.onFrameMount(true);
    expect([...replaceClock.timers.values()].map((t) => t.ms)).toEqual([
      VISUAL_SRCDOC_REVEAL_FALLBACK_MS,
    ]);
    replacedGate.dispose();
    expect(replaceClock.timers.size).toBe(0);
    replaceClock.flushTimers();
    replaceClock.flushFrames();
    expect([replacedGate.isReady(), onReplacedReady.mock.calls.length]).toEqual([false, 0]);
  });
});
