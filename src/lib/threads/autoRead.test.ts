import { describe, expect, it, vi } from "vitest";
import { timelineAtBottom } from "../timeline/timeline";
import {
  ACTIVE_IDLE_WINDOW_MS,
  canAutoClearAttention,
  createAttentionClearGuard,
  createPresenceTracker,
  hasFinishedAttention,
  type AutoReadInput,
} from "./autoRead";

const finished = {
  status: "idle",
  requiresAttention: true,
  attentionReason: "finished",
  pendingPermissions: [],
} as AutoReadInput["attention"];

const present: AutoReadInput = {
  hasBooted: true,
  threadId: "t1",
  selectedId: "t1",
  newThreadOpen: false,
  visible: true,
  focused: true,
  atBottom: true,
  modalOpen: false,
  recentInput: true,
  attention: finished,
};

describe("canAutoClearAttention", () => {
  it("clears finished attention on the open thread while the user is provably present", () => {
    expect(canAutoClearAttention(present)).toBe(true);
  });

  it.each<[string, Partial<AutoReadInput>]>([
    ["before boot", { hasBooted: false }],
    ["with no thread", { threadId: null, selectedId: null }],
    ["on a thread that is not open", { threadId: "t2" }],
    ["while a draft covers the thread", { newThreadOpen: true }],
    ["in a hidden tab", { visible: false }],
    ["in an unfocused window", { focused: false }],
    ["while scrolled up", { atBottom: false }],
    ["while a modal is open", { modalOpen: true }],
    ["after a minute without input, or before any input", { recentInput: false }],
  ])("never clears %s", (_label, patch) => {
    expect(canAutoClearAttention({ ...present, ...patch })).toBe(false);
  });

  it.each<[string, Partial<AutoReadInput["attention"]>]>([
    ["no attention", { requiresAttention: false }],
    ["a permission", { attentionReason: "permission" }],
    ["an error", { attentionReason: "error" }],
    ["a missing reason", { attentionReason: null }],
    ["a pending prompt", { pendingPermissions: [{ id: "p" }] as never }],
    ["a failed turn", { status: "error" }],
    ["a running turn", { status: "running" }],
    ["an initializing turn", { status: "initializing" }],
    ["a waiting thread", { waitingOn: 1 }],
  ])("never clears %s", (_label, patch) => {
    const attention = { ...finished, ...patch };
    expect(hasFinishedAttention(attention)).toBe(false);
    expect(canAutoClearAttention({ ...present, attention })).toBe(false);
  });

  it("clears finished attention once waitingOn drops to 0", () => {
    const unmasked = { ...finished, waitingOn: 0 };
    expect(hasFinishedAttention(unmasked)).toBe(true);
    expect(canAutoClearAttention({ ...present, attention: unmasked })).toBe(true);
  });
});

describe("canAutoClearAttention with Peek open", () => {
  const peek = { threadId: "t2", atBottom: true, topmost: true };
  const peeked: AutoReadInput = { ...present, threadId: "t2", modalOpen: true, peek };

  it("clears the peeked thread on its latest row even though a modal covers the stage and it isn't selected", () => {
    expect(canAutoClearAttention(peeked)).toBe(true);
    expect(canAutoClearAttention({ ...peeked, newThreadOpen: true, atBottom: false })).toBe(true);
  });

  it("never clears the main-stage thread hidden behind Peek", () => {
    expect(canAutoClearAttention({ ...present, modalOpen: true, peek })).toBe(false);
    expect(
      canAutoClearAttention({ ...present, peek: { ...peek, threadId: "t1", topmost: false } }),
    ).toBe(false);
  });

  it.each<[string, Partial<AutoReadInput>]>([
    ["while Peek is scrolled up or still loading", { peek: { ...peek, atBottom: false } }],
    ["under another modal stacked on Peek", { peek: { ...peek, topmost: false } }],
    ["in a hidden tab", { visible: false }],
    ["in an unfocused window", { focused: false }],
    ["without recent input", { recentInput: false }],
    ["before boot", { hasBooted: false }],
    [
      "for attention that isn't finished",
      { attention: { ...finished, attentionReason: "permission" } },
    ],
  ])("never clears the peeked thread %s", (_label, patch) => {
    expect(canAutoClearAttention({ ...peeked, ...patch })).toBe(false);
  });
});

describe("timelineAtBottom", () => {
  const reading = {
    ready: true,
    failed: false,
    recovering: false,
    searching: false,
    atLatest: true,
  };

  it("reports a loaded timeline that reads its latest row", () => {
    expect(timelineAtBottom(reading)).toBe(true);
  });

  it.each<[string, Partial<typeof reading>]>([
    ["before it loads", { ready: false }],
    ["after a fetch or live update fails", { failed: true }],
    ["while a retry has cleared the error but no snapshot has committed", { recovering: true }],
    ["while searching", { searching: true }],
    ["while scrolled above the latest row", { atLatest: false }],
  ])("never reports the bottom %s", (_label, patch) => {
    expect(timelineAtBottom({ ...reading, ...patch })).toBe(false);
  });
});

function setupTracker() {
  const docState: { visibilityState: DocumentVisibilityState; hasFocus: () => boolean } = {
    visibilityState: "visible",
    hasFocus: () => focused,
  };
  const doc = Object.assign(new EventTarget(), docState);
  const win = new EventTarget();
  let focused = true;
  let now = 1_000_000;
  const onChange = vi.fn();
  const added: [string, unknown][] = [];
  const removed: string[] = [];
  const add = win.addEventListener.bind(win);
  const remove = win.removeEventListener.bind(win);
  win.addEventListener = (type, listener, options) => {
    added.push([type, options]);
    add(type, listener, options);
  };
  win.removeEventListener = (type, listener, options) => {
    removed.push(type);
    remove(type, listener, options);
  };
  const tracker = createPresenceTracker({ doc, win, onChange, now: () => now });
  return {
    doc,
    win,
    tracker,
    onChange,
    added,
    removed,
    advance: (ms: number) => {
      now += ms;
    },
    setFocused: (next: boolean) => {
      focused = next;
    },
    fire: (target: EventTarget, type: string) => target.dispatchEvent(new Event(type)),
  };
}

describe("createPresenceTracker", () => {
  it("starts with no input, so a cold boot never counts as present", () => {
    const t = setupTracker();
    expect(t.tracker.recentInput()).toBe(false);
    expect(t.tracker.visible()).toBe(true);
    expect(t.tracker.focused()).toBe(true);
    expect(t.onChange).not.toHaveBeenCalled();
    t.tracker.dispose();
  });

  it("listens to input passively in the capture phase", () => {
    const t = setupTracker();
    for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      expect(t.added).toContainEqual([type, { capture: true, passive: true }]);
    }
    t.tracker.dispose();
  });

  it("reports only the first input after idle, never every keystroke or wheel tick", () => {
    const t = setupTracker();
    t.fire(t.win, "keydown");
    expect(t.onChange).toHaveBeenCalledTimes(1);
    expect(t.tracker.recentInput()).toBe(true);
    for (const type of ["keydown", "wheel", "pointerdown", "touchstart", "wheel"]) {
      t.advance(1000);
      t.fire(t.win, type);
    }
    expect(t.onChange).toHaveBeenCalledTimes(1);
    t.tracker.dispose();
  });

  it("goes idle a minute after the last input and reports the next input", () => {
    const t = setupTracker();
    t.fire(t.win, "pointerdown");
    t.advance(ACTIVE_IDLE_WINDOW_MS - 1);
    expect(t.tracker.recentInput()).toBe(true);
    t.advance(1);
    expect(t.tracker.recentInput()).toBe(false);
    t.fire(t.win, "wheel");
    expect(t.onChange).toHaveBeenCalledTimes(2);
    expect(t.tracker.recentInput()).toBe(true);
  });

  it("reports focus and visibility changes and reads them live", () => {
    const t = setupTracker();
    t.setFocused(false);
    t.fire(t.win, "blur");
    expect(t.tracker.focused()).toBe(false);
    t.doc.visibilityState = "hidden";
    t.fire(t.doc, "visibilitychange");
    expect(t.tracker.visible()).toBe(false);
    t.doc.visibilityState = "visible";
    t.fire(t.doc, "visibilitychange");
    t.setFocused(true);
    t.fire(t.win, "focus");
    expect(t.onChange).toHaveBeenCalledTimes(4);
    expect(t.tracker.focused()).toBe(true);
    expect(t.tracker.recentInput()).toBe(false);
  });

  it("removes every listener on dispose", () => {
    const t = setupTracker();
    t.tracker.dispose();
    expect(t.removed.toSorted()).toEqual(
      ["blur", "focus", "keydown", "pointerdown", "touchstart", "wheel"].sort(),
    );
    t.fire(t.win, "keydown");
    t.fire(t.win, "focus");
    t.fire(t.doc, "visibilitychange");
    expect(t.onChange).not.toHaveBeenCalled();
  });
});

describe("createAttentionClearGuard", () => {
  const at = (iso: string | null) => ({
    id: "t1",
    requiresAttention: true,
    attentionTimestamp: iso,
  });

  it("masks echoes of the attention being cleared until the clear settles", () => {
    const guard = createAttentionClearGuard();
    const settle = guard.begin("t1", "2026-12-16T10:00:00.000Z");
    expect(guard.masks(at("2026-12-16T10:00:00.000Z"))).toBe(true);
    expect(guard.masks(at("2026-12-16T09:00:00.000Z"))).toBe(true);
    expect(guard.masks(at(null))).toBe(true);
    expect(guard.masks({ ...at("2026-12-16T10:00:00.000Z"), id: "t2" })).toBe(false);
    settle();
    expect(guard.masks(at("2026-12-16T10:00:00.000Z"))).toBe(false);
  });

  it("lets newer attention through while an older clear is in flight", () => {
    const guard = createAttentionClearGuard();
    guard.begin("t1", "2026-12-16T10:00:00.000Z");
    expect(guard.masks(at("2026-12-16T10:00:01.000Z"))).toBe(false);
  });

  it("keeps a newer clear guarding when an older one settles", () => {
    const guard = createAttentionClearGuard();
    const older = guard.begin("t1", "2026-12-16T10:00:00.000Z");
    guard.begin("t1", "2026-12-16T10:05:00.000Z");
    older();
    expect(guard.masks(at("2026-12-16T10:05:00.000Z"))).toBe(true);
  });
});
