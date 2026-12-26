import { describe, expect, it, vi } from "vitest";
import {
  addVisualDraft,
  bindVisualInspect,
  clampVisualHeight,
  createVisualDialogMessageSession,
  createVisualRevealGate,
  openVisualDialog,
  sanitizeVisualDraftText,
  setVisualDialogHandler,
  setVisualDraftHandler,
  VISUAL_MAX_COPY_CHARS,
  VISUAL_MAX_DRAFT_CHARS,
  VISUAL_SRCDOC_REVEAL_FALLBACK_MS,
  VISUAL_TAP_SLOP_PX,
} from "./visualInteract";
import { MAX_VISUAL_HEIGHT } from "./visualBridge";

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

    card.dispatchEvent(pe("pointerdown", { clientX: 10, clientY: 10 }));
    win.dispatchEvent(pe("pointermove", { clientX: 10 + VISUAL_TAP_SLOP_PX, clientY: 10 }));
    card.dispatchEvent(ce(1));
    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    card.dispatchEvent(ce(1, [summary]));
    selecting = true;
    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    card.dispatchEvent(ce(1));
    card.dispatchEvent(pe("pointerdown"));
    card.dispatchEvent(ce(2));
    clock.flushTimers();
    expect(onOpen).toHaveBeenCalledTimes(2);

    unbind();
    selecting = false;
    card.dispatchEvent(pe("pointerdown", { pointerType: "touch" }));
    card.dispatchEvent(ce(1));
    expect(onOpen).toHaveBeenCalledTimes(2);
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

  it("verifies origin/source/token in message session, clamps resize, validates copy/open-url/escape, and revokes on reload", () => {
    const frame = {} as MessageEventSource;
    const other = {} as MessageEventSource;
    const onResize = vi.fn();
    const onCopyText = vi.fn();
    const onOpenUrl = vi.fn();
    const onEscape = vi.fn();
    const onAddDraft = vi.fn();
    const s = createVisualDialogMessageSession("tok-1", () => frame, {
      onResize,
      onCopyText,
      onOpenUrl,
      onEscape,
      onAddDraft,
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
    expect(s.isTrusted()).toBe(false);

    s.onFrameLoad();
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:ready", token: "tok-1" },
    });
    expect(s.isTrusted()).toBe(true);
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:resize", token: "tok-1", height: 412.2 },
    });
    s.handleMessage({
      origin: "null",
      source: frame,
      data: { type: "ren-visual:resize", token: "tok-1", height: MAX_VISUAL_HEIGHT + 500 },
    });
    expect([onResize.mock.calls, clampVisualHeight(10)]).toEqual([
      [[413], [MAX_VISUAL_HEIGHT]],
      33,
    ]);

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
    expect([
      onCopyText.mock.calls,
      onOpenUrl.mock.calls,
      onEscape.mock.calls.length,
      onAddDraft.mock.calls,
    ]).toEqual([[["ok"]], [["https://example.com"]], 1, [["Line 1\n\tLine 2"]]]);

    s.onFrameLoad();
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

  it("reveals srcdoc frames via 350ms fallback or immediate load and cancels timers/frames on dispose", () => {
    const clock = fakeTimers();
    const onReady = vi.fn();
    const gate = createVisualRevealGate(onReady, clock.api);
    gate.onFrameMount(true);
    expect([...clock.timers.values()].map((t) => t.ms)).toEqual([VISUAL_SRCDOC_REVEAL_FALLBACK_MS]);
    clock.flushTimers();
    clock.flushFrames();
    expect([gate.isReady(), onReady.mock.calls.length]).toEqual([true, 1]);

    const g2 = createVisualRevealGate(vi.fn(), clock.api);
    const clear = g2.onFrameMount(true);
    clear();
    g2.reveal();
    g2.dispose();
    expect([clock.timers.size, clock.frames.size]).toEqual([0, 0]);
  });
});
