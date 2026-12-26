import { afterEach, describe, expect, it, vi } from "vitest";
import { renderMarkdownBlocks } from "./markdown";
import {
  burstDelayMs,
  createBlockPatcher,
  FADE_MS,
  planFade,
  resolveMarkdownStreamed,
  UNWRAP_DELAY_MS,
  unwrapWordSpans,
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

  it("skips wrapping hydrated blocks, omits delay for <=3 words, and caps burst stagger at 240ms", () => {
    const root = mountDom();
    const walkerSpy = vi.spyOn(dom!.window.document, "createTreeWalker");
    const patch = createBlockPatcher(root, "block", "fade");
    patch(["<p>Settled block</p>\n"], true);
    expect([walkerSpy.mock.calls.length, root.querySelectorAll("[data-word]").length]).toEqual([
      0, 0,
    ]);

    patch(["<p>Settled block</p>\n", "<p>One two three</p>"], false);
    const spans = Array.from(root.querySelectorAll<HTMLSpanElement>("span.fade[data-word]"));
    expect([spans.map((s) => s.textContent), spans.every((s) => !s.hasAttribute("style"))]).toEqual(
      [["One", "two", "three"], true],
    );

    const large = dom!.window.document.createElement("div");
    createBlockPatcher(
      large,
      "block",
      "fade",
    )([`<p>${Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ")}</p>`], false);
    expect(
      must(Array.from(large.querySelectorAll<HTMLSpanElement>("span.fade[data-word]"))[39]).style
        .animationDelay,
    ).toBe("240ms");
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
    createBlockPatcher(
      pre,
      "block",
      "fade",
      "chrome",
    )(["<pre><code>alpha beta</code></pre>"], false);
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
      expect(root.querySelectorAll("span[data-word]")).toHaveLength(3);

      const first = root.querySelector("span[data-word]")!.firstChild!;
      const range = doc.createRange();
      range.setStart(first, 0);
      range.setEnd(first, 3);
      const sel = dom!.window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      patch(["<p>Alpha beta <code>cmd</code> gamma</p>"], false, false);
      vi.advanceTimersByTime(UNWRAP_DELAY_MS);
      expect(root.querySelectorAll("span[data-word]")).toHaveLength(3);
      sel.removeAllRanges();
      vi.advanceTimersByTime(UNWRAP_DELAY_MS);
      expect([
        root.querySelectorAll("span[data-word]").length,
        root.querySelector("p > code") === code,
      ]).toEqual([0, true]);
      expect(unwrapWordSpans(root)).toBe(0);
      patch.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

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
      expect(after.map((s) => s.textContent)).toEqual(["Alpha", "beta", "gamma"]);
      expect([
        after[0] === initial[0],
        after[1] === initial[1],
        must(after[2]).classList.contains("fade"),
        sel.toString(),
      ]).toEqual([true, true, true, "Alpha"]);
      patch.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
