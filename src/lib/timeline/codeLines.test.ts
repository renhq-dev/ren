import { untrack, flush as flushSync, createRoot, createSignal, mapArray } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeCodeLines,
  countCodeLines,
  createCodeBlockLines,
  planCodeLineFade,
  reconcileCodeTokenLines,
  splitCodeTokenLines,
} from "./codeLines";
import { loadLanguage, normalizeLanguage, tokenize, type CodeToken } from "./highlight";
import { WORKER_HIGHLIGHT_MIN_CHARS } from "./highlightOffload";
import { createHighlightWorkerHandler } from "./highlightWorkerRuntime";
import { must } from "../../test/assert";

describe("codeLines", () => {
  it("splits tokenized output into lines while preserving exact whitespace and newlines", () => {
    expect(splitCodeTokenLines([{ kind: null, text: "" }])).toEqual([]);
    expect(countCodeLines("")).toBe(0);

    const samples: readonly CodeToken[][] = [
      [{ kind: null, text: "const a = 1;" }],
      [{ kind: null, text: "const a = 1;\n" }],
      [{ kind: null, text: "\n" }],
      [{ kind: null, text: "a\n\nb" }],
      [{ kind: null, text: "  indented\n\t\ttabbed\n" }],
      [
        { kind: "keyword", text: "const" },
        { kind: null, text: " msg = " },
        { kind: "string", text: "`line 1\nline 2\nline 3`" },
        { kind: "punctuation", text: ";" },
      ],
    ];

    for (const tokens of samples) {
      const joined = tokens.map((t) => t.text).join("");
      const lines = splitCodeTokenLines(tokens);
      expect(lines.length).toBe(countCodeLines(joined));
      expect(
        lines
          .flat()
          .map((t) => t.text)
          .join(""),
      ).toBe(joined);
    }

    const multi = splitCodeTokenLines([
      { kind: "comment", text: "/*\n * note\n */\n" },
      { kind: "keyword", text: "return" },
      { kind: null, text: " 1;" },
    ]);
    expect(multi).toEqual([
      [{ kind: "comment", text: "/*\n" }],
      [{ kind: "comment", text: " * note\n" }],
      [{ kind: "comment", text: " */\n" }],
      [
        { kind: "keyword", text: "return" },
        { kind: null, text: " 1;" },
      ],
    ]);
  });

  it("fades only newly appended lines while streaming or arriving and stays 0ms on hydration or rewrites", () => {
    const hydrated = planCodeLineFade(undefined, "a\nb\nc", false);
    expect(hydrated).toEqual({ code: "a\nb\nc", count: 3, fadeFrom: 3 });

    const hydratedGrow = planCodeLineFade(hydrated, "a\nb\nc\nd", false);
    expect(hydratedGrow).toEqual({ code: "a\nb\nc\nd", count: 4, fadeFrom: 4 });

    const opening = planCodeLineFade(undefined, "", true);
    expect(opening).toEqual({ code: "", count: 0, fadeFrom: 0 });

    const firstLine = planCodeLineFade(opening, "const a = 1;", true);
    expect(firstLine).toEqual({ code: "const a = 1;", count: 1, fadeFrom: 0 });

    const trailingNl = planCodeLineFade(firstLine, "const a = 1;\n", true);
    expect(trailingNl).toEqual({ code: "const a = 1;\n", count: 1, fadeFrom: 1 });

    const secondLine = planCodeLineFade(trailingNl, "const a = 1;\nconst b = 2;", true);
    expect(secondLine).toEqual({ code: "const a = 1;\nconst b = 2;", count: 2, fadeFrom: 1 });

    const sameLineGrow = planCodeLineFade(secondLine, "const a = 1;\nconst b = 20;", true);
    expect(sameLineGrow).toEqual({ code: "const a = 1;\nconst b = 20;", count: 2, fadeFrom: 2 });

    const rewritten = planCodeLineFade(sameLineGrow, "let x = 1;\nlet y = 2;\nlet z = 3;", true);
    expect(rewritten).toEqual({
      code: "let x = 1;\nlet y = 2;\nlet z = 3;",
      count: 3,
      fadeFrom: 3,
    });
  });

  it("keeps hydrated history 0ms and never re-fades already-rendered lines when loadLanguage resolves", async () => {
    const hydrated = createRoot((dispose) => {
      const state = createCodeBlockLines({
        code: () => "x = 1\ny = 2",
        language: () => normalizeLanguage("python"),
        streaming: () => false,
        hydrating: () => true,
        arrive: false,
      });
      const mounted = mapArray(
        state.lines,
        (line, index) => ({
          index,
          fadedOnMount: untrack(() => state.shouldFadeLine(index)),
          tokens: line,
        }),
        { keyed: false },
      );
      return { state, mounted, dispose };
    });

    const initialMounted = hydrated.mounted();
    expect(hydrated.state.arriving()).toBe(false);
    expect(initialMounted).toHaveLength(2);
    expect(initialMounted.every((entry) => !entry.fadedOnMount)).toBe(true);
    expect(
      initialMounted
        .flatMap((entry) => entry.tokens())
        .map((t) => t.text)
        .join(""),
    ).toBe("x = 1\ny = 2");

    await loadLanguage("python");
    const afterLoad = hydrated.mounted();
    expect(afterLoad[0]).toBe(initialMounted[0]);
    expect(afterLoad[1]).toBe(initialMounted[1]);
    expect(afterLoad.every((entry) => !entry.fadedOnMount)).toBe(true);
    expect(afterLoad.flatMap((entry) => entry.tokens()).some((t) => t.kind !== null)).toBe(true);
    expect(tokenize("python", "x = 1\ny = 2").some((t) => t.kind !== null)).toBe(true);
    hydrated.dispose();
  });

  it("fades newly appended streaming lines without re-fading earlier lines across loadLanguage upgrades, suppresses snapshot catch-up hydration, and settles cleanly", async () => {
    const stream = createRoot((dispose) => {
      const [code, setCode] = createSignal("fn main() {");
      const [streaming, setStreaming] = createSignal(true);
      const [hydrating, setHydrating] = createSignal(false);
      const state = createCodeBlockLines({
        code,
        language: () => normalizeLanguage("rust"),
        streaming,
        hydrating,
        arrive: true,
      });
      const mounted = mapArray(
        state.lines,
        (line, index) => ({
          index,
          fadedOnMount: untrack(() => state.shouldFadeLine(index)),
          tokens: line,
        }),
        { keyed: false },
      );
      return { state, mounted, setCode, setStreaming, setHydrating, dispose };
    });

    expect(stream.state.arriving()).toBe(true);
    const step1 = stream.mounted();
    expect(step1).toHaveLength(1);
    expect(must(step1[0]).fadedOnMount).toBe(false);

    stream.setCode("fn main() {\n    let x = 1;");
    flushSync();
    const step2 = stream.mounted();
    expect(step2).toHaveLength(2);
    expect(step2[0]).toBe(step1[0]);
    expect(must(step2[0]).fadedOnMount).toBe(false);
    expect(must(step2[1]).fadedOnMount).toBe(true);
    expect(
      step2
        .flatMap((entry) => entry.tokens())
        .map((t) => t.text)
        .join(""),
    ).toBe("fn main() {\n    let x = 1;");

    await loadLanguage("rust");
    const afterGrammar = stream.mounted();
    expect(afterGrammar[0]).toBe(step2[0]);
    expect(afterGrammar[1]).toBe(step2[1]);
    expect(must(afterGrammar[0]).fadedOnMount).toBe(false);
    expect(must(afterGrammar[1]).fadedOnMount).toBe(true);
    expect(afterGrammar.flatMap((entry) => entry.tokens()).some((t) => t.kind !== null)).toBe(true);

    stream.setHydrating(true);
    flushSync();
    stream.setCode("fn main() {\n    let x = 1;\n    let y = 2;");
    flushSync();
    const catchUp = stream.mounted();
    expect(catchUp).toHaveLength(3);
    expect(must(catchUp[2]).fadedOnMount).toBe(false);
    stream.setHydrating(false);
    flushSync();

    stream.setCode("fn main() {\n    let x = 1;\n    let y = 2;\n}");
    flushSync();
    const step3 = stream.mounted();
    expect(step3).toHaveLength(4);
    expect(step3[0]).toBe(step2[0]);
    expect(step3[1]).toBe(step2[1]);
    expect(step3[2]).toBe(catchUp[2]);
    expect(must(step3[3]).fadedOnMount).toBe(true);

    const selfTarget = {} as EventTarget;
    const childTarget = {} as EventTarget;
    stream.state.settle?.({ target: childTarget, currentTarget: selfTarget });
    expect(stream.state.arriving()).toBe(true);
    stream.state.settle?.({ target: selfTarget, currentTarget: selfTarget });
    flushSync();
    expect(stream.state.arriving()).toBe(false);

    const settled = createRoot((dispose) => {
      const state = createCodeBlockLines({
        code: () => "const x = 1;",
        language: () => null,
        streaming: () => false,
        hydrating: () => false,
        arrive: false,
      });
      return { state, dispose };
    });
    expect(settled.state.arriving()).toBe(false);
    expect(settled.state.settle).toBeUndefined();
    settled.dispose();

    stream.setStreaming(false);
    flushSync();
    stream.setCode("fn main() {\n    let x = 1;\n    let y = 2;\n}\n// settled");
    flushSync();
    const step4 = stream.mounted();
    expect(step4).toHaveLength(5);
    expect(must(step4[4]).fadedOnMount).toBe(false);

    stream.dispose();
  });

  it("reuses unchanged completed line token references across streaming appends and matches full tokenize bit-for-bit", async () => {
    await loadLanguage("typescript");
    await loadLanguage("python");

    const plain1 = computeCodeLines(undefined, null, "line 1\nline 2\npartial");
    const plain2 = computeCodeLines(plain1, null, "line 1\nline 2\npartial grown\nline 4");
    expect(plain2.lines).toHaveLength(4);
    expect(plain2.lines[0]).toBe(plain1.lines[0]);
    expect(plain2.lines[1]).toBe(plain1.lines[1]);
    expect(plain2.lines[2]).not.toBe(plain1.lines[2]);
    expect(plain2.lines).toEqual(splitCodeTokenLines([{ kind: null, text: plain2.code }]));

    const tsSteps = [
      "const a = 1;\n",
      "const a = 1;\nconst b = 2;\n",
      "const a = 1;\nconst b = 2;\n/* open comment\n",
      "const a = 1;\nconst b = 2;\n/* open comment\nstill comment\n*/\nconst c = `tpl\n",
      "const a = 1;\nconst b = 2;\n/* open comment\nstill comment\n*/\nconst c = `tpl\nline`;\nreturn a + b;",
      "let x = 99;\nconst b = 2;\nconst c = 3;",
    ];
    let state = undefined;
    const prefixReused: boolean[] = [];
    let replacedHead: [boolean, boolean] | null = null;
    for (const step of tsSteps) {
      const prev = state;
      state = computeCodeLines(prev, "typescript", step);
      expect(state.lines).toEqual(splitCodeTokenLines(tokenize("typescript", step)));
      if (prev && step.startsWith(prev.code)) {
        prefixReused.push(state.lines[0] === prev.lines[0]);
      }
      if (prev && step.startsWith("let x = 99;")) {
        replacedHead = [state.lines[0] !== prev.lines[0], state.lines[1] === prev.lines[1]];
      }
    }
    expect(prefixReused).toEqual([true, true, true, true]);
    expect(replacedHead).toEqual([true, true]);

    const pySteps = ['x = 1\n"""doc\n', 'x = 1\n"""doc\nline 2\n"""\ny = 2'];
    let pyState = undefined;
    for (const step of pySteps) {
      pyState = computeCodeLines(pyState, "python", step);
      expect(pyState.lines).toEqual(splitCodeTokenLines(tokenize("python", step)));
    }

    expect(state).toBeDefined();
    if (!state) return;
    const unchanged = reconcileCodeTokenLines(
      state.lines,
      splitCodeTokenLines(tokenize("typescript", state.code)),
    );
    expect(unchanged).toBe(state.lines);
  });
});

describe("codeLines worker offload", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("offloads large streaming blocks to the worker while preserving highlighted prefixes and coalescing appends", async () => {
    const pending: (() => Promise<void>)[] = [];
    const postedRequests: unknown[] = [];

    class FakeWorker {
      private listeners = new Map<string, ((event: MessageEvent<unknown>) => void)[]>();
      private handler = createHighlightWorkerHandler((response) => {
        const event = { data: response } as MessageEvent<unknown>;
        for (const fn of this.listeners.get("message") ?? []) fn(event);
      });

      postMessage(data: unknown) {
        postedRequests.push(data);
        pending.push(() => this.handler(data));
      }

      addEventListener(type: string, fn: (event: MessageEvent<unknown>) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }

      terminate() {}
    }

    vi.stubGlobal("Worker", FakeWorker);
    vi.resetModules();
    const freshSolid = await import("solid-js");
    const freshCodeLines = await import("./codeLines");
    const freshHighlight = await import("./highlight");

    const line = "const value_item: number = 1234567890;\n";
    const repeatCount = Math.ceil((WORKER_HIGHLIGHT_MIN_CHARS + 500) / line.length);
    const initial = line.repeat(repeatCount);

    const stream = freshSolid.createRoot((dispose) => {
      const [code, setCode] = freshSolid.createSignal(initial);
      const state = freshCodeLines.createCodeBlockLines({
        code,
        language: () => freshHighlight.normalizeLanguage("ts"),
        streaming: () => true,
        hydrating: () => false,
        arrive: true,
      });
      return { state, setCode, dispose };
    });

    try {
      expect(stream.state.lines().length).toBe(repeatCount);
      expect(stream.state.lines()[0]?.every((tok) => tok.kind === null)).toBe(true);

      await vi.waitFor(() => expect(pending).toHaveLength(1));
      await pending.shift()!();
      freshSolid.flush();

      const afterFirst = stream.state.lines();
      expect(afterFirst[0]?.[0]).toEqual({ kind: "keyword", text: "const" });
      const firstLineRef = afterFirst[0];

      const chunk2 = initial + "const next_a = 1;\n";
      const chunk3 = chunk2 + "const next_b = 2;\n";
      stream.setCode(chunk2);
      freshSolid.flush();
      expect(stream.state.lines()[0]).toBe(firstLineRef);
      expect(stream.state.lines()[repeatCount]).toEqual([
        { kind: null, text: "const next_a = 1;\n" },
      ]);

      stream.setCode(chunk3);
      freshSolid.flush();
      expect(stream.state.lines()[0]).toBe(firstLineRef);
      expect(stream.state.lines()).toHaveLength(repeatCount + 2);

      await vi.waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(1));
      while (pending.length > 0) {
        await pending.shift()!();
      }
      freshSolid.flush();

      await freshHighlight.loadLanguage("typescript");
      expect(stream.state.lines()).toEqual(
        freshCodeLines.splitCodeTokenLines(freshHighlight.tokenize("typescript", chunk3)),
      );
      expect(stream.state.lines()[0]).toBe(firstLineRef);
      expect(postedRequests.length).toBeLessThanOrEqual(3);
    } finally {
      stream.dispose();
    }
  });

  it("falls back transparently to synchronous main-thread highlighting when the worker errors", async () => {
    const errorListeners: (() => void)[] = [];

    class FailingWorker {
      postMessage() {}

      addEventListener(type: string, fn: () => void) {
        if (type === "error") errorListeners.push(fn);
      }

      terminate() {}
    }

    vi.stubGlobal("Worker", FailingWorker);
    vi.resetModules();
    const freshSolid = await import("solid-js");
    const freshCodeLines = await import("./codeLines");
    const freshHighlight = await import("./highlight");

    const line = "let item: number = 7;\n";
    const largeCode = line.repeat(Math.ceil((WORKER_HIGHLIGHT_MIN_CHARS + 200) / line.length));

    const block = freshSolid.createRoot((dispose) => {
      const state = freshCodeLines.createCodeBlockLines({
        code: () => largeCode,
        language: () => freshHighlight.normalizeLanguage("ts"),
        streaming: () => false,
        hydrating: () => false,
        arrive: false,
      });
      return { state, dispose };
    });

    try {
      await vi.waitFor(() => expect(errorListeners.length).toBeGreaterThan(0));
      for (const fn of errorListeners) fn();
      freshSolid.flush();

      await vi.waitFor(() => {
        expect(block.state.lines()[0]?.[0]).toEqual({ kind: "keyword", text: "let" });
      });
    } finally {
      block.dispose();
    }
  });

  it("re-tokenizes the provisional tail when streaming crosses the worker threshold and the worker fails with a warm grammar", async () => {
    const errorListeners: (() => void)[] = [];

    class FailingWorker {
      postMessage() {}

      addEventListener(type: string, fn: () => void) {
        if (type === "error") errorListeners.push(fn);
      }

      terminate() {}
    }

    vi.stubGlobal("Worker", FailingWorker);
    vi.resetModules();
    const freshSolid = await import("solid-js");
    const freshCodeLines = await import("./codeLines");
    const freshHighlight = await import("./highlight");

    await freshHighlight.loadLanguage("typescript");
    const unit = "const x = 1;\n";
    const beforeCount = Math.floor((WORKER_HIGHLIGHT_MIN_CHARS - 10) / unit.length);
    const beforeThreshold = unit.repeat(beforeCount);
    const afterThreshold = beforeThreshold + "const finalTailValue = 42;\n";
    expect(beforeThreshold.length).toBeLessThan(WORKER_HIGHLIGHT_MIN_CHARS);
    expect(afterThreshold.length).toBeGreaterThanOrEqual(WORKER_HIGHLIGHT_MIN_CHARS);

    const stream = freshSolid.createRoot((dispose) => {
      const [code, setCode] = freshSolid.createSignal(beforeThreshold);
      const state = freshCodeLines.createCodeBlockLines({
        code,
        language: () => freshHighlight.normalizeLanguage("ts"),
        streaming: () => true,
        hydrating: () => false,
        arrive: false,
      });
      return { state, setCode, dispose };
    });

    try {
      expect(stream.state.lines()[0]?.[0]).toEqual({ kind: "keyword", text: "const" });

      stream.setCode(afterThreshold);
      freshSolid.flush();
      expect(stream.state.lines().at(-1)).toEqual([
        { kind: null, text: "const finalTailValue = 42;\n" },
      ]);

      await vi.waitFor(() => expect(errorListeners.length).toBeGreaterThan(0));
      for (const fn of errorListeners) fn();
      freshSolid.flush();

      const lastLine = stream.state.lines().at(-1);
      expect(lastLine?.[0]).toEqual({ kind: "keyword", text: "const" });
      expect(stream.state.lines()).toEqual(
        freshCodeLines.splitCodeTokenLines(freshHighlight.tokenize("typescript", afterThreshold)),
      );
    } finally {
      stream.dispose();
    }
  });
});
