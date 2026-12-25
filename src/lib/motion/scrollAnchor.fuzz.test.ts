import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubFrames } from "../../test/domStubs";
import { runSeeded } from "../../test/prng";
import {
  bindBottomAnchor,
  distanceFromBottom,
  JUMP_PILL_DISTANCE_PX,
  showsJumpPill,
} from "./scrollAnchor";

const ANCHOR_SEEDS = Array.from({ length: 40 }, (_, i) => 0x5c01_0001 + i * 7907);

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`ScrollAnchor fuzz invariant failed (${context}): ${detail}`);
  }
}

type Listener = (event: unknown) => void;
const createFakeTarget = () => {
  const map = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, fn: Listener, options?: { signal?: AbortSignal }) {
      const set = map.get(type) ?? map.set(type, new Set()).get(type)!;
      set.add(fn);
      options?.signal?.addEventListener("abort", () => set.delete(fn), { once: true });
    },
    removeEventListener: (type: string, fn: Listener) => map.get(type)?.delete(fn),
    emit: (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of map.get(type) ?? []) fn({ type, defaultPrevented: false, ...event });
    },
  };
};

interface VirtualBlock {
  key: string;
  height: number;
  connected: boolean;
}

function makeBlockChild(
  block: VirtualBlock,
  getTopOffset: () => number,
  getScrollTop: () => number,
) {
  return {
    get isConnected() {
      return block.connected;
    },
    getAttribute(attr: string) {
      return attr === "data-timeline-key" ? block.key : null;
    },
    getBoundingClientRect() {
      const top = getTopOffset() - getScrollTop();
      return { top, bottom: top + block.height, height: block.height };
    },
  };
}

function makeScrollHarness(
  initialHeights: number[],
  clientHeightInit = 500,
  clientWidthInit = 700,
) {
  const blocks: VirtualBlock[] = initialHeights.map((height, idx) => ({
    key: `k-${idx}`,
    height,
    connected: true,
  }));
  let nextBlockSeq = blocks.length;
  let clientWidth = clientWidthInit;
  let clientHeight = clientHeightInit;
  let reducedMotion = false;
  let resizeCb: (() => void) | null = null;
  const changes: Array<{ stuck: boolean; distance: number; pill: boolean }> = [];
  const win = createFakeTarget();
  const doc = Object.assign(createFakeTarget(), { hidden: false });
  const scrollTarget = createFakeTarget();
  const frames = stubFrames();

  const totalHeight = () => blocks.reduce((sum, b) => sum + b.height, 0);
  const blockY = (target: VirtualBlock) => {
    let y = 0;
    for (const b of blocks) {
      if (b === target) return y;
      y += b.height;
    }
    return y;
  };

  let scrollTop = Math.max(0, totalHeight() - clientHeight);
  let childHandles = blocks.map((b) =>
    makeBlockChild(
      b,
      () => blockY(b),
      () => scrollTop,
    ),
  );

  const rebuildChildren = () => {
    childHandles = blocks.map((b) =>
      makeBlockChild(
        b,
        () => blockY(b),
        () => scrollTop,
      ),
    );
  };

  vi.stubGlobal("window", {
    addEventListener: win.addEventListener,
    removeEventListener: win.removeEventListener,
    matchMedia: (q: string) => ({
      matches: q.includes("prefers-reduced-motion") && reducedMotion,
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        resizeCb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        resizeCb = null;
      }
    },
  );

  const scrollEl = {
    get scrollHeight() {
      return totalHeight();
    },
    get clientWidth() {
      return clientWidth;
    },
    get clientHeight() {
      return clientHeight;
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(next: number) {
      scrollTop = Math.max(0, Math.min(next, Math.max(0, totalHeight() - clientHeight)));
    },
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTo(arg: ScrollToOptions) {
      if (typeof arg.top === "number" && arg.behavior === "instant") {
        scrollEl.scrollTop = arg.top;
      }
    },
    addEventListener: scrollTarget.addEventListener,
    removeEventListener: scrollTarget.removeEventListener,
    emit: scrollTarget.emit,
  };

  const contentEl = {
    get children() {
      return childHandles;
    },
  };

  const anchor = bindBottomAnchor({
    scrollEl: scrollEl as unknown as HTMLElement,
    contentEl: contentEl as unknown as HTMLElement,
    isEnabled: () => true,
    onChange: (stuck, distance, pill) => changes.push({ stuck, distance, pill }),
  });

  const flushFrame = (dtMs = 16) => {
    vi.advanceTimersByTime(dtMs);
    frames.flush();
  };

  const maxTop = () => Math.max(0, totalHeight() - clientHeight);

  return {
    anchor,
    scrollEl,
    win,
    doc,
    changes,
    blocks: () => blocks,
    blockY,
    maxTop,
    appendBlock(height: number) {
      blocks.push({ key: `k-${nextBlockSeq++}`, height, connected: true });
      rebuildChildren();
    },
    prependBlock(height: number) {
      blocks.unshift({ key: `k-${nextBlockSeq++}`, height, connected: true });
      rebuildChildren();
    },
    mutateBlockHeight(index: number, nextHeight: number) {
      const target = blocks[index];
      if (!target) return;
      target.height = Math.max(10, nextHeight);
    },
    remountBlockWithSameKey(index: number) {
      const old = blocks[index];
      if (!old) return;
      old.connected = false;
      blocks[index] = { key: old.key, height: old.height, connected: true };
      rebuildChildren();
    },
    setViewport(w: number, h: number) {
      clientWidth = w;
      clientHeight = h;
      scrollEl.scrollTop = scrollTop;
    },
    setReducedMotion(v: boolean) {
      reducedMotion = v;
    },
    triggerResize: () => resizeCb?.(),
    flushFrame,
    pendingRafs: frames.pending,
    firstVisibleBlock(): { block: VirtualBlock; top: number } | null {
      let fallback: { block: VirtualBlock; top: number } | null = null;
      for (const b of blocks) {
        if (b.height <= 0) continue;
        const top = blockY(b) - scrollTop;
        const entry = { block: b, top };
        if (!fallback) fallback = entry;
        if (top + b.height > 1) return entry;
      }
      return fallback;
    },
    settleFrames(maxFrames = 60) {
      for (let i = 0; i < maxFrames && frames.pending() > 0; i++) {
        flushFrame(16);
      }
    },
  };
}

describe("scrollAnchor stateful fuzz", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("preserves reading anchor across content updates, pins follow mode, and prevents grace from fighting user scroll-up", async () => {
    let totalSteps = 0;

    for (const seed of ANCHOR_SEEDS) {
      await runSeeded("scrollAnchor", seed, (rng) => {
        const initBlocks = Array.from({ length: 18 }, () => 80 + rng.int(140));
        const h = makeScrollHarness(initBlocks, 500, 700);
        h.flushFrame(16);
        vi.advanceTimersByTime(600);

        let touchActive = false;
        let lastTouchY = 300;
        let touchId = 1;
        const trace: string[] = [];

        const checkCoreInvariants = (ctx: string) => {
          const max = h.maxTop();
          const curTop = h.scrollEl.scrollTop;
          assertInvariant(
            curTop >= 0 && curTop <= max + 0.001,
            ctx,
            `scrollTop=${curTop} out of [0, ${max}]`,
          );
          const predicted = h.anchor.predictTop();
          assertInvariant(
            predicted >= 0 && predicted <= max + 0.001,
            ctx,
            `predictTop=${predicted} out of [0, ${max}]`,
          );
          if (h.anchor.mode() === "follow") {
            assertInvariant(
              Math.abs(predicted - max) <= 0.001,
              ctx,
              `follow mode predictTop=${predicted} != maxTop=${max}`,
            );
          } else {
            assertInvariant(
              Math.abs(predicted - Math.min(curTop, max)) <= 0.001,
              ctx,
              `reading mode predictTop=${predicted} != min(scrollTop, maxTop)`,
            );
          }
          const last = h.changes.at(-1);
          if (last) {
            assertInvariant(
              last.distance >= 0,
              ctx,
              `negative distance reported: ${last.distance}`,
            );
            assertInvariant(
              last.pill === showsJumpPill(last.stuck, last.distance),
              ctx,
              `pill=${last.pill} disagrees with showsJumpPill(${last.stuck}, ${last.distance})`,
            );
            assertInvariant(!(last.stuck && last.pill), ctx, `jump pill shown while stuck=true`);
          }
        };

        try {
          for (let step = 0; step < 75; step++) {
            totalSteps++;
            const ctx = `seed=${seed} step=${step} mode=${h.anchor.mode()} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);

            if (roll < 15) {
              const grow = 20 + rng.int(220);
              const wasFollow = h.anchor.mode() === "follow";
              const wasHidden = h.doc.hidden;
              const prevTop = h.scrollEl.scrollTop;
              h.appendBlock(grow);
              h.triggerResize();
              trace.push(`append(${grow})`);
              if (!wasFollow && !touchActive && !wasHidden) {
                assertInvariant(
                  h.anchor.mode() === "reading",
                  ctx,
                  `append in reading mode flipped mode to follow`,
                );
                assertInvariant(
                  Math.abs(h.scrollEl.scrollTop - prevTop) <= 0.5,
                  ctx,
                  `append in reading mode jumped scrollTop from ${prevTop} to ${h.scrollEl.scrollTop}`,
                );
              }
            } else if (roll < 29) {
              const modeBefore = h.anchor.mode();
              const anchorBefore = modeBefore === "reading" ? h.firstVisibleBlock() : null;
              const addAbove = rng.bool(0.6);
              const deltaH = 20 + rng.int(160);
              const remount = rng.bool(0.3);
              h.anchor.holdReadingAnchor(() => {
                if (addAbove) h.prependBlock(deltaH);
                else h.appendBlock(deltaH);
                if (remount && anchorBefore) {
                  const idx = h.blocks().findIndex((b) => b.key === anchorBefore.block.key);
                  if (idx !== -1) h.remountBlockWithSameKey(idx);
                }
              });
              trace.push(
                `holdReading(${addAbove ? "above" : "below"},${deltaH},remount=${remount})`,
              );
              if (modeBefore === "reading" && anchorBefore) {
                assertInvariant(
                  h.anchor.mode() === "reading",
                  ctx,
                  `holdReadingAnchor jumped out of reading mode`,
                );
                const survived = h.blocks().find((b) => b.key === anchorBefore.block.key);
                if (survived) {
                  const afterTop = h.blockY(survived) - h.scrollEl.scrollTop;
                  const clampedAtEdge =
                    h.scrollEl.scrollTop <= 0.5 || h.scrollEl.scrollTop >= h.maxTop() - 0.5;
                  if (!clampedAtEdge) {
                    assertInvariant(
                      Math.abs(afterTop - anchorBefore.top) <= 0.51,
                      ctx,
                      `holdReadingAnchor drifted anchor ${survived.key}: beforeTop=${anchorBefore.top} afterTop=${afterTop}`,
                    );
                  }
                }
              }
            } else if (roll < 42) {
              if (!touchActive && h.maxTop() > 20) {
                const useGrace = rng.bool(0.5);
                if (useGrace) h.anchor.grace(1000);
                const mechanism = rng.int(3);
                if (mechanism === 0) {
                  h.anchor.wheel(-(20 + rng.int(80)));
                  const target = Math.max(0, h.scrollEl.scrollTop - (30 + rng.int(260)));
                  h.scrollEl.scrollTop = target;
                  h.scrollEl.emit("scroll");
                  trace.push(`wheelUp(grace=${useGrace},top=${target})`);
                } else if (mechanism === 1) {
                  h.scrollEl.emit("keydown", {
                    key: rng.pick(["PageUp", "ArrowUp", "Home"]),
                    shiftKey: false,
                    target: { tagName: "DIV" },
                  });
                  const target = Math.max(0, h.scrollEl.scrollTop - (40 + rng.int(220)));
                  h.scrollEl.scrollTop = target;
                  h.scrollEl.emit("scroll");
                  trace.push(`keyUp(grace=${useGrace},top=${target})`);
                } else {
                  const target = Math.max(0, h.scrollEl.scrollTop - (40 + rng.int(220)));
                  h.scrollEl.scrollTop = target;
                  h.scrollEl.emit("scroll");
                  trace.push(`dragUp(grace=${useGrace},top=${target})`);
                }
                const dist = distanceFromBottom({
                  scrollTop: h.scrollEl.scrollTop,
                  scrollHeight: h.scrollEl.scrollHeight,
                  clientHeight: h.scrollEl.clientHeight,
                });
                if (!h.doc.hidden && dist > 2) {
                  assertInvariant(
                    h.anchor.mode() === "reading",
                    ctx,
                    `explicit user scroll-up (grace=${useGrace}, dist=${dist}) failed to enter reading mode`,
                  );
                  assertInvariant(
                    h.pendingRafs() === 0,
                    ctx,
                    `chase rAF stayed active after explicit user scroll-up`,
                  );
                  const pinnedTop = h.scrollEl.scrollTop;
                  h.appendBlock(90);
                  h.triggerResize();
                  assertInvariant(
                    h.anchor.mode() === "reading" &&
                      Math.abs(h.scrollEl.scrollTop - pinnedTop) <= 0.5,
                    ctx,
                    `media-load grace fought explicit user scroll-up: top moved ${pinnedTop} -> ${h.scrollEl.scrollTop}`,
                  );
                }
              }
            } else if (roll < 52) {
              if (!touchActive) {
                if (rng.bool(0.5)) {
                  h.anchor.stick();
                  trace.push("stick");
                  assertInvariant(
                    h.anchor.mode() === "follow" &&
                      distanceFromBottom({
                        scrollTop: h.scrollEl.scrollTop,
                        scrollHeight: h.scrollEl.scrollHeight,
                        clientHeight: h.scrollEl.clientHeight,
                      }) <= 0.5,
                    ctx,
                    `stick() did not pin to bottom in follow mode`,
                  );
                } else {
                  const smooth = rng.bool();
                  h.anchor.glide(smooth);
                  if (!smooth || h.scrollEl.scrollTop === h.maxTop()) {
                    h.scrollEl.emit("scrollend");
                  }
                  trace.push(`glide(${smooth})`);
                }
              }
            } else if (roll < 62) {
              if (!touchActive) {
                touchActive = true;
                touchId++;
                lastTouchY = 300;
                h.scrollEl.emit("touchstart", {
                  touches: [{ identifier: touchId, clientY: lastTouchY }],
                  changedTouches: [{ identifier: touchId, clientY: lastTouchY }],
                });
                trace.push("touchStart");
              } else if (rng.bool(0.55)) {
                const moveUp = rng.bool(0.6);
                lastTouchY += moveUp ? 45 : -45;
                h.scrollEl.emit("touchmove", {
                  touches: [{ identifier: touchId, clientY: lastTouchY }],
                });
                if (moveUp && h.maxTop() > 20) {
                  h.scrollEl.scrollTop = Math.max(0, h.scrollEl.scrollTop - 60);
                  h.scrollEl.emit("scroll");
                }
                trace.push(`touchMove(${moveUp ? "up" : "down"})`);
              } else {
                touchActive = false;
                if (rng.bool(0.75)) {
                  h.scrollEl.emit("touchend", {
                    touches: [],
                    changedTouches: [{ identifier: touchId, clientY: lastTouchY }],
                  });
                  trace.push("touchEnd");
                } else {
                  h.win.emit("blur");
                  trace.push("touchBlur");
                }
              }
            } else if (roll < 72) {
              const nextW = rng.pick([390, 600, 700, 820, 1024]);
              const nextH = rng.pick([360, 500, 680, 800]);
              h.setViewport(nextW, nextH);
              if (rng.bool()) {
                h.triggerResize();
                h.scrollEl.emit("scroll");
              } else {
                h.scrollEl.emit("scroll");
                h.triggerResize();
              }
              trace.push(`resize(${nextW}x${nextH})`);
            } else if (roll < 80) {
              if (!touchActive && h.maxTop() > 40) {
                const target = rng.int(Math.max(1, Math.floor(h.maxTop())));
                h.anchor.reveal(() => target, rng.bool(0.5));
                if (rng.bool(0.5)) {
                  h.scrollEl.scrollTop = target;
                  h.scrollEl.emit("scrollend");
                } else if (rng.bool(0.4)) {
                  h.anchor.cancelReveal();
                }
                trace.push(`reveal(${target})`);
              }
            } else if (roll < 86) {
              const prevTop = h.scrollEl.scrollTop;
              const wasFollow = h.anchor.mode() === "follow";
              if (rng.bool(0.35)) {
                const prepended = 30 + rng.int(180);
                h.anchor.holdOffset(() => h.prependBlock(prepended));
                trace.push(`holdOffset(${prepended})`);
                assertInvariant(
                  Math.abs(h.scrollEl.scrollTop - Math.min(h.maxTop(), prevTop + prepended)) <=
                    0.51,
                  ctx,
                  `holdOffset failed to shift scrollTop by ${prepended}: before=${prevTop} after=${h.scrollEl.scrollTop}`,
                );
              } else {
                const isLast = rng.bool();
                h.anchor.holdToggle(
                  () => {
                    const idx = h.blocks().length - 1;
                    if (idx >= 0) h.mutateBlockHeight(idx, 100 + rng.int(220));
                  },
                  { isLast },
                );
                trace.push(`holdToggle(isLast=${isLast})`);
                if (wasFollow && isLast && !touchActive) {
                  assertInvariant(
                    h.anchor.mode() === "follow" &&
                      Math.abs(h.scrollEl.scrollTop - h.maxTop()) <= 0.5,
                    ctx,
                    `holdToggle(isLast=true) in follow mode did not stay pinned`,
                  );
                } else if (!wasFollow && prevTop <= h.maxTop()) {
                  assertInvariant(
                    Math.abs(h.scrollEl.scrollTop - prevTop) <= 0.5,
                    ctx,
                    `holdToggle in reading mode moved scrollTop`,
                  );
                }
              }
            } else if (roll < 92) {
              if (rng.bool(0.35)) {
                h.anchor.grace(300 + rng.int(400));
                trace.push("grace");
              } else if (rng.bool(0.4)) {
                h.setReducedMotion(rng.bool());
                trace.push("reducedMotion");
              } else if (rng.bool(0.5)) {
                const sub = rng.int(3);
                if (sub === 0) h.anchor.write();
                else if (sub === 1) h.anchor.follow();
                else h.anchor.arrive(rng.bool());
                trace.push(`api(${sub})`);
              } else {
                h.doc.hidden = !h.doc.hidden;
                h.doc.emit("visibilitychange");
                if (h.doc.hidden) touchActive = false;
                trace.push(`hidden(${h.doc.hidden})`);
              }
            } else if (rng.bool(0.5)) {
              h.flushFrame(16);
              trace.push("frame");
            } else {
              h.anchor.settle();
              vi.advanceTimersByTime(rng.pick([16, 200, 500]));
              trace.push("settle");
            }

            checkCoreInvariants(ctx);
          }

          if (h.doc.hidden) {
            h.doc.hidden = false;
            h.doc.emit("visibilitychange");
          }
          if (touchActive) {
            touchActive = false;
            h.scrollEl.emit("touchend", {
              touches: [],
              changedTouches: [{ identifier: touchId, clientY: lastTouchY }],
            });
          }

          h.anchor.stick();
          h.settleFrames();
          h.appendBlock(160);
          h.triggerResize();
          h.settleFrames();

          const finalCtx = `seed=${seed} finalFollow`;
          assertInvariant(
            h.anchor.mode() === "follow",
            finalCtx,
            `failed to stay in follow mode after append + settle`,
          );
          assertInvariant(
            distanceFromBottom({
              scrollTop: h.scrollEl.scrollTop,
              scrollHeight: h.scrollEl.scrollHeight,
              clientHeight: h.scrollEl.clientHeight,
            }) <= 0.5,
            finalCtx,
            `follow mode not pinned at bottom after settle: top=${h.scrollEl.scrollTop} max=${h.maxTop()}`,
          );
          const last = h.changes.at(-1);
          assertInvariant(
            last !== undefined && last.stuck && !last.pill && last.distance === 0,
            finalCtx,
            `unexpected final onChange payload: ${JSON.stringify(last)}`,
          );
          assertInvariant(
            JUMP_PILL_DISTANCE_PX > 0 && !showsJumpPill(true, JUMP_PILL_DISTANCE_PX + 100),
            finalCtx,
            `showsJumpPill invariant broken`,
          );
        } finally {
          h.anchor.dispose();
        }
        assertInvariant(
          h.pendingRafs() === 0,
          `seed=${seed} dispose`,
          `leaked ${h.pendingRafs()} pending rAFs after dispose`,
        );
      });
    }

    expect(totalSteps).toBe(ANCHOR_SEEDS.length * 75);
  });
});
