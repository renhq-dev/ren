import { afterEach, describe, expect, it, vi } from "vitest";
import { renderMarkdownBlocks } from "./markdown";
import {
  burstDelayMs,
  createBlockPatcher,
  FADE_MS,
  planFade,
  resolveMarkdownStreamed,
  UNWRAP_DELAY_MS,
  type FadePlan,
} from "./streamFade";
import { must } from "../../test/assert";

interface Jsdom {
  window: Window & typeof globalThis;
}
const { JSDOM } = (await import("jsdom")) as { JSDOM: new (html: string) => Jsdom };

function createRenderer() {
  let shown = "";
  let batches: FadePlan["batches"] = [];
  return (text: string, now: number, hydrating = false) => {
    const plan = planFade(shown, text, hydrating, batches, now);
    shown = text;
    batches = plan.batches;
    const starting = (from: number, to = Infinity) =>
      [...text.matchAll(/\S+/g)].filter((m) => m.index >= from && m.index < to).map((m) => m[0]);
    return {
      fading: starting(plan.fresh),
      stillFading: starting(plan.wrapFrom, plan.fresh),
      batches,
    };
  };
}

describe("streamFade", () => {
  it("fades only appended words, skips rewrites/shrinks/hydration, and tracks 1080ms batch expiry", () => {
    const render = createRenderer();
    expect(render("say hello\n", 0).fading).toEqual(["say", "hello"]);
    expect(render("say hello again\n", 600)).toMatchObject({
      fading: ["again"],
      stillFading: ["say", "hello"],
    });
    expect(render("say hello again\n", 600).fading).toEqual([]);
    expect(render("say bold\n", 700)).toEqual({ fading: [], stillFading: [], batches: [] });
    expect(render("say bold more\n", 800, true)).toEqual({
      fading: [],
      stillFading: [],
      batches: [],
    });
    expect(render("say bold more next\n", 900).fading).toEqual(["next"]);

    const batches = [{ from: 0, at: 0 }];
    expect(planFade("one\n", "one\n", false, batches, FADE_MS).batches).toEqual(batches);
    expect(planFade("one\n", "one\n", false, batches, FADE_MS + 0.1).batches).toEqual([]);
    expect(planFade("hello wor\n", "hello world again\n", false, [], 1000)).toEqual({
      fresh: 11,
      wrapFrom: 11,
      batches: [{ from: 11, at: 1000 }],
    });
  });

  it("handles hidden title link-def re-renders, burst stagger caps, and resolveMarkdownStreamed gating", () => {
    const render = createRenderer();
    const textOf = (md: string) =>
      renderMarkdownBlocks(md)
        .map((h) => h.replace(/^<title>.*?<\/title>\s*/s, "").replace(/<[^>]+>/g, ""))
        .join("");
    const msg = "Intro\n\n<title>Example </title>\n\nExample";
    expect(render(textOf(msg), 0).fading).toEqual(["Intro", "Example"]);
    expect(render(textOf(`${msg}\n\n[x]: https://a`), 2000).fading).toEqual([]);

    expect([0, 1, 2].map((i) => burstDelayMs(i, 3))).toEqual([0, 0, 0]);
    expect(burstDelayMs(39, 40)).toBe(240);
    expect([
      resolveMarkdownStreamed(false, true, true, true),
      resolveMarkdownStreamed(false, false, false, true),
      resolveMarkdownStreamed(true, false, false, false),
    ]).toEqual([false, true, true]);
  });
});

describe("createBlockPatcher", () => {
  let dom: Jsdom | null = null;
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    dom?.window.close();
    dom = null;
  });

  function mountDom() {
    dom = new JSDOM("<!DOCTYPE html><html><body><div id='root'></div></body></html>");
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("NodeFilter", dom.window.NodeFilter);
    vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
    vi.stubGlobal("SVGElement", dom.window.SVGElement);
    vi.stubGlobal("Text", dom.window.Text);
    return dom.window.document.getElementById("root")!;
  }

  it("skips wrapping hydrated blocks and omits delay for <=3 words", () => {
    const root = mountDom();
    const walkerSpy = vi.spyOn(dom!.window.document, "createTreeWalker");
    const patch = createBlockPatcher(root, "block", "fade");
    patch(["<p>Settled block</p>\n"], true);
    expect([walkerSpy.mock.calls.length, root.querySelectorAll("[data-word]").length]).toEqual([
      0, 0,
    ]);

    patch(["<p>Settled block</p>\n", "<p>One two three</p>"], false);
    const spans = Array.from(root.querySelectorAll<HTMLSpanElement>("span.fade[data-word]"));
    expect(spans.map((s) => s.textContent)).toEqual(["One two three"]);
    expect(spans[0]?.style.animationDelay).toBe("");
    patch.dispose();
  });

  it("reveals a large burst in staggered runs and reuses them on the next append", () => {
    const root = mountDom();
    const patch = createBlockPatcher(root, "block", "fade");
    const words = Array.from({ length: 152 }, (_, i) => `w${i}`).join("  ");
    patch([`<p>${words}</p>`], false, true);
    const runs = Array.from(root.querySelectorAll<HTMLElement>("span.fade[data-word]"));
    const delays = runs.map((run) => parseInt(run.style.animationDelay || "0", 10));
    expect(delays.length).toBeGreaterThanOrEqual(8);
    expect(delays.length).toBeLessThanOrEqual(10);
    expect(delays[0]).toBe(0);
    expect(delays.at(-1)).toBe(240);
    expect(delays.every((delay, i) => !i || delay > delays[i - 1]!)).toBe(true);
    expect(runs.map((run) => run.textContent).join("  ")).toBe(words);
    patch([`<p>${words} more</p>`], false, true);
    expect(root.textContent).toBe(`${words} more`);
    const updated = root.querySelectorAll("span[data-word]");
    expect(updated.length).toBe(runs.length + 1);
    runs.forEach((run, i) => expect(updated[i]).toBe(run));
    patch.dispose();
  });

  it("fades inline code/file-link chips atomically, skips pre>code, and animates inserted li/blockquote/hr/tr chrome once", () => {
    const root = mountDom();
    const patch = createBlockPatcher(root, "block", "fade", "chrome");
    patch(
      [
        '<p>Use <code>npm test</code> and <button type="button" class="ren-file-link"><code>a.ts</code></button> now</p>',
      ],
      false,
    );
    const code = root.querySelector<HTMLElement>("p > code")!;
    const file = root.querySelector<HTMLButtonElement>("button.ren-file-link")!;
    expect([
      code.classList.contains("fade"),
      file.classList.contains("fade"),
      code.querySelectorAll("[data-word]").length,
    ]).toEqual([true, true, 0]);
    patch(
      [
        '<p>Use <code>npm test</code> and <button type="button" class="ren-file-link"><code>a.ts</code></button> now please</p>',
      ],
      false,
    );
    expect([
      root.querySelector("p > code") === code,
      root.querySelector("button.ren-file-link") === file,
    ]).toEqual([true, true]);

    const pre = dom!.window.document.createElement("div");
    const prePatch = createBlockPatcher(pre, "block", "fade", "chrome");
    prePatch(["<pre><code>alpha beta</code></pre>"], false);
    expect(pre.querySelector("pre > code")!.classList.contains("fade")).toBe(false);

    const list = dom!.window.document.createElement("div");
    const listPatch = createBlockPatcher(list, "block", "fade", "chrome");
    listPatch(renderMarkdownBlocks("- one\n- two"), false);
    const firstItems = Array.from(list.querySelectorAll("li"));
    listPatch(renderMarkdownBlocks("- one\n- two\n\n- three"), false);
    const looseItems = Array.from(list.querySelectorAll("li"));
    expect([
      looseItems[0] === firstItems[0],
      must(looseItems[2]).classList.contains("chrome"),
    ]).toEqual([true, true]);
    patch.dispose();
    prePatch.dispose();
    listPatch.dispose();
  });

  it("staggers one burst across blocks and counts a nested file chip once", () => {
    const root = mountDom();
    const patch = createBlockPatcher(root, "block", "fade");
    const first = '<p>Try <button class="ren-file-link"><code>a b</code></button></p>\n';
    patch([first, "<p>then continue</p>"], false, true);
    const runs = Array.from(root.querySelectorAll<HTMLElement>("[data-word]"));
    expect(runs.map((el) => [el.textContent, el.style.animationDelay])).toEqual([
      ["Try", ""],
      ["a b", ""],
      ["then continue", "30ms"],
    ]);
    patch([first, "<p>then continue here</p>"], false, true);
    expect(root.querySelector("button")).toBe(runs[1]);
    expect(root.querySelectorAll("[data-word]")[2]).toBe(runs[2]);
    patch.dispose();
  });

  it("unwraps spans after streaming ends, defers unwrap during active selection, and clears timers on dispose", () => {
    vi.useFakeTimers();
    try {
      const root = mountDom();
      const doc = dom!.window.document;
      const patch = createBlockPatcher(root, "block", "fade", "chrome");
      patch(["<p>Alpha beta <code>cmd</code> gamma</p>"], false, true);
      const code = root.querySelector("p > code")!;
      vi.advanceTimersByTime(UNWRAP_DELAY_MS * 2);
      expect(root.querySelectorAll("span[data-word]")).toHaveLength(2);

      const first = root.querySelector("span[data-word]")!.firstChild!;
      const range = doc.createRange();
      range.setStart(first, 0);
      range.setEnd(first, 3);
      const sel = dom!.window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      patch(["<p>Alpha beta <code>cmd</code> gamma</p>"], false, false);
      vi.advanceTimersByTime(UNWRAP_DELAY_MS);
      expect(root.querySelectorAll("span[data-word]")).toHaveLength(2);
      sel.removeAllRanges();
      vi.advanceTimersByTime(UNWRAP_DELAY_MS);
      expect([
        root.querySelectorAll("span[data-word]").length,
        root.querySelector("p > code") === code,
      ]).toEqual([0, true]);
      expect(code.hasAttribute("data-word")).toBe(false);
      patch.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retires only settled batches while preserving live words through continuous appends", () => {
    const root = mountDom();
    const now = vi.spyOn(performance, "now");
    const patch = createBlockPatcher(root, "block", "fade");
    const words = Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ");
    const append = (at: number, text: string) => {
      now.mockReturnValue(at);
      patch([`<p>${text}</p>`], false, true);
      expect(root.textContent).toBe(text);
      return Array.from(root.querySelectorAll("span[data-word]"));
    };
    const first = append(0, words);
    const second = append(600, `${words} next`);
    expect(second.at(-2)).toBe(first.at(-1));
    let text = `${words} next partial`;
    const third = append(FADE_MS, text);
    expect(third.at(-3)).toBe(first.at(-1));
    text += "ly";
    let live = append(FADE_MS + 1, text);
    expect(live.map((el) => el.textContent)).toEqual(["next", "partially"]);
    expect(live[0]).toBe(second.at(-1));
    expect(live[1]).toBe(third.at(-1));
    for (let i = 1; i <= 20; i++) {
      text += ` more${i}`;
      const previous = live.at(-1);
      live = append(FADE_MS + 1 + i * 500, text);
      expect(live.length).toBeLessThanOrEqual(3);
      expect(live.at(-2)).toBe(previous);
      expect(live.at(-1)?.classList.contains("fade")).toBe(true);
    }
    patch.dispose();
  });

  it("releases unchanged blocks and chips without disturbing a selected block or later animations", () => {
    const root = mountDom();
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const patch = createBlockPatcher(root, "block", "fade");
    const selected = "<p>Alpha beta</p>\n";
    const chips =
      '<p>Use <code>npm test</code> and <button class="ren-file-link" data-file-path="a.ts">a.ts</button> now</p>\n';
    patch([selected, chips], false, true);
    const text = root.querySelector("span[data-word]")!.firstChild!;
    const selection = dom!.window.getSelection()!;
    selection.setBaseAndExtent(text, 1, text, 4);
    const code = root.querySelector("code")!;
    const file = root.querySelector("button")!;
    const click = vi.fn();
    file.addEventListener("click", click);
    expect(file.style.animationDelay).not.toBe("");
    now.mockReturnValue(600);
    patch([selected, chips, "<p>later words</p>"], false, true);
    const live = root.lastElementChild!.querySelector("span.fade");
    expect(live?.textContent).toBe("later words");
    now.mockReturnValue(FADE_MS + 1);
    patch([selected, chips, "<p>later words still streaming</p>"], false, true);
    expect(root.children[1]!.querySelector("[data-word], .fade")).toBeNull();
    expect(file.style.animationDelay).toBe("");
    expect(root.querySelector("code")).toBe(code);
    expect(root.querySelector("button")).toBe(file);
    expect(file.dataset.filePath).toBe("a.ts");
    file.click();
    expect(click).toHaveBeenCalledOnce();
    expect(selection.anchorNode).toBe(text);
    expect(selection.toString()).toBe("lph");
    expect(root.lastElementChild!.querySelector("span.fade")).toBe(live);
    selection.removeAllRanges();
    patch([selected, chips, "<p>later words still streaming now</p>"], false, true);
    expect(root.firstElementChild!.querySelector("[data-word]")).toBeNull();
    patch.dispose();
  });

  it.each(["Alpha beta.", "Alpha beta <code>cmd</code>", "Supercalifragilistic"])(
    "preserves a selection in plain text after streaming %s",
    (settled) => {
      const root = mountDom();
      const now = vi.spyOn(performance, "now").mockReturnValue(0);
      const patch = createBlockPatcher(root, "block", "fade");
      patch(["<p>Alpha</p>"], true, true);
      patch(["<p>Alpha beta</p>"], false, true);
      now.mockReturnValue(FADE_MS + 1);
      patch([`<p>${settled}</p>`], false, true);
      const prefix = root.querySelector("p")!.firstChild!;
      const selection = dom!.window.getSelection()!;
      selection.setBaseAndExtent(prefix, 0, prefix, 5);
      patch([`<p>${settled} next</p>`], false, true);
      expect(selection.toString()).toBe(settled.slice(0, 5));
      expect(Array.from(root.querySelectorAll("span[data-word]"), (el) => el.textContent)).toEqual([
        "next",
      ]);
      patch.dispose();
    },
  );

  it("keeps expired word spans and active selections intact during mid-stream appends past FADE_MS", () => {
    vi.useFakeTimers();
    try {
      const root = mountDom();
      const doc = dom!.window.document;
      let now = 0;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      const patch = createBlockPatcher(root, "block", "fade");
      patch(["<p>Alpha beta</p>"], false, true);
      const initial = Array.from(root.querySelectorAll<HTMLSpanElement>("span[data-word]"));
      const range = doc.createRange();
      range.setStart(must(initial[0]).firstChild!, 0);
      range.setEnd(must(initial[0]).firstChild!, 5);
      const sel = dom!.window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);

      now = FADE_MS + 270;
      vi.advanceTimersByTime(FADE_MS + 270);
      patch(["<p>Alpha beta gamma</p>"], false, true);
      const after = Array.from(root.querySelectorAll<HTMLSpanElement>("span[data-word]"));
      expect(after.map((s) => s.textContent)).toEqual(["Alpha beta", "gamma"]);
      expect([
        after[0] === initial[0],
        must(after[1]).classList.contains("fade"),
        sel.toString(),
      ]).toEqual([true, true, "Alpha"]);
      sel.removeAllRanges();
      patch(["<p>Alpha beta gamma delta</p>"], false, true);
      expect(root.querySelectorAll("span[data-word]")).toHaveLength(2);
      expect(root.querySelector("span[data-word]")).toBe(after[1]);
      patch.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads selection ranges once before mutating DOM when retiring fades across multiple blocks", () => {
    const root = mountDom();
    const doc = dom!.window.document;
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const patch = createBlockPatcher(root, "block", "fade");
    patch(["<p>First block</p>\n", "<p>Second block</p>\n", "<p>Third block</p>"], false, true);

    const text = root.querySelector("span[data-word]")!.firstChild!;
    const collapsed = doc.createRange();
    collapsed.setStart(text, 2);
    collapsed.setEnd(text, 2);
    const sel = dom!.window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(collapsed);

    const rangeCountGetter = vi.fn(() => 1);
    Object.defineProperty(sel, "rangeCount", {
      configurable: true,
      get: rangeCountGetter,
    });
    const isCollapsedGetter = vi.fn(() => true);
    Object.defineProperty(sel, "isCollapsed", {
      configurable: true,
      get: isCollapsedGetter,
    });

    now.mockReturnValue(FADE_MS + 1);
    patch(
      ["<p>First block</p>\n", "<p>Second block</p>\n", "<p>Third block more</p>"],
      false,
      true,
    );
    expect(rangeCountGetter).toHaveBeenCalledTimes(1);
    expect(isCollapsedGetter).not.toHaveBeenCalled();
    expect(Array.from(root.querySelectorAll("span[data-word]"), (el) => el.textContent)).toEqual([
      "more",
    ]);
    patch.dispose();
  });
});
