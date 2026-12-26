import { afterEach, describe, expect, it, vi } from "vitest";
import { createDialogBackdropCoordinator, type DialogBackdropState } from "./dialogBackdrop";
import { FakeAnimatable } from "../../test/waapi";
import { must } from "../../test/assert";

class FakeBackdropElement extends EventTarget {
  readonly dataset: Record<string, string | undefined> = {};
  readonly attributes: Record<string, string> = {};
  className = "";
  isConnected = false;
  readonly anims = new FakeAnimatable();

  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }

  getAttribute(name: string) {
    return name in this.attributes ? this.attributes[name] : null;
  }

  remove() {
    this.isConnected = false;
  }

  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    return this.anims.animate(keyframes, options);
  }
}

function setup(opts: { reducedMotion?: boolean; hasPopover?: boolean } = {}) {
  const connected = new Set<FakeBackdropElement>();
  const microtasks: Array<() => void> = [];
  const themeLog: number[] = [];
  const reducedMotion = opts.reducedMotion ?? false;
  let popoverOpen = opts.hasPopover ?? false;

  const doc = {
    createElement: () => new FakeBackdropElement() as unknown as HTMLDivElement,
    body: {
      append: (el: FakeBackdropElement) => {
        el.isConnected = true;
        connected.add(el);
        const origRemove = el.remove.bind(el);
        el.remove = () => {
          origRemove();
          connected.delete(el);
        };
      },
    },
  } as unknown as Document;

  const coordinator = createDialogBackdropCoordinator({
    getDocument: () => doc,
    hasPopover: () => popoverOpen,
    prefersReducedMotion: () => reducedMotion,
    registerSheetThemeColor: () => ({
      setProgress: (progress: number) => themeLog.push(progress),
      dispose: () => themeLog.push(-1),
    }),
    queueMicrotask: (fn) => microtasks.push(fn),
  });

  const stepMicrotasks = () => {
    const batch = microtasks.splice(0, microtasks.length);
    for (const next of batch) next();
  };

  const flushMicrotasks = () => {
    while (microtasks.length > 0) {
      const next = microtasks.shift()!;
      next();
    }
  };

  const makeState = (overrides: Partial<DialogBackdropState> = {}): DialogBackdropState => ({
    isOpen: true,
    mounted: true,
    visualOpen: true,
    dismissing: false,
    hasLeft: false,
    sheet: false,
    motion: undefined,
    exitMs: undefined,
    exitVariant: undefined,
    ...overrides,
  });

  return {
    coordinator,
    connected,
    themeLog,
    stepMicrotasks,
    flushMicrotasks,
    makeState,
    setPopoverOpen: (next: boolean) => {
      popoverOpen = next;
    },
  };
}

describe("createDialogBackdropCoordinator", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("holds the shared base backdrop steady across consecutive synchronous 0ms and animated replacements", () => {
    const { coordinator, connected, flushMicrotasks, makeState } = setup();
    const dismissA = vi.fn();
    const dismissB = vi.fn();
    const a = coordinator.register({
      sheet: () => false,
      motion: () => "none",
      onDismiss: dismissA,
      canDismissOnScrim: () => true,
    });
    const b = coordinator.register({
      sheet: () => false,
      motion: () => undefined,
      onDismiss: dismissB,
      canDismissOnScrim: () => true,
    });

    a.syncOpen(true);
    a.syncState(makeState({ motion: "none" }));
    const el = coordinator.getElement() as unknown as FakeBackdropElement;
    expect(connected.size).toBe(1);
    expect(el.dataset.state).toBe("open");
    expect(a.role()).toBe("base");

    a.syncOpen(false);
    a.syncState(makeState({ isOpen: false, mounted: false, visualOpen: false, motion: "none" }));
    expect(coordinator.getPhase()).toBe("holding-zero-exit");
    expect(el.dataset.state).toBe("open");
    expect(el.dataset.passive).toBe("true");

    b.syncOpen(true);
    b.syncState(makeState({ isOpen: true, mounted: true, visualOpen: false }));
    flushMicrotasks();
    expect(coordinator.getPhase()).toBe("open");
    expect(coordinator.getElement()).toBe(el);
    expect(el.dataset.state).toBe("open");
    expect(el.dataset.passive).toBeUndefined();
    expect(b.role()).toBe("base");
    expect(b.shouldAnimateScrimOnEnter()).toBe(false);
    expect(el.anims.animations).toHaveLength(0);

    b.syncState(makeState({ isOpen: true, mounted: true, visualOpen: true }));
    expect(el.anims.animations).toHaveLength(0);

    el.dispatchEvent(new Event("pointerdown"));
    el.dispatchEvent(new Event("click"));
    expect(dismissA).not.toHaveBeenCalled();
    expect(dismissB).toHaveBeenCalledTimes(1);

    b.syncOpen(false);
    b.syncState(makeState({ isOpen: false, mounted: true, visualOpen: false }));
    expect(coordinator.getPhase()).toBe("exiting");
    expect(el.anims.running.size).toBe(1);

    const c = coordinator.register({
      sheet: () => false,
      motion: () => undefined,
      onDismiss: vi.fn(),
      canDismissOnScrim: () => true,
    });
    c.syncOpen(true);
    c.syncState(makeState({ isOpen: true, mounted: true, visualOpen: false }));
    flushMicrotasks();
    expect(coordinator.getPhase()).toBe("open");
    expect(el.anims.running.size).toBe(0);
    expect(el.dataset.state).toBe("open");

    c.dispose();
    flushMicrotasks();
    expect(connected.size).toBe(0);
    expect(coordinator.getPhase()).toBe("idle");
  });

  it("reverses smoothly from live opacity and velocity on mid-exit replacement and cleans up when last dialog finishes", () => {
    const { coordinator, connected, flushMicrotasks, makeState } = setup();
    const a = coordinator.register({
      sheet: () => false,
      motion: () => undefined,
      onDismiss: vi.fn(),
      canDismissOnScrim: () => true,
    });
    const b = coordinator.register({
      sheet: () => false,
      motion: () => undefined,
      onDismiss: vi.fn(),
      canDismissOnScrim: () => true,
    });

    a.syncOpen(true);
    a.syncState(makeState({ visualOpen: false }));
    const el = coordinator.getElement() as unknown as FakeBackdropElement;
    a.syncState(makeState({ visualOpen: true }));
    for (const anim of Array.from(el.anims.running)) anim.finish();

    el.anims.animations.length = 0;
    a.syncOpen(false);
    a.syncState(makeState({ isOpen: false, mounted: true, visualOpen: false }));
    flushMicrotasks();
    const exitAnim = el.anims.last()!;
    exitAnim.seek(40);

    el.anims.animations.length = 0;
    b.syncOpen(true);
    b.syncState(makeState({ isOpen: true, mounted: true, visualOpen: false }));
    expect(exitAnim.cancelled).toBe(true);
    expect(connected.size).toBe(1);
    const reverseAnim = el.anims.last()!;
    const frames = reverseAnim.keyframes.map((frame) => Number(frame.opacity));
    expect(frames[0]).toBeGreaterThan(0.1);
    expect(frames[0]).toBeLessThan(0.5);
    expect(frames[1]).toBeLessThan(must(frames[0]));
    expect(frames.at(-1)).toBe(1);
    reverseAnim.finish();

    b.syncOpen(false);
    b.syncState(makeState({ isOpen: false, mounted: true, visualOpen: false }));
    flushMicrotasks();
    el.anims.last()!.finish();
    expect(connected.size).toBe(0);
    expect(coordinator.getPhase()).toBe("idle");
  });

  it("separates stacked role from base ownership, protects popovers on scrim click, and preserves sheet theme-color across swaps", () => {
    const { coordinator, themeLog, flushMicrotasks, makeState, setPopoverOpen } = setup();
    const dismissA = vi.fn();
    const dismissB = vi.fn();
    const revokeA = vi.fn(() => ({ progress: 0.5, velocity: -1.2 }));

    const a = coordinator.register({
      sheet: () => true,
      motion: () => undefined,
      onDismiss: dismissA,
      canDismissOnScrim: () => true,
      onRevokeSheetScrim: revokeA,
    });
    const b = coordinator.register({
      sheet: () => true,
      motion: () => undefined,
      onDismiss: dismissB,
      canDismissOnScrim: () => true,
    });

    a.syncOpen(true);
    a.syncState(makeState({ sheet: true, visualOpen: true }));
    const el = coordinator.getElement() as unknown as FakeBackdropElement;
    expect(themeLog).toEqual([1]);

    b.syncOpen(true);
    expect(a.role()).toBe("base");
    expect(b.role()).toBe("stacked");
    expect(a.ownsBaseBackdrop()).toBe(true);
    expect(b.ownsBaseBackdrop()).toBe(false);

    el.dispatchEvent(new Event("pointerdown"));
    el.dispatchEvent(new Event("click"));
    expect(dismissA).not.toHaveBeenCalled();

    b.syncOpen(false);
    expect(b.role()).toBe("stacked");
    b.syncState(makeState({ isOpen: false, mounted: false, visualOpen: false, sheet: true }));
    expect(b.role()).toBe("base");

    setPopoverOpen(true);
    el.dispatchEvent(new Event("pointerdown"));
    setPopoverOpen(false);
    el.dispatchEvent(new Event("click"));
    expect(dismissA).not.toHaveBeenCalled();

    el.dispatchEvent(new Event("pointerdown"));
    el.dispatchEvent(new Event("click"));
    expect(dismissA).toHaveBeenCalledTimes(1);

    themeLog.length = 0;
    a.syncOpen(false);
    a.syncState(makeState({ isOpen: false, mounted: true, visualOpen: false, sheet: true }));
    b.syncOpen(true);
    b.syncState(makeState({ isOpen: true, mounted: true, visualOpen: false, sheet: true }));
    flushMicrotasks();
    expect(revokeA).toHaveBeenCalledTimes(1);
    expect(themeLog.includes(0)).toBe(false);
    expect(themeLog.includes(-1)).toBe(false);
    expect(b.shouldAnimateScrimOnEnter()).toBe(false);
    expect(b.ownsBaseBackdrop()).toBe(true);
    expect(a.baseScrimEl()).toBeUndefined();
    expect(b.baseScrimEl()).toBe(el);
  });

  it("holds the backdrop across a single microtask hop, drops data-state to closed during swipe dismissal, and prevents a press on A from dismissing replacement B", () => {
    const { coordinator, connected, themeLog, stepMicrotasks, flushMicrotasks, makeState } =
      setup();
    const dismissA = vi.fn();
    const dismissB = vi.fn();
    const a = coordinator.register({
      sheet: () => true,
      motion: () => "none",
      onDismiss: dismissA,
      canDismissOnScrim: () => true,
    });
    const b = coordinator.register({
      sheet: () => true,
      motion: () => undefined,
      onDismiss: dismissB,
      canDismissOnScrim: () => true,
    });

    a.syncOpen(true);
    a.syncState(makeState({ sheet: true, motion: "none" }));
    const el = coordinator.getElement() as unknown as FakeBackdropElement;
    themeLog.length = 0;

    el.dispatchEvent(new Event("pointerdown"));
    a.syncOpen(false);
    a.syncState(
      makeState({ isOpen: false, mounted: false, visualOpen: false, sheet: true, motion: "none" }),
    );
    stepMicrotasks();
    expect(connected.size).toBe(1);
    expect(themeLog).toEqual([]);

    b.syncOpen(true);
    b.syncState(makeState({ isOpen: true, mounted: true, visualOpen: false, sheet: true }));
    flushMicrotasks();
    expect(coordinator.getPhase()).toBe("open");
    expect(coordinator.getElement()).toBe(el);
    expect(el.dataset.state).toBe("open");
    expect(themeLog.includes(0)).toBe(false);
    expect(themeLog.includes(-1)).toBe(false);

    el.dispatchEvent(new Event("click"));
    expect(dismissA).not.toHaveBeenCalled();
    expect(dismissB).not.toHaveBeenCalled();

    b.syncState(
      makeState({ isOpen: true, mounted: true, visualOpen: false, dismissing: true, sheet: true }),
    );
    expect(el.dataset.state).toBe("closed");
    expect(el.dataset.active).toBe("true");

    b.syncState(
      makeState({ isOpen: true, mounted: true, visualOpen: true, dismissing: false, sheet: true }),
    );
    expect(el.dataset.state).toBe("open");
    expect(el.dataset.active).toBe("true");
  });

  it("resets cleanly if the backdrop node is externally removed from the document", () => {
    const { coordinator, makeState } = setup();
    const a = coordinator.register({
      sheet: () => false,
      motion: () => "none",
      onDismiss: vi.fn(),
      canDismissOnScrim: () => true,
    });
    a.syncOpen(true);
    a.syncState(makeState({ motion: "none" }));
    const el = coordinator.getElement() as unknown as FakeBackdropElement;
    el.remove();
    expect(coordinator.getElement()).toBeNull();
    expect(coordinator.getPhase()).toBe("idle");
  });

  it("honors coordinator prefersReducedMotion overrides in both directions", () => {
    const reduced = setup({ reducedMotion: true });
    const entry = reduced.coordinator.register({
      sheet: () => false,
      motion: () => undefined,
      onDismiss: () => {},
      canDismissOnScrim: () => true,
    });
    entry.syncOpen(true);
    entry.syncState(reduced.makeState());
    expect(reduced.coordinator.getPhase()).toBe("open");

    entry.syncOpen(false);
    entry.syncState(reduced.makeState({ isOpen: false, visualOpen: false }));
    expect(reduced.coordinator.getPhase()).toBe("holding-zero-exit");
    reduced.flushMicrotasks();
    expect(reduced.coordinator.getPhase()).toBe("idle");
    expect(reduced.connected.size).toBe(0);
    entry.dispose();

    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: true }),
    });
    try {
      const animated = setup({ reducedMotion: false });
      const animEntry = animated.coordinator.register({
        sheet: () => false,
        motion: () => undefined,
        onDismiss: () => {},
        canDismissOnScrim: () => true,
      });
      animEntry.syncOpen(true);
      animEntry.syncState(animated.makeState());
      const el = animated.coordinator.getElement() as unknown as FakeBackdropElement;
      for (const anim of Array.from(el.anims.running)) anim.finish();

      animEntry.syncOpen(false);
      animEntry.syncState(animated.makeState({ isOpen: false, visualOpen: false }));
      expect(animated.coordinator.getPhase()).toBe("exiting");
      expect(el.anims.running.size).toBe(1);
      for (const anim of Array.from(el.anims.running)) anim.finish();
      expect(animated.coordinator.getPhase()).toBe("idle");
      animEntry.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
