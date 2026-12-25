import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAnimatable } from "../../test/waapi";
import { captureRects, createFlipController, playFlip, rowLeavesScrollport } from "./flip";

class FakeRow extends FakeAnimatable {
  style = { transform: "" };
  reads = 0;
  key: string;
  top: number;
  constructor(key: string, top: number, transform = "") {
    super();
    this.key = key;
    this.top = top;
    this.style.transform = transform;
    rows.add(this);
  }
  getAttribute(n: string) {
    return n === "data-flip-key" ? this.key : null;
  }
  shown() {
    return this.live("transform") ?? this.style.transform;
  }
  getBoundingClientRect() {
    this.reads++;
    const m = /^translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\)/.exec(this.shown());
    return {
      left: m ? Number(m[1]) : 0,
      top: this.top + (m ? Number(m[2]) : 0),
      width: 200,
      height: 40,
    };
  }
}
let rows = new Set<FakeRow>();
function makeList(keys: string[]) {
  let list = keys.map((k, i) => new FakeRow(k, i * 48));
  const owned = [...list];
  const container = {
    querySelectorAll: (s: string) => (s === "[data-flip-key]" ? list : []),
  } as unknown as HTMLElement;
  const reorder = (next: string[], extra: FakeRow[] = []) => {
    owned.push(...extra);
    const all = [...list, ...extra];
    list = next.map((k, i) => {
      const r = all.find((x) => x.key === k)!;
      r.top = i * 48;
      return r;
    });
  };
  return {
    container,
    reorder,
    row: (k: string) => owned.find((x) => x.key === k)!,
    top: (k: string) => owned.find((x) => x.key === k)!.getBoundingClientRect().top,
  };
}
const running = () => [...rows].flatMap((r) => [...r.running]);
const flush = (ms = 1000 / 60) => {
  for (const a of running()) a.seek((a.currentTime ?? 0) + ms);
};
const settle = () => {
  for (const a of running()) a.finish();
};
const motion = { reducedMotion: () => false };

beforeEach(() => {
  rows = new Set();
});
afterEach(() => vi.unstubAllGlobals());

describe("flip", () => {
  it("captures visible keyed rows, inverts displaced rows without layout thrash, and settles/cancels restoring prior transforms", () => {
    const list = makeList(["a", "b", "c"]);
    list.row("a").style.transform = "scale(1)";
    const hidden = new FakeRow("h", 0);
    hidden.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
    expect([
      ...captureRects({
        querySelectorAll: () => [list.row("a"), list.row("b"), hidden],
      } as unknown as HTMLElement).keys(),
    ]).toEqual(["a", "b"]);

    const before = captureRects(list.container);
    const fresh = new FakeRow("n", 0);
    list.reorder(["n", "c", "a", "b"], [fresh]);
    const handle = playFlip(list.container, before, motion);
    expect([fresh.shown(), list.row("a").shown(), list.row("b").shown()]).toEqual([
      "",
      "translate3d(0px, -96px, 0) scale(1)",
      "translate3d(0px, -96px, 0)",
    ]);
    expect(handle.isActive()).toBe(true);
    settle();
    expect([
      list.row("a").shown(),
      list.row("b").shown(),
      handle.isActive(),
      running().length,
    ]).toEqual(["scale(1)", "", false, 0]);
  });

  it("composes mid-flight reorders without jump, retires removed rows/stale onRest, and snaps under reduced motion", () => {
    const list = makeList(["a", "b", "c", "d"]);
    let before = captureRects(list.container);
    list.reorder(["d", "a", "b", "c"]);
    const staleRest = vi.fn();
    const first = playFlip(list.container, before, { ...motion, onRest: staleRest });
    flush();
    flush();
    const liveD = list.top("d");
    before = captureRects(list.container);
    list.reorder(["a", "b", "c"]);
    const second = playFlip(list.container, before, motion);
    expect([first.isActive(), second.isActive(), list.row("d").shown()]).toEqual([false, true, ""]);
    second.cancel();
    expect([staleRest.mock.calls.length, running().length, liveD > 0]).toEqual([0, 0, true]);

    const onRest = vi.fn();
    const redBefore = captureRects(list.container);
    list.reorder(["b", "a", "c"]);
    const red = playFlip(list.container, redBefore, { reducedMotion: () => true, onRest });
    expect([red.isActive(), onRest.mock.calls.length]).toEqual([false, 1]);
  });

  it("runs sync/deferred flip controller and checks destination geometry in rowLeavesScrollport", () => {
    const list = makeList(["a", "b", "c"]);
    const flip = createFlipController(motion);
    expect(flip.run(list.container, () => (list.reorder(["c", "a", "b"]), "ok"))).toBe("ok");
    expect(flip.isActive()).toBe(true);
    flip.cancel();

    expect(flip.capture(list.container)).toBe(true);
    flip.clearPending();
    expect(flip.commit(list.container)).toBe(false);

    const scrollport = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100, bottom: 100 }),
    } as unknown as HTMLElement;
    const withBottom = (r: FakeRow) => {
      const orig = r.getBoundingClientRect.bind(r);
      r.getBoundingClientRect = () => {
        const rect = orig();
        return { ...rect, bottom: rect.top + rect.height };
      };
    };
    for (const k of ["a", "b", "c"]) withBottom(list.row(k));
    expect([
      rowLeavesScrollport(scrollport, list.row("b") as unknown as HTMLElement),
      rowLeavesScrollport(scrollport, list.row("c") as unknown as HTMLElement),
    ]).toEqual([true, false]);
  });
});
