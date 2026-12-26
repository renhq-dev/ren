import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable } from "../../test/waapi";
import { runSeeded } from "../../test/prng";
import {
  createDialogBackdropCoordinator,
  type DialogBackdropEntry,
  type DialogBackdropState,
} from "./dialogBackdrop";
import { createOverlayRegistry, type OverlayCloseReason } from "./overlay";

const OVERLAY_SEEDS = Array.from({ length: 50 }, (_, i) => 0x41c0_0001 + i * 7331);
const BACKDROP_SEEDS = [111, ...Array.from({ length: 45 }, (_, i) => 0x42d0_0001 + i * 6827)];
const COMBINED_SEEDS = Array.from({ length: 30 }, (_, i) => 0x43e0_0001 + i * 5413);

function assertFuzz(condition: boolean, ctx: string, detail: string): void {
  if (!condition) {
    throw new Error(`Overlay/Backdrop fuzz invariant failed (${ctx}): ${detail}`);
  }
}

interface RefOverlayLayer {
  id: number;
  modal: boolean;
  persistent: boolean;
  portaled: boolean;
  host?: { inert: boolean } | undefined;
  panel?: FakeOverlayPanel | undefined;
  opener?: FakeOverlayEl | undefined;
  refuseEscape: boolean;
  passKey: boolean;
  remove: () => void;
  closeLog: OverlayCloseReason[];
}

interface FakeOverlayEl {
  id: string;
}

interface FakeOverlayPanel {
  id: string;
  children: Set<FakeOverlayEl>;
  contains: (el: unknown) => boolean;
}

function makePanel(id: string): FakeOverlayPanel {
  const children = new Set<FakeOverlayEl>();
  const panel: FakeOverlayPanel = {
    id,
    children,
    contains: (el: unknown) => el === panel || children.has(el as FakeOverlayEl),
  };
  return panel;
}

function createOverlayHarness() {
  const target = new EventTarget();
  const listeners: Array<[string, EventListenerOrEventListenerObject | null, boolean]> = [];
  const root = {
    hidden: null as string | null,
    inert: false,
    contains: () => false,
    setAttribute: (name: string, value: string) => {
      if (name === "aria-hidden") root.hidden = value;
    },
    removeAttribute: (name: string) => {
      if (name === "aria-hidden") root.hidden = null;
    },
  };

  const registry = createOverlayRegistry(
    () => ({
      get activeElement() {
        return null;
      },
      addEventListener: (
        type: string,
        fn: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) => {
        const cap = typeof options === "boolean" ? options : Boolean(options?.capture);
        listeners.push([type, fn, cap]);
        target.addEventListener(type, fn, options);
      },
      removeEventListener: (
        type: string,
        fn: EventListenerOrEventListenerObject | null,
        options?: boolean | EventListenerOptions,
      ) => {
        const cap = typeof options === "boolean" ? options : Boolean(options?.capture);
        const idx = listeners.findIndex(([t, f, c]) => t === type && f === fn && c === cap);
        if (idx >= 0) {
          listeners.splice(idx, 1);
          target.removeEventListener(type, fn, options);
        }
      },
    }),
    () => root,
  );

  const dispatchKey = (
    key: string,
    init: {
      repeat?: boolean;
      isComposing?: boolean;
      keyCode?: number;
      prevented?: boolean;
      metaKey?: boolean;
    } = {},
  ) => {
    const ev = Object.assign(new Event("keydown", { cancelable: true }), {
      key,
      repeat: init.repeat ?? false,
      isComposing: init.isComposing ?? false,
      keyCode: init.keyCode ?? 0,
      metaKey: init.metaKey ?? false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    });
    if (init.prevented) ev.preventDefault();
    target.dispatchEvent(ev);
    return ev;
  };

  const dispatchPointerDown = (el: unknown) => {
    const ev = new Event("pointerdown", { cancelable: true });
    Object.defineProperty(ev, "target", { value: el });
    target.dispatchEvent(ev);
    return ev;
  };

  return { registry, listeners, root, dispatchKey, dispatchPointerDown };
}

class FuzzBackdropElement extends EventTarget {
  readonly dataset: Record<string, string | undefined> = {};
  readonly attributes: Record<string, string> = {};
  className = "";
  isConnected = false;
  readonly anims = new FakeAnimatable();
  private activeListeners = 0;

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    super.addEventListener(type, listener, options);
    this.activeListeners++;
    if (typeof options === "object" && options?.signal) {
      options.signal.addEventListener(
        "abort",
        () => {
          this.activeListeners = Math.max(0, this.activeListeners - 1);
        },
        { once: true },
      );
    }
  }

  listenerCount(): number {
    return this.activeListeners;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  remove(): void {
    this.isConnected = false;
  }

  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    return this.anims.animate(keyframes, options);
  }
}

function createBackdropHarness(opts: { reducedMotion?: boolean; hasPopover?: () => boolean } = {}) {
  const connected = new Set<FuzzBackdropElement>();
  const createdElements: FuzzBackdropElement[] = [];
  const microtasks: Array<() => void> = [];
  let activeThemes = 0;
  let popoverFlag = false;
  const reducedMotion = opts.reducedMotion ?? false;

  const doc = {
    createElement: () => {
      const el = new FuzzBackdropElement();
      createdElements.push(el);
      return el as unknown as HTMLDivElement;
    },
    body: {
      append: (el: FuzzBackdropElement) => {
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
    hasPopover: opts.hasPopover ?? (() => popoverFlag),
    prefersReducedMotion: () => reducedMotion,
    registerSheetThemeColor: () => {
      activeThemes++;
      let disposed = false;
      return {
        setProgress: () => {},
        dispose: () => {
          if (!disposed) {
            disposed = true;
            activeThemes--;
          }
        },
      };
    },
    queueMicrotask: (fn) => microtasks.push(fn),
  });

  const stepMicrotasks = () => {
    const batch = microtasks.splice(0, microtasks.length);
    for (const fn of batch) fn();
  };

  const flushMicrotasks = () => {
    let guard = 0;
    while (microtasks.length > 0 && guard++ < 50) {
      const fn = microtasks.shift()!;
      fn();
    }
  };

  const runningAnimations = () =>
    createdElements.reduce((sum, el) => sum + el.anims.running.size, 0);
  const activeListeners = () => createdElements.reduce((sum, el) => sum + el.listenerCount(), 0);
  const finishAllAnimations = () => {
    for (const el of createdElements) {
      for (const anim of Array.from(el.anims.running)) {
        anim.finish();
      }
    }
  };

  return {
    coordinator,
    connected,
    createdElements,
    microtasks,
    activeThemes: () => activeThemes,
    runningAnimations,
    activeListeners,
    stepMicrotasks,
    flushMicrotasks,
    finishAllAnimations,
    setPopover: (next: boolean) => {
      popoverFlag = next;
    },
  };
}

describe("createOverlayRegistry state-machine fuzz", () => {
  it("matches reference stack model across stacked modals, transient popovers, persistent panels, Escape, pointerdown, and draining", async () => {
    let totalSteps = 0;

    for (const seed of OVERLAY_SEEDS) {
      await runSeeded("overlay-stack", seed, (rng) => {
        const { registry, listeners, root, dispatchKey, dispatchPointerDown } =
          createOverlayHarness();
        const refStack: RefOverlayLayer[] = [];
        const allLayers: RefOverlayLayer[] = [];
        const trace: string[] = [];
        let nextId = 1;
        let modalCloseEvents = 0;
        const offModalClosed = registry.onModalClosed(() => {
          modalCloseEvents++;
        });

        const topRefModal = () => [...refStack].reverse().find((entry) => entry.modal);

        const removeRef = (layer: RefOverlayLayer) => {
          const idx = refStack.indexOf(layer);
          if (idx >= 0) refStack.splice(idx, 1);
        };

        const checkInvariants = (ctx: string) => {
          const refHasModal = refStack.some((l) => l.modal);
          const refHasOpen = refStack.length > 0;
          const top = refStack.at(-1);
          const refHasPopover = Boolean(top && !top.modal);
          const refTopModal = topRefModal();

          assertFuzz(
            registry.hasModal() === refHasModal,
            ctx,
            `hasModal=${registry.hasModal()} != ${refHasModal}`,
          );
          assertFuzz(
            registry.hasOpen() === refHasOpen,
            ctx,
            `hasOpen=${registry.hasOpen()} != ${refHasOpen}`,
          );
          assertFuzz(
            registry.hasPopover() === refHasPopover,
            ctx,
            `hasPopover=${registry.hasPopover()} != ${refHasPopover}`,
          );
          const topPop = registry.topPopover();
          if (refHasPopover && top) {
            assertFuzz(
              topPop !== undefined &&
                topPop.panel?.() === (top.panel as unknown as HTMLElement | undefined) &&
                topPop.opener?.() === (top.opener as unknown as HTMLElement | undefined),
              ctx,
              `topPopover mismatch`,
            );
          } else {
            assertFuzz(topPop === undefined, ctx, `expected topPopover() === undefined`);
          }
          assertFuzz(
            registry.topModalPanel() === (refTopModal?.panel as unknown as HTMLElement | undefined),
            ctx,
            `topModalPanel mismatch`,
          );

          const expectedListenerCount = refHasOpen ? 3 : 0;
          assertFuzz(
            listeners.length === expectedListenerCount,
            ctx,
            `listeners=${listeners.length} != ${expectedListenerCount}`,
          );

          const portaled = refStack.filter((l) => l.portaled);
          const topPortaled = portaled.at(-1);
          for (const layer of portaled) {
            const expectedInert = layer !== topPortaled;
            assertFuzz(
              layer.host?.inert === expectedInert,
              ctx,
              `portaled modal ${layer.id} inert=${layer.host?.inert} != ${expectedInert}`,
            );
          }
          assertFuzz(
            root.hidden === (portaled.length > 0 ? "true" : null),
            ctx,
            `root.hidden=${root.hidden} for portaled=${portaled.length}`,
          );
        };

        for (let step = 0; step < 50; step++) {
          totalSteps++;
          const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
          const roll = rng.int(100);

          if (roll < 24) {
            const id = nextId++;
            const portaled = rng.bool(0.6);
            const refuseEscape = rng.bool(0.2);
            const passKey = rng.bool(0.15);
            const host = portaled ? { inert: false } : undefined;
            const panel = makePanel(`modal-${id}`);
            const closeLog: OverlayCloseReason[] = [];
            const ref: RefOverlayLayer = {
              id,
              modal: true,
              persistent: false,
              portaled,
              host,
              panel,
              refuseEscape,
              passKey,
              remove: () => {},
              closeLog,
            };
            const priorPersistentIds = refStack
              .filter((l) => !l.modal && l.persistent)
              .map((l) => l.id);
            const priorModalIds = refStack.filter((l) => l.modal).map((l) => l.id);
            const priorTransient = refStack.filter((l) => !l.modal && !l.persistent);

            trace.push(`openModal(${id},p=${portaled ? 1 : 0})`);
            refStack.push(ref);
            ref.remove = registry.add({
              modal: true,
              ...(host ? { host: () => host as unknown as HTMLElement } : {}),
              panel: () => panel as unknown as HTMLElement,
              ...(passKey ? { passKey: () => true } : {}),
              onClose: (reason) => {
                closeLog.push(reason);
                if (reason === "escape" && refuseEscape) return;
                removeRef(ref);
                ref.remove();
              },
            });
            allLayers.push(ref);

            for (const t of priorTransient) {
              assertFuzz(
                !refStack.includes(t) && t.closeLog.at(-1) === "dismiss",
                ctx(),
                `opening modal ${id} did not dismiss prior transient popover ${t.id}`,
              );
            }
            for (const pid of priorPersistentIds) {
              assertFuzz(
                refStack.some((l) => l.id === pid),
                ctx(),
                `opening modal ${id} wrongly dismissed persistent panel ${pid}`,
              );
            }
            for (const mid of priorModalIds) {
              assertFuzz(
                refStack.some((l) => l.id === mid),
                ctx(),
                `opening modal ${id} wrongly dismissed modal ${mid}`,
              );
            }
          } else if (roll < 52) {
            const id = nextId++;
            const persistent = rng.bool(0.35);
            const panel = makePanel(`pop-${id}`);
            const topM = topRefModal();
            const insideTopModal = Boolean(topM && rng.bool(0.65));
            const opener: FakeOverlayEl = { id: `opener-${id}` };
            if (insideTopModal && topM?.panel) {
              topM.panel.children.add(opener);
            }
            const closeLog: OverlayCloseReason[] = [];
            const ref: RefOverlayLayer = {
              id,
              modal: false,
              persistent,
              portaled: false,
              panel,
              opener,
              refuseEscape: false,
              passKey: false,
              remove: () => {},
              closeLog,
            };
            const willRejectBehindModal = Boolean(topM && !insideTopModal);
            const priorTransient = refStack.filter((l) => !l.modal && !l.persistent);
            const priorPersistentIds = refStack
              .filter((l) => !l.modal && l.persistent)
              .map((l) => l.id);
            const priorModalIds = refStack.filter((l) => l.modal).map((l) => l.id);

            trace.push(
              `openPop(${id},${persistent ? "persist" : "trans"},inModal=${insideTopModal ? 1 : 0})`,
            );
            if (!willRejectBehindModal) refStack.push(ref);
            ref.remove = registry.add({
              modal: false,
              persistent,
              contains: (el) => panel.contains(el),
              panel: () => panel as unknown as HTMLElement,
              opener: () => opener as unknown as HTMLElement,
              onClose: (reason) => {
                closeLog.push(reason);
                removeRef(ref);
                ref.remove();
              },
            });
            allLayers.push(ref);

            if (willRejectBehindModal) {
              assertFuzz(
                closeLog.length === 1 && closeLog[0] === "dismiss",
                ctx(),
                `popover ${id} behind modal was not immediately dismissed`,
              );
            } else {
              for (const t of priorTransient) {
                assertFuzz(
                  !refStack.includes(t) && t.closeLog.at(-1) === "dismiss",
                  ctx(),
                  `opening popover ${id} did not dismiss prior transient popover ${t.id}`,
                );
              }
              for (const pid of priorPersistentIds) {
                assertFuzz(
                  refStack.some((l) => l.id === pid),
                  ctx(),
                  `opening popover ${id} wrongly dismissed persistent panel ${pid}`,
                );
              }
              for (const mid of priorModalIds) {
                assertFuzz(
                  refStack.some((l) => l.id === mid),
                  ctx(),
                  `opening popover ${id} wrongly dismissed modal ${mid}`,
                );
              }
            }
          } else if (roll < 64) {
            const priorTransient = refStack.filter((l) => !l.modal && !l.persistent);
            const keptIds = refStack.filter((l) => l.modal || l.persistent).map((l) => l.id);
            trace.push("dismissTransient");
            registry.dismissTransientPopovers();
            for (const t of priorTransient) {
              assertFuzz(
                !refStack.includes(t) && t.closeLog.at(-1) === "dismiss",
                ctx(),
                `dismissTransientPopovers missed transient ${t.id}`,
              );
            }
            for (const kid of keptIds) {
              assertFuzz(
                refStack.some((l) => l.id === kid),
                ctx(),
                `dismissTransientPopovers wrongly closed ${kid}`,
              );
            }
          } else if (roll < 78) {
            const repeat = rng.bool(0.15);
            const isComposing = rng.bool(0.12);
            const keyCode = !isComposing && rng.bool(0.1) ? 229 : 0;
            const prevented = rng.bool(0.1);
            const top = refStack.at(-1);
            const lowerBefore = refStack
              .slice(0, -1)
              .map((layer) => ({ layer, logLen: layer.closeLog.length }));
            const topLogBefore = top?.closeLog.length ?? 0;

            trace.push(
              `esc(r=${repeat ? 1 : 0},ime=${isComposing || keyCode === 229 ? 1 : 0},p=${prevented ? 1 : 0})`,
            );
            const ev = dispatchKey("Escape", { repeat, isComposing, keyCode, prevented });
            const ignored =
              prevented || isComposing || keyCode === 229 || !top || (top.modal && top.passKey);

            if (ignored) {
              if (!prevented) {
                assertFuzz(!ev.defaultPrevented, ctx(), `ignored Escape should not preventDefault`);
              }
              if (top) {
                assertFuzz(
                  top.closeLog.length === topLogBefore,
                  ctx(),
                  `ignored Escape closed top layer ${top.id}`,
                );
              }
            } else {
              assertFuzz(ev.defaultPrevented, ctx(), `eligible Escape did not preventDefault`);
              if (repeat) {
                assertFuzz(
                  top.closeLog.length === topLogBefore,
                  ctx(),
                  `repeat Escape closed top layer ${top.id}`,
                );
              } else {
                assertFuzz(
                  top.closeLog.length === topLogBefore + 1 && top.closeLog.at(-1) === "escape",
                  ctx(),
                  `Escape did not invoke top layer ${top.id} onClose("escape")`,
                );
              }
            }

            for (const { layer, logLen } of lowerBefore) {
              assertFuzz(
                refStack.includes(layer) && layer.closeLog.length === logLen,
                ctx(),
                `Escape leaked to non-top layer ${layer.id}`,
              );
            }
          } else if (roll < 82) {
            trace.push("metaF");
            dispatchKey("f", { metaKey: true });
            if (refStack.some((l) => l.portaled)) {
              assertFuzz(root.inert, ctx(), `Cmd+F did not mark root inert behind portaled modal`);
            }
          } else if (roll < 90) {
            const top = refStack.at(-1);
            const lowerBefore = refStack
              .slice(0, -1)
              .map((layer) => ({ layer, logLen: layer.closeLog.length }));
            const inside = Boolean(top && !top.modal && rng.bool(0.5));
            const targetEl = inside ? top?.panel : { id: "outside" };
            const topLogBefore = top?.closeLog.length ?? 0;
            trace.push(`pointerdown(${inside ? "in" : "out"})`);
            dispatchPointerDown(targetEl);
            if (top && !top.modal && !inside) {
              assertFuzz(
                top.closeLog.length === topLogBefore + 1 &&
                  top.closeLog.at(-1) === "dismiss" &&
                  !refStack.includes(top),
                ctx(),
                `outside pointerdown did not dismiss top popover ${top.id}`,
              );
            } else if (top) {
              assertFuzz(
                top.closeLog.length === topLogBefore,
                ctx(),
                `pointerdown wrongly closed ${top.id}`,
              );
            }
            for (const { layer, logLen } of lowerBefore) {
              assertFuzz(
                refStack.includes(layer) && layer.closeLog.length === logLen,
                ctx(),
                `pointerdown leaked to non-top layer ${layer.id}`,
              );
            }
          } else if (refStack.length > 0) {
            const victim = rng.pick(refStack);
            const modalCountBefore = modalCloseEvents;
            trace.push(`remove(${victim.id})`);
            removeRef(victim);
            victim.remove();
            if (rng.bool(0.4)) victim.remove();
            assertFuzz(
              modalCloseEvents === modalCountBefore + (victim.modal ? 1 : 0),
              ctx(),
              `onModalClosed notification count mismatch`,
            );
          }

          checkInvariants(ctx());
        }

        while (refStack.length > 0) {
          const victim = refStack.pop()!;
          victim.remove();
        }
        for (const layer of allLayers) layer.remove();
        offModalClosed();

        const drainCtx = `seed=${seed} drain`;
        checkInvariants(drainCtx);
        assertFuzz(
          !registry.hasOpen() &&
            !registry.hasModal() &&
            !registry.hasPopover() &&
            registry.topPopover() === undefined &&
            listeners.length === 0 &&
            root.hidden === null &&
            !root.inert,
          drainCtx,
          `overlay registry leaked state after draining`,
        );
      });
    }

    expect(totalSteps).toBe(OVERLAY_SEEDS.length * 50);
  });

  it("regression: detaches listeners before onModalClosed fires so follow-up overlays do not double-bind and throwing listeners do not leak", () => {
    const { registry, listeners } = createOverlayHarness();
    const second = { remove: null as (() => void) | null };
    const offFollowup = registry.onModalClosed(() => {
      if (!second.remove) {
        second.remove = registry.add({ modal: true, onClose: () => {} });
      }
    });

    const rmFirst = registry.add({ modal: true, onClose: () => {} });
    expect(listeners).toHaveLength(3);
    rmFirst();
    expect(listeners).toHaveLength(3);
    offFollowup();
    second.remove?.();
    expect(listeners).toHaveLength(0);

    const offThrow = registry.onModalClosed(() => {
      throw new Error("listener boom");
    });
    const rmThird = registry.add({ modal: true, onClose: () => {} });
    expect(listeners).toHaveLength(3);
    expect(() => rmThird()).toThrow("listener boom");
    offThrow();
    expect(listeners).toHaveLength(0);
    expect(registry.hasOpen()).toBe(false);
  });
});

interface FuzzDialogSlot {
  id: number;
  sheet: boolean;
  motion: "none" | undefined;
  canDismissOnScrim: boolean;
  entry: DialogBackdropEntry;
  open: boolean;
  mounted: boolean;
  visualOpen: boolean;
  dismissing: boolean;
  hasLeft: boolean;
  syncedHasLeft: boolean;
  disposed: boolean;
  dismissCount: number;
  revokedCount: number;
  lockstepRestCount: number;
}

describe("createDialogBackdropCoordinator state-machine fuzz", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps base/stacked roles, scrim dismissal rules, and zero-leak cleanup deterministic across randomized lifecycles", async () => {
    let totalSteps = 0;

    for (const seed of BACKDROP_SEEDS) {
      await runSeeded("dialogBackdrop", seed, (rng) => {
        const reducedMotion = rng.bool(0.3);
        const h = createBackdropHarness({ reducedMotion });
        const slots: FuzzDialogSlot[] = [];
        const refOpenStack: FuzzDialogSlot[] = [];
        const trace: string[] = [];
        let nextId = 1;
        const ref: {
          baseOwner: FuzzDialogSlot | null;
          phase: "idle" | "mounting" | "open" | "holding-zero-exit" | "exiting";
          baseVisualOpened: boolean;
        } = {
          baseOwner: null,
          phase: "idle",
          baseVisualOpened: false,
        };

        const syncRefOpen = (slot: FuzzDialogSlot, isOpen: boolean) => {
          if (isOpen) {
            if (!refOpenStack.includes(slot)) refOpenStack.push(slot);
            if (refOpenStack.length === 1) {
              ref.baseOwner = slot;
              if (ref.phase === "idle" || ref.phase === "mounting") {
                ref.phase = "mounting";
                ref.baseVisualOpened = false;
              } else {
                ref.phase = "open";
                ref.baseVisualOpened = true;
              }
            }
            return;
          }
          const idx = refOpenStack.indexOf(slot);
          if (idx >= 0) refOpenStack.splice(idx, 1);
          if (refOpenStack.length > 0 && slot === ref.baseOwner) {
            ref.baseOwner = refOpenStack[0] ?? null;
            ref.phase = "open";
            ref.baseVisualOpened = true;
          }
        };

        const syncRefState = (slot: FuzzDialogSlot, state: DialogBackdropState) => {
          slot.syncedHasLeft = state.hasLeft;
          if (!state.mounted && !state.isOpen) {
            if (slot === ref.baseOwner && refOpenStack.length === 0) {
              if (ref.phase === "mounting") {
                ref.phase = "idle";
                ref.baseOwner = null;
              } else if (ref.phase === "exiting") {
                if (h.runningAnimations() === 0) {
                  ref.phase = "idle";
                  ref.baseOwner = null;
                }
              } else if (ref.phase === "open") {
                if (state.hasLeft) {
                  ref.phase = "idle";
                  ref.baseOwner = null;
                } else {
                  ref.phase = "holding-zero-exit";
                }
              }
            }
            return;
          }
          if (slot !== ref.baseOwner) return;
          if (state.isOpen) {
            if (ref.phase === "mounting" && state.visualOpen) {
              ref.phase = "open";
              ref.baseVisualOpened = true;
            }
            return;
          }
          if (refOpenStack.length > 0) return;
          if (
            ref.phase === "idle" ||
            ref.phase === "holding-zero-exit" ||
            ref.phase === "exiting"
          ) {
            return;
          }
          if (ref.phase === "mounting" || state.hasLeft) {
            ref.phase = "idle";
            ref.baseOwner = null;
            return;
          }
          const zeroExit =
            state.motion === "none" ||
            state.exitMs === 0 ||
            (!state.sheet && reducedMotion) ||
            (state.exitVariant === "promote" && reducedMotion);
          ref.phase = zeroExit ? "holding-zero-exit" : "exiting";
        };

        const syncRefDispose = (slot: FuzzDialogSlot) => {
          if (refOpenStack.includes(slot)) syncRefOpen(slot, false);
          if (slot === ref.baseOwner && refOpenStack.length === 0) {
            if (ref.phase === "open") {
              if (slot.syncedHasLeft) {
                ref.phase = "idle";
                ref.baseOwner = null;
              } else {
                ref.phase = "holding-zero-exit";
              }
            } else if (ref.phase === "mounting" || ref.phase === "exiting") {
              ref.phase = "idle";
              ref.baseOwner = null;
            }
          }
        };

        const makeDialogState = (slot: FuzzDialogSlot): DialogBackdropState => ({
          isOpen: slot.open,
          mounted: slot.mounted,
          visualOpen: slot.visualOpen,
          dismissing: slot.dismissing,
          hasLeft: slot.hasLeft,
          sheet: slot.sheet,
          motion: slot.motion,
          exitMs: slot.motion === "none" ? 0 : undefined,
          exitVariant: rng.bool(0.2) ? "promote" : undefined,
        });

        const registerSlot = (): FuzzDialogSlot => {
          const id = nextId++;
          const sheet = rng.bool(0.45);
          const motion: "none" | undefined = rng.bool(0.35) ? "none" : undefined;
          const canDismissOnScrim = rng.bool(0.8);
          const slot: FuzzDialogSlot = {
            id,
            sheet,
            motion,
            canDismissOnScrim,
            entry: null as unknown as DialogBackdropEntry,
            open: false,
            mounted: false,
            visualOpen: false,
            dismissing: false,
            hasLeft: false,
            syncedHasLeft: false,
            disposed: false,
            dismissCount: 0,
            revokedCount: 0,
            lockstepRestCount: 0,
          };
          slot.entry = h.coordinator.register({
            classes: {
              scrim: "scrim",
              backdrop: "backdrop",
              backdropSheet: "backdrop-sheet",
            },
            sheet: () => slot.sheet,
            motion: () => slot.motion,
            onDismiss: () => {
              slot.dismissCount++;
            },
            canDismissOnScrim: () => slot.canDismissOnScrim,
            ...(sheet
              ? {
                  onRevokeSheetScrim: () => {
                    slot.revokedCount++;
                    return rng.bool(0.5) ? { progress: 0.4, velocity: -0.8 } : null;
                  },
                }
              : {}),
            onLockstepExitRest: () => {
              slot.lockstepRestCount++;
            },
          });
          slots.push(slot);
          return slot;
        };

        const checkInvariants = (ctx: string) => {
          const phase = h.coordinator.getPhase();
          const el = h.coordinator.getElement();

          assertFuzz(
            h.connected.size <= 1,
            ctx,
            `expected at most 1 connected backdrop element, found ${h.connected.size}`,
          );
          if (phase === "idle") {
            assertFuzz(
              el === null &&
                h.connected.size === 0 &&
                h.activeThemes() === 0 &&
                h.runningAnimations() === 0 &&
                h.activeListeners() === 0,
              ctx,
              `idle phase has residual state el=${Boolean(el)} connected=${h.connected.size} themes=${h.activeThemes()} anims=${h.runningAnimations()} listeners=${h.activeListeners()}`,
            );
          } else {
            assertFuzz(
              el !== null && h.connected.size === 1,
              ctx,
              `non-idle phase=${phase} missing connected element`,
            );
          }

          assertFuzz(phase === ref.phase, ctx, `phase=${phase} != expected refPhase=${ref.phase}`);
          if (refOpenStack.length > 0) {
            const expectedBase = refOpenStack[0]!;
            assertFuzz(
              !ref.baseVisualOpened || phase === "open",
              ctx,
              `visually open base dialog ${expectedBase.id} stuck in phase=${phase}`,
            );
            assertFuzz(
              expectedBase.entry.role() === "base" &&
                expectedBase.entry.ownsBaseBackdrop() &&
                expectedBase.entry.baseScrimEl() === el,
              ctx,
              `base dialog ${expectedBase.id} does not own base backdrop`,
            );
            for (let i = 1; i < refOpenStack.length; i++) {
              const stacked = refOpenStack[i]!;
              assertFuzz(
                stacked.entry.role() === "stacked" &&
                  !stacked.entry.ownsBaseBackdrop() &&
                  stacked.entry.baseScrimEl() === undefined,
                ctx,
                `stacked dialog ${stacked.id} invalid role/ownership`,
              );
            }
          }
        };

        for (let step = 0; step < 55; step++) {
          totalSteps++;
          const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
          const liveSlots = slots.filter((s) => !s.disposed);
          const roll = rng.int(100);

          if (liveSlots.length === 0 || (roll < 16 && liveSlots.length < 5)) {
            const s = registerSlot();
            trace.push(`reg(${s.id},s=${s.sheet ? 1 : 0})`);
          } else if (roll < 36) {
            const s = rng.pick(liveSlots);
            if (!s.open) {
              s.open = true;
              s.mounted = true;
              s.visualOpen = rng.bool(0.5);
              s.dismissing = false;
              s.hasLeft = false;
              trace.push(`open(${s.id},v=${s.visualOpen ? 1 : 0})`);
              syncRefOpen(s, true);
              s.entry.syncOpen(true);
              if (rng.bool(0.8)) {
                const st = makeDialogState(s);
                s.entry.syncState(st);
                syncRefState(s, st);
              }
            } else {
              s.open = false;
              s.visualOpen = false;
              s.dismissing = false;
              s.hasLeft = rng.bool(0.2);
              s.mounted = !s.hasLeft && rng.bool(0.6);
              trace.push(`close(${s.id},m=${s.mounted ? 1 : 0})`);
              syncRefOpen(s, false);
              s.entry.syncOpen(false);
              if (rng.bool(0.85)) {
                const st = makeDialogState(s);
                s.entry.syncState(st);
                syncRefState(s, st);
              }
            }
          } else if (roll < 56) {
            const s = rng.pick(liveSlots);
            if (s.open) {
              s.mounted = true;
              s.visualOpen = rng.bool(0.75);
              s.dismissing = !s.visualOpen && rng.bool(0.4);
            } else {
              s.mounted = rng.bool(0.4);
              s.visualOpen = false;
              s.dismissing = false;
              s.hasLeft = !s.mounted && rng.bool(0.3);
            }
            trace.push(
              `state(${s.id},o=${s.open ? 1 : 0},m=${s.mounted ? 1 : 0},v=${s.visualOpen ? 1 : 0})`,
            );
            const st = makeDialogState(s);
            s.entry.syncState(st);
            syncRefState(s, st);
          } else if (roll < 64) {
            const s = rng.pick(liveSlots);
            trace.push(`sheetOp(${s.id})`);
            if (rng.bool(0.5)) s.entry.setSheetProgress(rng.next());
            else s.entry.claimSheetScrim();
          } else if (roll < 74) {
            const el = h.coordinator.getElement() as unknown as FuzzBackdropElement | null;
            if (el) {
              const popAtDown = rng.bool(0.35);
              h.setPopover(popAtDown);
              const dismissBefore = slots.map((s) => s.dismissCount);
              const eligibleBase =
                !popAtDown &&
                refOpenStack.length === 1 &&
                refOpenStack[0]?.canDismissOnScrim === true
                  ? refOpenStack[0]
                  : null;
              trace.push(`scrimClick(pop=${popAtDown ? 1 : 0})`);
              el.dispatchEvent(new Event("pointerdown"));
              if (rng.bool(0.2)) {
                el.dispatchEvent(new Event("pointercancel"));
                el.dispatchEvent(new Event("click"));
                for (const [idx, s] of slots.entries()) {
                  assertFuzz(
                    s.dismissCount === dismissBefore[idx],
                    ctx(),
                    `canceled scrim pointer still dismissed ${s.id}`,
                  );
                }
              } else {
                h.setPopover(false);
                el.dispatchEvent(new Event("click"));
                for (const [idx, s] of slots.entries()) {
                  const delta = s.dismissCount - (dismissBefore[idx] ?? 0);
                  const expectedDelta = eligibleBase === s ? 1 : 0;
                  assertFuzz(
                    delta === expectedDelta,
                    ctx(),
                    `scrim click dismiss delta for ${s.id} was ${delta}, expected ${expectedDelta}`,
                  );
                }
              }
            }
          } else if (roll < 84) {
            trace.push("anim");
            let finishedAny = false;
            for (const el of h.createdElements) {
              for (const anim of Array.from(el.anims.running)) {
                if (rng.bool(0.5)) anim.seek(10 + rng.int(80));
                else {
                  anim.finish();
                  finishedAny = true;
                }
              }
            }
            if (
              finishedAny &&
              ref.phase === "exiting" &&
              refOpenStack.length === 0 &&
              h.runningAnimations() === 0
            ) {
              ref.phase = "idle";
              ref.baseOwner = null;
            }
          } else if (roll < 92) {
            const flushAll = rng.bool(0.5);
            trace.push(flushAll ? "flushMicrotasks" : "stepMicrotasks");
            if (flushAll) {
              h.flushMicrotasks();
              if (ref.phase === "holding-zero-exit" && refOpenStack.length === 0) {
                ref.phase = "idle";
                ref.baseOwner = null;
              }
            } else {
              h.stepMicrotasks();
              if (
                ref.phase === "holding-zero-exit" &&
                refOpenStack.length === 0 &&
                h.microtasks.length === 0
              ) {
                ref.phase = "idle";
                ref.baseOwner = null;
              }
            }
          } else {
            const s = rng.pick(liveSlots);
            s.open = false;
            s.mounted = false;
            s.visualOpen = false;
            s.disposed = true;
            trace.push(`dispose(${s.id})`);
            syncRefDispose(s);
            s.entry.dispose();
          }

          checkInvariants(ctx());
        }

        for (const s of slots) {
          if (!s.disposed) {
            s.open = false;
            s.mounted = false;
            s.visualOpen = false;
            s.disposed = true;
            s.entry.dispose();
          }
        }
        refOpenStack.length = 0;
        h.finishAllAnimations();
        h.flushMicrotasks();
        h.finishAllAnimations();
        h.flushMicrotasks();

        const drainCtx = `seed=${seed} drain trace=${trace.slice(-10).join(",")}`;
        assertFuzz(
          h.coordinator.getPhase() === "idle",
          drainCtx,
          `phase remained ${h.coordinator.getPhase()}`,
        );
        assertFuzz(
          h.coordinator.getElement() === null && h.connected.size === 0,
          drainCtx,
          `backdrop element leaked (connected=${h.connected.size})`,
        );
        assertFuzz(
          h.activeThemes() === 0,
          drainCtx,
          `sheet theme leaked (active=${h.activeThemes()})`,
        );
        assertFuzz(
          h.activeListeners() === 0,
          drainCtx,
          `backdrop event listeners leaked (active=${h.activeListeners()})`,
        );
        assertFuzz(
          h.runningAnimations() === 0,
          drainCtx,
          `running animations leaked (${h.runningAnimations()})`,
        );
        assertFuzz(
          h.microtasks.length === 0,
          drainCtx,
          `microtasks leaked (${h.microtasks.length})`,
        );
      });
    }

    expect(totalSteps).toBe(BACKDROP_SEEDS.length * 55);
  });

  it("regression: honors coordinator prefersReducedMotion overrides in both directions", () => {
    const h = createBackdropHarness({ reducedMotion: true });
    const entry = h.coordinator.register({
      sheet: () => false,
      motion: () => undefined,
      onDismiss: () => {},
      canDismissOnScrim: () => true,
    });
    entry.syncOpen(true);
    entry.syncState({
      isOpen: true,
      mounted: true,
      visualOpen: true,
      dismissing: false,
      hasLeft: false,
      sheet: false,
      motion: undefined,
      exitMs: undefined,
      exitVariant: undefined,
    });
    expect(h.coordinator.getPhase()).toBe("open");

    entry.syncOpen(false);
    entry.syncState({
      isOpen: false,
      mounted: true,
      visualOpen: false,
      dismissing: false,
      hasLeft: false,
      sheet: false,
      motion: undefined,
      exitMs: undefined,
      exitVariant: undefined,
    });
    expect(h.coordinator.getPhase()).toBe("holding-zero-exit");
    h.flushMicrotasks();
    expect(h.coordinator.getPhase()).toBe("idle");
    expect(h.connected.size).toBe(0);
    entry.dispose();

    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: true }),
    });
    try {
      const hAnim = createBackdropHarness({ reducedMotion: false });
      const animEntry = hAnim.coordinator.register({
        sheet: () => false,
        motion: () => undefined,
        onDismiss: () => {},
        canDismissOnScrim: () => true,
      });
      animEntry.syncOpen(true);
      animEntry.syncState({
        isOpen: true,
        mounted: true,
        visualOpen: true,
        dismissing: false,
        hasLeft: false,
        sheet: false,
        motion: undefined,
        exitMs: undefined,
        exitVariant: undefined,
      });
      hAnim.finishAllAnimations();
      animEntry.syncOpen(false);
      animEntry.syncState({
        isOpen: false,
        mounted: true,
        visualOpen: false,
        dismissing: false,
        hasLeft: false,
        sheet: false,
        motion: undefined,
        exitMs: undefined,
        exitVariant: undefined,
      });
      expect(hAnim.coordinator.getPhase()).toBe("exiting");
      expect(hAnim.runningAnimations()).toBe(1);
      hAnim.finishAllAnimations();
      expect(hAnim.coordinator.getPhase()).toBe("idle");
      animEntry.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("overlay + dialogBackdrop coordinated fuzz", () => {
  it("coordinates popover scrim protection, Escape layering, and full cleanup with zero leaks", async () => {
    let totalSteps = 0;

    for (const seed of COMBINED_SEEDS) {
      await runSeeded("overlay+backdrop", seed, (rng) => {
        const ov = createOverlayHarness();
        const bd = createBackdropHarness({ hasPopover: ov.registry.hasPopover });

        interface ModalPair {
          id: number;
          panel: FakeOverlayPanel;
          backdrop: DialogBackdropEntry;
          overlayRemove: () => void;
          open: boolean;
          dismisses: number;
        }

        const modals: ModalPair[] = [];
        const popovers: Array<{ remove: () => void; open: boolean }> = [];
        const trace: string[] = [];
        let nextId = 1;

        const closeModal = (pair: ModalPair) => {
          if (!pair.open) return;
          pair.open = false;
          pair.overlayRemove();
          pair.backdrop.syncOpen(false);
          pair.backdrop.syncState({
            isOpen: false,
            mounted: false,
            visualOpen: false,
            dismissing: false,
            hasLeft: false,
            sheet: false,
            motion: "none",
            exitMs: 0,
            exitVariant: undefined,
          });
          pair.backdrop.dispose();
        };

        for (let step = 0; step < 40; step++) {
          totalSteps++;
          const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-10).join(",")}`;
          const roll = rng.int(100);
          const openModals = modals.filter((m) => m.open);

          if (roll < 30 && openModals.length < 3) {
            const id = nextId++;
            trace.push(`openModal(${id})`);
            const panel = makePanel(`m-${id}`);
            const pair: ModalPair = {
              id,
              panel,
              backdrop: null as unknown as DialogBackdropEntry,
              overlayRemove: () => {},
              open: true,
              dismisses: 0,
            };
            pair.backdrop = bd.coordinator.register({
              sheet: () => false,
              motion: () => "none",
              onDismiss: () => {
                pair.dismisses++;
                closeModal(pair);
              },
              canDismissOnScrim: () => true,
            });
            pair.overlayRemove = ov.registry.add({
              modal: true,
              panel: () => panel as unknown as HTMLElement,
              onClose: () => closeModal(pair),
            });
            pair.backdrop.syncOpen(true);
            pair.backdrop.syncState({
              isOpen: true,
              mounted: true,
              visualOpen: true,
              dismissing: false,
              hasLeft: false,
              sheet: false,
              motion: "none",
              exitMs: 0,
              exitVariant: undefined,
            });
            modals.push(pair);
          } else if (roll < 55) {
            const topModal = openModals.at(-1);
            const popId = nextId++;
            const persistent = rng.bool(0.3);
            trace.push(`openPop(${popId},${persistent ? "p" : "t"})`);
            const opener: FakeOverlayEl = { id: `op-${popId}` };
            if (topModal) topModal.panel.children.add(opener);
            const pop = { remove: () => {}, open: true };
            pop.remove = ov.registry.add({
              modal: false,
              persistent,
              contains: () => false,
              opener: () => opener as unknown as HTMLElement,
              onClose: () => {
                pop.open = false;
                pop.remove();
              },
            });
            popovers.push(pop);
          } else if (roll < 75) {
            const hadPopover = ov.registry.hasPopover();
            const openCountBefore = modals.filter((m) => m.open).length;
            const el = bd.coordinator.getElement() as unknown as FuzzBackdropElement | null;
            if (el) {
              trace.push(`scrimClick(pop=${hadPopover ? 1 : 0})`);
              el.dispatchEvent(new Event("pointerdown"));
              el.dispatchEvent(new Event("click"));
              const openCountAfter = modals.filter((m) => m.open).length;
              if (hadPopover) {
                assertFuzz(
                  openCountAfter === openCountBefore,
                  ctx(),
                  `scrim click closed modal while popover was open`,
                );
              }
            }
          } else if (roll < 90) {
            trace.push("esc");
            ov.dispatchKey("Escape");
          } else {
            trace.push("flush");
            bd.flushMicrotasks();
          }

          const currentlyOpenModals = modals.filter((m) => m.open);
          assertFuzz(
            ov.registry.hasModal() === currentlyOpenModals.length > 0,
            ctx(),
            `hasModal desynced from open modal list`,
          );
        }

        for (const p of popovers) {
          if (p.open) {
            p.open = false;
            p.remove();
          }
        }
        for (const m of modals) closeModal(m);
        bd.finishAllAnimations();
        bd.flushMicrotasks();

        const drainCtx = `seed=${seed} combined-drain trace=${trace.slice(-10).join(",")}`;
        assertFuzz(
          !ov.registry.hasOpen() &&
            ov.listeners.length === 0 &&
            bd.coordinator.getPhase() === "idle" &&
            bd.coordinator.getElement() === null &&
            bd.connected.size === 0 &&
            bd.activeListeners() === 0 &&
            bd.activeThemes() === 0,
          drainCtx,
          `leaked overlay/backdrop resources after drain`,
        );
      });
    }

    expect(totalSteps).toBe(COMBINED_SEEDS.length * 40);
  });
});
