import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScrollFadeHandle } from "../../lib/motion/scrollFade";
import { stubFrames } from "../../test/domStubs";
import { measureDockHeight } from "../../lib/composer/composerDock";
import { createComposerSizing, formatInputSizerText } from "./composerSizing";

let dispose = () => {};

afterEach(() => {
  dispose();
  dispose = () => {};
  vi.unstubAllGlobals();
});

function makeFade(): ScrollFadeHandle {
  return {
    update: vi.fn(),
    refresh: vi.fn(),
    stop: vi.fn(),
  };
}

function setup(initialText = "") {
  const wrap = { offsetHeight: 30 };
  const styleWrites: string[] = [];
  const textarea = {
    scrollTop: 0,
    scrollHeight: 30,
    selectionStart: initialText.length,
    value: initialText,
    style: new Proxy(
      { height: "" },
      {
        set(target, prop, value) {
          styleWrites.push(`${String(prop)}=${String(value)}`);
          target[prop as keyof typeof target] = String(value);
          return true;
        },
      },
    ),
  };
  const mentionLayer = { scrollTop: 0 };
  const inputFade = makeFade();
  const mentionFade = makeFade();

  return createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [text, setText] = createSignal(initialText);
    const [previewActive, setPreviewActive] = createSignal(false);
    const sizing = createComposerSizing({
      text,
      previewActive,
      wrap: () => wrap,
      textarea: () => textarea,
      mentionLayer: () => mentionLayer,
      inputFade: () => inputFade,
      mentionFade: () => mentionFade,
    });
    return {
      sizing,
      text,
      setText,
      previewActive,
      setPreviewActive,
      wrap,
      textarea,
      mentionLayer,
      inputFade,
      mentionFade,
      styleWrites,
    };
  });
}

describe("formatInputSizerText", () => {
  it("appends a zero-width space for empty, multiline, trailing-newline, and unbroken text", () => {
    expect(formatInputSizerText("", null)).toBe("\u200b");
    expect(formatInputSizerText("hello", null)).toBe("hello\u200b");
    expect(formatInputSizerText("hello\n", null)).toBe("hello\n\u200b");
    expect(formatInputSizerText("a\nb\n\n", null)).toBe("a\nb\n\n\u200b");
    const unbroken = "x".repeat(240);
    expect(formatInputSizerText(unbroken, null)).toBe(`${unbroken}\u200b`);
  });

  it("prefers composing text whenever IME composition diverges from committed text", () => {
    expect(formatInputSizerText("hi ", "hi にほんご\n")).toBe("hi にほんご\n\u200b");
    expect(formatInputSizerText("old", "")).toBe("\u200b");
  });
});

describe("createComposerSizing", () => {
  it("tracks multiline growth, trailing newlines, and shrinking without mutating textarea style.height", () => {
    const frames = stubFrames();
    const t = setup();

    expect(t.sizing.sizerText()).toBe("\u200b");

    t.setText("line 1\n");
    flush();
    expect(t.sizing.sizerText()).toBe("line 1\n\u200b");

    const twelveLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
    t.setText(twelveLines);
    flush();
    expect(t.sizing.sizerText()).toBe(`${twelveLines}\u200b`);

    t.sizing.sync();
    frames.flush();
    t.setText("line 1");
    t.sizing.collapse();
    flush();
    frames.flush();

    expect(t.sizing.sizerText()).toBe("line 1\u200b");
    expect(t.styleWrites).toEqual([]);
    expect(t.textarea.style.height).toBe("");
  });

  it("keeps sizer synchronized during IME composition and clears cleanly on commit, cancel, or collapse", () => {
    stubFrames();
    const t = setup("hello ");

    t.sizing.setComposingValue("hello せかい\n");
    flush();
    expect(t.sizing.sizerText()).toBe("hello せかい\n\u200b");

    t.sizing.syncInput("hello 世界\n2行目", true);
    flush();
    expect(t.sizing.sizerText()).toBe("hello 世界\n2行目\u200b");

    t.sizing.clearComposing();
    flush();
    expect(t.sizing.sizerText()).toBe("hello \u200b");

    t.sizing.syncInput("hello 世界", true);
    flush();
    expect(t.sizing.sizerText()).toBe("hello 世界\u200b");

    t.setText("hello 世界");
    t.sizing.syncInput("hello 世界", false);
    flush();
    expect(t.sizing.sizerText()).toBe("hello 世界\u200b");

    t.sizing.setComposingValue("temporary");
    flush();
    t.sizing.collapse();
    flush();
    expect(t.sizing.sizerText()).toBe("hello 世界\u200b");
  });

  it("captures pre-dictation wrap height once on preview mount and resets when dictation ends", () => {
    stubFrames();
    const t = setup("line 1\nline 2\nline 3");
    t.wrap.offsetHeight = 78;

    expect(t.sizing.dictationMinHeight()).toBeUndefined();

    t.setPreviewActive(true);
    flush();
    expect(t.sizing.dictationMinHeight()).toBe("78px");

    t.wrap.offsetHeight = 140;
    expect(t.sizing.dictationMinHeight()).toBe("78px");

    t.setPreviewActive(false);
    flush();
    expect(t.sizing.dictationMinHeight()).toBeUndefined();

    t.wrap.offsetHeight = 0;
    t.setPreviewActive(true);
    flush();
    expect(t.sizing.dictationMinHeight()).toBeUndefined();
  });

  it("follows the caret to the bottom only on request while the caret is collapsed at the end", () => {
    const frames = stubFrames();
    const t = setup("line 1\nline 2\n");
    t.textarea.scrollHeight = 260;
    t.textarea.scrollTop = 49;

    t.sizing.sync();
    t.sizing.scheduleSettle();
    frames.flush();
    expect(t.textarea.scrollTop).toBe(49);
    expect(t.mentionLayer.scrollTop).toBe(49);

    t.sizing.followCaret();
    frames.flush();
    expect(t.textarea.scrollTop).toBe(260);
    expect(t.mentionLayer.scrollTop).toBe(260);

    t.textarea.scrollTop = 40;
    t.sizing.scheduleSettle();
    frames.flush();
    expect(t.textarea.scrollTop).toBe(40);

    t.textarea.selectionStart = 3;
    t.sizing.followCaret();
    frames.flush();
    expect(t.textarea.scrollTop).toBe(40);
    expect(t.mentionLayer.scrollTop).toBe(40);

    t.textarea.selectionStart = t.textarea.value.length;
    t.sizing.followCaret();
    t.textarea.selectionStart = 0;
    t.sizing.sync();
    t.textarea.selectionStart = t.textarea.value.length;
    frames.flush();
    expect(t.textarea.scrollTop).toBe(40);
  });

  it("settles sync once without scheduling a follow-up rAF, coalesces typing frames without rAF churn, and cancels rAF on cleanup", () => {
    const frames = stubFrames();
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame");
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame");
    const t = setup("abc");
    t.textarea.scrollHeight = 220;
    t.textarea.scrollTop = 10;

    t.sizing.sync();
    expect(t.inputFade.refresh).toHaveBeenCalledTimes(1);
    expect(t.mentionFade.refresh).toHaveBeenCalledTimes(1);
    expect(frames.pending()).toBe(0);
    frames.flush();
    expect(t.inputFade.refresh).toHaveBeenCalledTimes(1);
    expect(t.mentionFade.refresh).toHaveBeenCalledTimes(1);

    rafSpy.mockClear();
    cancelSpy.mockClear();
    t.sizing.scheduleSettle();
    t.sizing.followCaret();
    t.sizing.scheduleSettle();
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(frames.pending()).toBe(1);

    frames.flush();
    expect(t.textarea.scrollTop).toBe(220);
    expect(t.mentionLayer.scrollTop).toBe(220);
    expect(t.inputFade.refresh).toHaveBeenCalledTimes(2);
    expect(frames.pending()).toBe(0);

    t.sizing.scheduleSettle();
    expect(frames.pending()).toBe(1);
    t.sizing.sync();
    expect(frames.pending()).toBe(0);
    expect(t.inputFade.refresh).toHaveBeenCalledTimes(3);

    t.sizing.scheduleSettle();
    expect(frames.pending()).toBe(1);
    dispose();
    expect(frames.pending()).toBe(0);
  });
});

describe("measureDockHeight", () => {
  const box = (offsetHeight: number, paddingTop: string) => {
    vi.stubGlobal("getComputedStyle", () => ({ paddingTop }));
    return { offsetHeight } as HTMLElement;
  };

  it("subtracts outer top padding on desktop (24px) and phone (20px)", () => {
    expect(measureDockHeight(box(132, "24px"))).toBe(108);
    expect(measureDockHeight(box(124, "20px"))).toBe(104);
  });

  it("tracks dock growth with QueueBar or PromptCard and honors borderBoxSize", () => {
    expect(measureDockHeight(box(210, "24px"), 210.4)).toBe(187);
    expect(measureDockHeight(box(196, "20px"), 196)).toBe(176);
  });

  it("clamps at zero, handles unparsed paddingTop, and uses precomputed paddingTop without calling getComputedStyle", () => {
    expect(measureDockHeight(box(16, "24px"))).toBe(0);
    expect(measureDockHeight(box(108, ""))).toBe(108);
    const styleSpy = vi.fn(() => ({ paddingTop: "24px" }));
    vi.stubGlobal("getComputedStyle", styleSpy);
    expect(measureDockHeight({ offsetHeight: 156 } as HTMLElement, 156, 24)).toBe(132);
    expect(styleSpy).not.toHaveBeenCalled();
  });
});
