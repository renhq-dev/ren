import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable } from "../../test/waapi";
import { FLIP_KEY } from "../motion/flip";
import { createQueueDeckMotion, PEEK_POSES } from "./queueDeckMotion";
import { must } from "../../test/assert";

interface FakeStyle {
  left: string;
  top: string;
  width: string;
  height: string;
  props: Map<string, string>;
  setProperty(n: string, v: string): void;
  removeProperty(n: string): string;
}
interface FakeCard extends FakeAnimatable {
  id: string;
  attrs: Map<string, string>;
  classes: Set<string>;
  children: Array<FakeAnimatable & { style: FakeStyle }>;
  layoutLeft: number;
  layoutTop: number;
  offsetWidth: number;
  offsetHeight: number;
  inert: boolean;
  removed: boolean;
  style: FakeStyle;
  classList: { add(n: string): void; has(n: string): boolean };
  getAttribute(n: string): string | null;
  setAttribute(n: string, v: string): void;
  removeAttribute(n: string): void;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  ownerDocument: { importNode: () => FakeCard };
  remove(): void;
}
const TRANSFORM_RE = /translate3d\([^,]+,\s*(-?[\d.]+)px,\s*0\)\s*scale\((-?[\d.]+)\)/;
const makeStyle = (): FakeStyle => {
  const props = new Map<string, string>();
  return {
    left: "",
    top: "",
    width: "",
    height: "",
    props,
    setProperty: (n, v) => void props.set(n, v),
    removeProperty: (n) => {
      const p = props.get(n) ?? "";
      props.delete(n);
      return p;
    },
  };
};
function makeCard(id: string, top: number, peek: 0 | 1 | 2 = 0): FakeCard {
  const animatable = new FakeAnimatable();
  const attrs = new Map<string, string>([[FLIP_KEY, id]]);
  if (peek > 0) attrs.set("data-peek", String(peek));
  const classes = new Set<string>(["card"]);
  const children = [0, 1, 2].map(() => Object.assign(new FakeAnimatable(), { style: makeStyle() }));
  const card: FakeCard = Object.assign(animatable, {
    id,
    attrs,
    classes,
    children,
    layoutLeft: 22,
    layoutTop: top,
    offsetWidth: 500,
    offsetHeight: 40,
    inert: false,
    removed: false,
    style: makeStyle(),
    classList: { add: (n: string) => void classes.add(n), has: (n: string) => classes.has(n) },
    getAttribute: (n: string) => attrs.get(n) ?? null,
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    removeAttribute: (n: string) => void attrs.delete(n),
    getBoundingClientRect() {
      const live = animatable.live("transform");
      const m = live ? TRANSFORM_RE.exec(live) : null;
      const p = attrs.get("data-peek");
      const { y, scale } = m
        ? { y: Number(m[1]), scale: Number(m[2]) }
        : p === "1"
          ? PEEK_POSES[1]
          : p === "2"
            ? PEEK_POSES[2]
            : { y: 0, scale: 1 };
      const cx = card.layoutLeft + card.offsetWidth / 2;
      const cy = card.layoutTop + card.offsetHeight / 2 + y;
      return {
        left: cx - (card.offsetWidth * scale) / 2,
        top: cy - (card.offsetHeight * scale) / 2,
        width: card.offsetWidth * scale,
        height: card.offsetHeight * scale,
      };
    },
    ownerDocument: {
      importNode() {
        const c = makeCard(card.id, card.layoutTop, 0);
        c.attrs.clear();
        for (const [k, v] of card.attrs) c.attrs.set(k, v);
        c.classes.clear();
        for (const cl of card.classes) c.classes.add(cl);
        return c;
      },
    },
    remove() {
      card.removed = true;
    },
  });
  return card;
}
function makeHarness(zoneTop = 600) {
  let cards: FakeCard[] = [];
  const ghosts: FakeCard[] = [];
  const zoneState = { top: zoneTop, left: 22, width: 500, height: 40 };
  const listState = { top: zoneTop, left: 22, width: 500, height: 226 };
  const zoneEl = { getBoundingClientRect: () => ({ ...zoneState }) } as unknown as HTMLElement;
  const listEl = {
    getBoundingClientRect: () => ({
      ...listState,
      bottom: listState.top + listState.height,
      right: listState.left + listState.width,
    }),
    querySelectorAll: (s: string) =>
      s === `[${FLIP_KEY}]` ? cards.filter((c) => c.attrs.has(FLIP_KEY)) : [],
  } as unknown as HTMLElement;
  const ghostLayerEl = {
    appendChild: (n: FakeCard) => (ghosts.push(n), n),
  } as unknown as HTMLElement;
  return {
    zoneEl,
    listEl,
    ghostLayerEl,
    zoneState,
    listState,
    ghosts,
    setCards: (next: FakeCard[]) => {
      cards = next;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("createQueueDeckMotion", () => {
  it("enters on WAAPI, detaches inert exit ghosts with directional motion, and cleans up on finish", () => {
    vi.stubGlobal("HTMLElement", FakeAnimatable);
    const h = makeHarness(652);
    const onGhosts = vi.fn();
    const onRest = vi.fn();
    const motion = createQueueDeckMotion({
      reducedMotion: () => false,
      onGhostsChange: onGhosts,
      onRest,
    });
    const a = makeCard("a", 652, 0);
    h.setCards([a]);
    motion.commit({
      zoneEl: h.zoneEl,
      listEl: h.listEl,
      ghostLayerEl: h.ghostLayerEl,
      enteredIds: new Set(["a"]),
      exited: [],
      animateEnter: true,
      fanOutFromDeck: false,
      ghostClass: "ghost",
    });
    expect(motion.isRunning()).toBe(true);
    must(a.animations[0]).finish();
    expect([motion.isRunning(), a.running.size]).toEqual([false, 0]);

    motion.capture(h.zoneEl, h.listEl);
    h.setCards([]);
    h.zoneState.top = 700;
    motion.commit({
      zoneEl: h.zoneEl,
      listEl: h.listEl,
      ghostLayerEl: h.ghostLayerEl,
      enteredIds: new Set(),
      exited: [{ id: "a", exit: "launch" }],
      animateEnter: true,
      fanOutFromDeck: false,
      ghostClass: "ghost",
    });
    const ghost = h.ghosts[0];
    expect([
      must(ghost).inert,
      must(ghost).getAttribute(FLIP_KEY),
      onGhosts.mock.calls.at(-1)?.[0],
    ]).toEqual([true, null, 1]);
    must(must(ghost).animations[0]).finish();
    expect([must(ghost).removed, motion.ghostCount(), onRest.mock.calls.length]).toEqual([
      true,
      0,
      2,
    ]);
  });

  it("cancels live flights cleanly, skips offscreen clipped cards, and disables animations under reduced motion", () => {
    const h = makeHarness(400);
    h.listState.height = 120;
    const motion = createQueueDeckMotion({ reducedMotion: () => false });
    const off = makeCard("off", 340, 0);
    const vis = makeCard("vis", 410, 0);
    h.setCards([off, vis]);
    motion.capture(h.zoneEl, h.listEl, true);
    expect([motion.hasCapturedCard("off"), motion.hasCapturedCard("vis")]).toEqual([false, true]);
    h.setCards([vis]);
    motion.commit({
      zoneEl: h.zoneEl,
      listEl: h.listEl,
      ghostLayerEl: h.ghostLayerEl,
      enteredIds: new Set(),
      exited: [{ id: "off", exit: "launch" }],
      animateEnter: true,
      fanOutFromDeck: false,
      ghostClass: "ghost",
    });
    expect(h.ghosts).toHaveLength(0);

    motion.reset();
    const reduced = createQueueDeckMotion({ reducedMotion: () => true });
    expect(reduced.capture(h.zoneEl, h.listEl)).toBe(false);
    reduced.commit({
      zoneEl: h.zoneEl,
      listEl: h.listEl,
      ghostLayerEl: h.ghostLayerEl,
      enteredIds: new Set(["vis"]),
      exited: [{ id: "off", exit: "launch" }],
      animateEnter: true,
      fanOutFromDeck: false,
      ghostClass: "ghost",
    });
    expect([reduced.isRunning(), reduced.ghostCount(), vis.animations.length]).toEqual([
      false,
      0,
      0,
    ]);
  });
});
