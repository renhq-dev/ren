import { afterEach, describe, expect, it, vi } from "vitest";
import { runSeeded } from "../../test/prng";
import { createOverlayRegistry, type OverlayCloseReason } from "./overlay";

const OVERLAY_SEEDS = Array.from({ length: 12 }, (_, i) => 0x41c0_0001 + i * 7331);

function assertFuzz(condition: boolean, ctx: string, detail: string): void {
  if (!condition) {
    throw new Error(`Overlay fuzz invariant failed (${ctx}): ${detail}`);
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
  const panel: FakeOverlayPanel = Object.assign(new EventTarget(), {
    id,
    children,
    contains: (el: unknown) => el === panel || children.has(el as FakeOverlayEl),
  });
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
      defaultView: null,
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

describe("createOverlayRegistry state-machine fuzz", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("matches reference stack model across stacked modals, transient popovers, persistent panels, Escape, pointerdown, and draining", async () => {
    vi.stubGlobal("Element", EventTarget);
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

        for (let step = 0; step < 30; step++) {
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

    expect(totalSteps).toBe(OVERLAY_SEEDS.length * 30);
  });
});
