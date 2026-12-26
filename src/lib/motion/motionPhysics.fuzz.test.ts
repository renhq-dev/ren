import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import { FakeAnimatable, type FakeAnimation } from "../../test/waapi";
import { bindAxisDrag, type AxisDrag } from "./axisDrag";
import {
  computeAutoScrollVelocity,
  createPointerDragEngine,
  escapeAttrValue,
  MOUSE_DRAG_THRESHOLD_PX,
} from "./pointerDrag";
import {
  dampingRatio,
  evaluateSpring,
  launchVelocity,
  projectMomentum,
  REST_PX,
  REST_UNIT,
  settleMs,
  Spring,
  SPRING_CONTROL,
  SPRING_FLICK,
  SPRING_OVERLAY_IN,
  SPRING_OVERLAY_OUT,
  SPRING_UI,
  VelocityTracker,
  type SpringPreset,
} from "./spring";

interface JsdomInstance {
  window: Window & typeof globalThis;
}

const { JSDOM } = (await import("jsdom")) as {
  JSDOM: new (html: string) => JsdomInstance;
};

const cssDom = new JSDOM("<!DOCTYPE html><html><body></body></html>");

afterAll(() => {
  cssDom.window.close();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`motionPhysics fuzz invariant failed (${context}): ${detail}`);
  }
}

function tokenizeCssDoubleQuotedString(
  selector: string,
): { ok: true; decoded: string } | { ok: false; reason: string } {
  const prefix = '[data-key="';
  const suffix = '"]';
  if (!selector.startsWith(prefix) || !selector.endsWith(suffix)) {
    return { ok: false, reason: "selector wrapper mismatch" };
  }
  const inner = selector.slice(prefix.length, -suffix.length);
  let decoded = "";
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i]!;
    const code = inner.charCodeAt(i);
    if (ch === '"') return { ok: false, reason: `unescaped quote at index ${i}` };
    if (code === 0x0a || code === 0x0d || code === 0x0c) {
      return { ok: false, reason: `unescaped CSS newline 0x${code.toString(16)} at index ${i}` };
    }
    if (code === 0x00) {
      return { ok: false, reason: `raw NUL byte at index ${i}` };
    }
    if (ch === "\\") {
      if (i + 1 >= inner.length)
        return { ok: false, reason: "dangling backslash at end of string" };
      const next = inner[i + 1]!;
      const nextCode = inner.charCodeAt(i + 1);
      if (nextCode === 0x0a || nextCode === 0x0d || nextCode === 0x0c) {
        return { ok: false, reason: "backslash-newline continuation inside escaped attribute" };
      }
      if (/^[0-9a-fA-F]$/.test(next)) {
        let hex = "";
        let j = i + 1;
        while (j < inner.length && hex.length < 6 && /^[0-9a-fA-F]$/.test(inner[j]!)) {
          hex += inner[j]!;
          j++;
        }
        if (j < inner.length) {
          const ws = inner.charCodeAt(j);
          if (ws === 0x20 || ws === 0x09 || ws === 0x0a || ws === 0x0d || ws === 0x0c) {
            j++;
          }
        }
        const cp = Number.parseInt(hex, 16);
        decoded += cp === 0 || cp > 0x10ffff ? "\ufffd" : String.fromCodePoint(cp);
        i = j;
      } else {
        decoded += next;
        i += 2;
      }
    } else {
      decoded += ch;
      i++;
    }
  }
  return { ok: true, decoded };
}

const BOUNDARY_NUMBERS = [
  0,
  -0,
  1e-12,
  -1e-12,
  1 / 120,
  1 / 60,
  0.5,
  1,
  -1,
  10,
  -10,
  40,
  -40,
  1000,
  -1000,
  1e6,
  -1e6,
  1e12,
  1e150,
  1e308,
  -1e308,
  Number.MIN_VALUE,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
] as const;

function randomNumber(rng: SeededPrng): number {
  if (rng.bool(0.55)) return rng.pick(BOUNDARY_NUMBERS);
  const exp = rng.int(16) - 6;
  const sign = rng.bool(0.5) ? 1 : -1;
  return sign * rng.next() * 10 ** exp;
}

class DragNodeStub extends EventTarget {
  static activeAnimations = new Set<FakeAnimation>();
  readonly anim = new FakeAnimatable();
  parentElement: DragNodeStub | null = null;
  children: DragNodeStub[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  computed: Record<string, string> = {};
  tagName = "DIV";
  isConnected = true;
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 800;
  scrollWidth = 300;
  clientHeight = 300;
  clientWidth = 300;
  offsetHeight = 300;
  offsetWidth = 300;
  capturedPointer: number | null = null;
  rect = { left: 0, right: 320, top: 0, bottom: 300, width: 320, height: 300 };

  append(...nodes: DragNodeStub[]): this {
    for (const n of nodes) {
      n.parentElement = this;
      this.children.push(n);
    }
    return this;
  }

  closest(): DragNodeStub | null {
    return null;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  setPointerCapture(id: number) {
    this.capturedPointer = id;
  }

  releasePointerCapture(id: number) {
    if (this.capturedPointer === id) this.capturedPointer = null;
  }

  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const a = this.anim.animate(keyframes, options);
    DragNodeStub.activeAnimations.add(a);
    const origCancel = a.cancel.bind(a);
    a.cancel = () => {
      DragNodeStub.activeAnimations.delete(a);
      origCancel();
    };
    const origFinish = a.finish.bind(a);
    a.finish = () => {
      DragNodeStub.activeAnimations.delete(a);
      origFinish();
    };
    return a;
  }
}

class FakeMutationObserver {
  static active = new Set<FakeMutationObserver>();
  observe() {
    FakeMutationObserver.active.add(this);
  }
  disconnect() {
    FakeMutationObserver.active.delete(this);
  }
}

describe("motion physics numerical stability fuzz", () => {
  it("keeps spring math, Spring stepping, VelocityTracker, and projectMomentum finite and convergent across adversarial inputs", async () => {
    const presets: SpringPreset[] = [
      SPRING_UI,
      SPRING_FLICK,
      SPRING_CONTROL,
      SPRING_OVERLAY_IN,
      SPRING_OVERLAY_OUT,
      { stiffness: 1, damping: 2e9, mass: 1 },
      { stiffness: 1e6, damping: 0, mass: 1 },
      { stiffness: 1e200, damping: 1e200, mass: 1e200 },
      { stiffness: 0, damping: 10, mass: 1 },
      { stiffness: -100, damping: 10, mass: 1 },
      { stiffness: 100, damping: -10, mass: 1 },
      { stiffness: 100, damping: 10, mass: 0 },
      { stiffness: Number.NaN, damping: 10, mass: 1 },
      { stiffness: Number.POSITIVE_INFINITY, damping: Number.POSITIVE_INFINITY, mass: 1 },
    ];

    let totalCases = 0;

    await runSeeded("spring-math", 0x59a1_0001, (rng) => {
      for (let i = 0; i < 600; i++) {
        totalCases++;
        const preset: SpringPreset = rng.bool(0.55)
          ? rng.pick(presets)
          : {
              stiffness: randomNumber(rng),
              damping: randomNumber(rng),
              mass: randomNumber(rng),
            };
        const disp = randomNumber(rng);
        const vel = randomNumber(rng);
        const dt = randomNumber(rng);
        const ctx = `case=${i} preset=${JSON.stringify(preset)} disp=${disp} vel=${vel} dt=${dt}`;

        const zeta = dampingRatio(preset);
        assertInvariant(Number.isFinite(zeta), ctx, `non-finite dampingRatio: ${zeta}`);

        const lv = launchVelocity(preset, disp, vel);
        assertInvariant(Number.isFinite(lv), ctx, `non-finite launchVelocity: ${lv}`);

        const [x, v] = evaluateSpring(preset, disp, vel, dt);
        assertInvariant(
          Number.isFinite(x) && Number.isFinite(v),
          ctx,
          `evaluateSpring=[${x}, ${v}]`,
        );

        const rest = rng.bool(0.5) ? REST_PX : REST_UNIT;
        const ms = settleMs(preset, disp, vel, rest);
        assertInvariant(
          Number.isFinite(ms) && ms >= 0 && ms <= 2000,
          ctx,
          `invalid settleMs=${ms}`,
        );

        const decel = rng.bool(0.4)
          ? rng.pick([0, -0.5, 0.5, 0.998, 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
          : rng.next();
        const proj = projectMomentum(disp, vel, decel);
        assertInvariant(
          Number.isFinite(proj),
          ctx,
          `non-finite projectMomentum=${proj} decel=${decel}`,
        );
      }

      for (let i = 0; i < 80; i++) {
        const preset = rng.pick([
          SPRING_UI,
          SPRING_FLICK,
          SPRING_CONTROL,
          SPRING_OVERLAY_IN,
          SPRING_OVERLAY_OUT,
        ]);
        const initial = rng.bool(0.3)
          ? rng.pick([0, -1e16, 1e16, -1e6, 1e6, Number.NaN, Number.POSITIVE_INFINITY])
          : rng.next() * 2000 - 1000;
        const target = rng.bool(0.3)
          ? rng.pick([0, 1e16, -1e16, 1e8, -1e8])
          : rng.next() * 2000 - 1000;
        const s = new Spring(initial, { preset, restDelta: 0.5, restSpeed: 2 });
        s.setTarget(target, preset);
        if (rng.bool(0.5)) {
          s.set(s.value, rng.next() * 10000 - 5000);
        }
        for (let step = 0; step < 30; step++) {
          const dt = rng.bool(0.25) ? rng.pick(BOUNDARY_NUMBERS) : 1 / 60;
          s.step(dt);
          assertInvariant(
            Number.isFinite(s.value) && Number.isFinite(s.velocity) && Number.isFinite(s.target),
            `spring-step case=${i} step=${step} dt=${dt}`,
            `non-finite spring state value=${s.value} vel=${s.velocity} target=${s.target}`,
          );
        }
        for (let frame = 0; frame < 600 && !s.isAtRest(); frame++) {
          s.step(1 / 60);
        }
        assertInvariant(
          s.isAtRest(),
          `spring-converge case=${i} init=${initial} target=${target}`,
          `spring did not settle at 60Hz: val=${s.value} target=${s.target} vel=${s.velocity}`,
        );
      }

      for (let i = 0; i < 80; i++) {
        const vt = new VelocityTracker(randomNumber(rng));
        let t = 0;
        for (let j = 0; j < 20; j++) {
          t += rng.bool(0.2) ? randomNumber(rng) : rng.int(50);
          vt.add(randomNumber(rng), randomNumber(rng), t);
          const vel = vt.velocity(rng.bool(0.2) ? randomNumber(rng) : t);
          const disp = vt.displacement(rng.bool(0.2) ? randomNumber(rng) : t);
          assertInvariant(
            Number.isFinite(vel.vx) && Number.isFinite(vel.vy),
            `vt case=${i} sample=${j}`,
            `non-finite velocity ${JSON.stringify(vel)}`,
          );
          assertInvariant(
            Number.isFinite(disp.dx) && Number.isFinite(disp.dy),
            `vt case=${i} sample=${j}`,
            `non-finite displacement ${JSON.stringify(disp)}`,
          );
        }
      }
    });
    expect(totalCases).toBe(600);
  });

  it("keeps computeAutoScrollVelocity finite and bounded across all degenerate geometry and NaN/Infinity inputs", async () => {
    let checked = 0;
    await runSeeded("autoscroll", 0x59a1_0002, (rng) => {
      for (let i = 0; i < 500; i++) {
        checked++;
        const clientX = randomNumber(rng);
        const clientY = randomNumber(rng);
        const rect = {
          left: randomNumber(rng),
          right: randomNumber(rng),
          top: randomNumber(rng),
          bottom: randomNumber(rng),
          height: randomNumber(rng),
        };
        const scrollTop = randomNumber(rng);
        const scrollHeight = randomNumber(rng);
        const clientHeight = randomNumber(rng);
        const speed = computeAutoScrollVelocity(
          clientX,
          clientY,
          rect,
          scrollTop,
          scrollHeight,
          clientHeight,
        );
        const ctx = `case=${i} x=${clientX} y=${clientY} rect=${JSON.stringify(rect)} top=${scrollTop} sh=${scrollHeight} ch=${clientHeight}`;
        assertInvariant(
          Number.isFinite(speed) && Math.abs(speed) <= 540,
          ctx,
          `invalid autoScroll speed=${speed}`,
        );
      }
    });
    expect(checked).toBe(500);
  });
});

describe("escapeAttrValue CSS selector safety fuzz", () => {
  it("never breaks out of a double-quoted CSS attribute selector across adversarial strings", async () => {
    const hostileAtoms = [
      '"',
      "'",
      "\\",
      "\\\\",
      '\\"',
      "\n",
      "\r",
      "\f",
      "\r\n",
      "\0",
      "\t",
      "\x01",
      "\x1f",
      "\x7f",
      "]",
      "[",
      ")",
      "(",
      ";",
      "{",
      "}",
      ":",
      "\\22",
      "\\a ",
      "0",
      "a",
      " ",
      "🚀",
      "👨‍👩‍👧‍👦",
      "日本語",
      'foo"], [data-evil="1',
      "a\\\nb",
    ];

    const host = cssDom.window.document.createElement("div");
    cssDom.window.document.body.appendChild(host);

    let checked = 0;
    try {
      await runSeeded("escapeAttrValue", 0x59a1_0003, (rng) => {
        for (let i = 0; i < 400; i++) {
          checked++;
          const len = 1 + rng.int(12);
          let raw = "";
          for (let j = 0; j < len; j++) raw += rng.pick(hostileAtoms);
          const escaped = escapeAttrValue(raw);
          const selector = `[data-key="${escaped}"]`;
          const ctx = `case=${i} raw=${JSON.stringify(raw)} selector=${JSON.stringify(selector)}`;

          const parsed = tokenizeCssDoubleQuotedString(selector);
          assertInvariant(parsed.ok, ctx, parsed.ok ? "" : `CSS string breakout: ${parsed.reason}`);
          if (parsed.ok) {
            const expectedDecoded = raw.replace(/\0/g, "\ufffd");
            assertInvariant(
              parsed.decoded === expectedDecoded,
              ctx,
              `CSS decode mismatch: actual=${JSON.stringify(parsed.decoded)} expected=${JSON.stringify(expectedDecoded)}`,
            );
          }

          const el = cssDom.window.document.createElement("span");
          el.setAttribute("data-key", raw);
          host.replaceChildren(el);

          let matched: Element | null = null;
          try {
            matched = host.querySelector(selector);
          } catch (err) {
            assertInvariant(false, ctx, `querySelector threw: ${String(err)}`);
          }
          if (!raw.includes("\0")) {
            assertInvariant(matched === el, ctx, `querySelector failed to match exact element`);
          }
        }
      });
    } finally {
      host.remove();
    }
    expect(checked).toBe(400);
  });
});

describe("pointerDrag and axisDrag state-machine fuzz", () => {
  it("fuzzes createPointerDragEngine across pointer/cancel/Escape/lostpointercapture/multi-pointer/re-entrant sequences with zero leaked drag state", async () => {
    vi.useFakeTimers();
    let totalSteps = 0;

    for (const seed of Array.from({ length: 25 }, (_, i) => 0x59a1_1001 + i * 3571)) {
      await runSeeded("pointerDrag", seed, (rng) => {
        DragNodeStub.activeAnimations.clear();
        const win = new EventTarget();
        const doc = Object.assign(new EventTarget(), { hidden: false });
        const frames = new Map<number, FrameRequestCallback>();
        let nextFrame = 1;
        let reducedMotion = rng.bool(0.5);

        vi.stubGlobal("window", {
          addEventListener: win.addEventListener.bind(win),
          removeEventListener: win.removeEventListener.bind(win),
          dispatchEvent: win.dispatchEvent.bind(win),
          matchMedia: () => ({ matches: reducedMotion }),
          getSelection: () => ({
            isCollapsed: true,
            toString: () => "",
            removeAllRanges: () => {},
          }),
        });
        vi.stubGlobal("document", doc);
        vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
          const id = nextFrame++;
          frames.set(id, cb);
          return id;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => {
          frames.delete(id);
        });

        const listEl = new DragNodeStub();
        const lockEl = new DragNodeStub();
        const scrollEl = new DragNodeStub();
        const sourceEl = new DragNodeStub();
        const ghostEl = new DragNodeStub();
        listEl.append(sourceEl);

        let lastPhase: "idle" | "dragging" | "settling" = "idle";
        let reentrantAction: "none" | "cancel" | "dispose" = "none";
        let engineDisposed = false;
        let engineRef: ReturnType<typeof createPointerDragEngine<string, string>> | null = null;
        const getLastPhase = () => lastPhase;
        const isEngineDisposed = () => engineDisposed;

        const engine = createPointerDragEngine<string, string>({
          listEl: listEl as unknown as HTMLElement,
          getScrollEl: () => scrollEl as unknown as HTMLElement,
          getGestureLockEl: () => lockEl as unknown as HTMLElement,
          canStart: () => true,
          touchLongPress: { delayMs: 250, slopPx: 10 },
          resolveDraggable: () => ({
            item: "item-1",
            sourceEl: sourceEl as unknown as HTMLElement,
          }),
          resolveSettleRect: () => ({ left: 10, top: 20, width: 100, height: 40 }),
          hitTest: (_item, p) => (p.y > 100 ? "slot-b" : "slot-a"),
          sameTarget: (a, b) => a === b,
          targetHapticKey: (t) => t,
          onStateChange: (snap) => {
            lastPhase = snap.phase;
            if (snap.phase === "dragging") {
              engineRef?.setGhostEl(ghostEl as unknown as HTMLElement);
            }
          },
          onDrop: () => {
            if (reentrantAction === "cancel") engineRef?.cancelImmediate();
            else if (reentrantAction === "dispose") {
              engineDisposed = true;
              engineRef?.dispose();
            }
          },
        });
        engineRef = engine;

        const firePointer = (
          target: EventTarget,
          type: string,
          x: number,
          y: number,
          extra: Record<string, unknown> = {},
        ) => {
          const ev = Object.assign(new Event(type, { cancelable: true }), {
            clientX: x,
            clientY: y,
            pointerId: 1,
            pointerType: "mouse",
            button: 0,
            isPrimary: true,
            altKey: false,
            ...extra,
          });
          Object.defineProperty(ev, "target", { value: target });
          target.dispatchEvent(ev);
        };

        const flushFrames = () => {
          const batch = Array.from(frames.entries());
          frames.clear();
          for (const [, cb] of batch) cb(performance.now());
        };

        const trace: string[] = [];
        let activePointerId = 1;

        try {
          for (let step = 0; step < 36 && !isEngineDisposed(); step++) {
            totalSteps++;
            const ctx = `seed=${seed} step=${step} phase=${getLastPhase()} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);
            if (roll < 20) {
              activePointerId = rng.pick([1, 2, 3]);
              const isPrimary = rng.bool(0.8);
              const pointerType = rng.bool(0.5) ? "mouse" : "touch";
              trace.push(`down(${activePointerId},${pointerType},p=${isPrimary})`);
              firePointer(listEl, "pointerdown", 50, 50, {
                pointerId: activePointerId,
                isPrimary,
                pointerType,
              });
            } else if (roll < 42) {
              const x = 50 + rng.int(220) - 100;
              const y = 50 + rng.int(260) - 40;
              const pid = rng.bool(0.8) ? activePointerId : activePointerId + 1;
              trace.push(`move(${pid},${x},${y})`);
              firePointer(win, "pointermove", x, y, { pointerId: pid });
            } else if (roll < 54) {
              reentrantAction = rng.bool(0.15) ? "cancel" : "none";
              trace.push(`up(${activePointerId},re=${reentrantAction})`);
              firePointer(win, "pointerup", 80, 140, { pointerId: activePointerId });
              reentrantAction = "none";
            } else if (roll < 64) {
              trace.push(`cancel(${activePointerId})`);
              firePointer(win, "pointercancel", 80, 140, { pointerId: activePointerId });
            } else if (roll < 72) {
              trace.push("esc");
              win.dispatchEvent(
                Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }),
              );
            } else if (roll < 78) {
              trace.push("lostCapture");
              firePointer(listEl, "lostpointercapture", 80, 140, { pointerId: activePointerId });
            } else if (roll < 84) {
              trace.push("blurOrHide");
              if (rng.bool(0.5)) {
                win.dispatchEvent(new Event("blur"));
              } else {
                doc.hidden = !doc.hidden;
                doc.dispatchEvent(new Event("visibilitychange"));
              }
            } else if (roll < 92) {
              trace.push("tick");
              vi.advanceTimersByTime(rng.pick([16, 120, 260]));
              flushFrames();
            } else {
              trace.push("finishAnim");
              reducedMotion = rng.bool(0.5);
              for (const anim of Array.from(DragNodeStub.activeAnimations)) anim.finish();
            }

            if (getLastPhase() !== "dragging") {
              assertInvariant(
                listEl.dataset.dragging === undefined && lockEl.dataset.gestureLock === undefined,
                ctx,
                `drag attributes leaked while phase=${getLastPhase()}`,
              );
            }
          }
        } finally {
          engine.dispose();
        }

        const finalCtx = `seed=${seed} final`;
        assertInvariant(
          getLastPhase() === "idle",
          finalCtx,
          `phase=${getLastPhase()} after dispose`,
        );
        assertInvariant(
          listEl.dataset.dragging === undefined && lockEl.dataset.gestureLock === undefined,
          finalCtx,
          `drag attributes leaked after dispose`,
        );
        assertInvariant(
          listEl.capturedPointer === null,
          finalCtx,
          `pointer capture leaked: ${listEl.capturedPointer}`,
        );
        assertInvariant(
          DragNodeStub.activeAnimations.size === 0,
          finalCtx,
          `active WAAPI animations leaked: ${DragNodeStub.activeAnimations.size}`,
        );
        assertInvariant(frames.size === 0, finalCtx, `pending rAFs leaked: ${frames.size}`);
      });
    }
    expect(totalSteps).toBeGreaterThan(0);
  });

  it("fuzzes bindAxisDrag across pointer/cancel/blur/lostpointercapture/multi-pointer/stop sequences with zero leaked state", async () => {
    vi.useFakeTimers();
    let totalSteps = 0;
    const axisSeeds = [
      ...Array.from({ length: 25 }, (_, i) => 0x59a1_2001 + i * 4093),
      0x59a1_3a1e,
    ];

    for (const seed of axisSeeds) {
      await runSeeded("axisDrag", seed, (rng) => {
        DragNodeStub.activeAnimations.clear();
        FakeMutationObserver.active.clear();
        const win = new EventTarget();
        const doc = Object.assign(new EventTarget(), { hidden: false });
        const frames = new Map<number, FrameRequestCallback>();
        let nextFrame = 1;
        let reducedMotion = rng.bool(0.4);

        vi.stubGlobal("window", {
          addEventListener: win.addEventListener.bind(win),
          removeEventListener: win.removeEventListener.bind(win),
          dispatchEvent: win.dispatchEvent.bind(win),
          matchMedia: () => ({ matches: reducedMotion }),
          getSelection: () => null,
          getComputedStyle: () => ({
            transform: "none",
            opacity: "1",
            overflowX: "visible",
            overflowY: "visible",
          }),
        });
        vi.stubGlobal("document", doc);
        vi.stubGlobal("HTMLElement", DragNodeStub);
        vi.stubGlobal("MutationObserver", FakeMutationObserver);
        vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
          const id = nextFrame++;
          frames.set(id, cb);
          return id;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => {
          frames.delete(id);
        });

        const hostEl = new DragNodeStub();
        const panelEl = new DragNodeStub();
        const scrimEl = new DragNodeStub();
        hostEl.append(panelEl, scrimEl);

        let controlRef: ReturnType<typeof bindAxisDrag> | null = null;
        let stopInComplete = false;

        const makeDrag = (): AxisDrag => ({
          axis: "x",
          direction: 1,
          lockRatio: 1.2,
          scrollBoundary: hostEl as unknown as HTMLElement,
          start: () => -300,
          applied: (pos) => Math.max(-300, Math.min(0, pos)),
          scrimAt: (pos) => Math.max(0, Math.min(1, (pos + 300) / 300)),
          restingAt: () => -300,
          render: (pos) => {
            panelEl.style.transform = `translate3d(${pos.toFixed(1)}px, 0, 0)`;
          },
          completeAt: () => 0,
          cancelAt: () => -300,
          shouldComplete: (pos, vel) => pos > -150 || vel > 400,
          onComplete: () => {
            if (stopInComplete) controlRef?.stop();
          },
        });

        const control = bindAxisDrag({
          hostEl: hostEl as unknown as HTMLElement,
          panelEl: panelEl as unknown as HTMLElement,
          getScrimEl: () => scrimEl as unknown as HTMLElement,
          begin: () => makeDrag(),
          guardTouchMove: true,
        });
        controlRef = control;

        const firePointer = (
          target: EventTarget,
          type: string,
          x: number,
          y: number,
          extra: Record<string, unknown> = {},
        ) => {
          const ev = Object.assign(new Event(type, { cancelable: true }), {
            clientX: x,
            clientY: y,
            pointerId: 1,
            pointerType: "touch",
            button: 0,
            isPrimary: true,
            ...extra,
          });
          Object.defineProperty(ev, "target", { value: target });
          target.dispatchEvent(ev);
        };

        const flushFrames = () => {
          const batch = Array.from(frames.entries());
          frames.clear();
          for (const [, cb] of batch) cb(performance.now());
        };

        let activePid = 1;
        const assertNotHolding = (stepCtx: string) => {
          assertInvariant(
            !control.isHolding(),
            stepCtx,
            "axisDrag remained holding after cancel/stop",
          );
          assertInvariant(
            panelEl.dataset.swiping === undefined,
            stepCtx,
            "panelEl.dataset.swiping leaked after cancel/stop",
          );
          assertInvariant(
            hostEl.capturedPointer === null,
            stepCtx,
            `pointer capture leaked (${hostEl.capturedPointer}) after cancel/stop`,
          );
        };

        try {
          for (let step = 0; step < 36; step++) {
            totalSteps++;
            const stepCtx = `seed=${seed} axisStep=${step}`;
            const roll = rng.int(100);
            if (roll < 22) {
              const nextPid = rng.pick([1, 2, 3]);
              const isPrimary = rng.bool(0.8);
              firePointer(hostEl, "pointerdown", 40, 200, {
                pointerId: nextPid,
                isPrimary,
              });
              if (hostEl.capturedPointer !== null) {
                activePid = hostEl.capturedPointer;
              } else if (isPrimary || !control.isHolding()) {
                activePid = nextPid;
              }
            } else if (roll < 46) {
              const x = 40 + rng.int(260) - 40;
              const y = 200 + rng.int(120) - 60;
              firePointer(win, "pointermove", x, y, {
                pointerId: rng.bool(0.8) ? activePid : activePid + 1,
              });
            } else if (roll < 60) {
              const endPid = hostEl.capturedPointer ?? activePid;
              stopInComplete = rng.bool(0.2);
              firePointer(win, "pointerup", 220, 200, { pointerId: endPid });
              stopInComplete = false;
              assertNotHolding(`${stepCtx} pointerup`);
            } else if (roll < 70) {
              const cancelPid = rng.bool(0.8)
                ? (hostEl.capturedPointer ?? activePid)
                : activePid + 10;
              const matchesCaptured =
                hostEl.capturedPointer === null || cancelPid === hostEl.capturedPointer;
              firePointer(win, "pointercancel", 120, 200, { pointerId: cancelPid });
              if (matchesCaptured) assertNotHolding(`${stepCtx} pointercancel`);
            } else if (roll < 78) {
              const lostPid = hostEl.capturedPointer ?? activePid;
              firePointer(hostEl, "lostpointercapture", 120, 200, { pointerId: lostPid });
              assertNotHolding(`${stepCtx} lostpointercapture`);
            } else if (roll < 84) {
              if (rng.bool(0.5)) {
                win.dispatchEvent(new Event("blur"));
                assertNotHolding(`${stepCtx} blur`);
              } else {
                doc.hidden = !doc.hidden;
                doc.dispatchEvent(new Event("visibilitychange"));
                if (doc.hidden) assertNotHolding(`${stepCtx} hidden`);
              }
            } else if (roll < 92) {
              vi.advanceTimersByTime(16);
              flushFrames();
            } else {
              reducedMotion = rng.bool(0.4);
              if (rng.bool(0.5)) {
                control.stop();
                assertNotHolding(`${stepCtx} stop`);
                assertInvariant(
                  !control.isFlying(),
                  `${stepCtx} stop`,
                  "still flying after stop()",
                );
              } else {
                for (const anim of Array.from(DragNodeStub.activeAnimations)) anim.finish();
              }
            }
          }
        } finally {
          control.stop();
          control.dispose();
        }

        const finalCtx = `seed=${seed} axisFinal`;
        assertNotHolding(finalCtx);
        assertInvariant(!control.isFlying(), finalCtx, "axisDrag still flying after stop+dispose");
        assertInvariant(
          panelEl.dataset.gliding === undefined,
          finalCtx,
          `panel dataset leaked: ${JSON.stringify(panelEl.dataset)}`,
        );
        assertInvariant(
          DragNodeStub.activeAnimations.size === 0,
          finalCtx,
          `leaked ${DragNodeStub.activeAnimations.size} active WAAPI animations`,
        );
        assertInvariant(
          FakeMutationObserver.active.size === 0,
          finalCtx,
          `leaked ${FakeMutationObserver.active.size} MutationObservers`,
        );
        assertInvariant(frames.size === 0, finalCtx, `leaked ${frames.size} pending rAFs`);
      });
    }
    expect(totalSteps).toBe(axisSeeds.length * 36);
  });

  it("pins regressions for NaN spring/autoscroll, newline CSS selector breakout, and re-entrant drag disposal", () => {
    expect(evaluateSpring(SPRING_UI, 100, 0, Number.POSITIVE_INFINITY)).toEqual([0, 0]);
    expect(evaluateSpring(SPRING_UI, 100, 0, Number.NaN)).toEqual([0, 0]);
    expect(evaluateSpring(SPRING_UI, 100, 0, -1e6)).toEqual([100, 0]);
    const [ox, ov] = evaluateSpring({ stiffness: 1, damping: 2e9, mass: 1 }, 100, 0, 1);
    expect(Number.isFinite(ox) && Number.isFinite(ov)).toBe(true);
    expect(Math.abs(ox)).toBeLessThanOrEqual(100);

    const largeTarget = new Spring(0);
    largeTarget.setTarget(1e16);
    for (let i = 0; i < 600 && !largeTarget.isAtRest(); i++) {
      largeTarget.step(1 / 60);
    }
    expect(largeTarget.isAtRest()).toBe(true);
    expect(largeTarget.value).toBe(1e16);
    expect(largeTarget.velocity).toBe(0);

    const retargeted = new Spring(0);
    retargeted.setTarget(1e16);
    retargeted.setTarget(1);
    for (let i = 0; i < 600 && !retargeted.isAtRest(); i++) {
      retargeted.step(1 / 60);
    }
    expect(retargeted.isAtRest()).toBe(true);
    expect(retargeted.value).toBe(1);
    expect(retargeted.velocity).toBe(0);

    const restingRetarget = new Spring(100);
    restingRetarget.setTarget(1e20);
    restingRetarget.setTarget(100);
    expect(restingRetarget.isAtRest()).toBe(true);
    restingRetarget.step(1 / 60);
    expect([restingRetarget.value, restingRetarget.velocity, restingRetarget.isAtRest()]).toEqual([
      100,
      0,
      true,
    ]);

    expect(
      computeAutoScrollVelocity(
        Number.NaN,
        45,
        { left: 0, right: 320, top: 40, bottom: 340, height: 300 },
        120,
        900,
        300,
      ),
    ).toBe(0);

    const escaped = escapeAttrValue('a\nb\rc\fd\0e"f\\g');
    expect(escaped).toBe('a\\a b\\d c\\c d\\0 e\\"f\\\\g');
    const parsed = tokenizeCssDoubleQuotedString(`[data-key="${escaped}"]`);
    expect(parsed).toEqual({ ok: true, decoded: 'a\nb\rc\fd\ufffde"f\\g' });

    vi.useFakeTimers();
    DragNodeStub.activeAnimations.clear();
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("window", {
      addEventListener: win.addEventListener.bind(win),
      removeEventListener: win.removeEventListener.bind(win),
      dispatchEvent: win.dispatchEvent.bind(win),
      matchMedia: () => ({ matches: false }),
      getSelection: () => ({ isCollapsed: true, toString: () => "", removeAllRanges: () => {} }),
    });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});

    const listEl = new DragNodeStub();
    const sourceEl = new DragNodeStub();
    const ghostEl = new DragNodeStub();
    listEl.append(sourceEl);
    const phases: string[] = [];
    let engineRef: ReturnType<typeof createPointerDragEngine<string, string>> | null = null;
    const engine = createPointerDragEngine<string, string>({
      listEl: listEl as unknown as HTMLElement,
      canStart: () => true,
      resolveDraggable: () => ({ item: "a", sourceEl: sourceEl as unknown as HTMLElement }),
      resolveSettleRect: () => ({ left: 0, top: 0, width: 100, height: 40 }),
      hitTest: () => "slot-1",
      sameTarget: (a, b) => a === b,
      targetHapticKey: (t) => t,
      onStateChange: (s) => {
        phases.push(s.phase);
        if (s.phase === "dragging") engineRef?.setGhostEl(ghostEl as unknown as HTMLElement);
      },
      onDrop: () => {
        engineRef?.dispose();
      },
    });
    engineRef = engine;
    const down = Object.assign(new Event("pointerdown"), {
      clientX: 10,
      clientY: 10,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
    });
    Object.defineProperty(down, "target", { value: sourceEl });
    listEl.dispatchEvent(down);
    const move = Object.assign(new Event("pointermove"), {
      clientX: 10,
      clientY: 10 + MOUSE_DRAG_THRESHOLD_PX + 2,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
    });
    win.dispatchEvent(move);
    const up = Object.assign(new Event("pointerup"), {
      clientX: 10,
      clientY: 40,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
    });
    win.dispatchEvent(up);
    expect(phases.at(-1)).toBe("idle");
    expect(DragNodeStub.activeAnimations.size).toBe(0);

    vi.stubGlobal("HTMLElement", DragNodeStub);
    vi.stubGlobal("MutationObserver", FakeMutationObserver);
    for (const action of ["stop", "dispose"] as const) {
      const axisHost = new DragNodeStub();
      const axisPanel = new DragNodeStub();
      axisHost.append(axisPanel);
      const axisCtrl = bindAxisDrag({
        hostEl: axisHost as unknown as HTMLElement,
        panelEl: axisPanel as unknown as HTMLElement,
        getScrimEl: () => undefined,
        begin: () => ({
          axis: "x",
          direction: 1,
          lockRatio: 1.2,
          scrollBoundary: axisHost as unknown as HTMLElement,
          start: () => -300,
          applied: (p) => p,
          scrimAt: () => 1,
          restingAt: () => -300,
          render: () => {},
          completeAt: () => 0,
          cancelAt: () => -300,
          shouldComplete: () => false,
          onComplete: () => {},
        }),
      });
      const pd = Object.assign(new Event("pointerdown"), {
        clientX: 40,
        clientY: 200,
        pointerId: 7,
        pointerType: "touch",
        button: 0,
        isPrimary: true,
      });
      Object.defineProperty(pd, "target", { value: axisHost });
      axisHost.dispatchEvent(pd);
      const pm = Object.assign(new Event("pointermove"), {
        clientX: 120,
        clientY: 200,
        pointerId: 7,
        pointerType: "touch",
        button: 0,
        isPrimary: true,
      });
      win.dispatchEvent(pm);
      expect(axisCtrl.isHolding()).toBe(true);
      expect(axisHost.capturedPointer).toBe(7);
      if (action === "stop") axisCtrl.stop();
      else axisCtrl.dispose();
      expect(axisCtrl.isHolding()).toBe(false);
      expect(axisHost.capturedPointer).toBeNull();
      axisCtrl.dispose();
    }
  });
});
