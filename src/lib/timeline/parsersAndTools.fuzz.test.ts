import { makeToolCall } from "../../test/builders";
import { describe, expect, it } from "vitest";
import { parseFileHref, resolveVideoSrc } from "../links";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  extractDocumentMarkdownLinks,
  extractMarkdownLinks,
  renderDocumentMarkdownBlocks,
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  type StreamingMarkdownState,
} from "./markdown";
import {
  isFenceClose,
  isPartialFenceClose,
  matchFenceOpen,
  parseMarkdownCodeSegments,
  parseMessageSegments,
  reconcileSegments,
} from "./segments";
import { completeStreamingMarkdown } from "./streamingMarkdown";
import type { StepItem } from "./timeline";
import {
  describeStep,
  describeStepSections,
  sameStepSlot,
  sameToolStep,
  stepCompletedDurationMs,
  stepIconKind,
  stepSlot,
  stepStartMs,
  stripImagePlaceholders,
  toolSectionKeys,
} from "./toolCalls";
import { describeTool } from "./toolDescription";

const FUZZ_TOKENS = [
  "[",
  "]",
  "(",
  ")",
  "{",
  "}",
  "`",
  "```",
  "~~~",
  "~",
  "*",
  "_",
  ">",
  "-",
  "+",
  "1.",
  "#",
  "|",
  ":",
  "!",
  "\\",
  "<",
  ">",
  "/",
  " ",
  "\t",
  "\n",
  "\r\n",
  "\u0000",
  "\uD800",
  "\uDC00",
  "😀",
  "file:///",
  "sandbox:/",
  "https://example.test/",
  "www.example.test",
  "![v](/tmp/a.mp4)",
  "![v](/tmp/\uD800.mp4)",
  "[v](file:///tmp/\uDC00.webm)",
  '[chart](file:///tmp/chart.html "visual")',
  "[image]",
  "<span>",
  "</span>",
  "$$",
  "%00",
  "%E0",
  "a",
  "0",
] as const;

function randomText(rng: SeededPrng, maxTokens = 40): string {
  const count = 1 + rng.int(maxTokens);
  let out = "";
  for (let i = 0; i < count; i++) out += rng.pick(FUZZ_TOKENS);
  return out;
}

describe("timeline parser, streaming, and tool-call fuzzing", () => {
  it("fuzzes streamingMarkdown across arbitrary chunk boundaries and surrogate splits", async () => {
    await runSeeded("streaming-markdown-fuzz", 0x57ea_0427, (rng) => {
      for (let i = 0; i < 200; i++) {
        const full = randomText(rng, 45);
        expect(typeof completeStreamingMarkdown(full)).toBe("string");
        let state: StreamingMarkdownState | null = null;
        const cuts = 4 + rng.int(8);
        for (let c = 1; c <= cuts; c++) {
          const cut = Math.min(full.length, Math.floor((full.length * c) / cuts));
          const prefix = full.slice(0, cut);
          const completed = completeStreamingMarkdown(prefix);
          expect(typeof completed).toBe("string");
          state = renderStreamingMarkdownBlocks(state, completed, { remote: rng.bool() });
          expect(Array.isArray(state.blocks)).toBe(true);
        }
      }
    });
  });

  it("handles pathological streamingMarkdown inputs in linear time", () => {
    const started = performance.now();
    expect(completeStreamingMarkdown("[".repeat(15_000) + "]".repeat(15_000) + "x").length).toBe(
      30_001,
    );
    expect(completeStreamingMarkdown(`a ${"[x".repeat(15_000)}`).length).toBeGreaterThan(0);
    expect(
      completeStreamingMarkdown("_a ".repeat(15_000) + "a* ".repeat(15_000)).length,
    ).toBeGreaterThan(0);
    expect(
      completeStreamingMarkdown(`*x ${"_a ".repeat(10_000)}${"**b** ".repeat(10_000)}`).length,
    ).toBeGreaterThan(0);
    expect(completeStreamingMarkdown(`a ${"[a](".repeat(15_000)}`).length).toBeGreaterThan(0);
    expect(completeStreamingMarkdown("a ".repeat(15_000)).length).toBe(30_000);
    expect(completeStreamingMarkdown('[a](https://x.test "a `b") [c](https://y.test)')).toBe(
      '[a](https://x.test "a `b") [c](https://y.test)',
    );
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("fuzzes segments, fence helpers, and reconcileSegments without throwing", async () => {
    await runSeeded("segments-fuzz", 0x5e90_0427, (rng) => {
      let prev = parseMessageSegments("");
      for (let i = 0; i < 250; i++) {
        const text = randomText(rng, 50);
        const lines = text.split("\n");
        let fenceChecksFailed = 0;
        for (const line of lines.slice(0, 6)) {
          const opened = matchFenceOpen(line);
          if (
            opened &&
            (!isFenceClose(opened.char.repeat(opened.len), opened.char, opened.len) ||
              !isPartialFenceClose(opened.char, opened.char, opened.len))
          ) {
            fenceChecksFailed++;
          }
        }
        expect(fenceChecksFailed).toBe(0);
        const segs = parseMessageSegments(text);
        const streamingSegs = parseMessageSegments(text, prev);
        const codeSegs = parseMarkdownCodeSegments(text);
        expect(Array.isArray(segs)).toBe(true);
        expect(Array.isArray(streamingSegs)).toBe(true);
        expect(codeSegs.every((s) => s.kind === "markdown" || s.kind === "code")).toBe(true);
        const reconciled = reconcileSegments(prev, segs);
        expect(reconcileSegments(reconciled, reconciled)).toBe(reconciled);
        prev = reconciled;
      }
    });
  });

  it("handles lone surrogates, deep list fences, and wide indents in segments and links", () => {
    expect(resolveVideoSrc("/tmp/\uD800.mp4")).toBeNull();
    expect(resolveVideoSrc("file:///tmp/\uDC00.webm")).toBeNull();
    expect(() => parseMessageSegments("![v](/tmp/\uD800.mp4)")).not.toThrow();
    expect(() => parseMessageSegments("[v](file:///tmp/\uDC00.webm)")).not.toThrow();
    expect(() => parseMarkdownCodeSegments("[v](/tmp/\uD800.mp4)")).not.toThrow();

    expect(parseFileHref(`file:///a.ts#L${"9".repeat(400)}`)).toEqual({
      path: "/a.ts",
      line: null,
      endLine: null,
    });
    expect(parseFileHref("file:///a.ts#L1000000000000000000000")).toEqual({
      path: "/a.ts",
      line: null,
      endLine: null,
    });

    const hugeRuns = `- \`\`\`\`\n  ${"``` ".repeat(130_000)}`;
    expect(parseMessageSegments(hugeRuns).length).toBeGreaterThan(0);
    const deepListFence = `${"- ".repeat(3_000)}\`\`\`\n`;
    expect(parseMessageSegments(deepListFence).length).toBeGreaterThan(0);
    const hugeListFence = `- \`\`\`\n${"  x\n".repeat(130_000)}  \`\`\``;
    expect(parseMessageSegments(hugeListFence).length).toBeGreaterThan(0);

    const started = performance.now();
    expect(parseMessageSegments("    ```\n".repeat(4_000)).length).toBe(1);
    const indent = " ".repeat(2_000);
    expect(
      parseMessageSegments(
        `- ${" ".repeat(1_998)}\`\`\`\n${`${indent}x\n`.repeat(200)}${indent}\`\`\``,
      ).length,
    ).toBe(1);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("guards markdown rendering and link extraction against stack overflows and control chars", async () => {
    expect(renderMarkdownBlocks(`${"> ".repeat(4_000)}x`).length).toBe(1);
    expect(renderMarkdownBlocks(`${"- ".repeat(3_000)}x`).length).toBe(1);
    expect(
      renderStreamingMarkdownBlocks(null, `${"- ".repeat(2_000)}x\n\nsettled\n`).blocks.length,
    ).toBeGreaterThan(0);
    expect(extractMarkdownLinks(`${"> ".repeat(4_000)}x`)).toEqual({});
    expect(extractDocumentMarkdownLinks(`${"> ".repeat(4_000)}x`)).toEqual({});

    const docCtx = {
      baseDir: "/tmp",
      hostMode: "local" as const,
      slugCounts: new Map<string, number>(),
      nextHeadingSlug: () => "heading",
      resolveLink: () => null,
      resolveImage: (src: string) =>
        src.includes("remote-ctrl")
          ? ({ kind: "remote", path: "/tmp/bad\u0000.png" } as const)
          : ({ kind: "blocked" } as const),
    };
    expect(renderDocumentMarkdownBlocks(`${"> ".repeat(4_000)}x`, {}, docCtx).length).toBe(1);
    const docHtml = renderDocumentMarkdownBlocks(
      '<img src="remote-ctrl.png" alt="x">',
      {},
      docCtx,
    ).join("");
    expect(docHtml).not.toContain("data-remote-image-path");

    const localVideoHtml = renderMarkdownBlocks("![v](file:///tmp/bad%00.mp4)", {
      remote: false,
    }).join("");
    expect(localVideoHtml).not.toContain("data-file-path");
    expect(localVideoHtml).toContain("data-image-blocked");

    await runSeeded("markdown-doc-fuzz", 0x4a4c_0427, (rng) => {
      for (let i = 0; i < 120; i++) {
        const md = randomText(rng, 35);
        const links = extractMarkdownLinks(md);
        expect(Array.isArray(renderMarkdownBlocks(md, { remote: rng.bool(), links }))).toBe(true);
        const docLinks = extractDocumentMarkdownLinks(md);
        expect(Array.isArray(renderDocumentMarkdownBlocks(md, docLinks, docCtx))).toBe(true);
      }
    });
  });

  it("fuzzes toolCalls and toolDescription for recursion, circular values, surrogates, and ranges", async () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 15_000; i++) deep = { output: deep };
    const deepItem: StepItem = {
      key: "deep",
      type: "tool_call",
      callId: "1",
      name: "unknown",
      status: "completed",
      detail: { type: "unknown", input: null, output: deep },
    };
    expect(describeStepSections(deepItem).length).toBeGreaterThan(0);

    const circular: Record<string, unknown> = {};
    circular.output = circular;
    let deepArray: unknown = "x";
    for (let i = 0; i < 15_000; i++) deepArray = [deepArray];
    expect(
      describeStepSections({
        key: "cyc",
        type: "tool_call",
        callId: "1",
        name: "unknown",
        status: "completed",
        detail: { type: "unknown", input: { extra: 123n }, output: circular },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      describeStepSections({
        key: "arr",
        type: "tool_call",
        callId: "1",
        name: "unknown",
        status: "completed",
        detail: { type: "unknown", input: null, output: deepArray },
      }).length,
    ).toBeGreaterThan(0);

    const reasoningStep = describeStep({
      key: "r1",
      type: "reasoning",
      text: `${"a".repeat(299)}😀`,
    });
    expect(reasoningStep.target.isWellFormed()).toBe(true);
    expect(reasoningStep.target.length).toBe(299);

    const editErrSections = describeStepSections({
      key: "e1",
      type: "tool_call",
      callId: "1",
      name: "edit",
      status: "failed",
      error: "edit",
      detail: { type: "edit", filePath: "/a.ts", oldString: "a", newString: "b" },
    });
    expect(editErrSections.some((s) => s.kind === "diff")).toBe(true);

    const badReadStep = describeStep({
      key: "rd1",
      type: "tool_call",
      callId: "1",
      name: "read",
      status: "completed",
      detail: { type: "read", filePath: "/a.ts", offset: Number.NaN, limit: -5 },
    });
    expect(badReadStep.result).toBeNull();

    const badExitStep = describeStep({
      key: "sh1",
      type: "tool_call",
      callId: "1",
      name: "shell",
      status: "failed",
      error: `Exit code ${"9".repeat(400)}\nboom`,
      detail: { type: "shell", command: "ls", exitCode: Number.POSITIVE_INFINITY },
    });
    expect(badExitStep.result?.kind === "text" ? badExitStep.result.text : "").not.toContain(
      "Infinity",
    );

    const started = performance.now();
    expect(
      stripImagePlaceholders([{ kind: "text", text: "[image]".repeat(40_000) }], 40_000),
    ).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);

    await runSeeded("tool-calls-fuzz", 0x7001_0427, (rng) => {
      const names = [
        "read",
        "edit",
        "write",
        "shell",
        "search",
        "fetch",
        "__proto__",
        "constructor",
        "toString",
        "mcp__ren__render_visual",
        "mcp__ren__create_agent",
        "unknown",
      ];
      const statuses = ["running", "completed", "failed", "canceled"] as const;
      const threadNames = new Map<string, string>([["agent-1", "alpha"]]);
      for (let i = 0; i < 200; i++) {
        const name = rng.bool(0.7) ? rng.pick(names) : randomText(rng, 6);
        const text = randomText(rng, 18);
        const item: StepItem = rng.bool(0.2)
          ? { key: `r-${i}`, type: "reasoning", text }
          : {
              key: `t-${i}`,
              ...makeToolCall(String(i), {
                name,
                status: rng.pick(statuses),
                ...(rng.bool(0.4)
                  ? {
                      error: rng.bool()
                        ? text
                        : {
                            exit_code: rng.pick([0, 1, Number.NaN, Number.POSITIVE_INFINITY]),
                            text,
                          },
                    }
                  : {}),
                detail: {
                  type: rng.pick([
                    "read",
                    "edit",
                    "write",
                    "shell",
                    "search",
                    "fetch",
                    "sub_agent",
                    "worktree_setup",
                    "plan",
                    "plain_text",
                    "unknown",
                  ]),
                  filePath: text,
                  command: text,
                  query: text,
                  url: text,
                  description: text,
                  branchName: text,
                  label: text,
                  text,
                  input: rng.bool() ? { query: text } : null,
                  output: rng.bool() ? text : { content: [{ type: "text", text }] },
                  oldString: text,
                  newString: randomText(rng, 10),
                  ...(rng.bool(0.2)
                    ? {}
                    : { offset: rng.pick([-1, 0, 5, Number.NaN, Number.POSITIVE_INFINITY]) }),
                  ...(rng.bool(0.2)
                    ? {}
                    : { limit: rng.pick([-2, 0, 10, Number.NaN, Number.POSITIVE_INFINITY]) }),
                },
              }),
            };
        const desc = item.type === "tool_call" ? describeTool(item, threadNames) : null;
        const step = describeStep(item, threadNames);
        expect(typeof (desc ?? step).target).toBe("string");
        const wellFormedOk =
          item.type !== "reasoning" || !item.text.isWellFormed() || step.target.isWellFormed();
        expect(wellFormedOk).toBe(true);
        const sections = describeStepSections(item, "/tmp");
        expect(toolSectionKeys(sections).length).toBe(sections.length);
        expect(sameToolStep(step, step)).toBe(true);
        const slot = stepSlot(item);
        expect(sameStepSlot(slot, slot)).toBe(true);
        expect(typeof stepIconKind(item)).toBe("string");
        stepStartMs(item);
        stepCompletedDurationMs(item, desc?.action);
      }
    });
  });
});
