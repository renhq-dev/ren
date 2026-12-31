import { describe, expect, it } from "vitest";
import { renderMarkdownBlocks } from "./markdown";
import { parseMessageSegments } from "./segments";
import { planFade, type FadePlan } from "./streamFade";
import { completeStreamingMarkdown as complete, PENDING_LINK_HREF } from "./streamingMarkdown";
import { must } from "../../test/assert";

const pending = (label: string) => `[${label}](${PENDING_LINK_HREF})`;
const textOf = (md: string) =>
  renderMarkdownBlocks(md)
    .map((h) =>
      h
        .replace(/<[^>]+>/g, "")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&"),
    )
    .join("");

const FIXTURES = [
  "Updated **streaming markdown** in `src/lib/markdown.ts`, see [tokens.css](file:///Users/dev/Developer/ren/src/styles/tokens.css) for sizes.",
  "## Plan\n\nShip the **streaming completer** with _tests_ and ~~no~~ fewer flashes.\n\n- **First** step with `code`\n- Second [link](https://example.com/a_b) step\n",
  "| Name | Value |\n| --- | --- |\n| **alpha** | `1` |\n| beta | 2 |\n\nDone with snake_case_names.",
  "Intro line.\n\n![Screenshot](/tmp/ren/shot.png)\n\nAfter the image.",
  "Mix **bold *both*** and *italic **both*** here.",
  "## **Bold** title\n\n- **[docs](https://example.com)** first\n- [x] **Done** task\n\n> - [x] Quoted task\n>\n> 1. **Quoted** step\n",
  'Intro.\n\n[docs]: https://example.com/docs "Docs"\n[api]: <https://example.com/api>\n\nOutro.',
  'Press <kbd class="key">Esc</kbd> when a <b and c, or a < b.\n\n- <b>Bold</b> item',
  "See [sandbox:/tmp/f.ts](sandbox:/tmp/f.ts), [/tmp/f.ts](sandbox:/tmp/f.ts:3) and [file](file:///tmp/g.ts#L2) here.",
];
const CODE_LABELS = "See [`arr[`](https://example.com/a) and [`a]b`](https://example.com/b) here.";

describe("streamingMarkdown contract", () => {
  it("completes open delimiters, drops dangling openers, and preserves escapes/snake_case/links", () => {
    for (const [input, expected] of [
      ["Updated **mark", "Updated **mark**"],
      ["**see `foo", "**see `foo`**"],
      ["**bold*", "**bold**"],
      ["**bold *both**", "**bold *both***"],
      ["**alpha ~~beta~", "**alpha ~~beta~~**"],
      ["See [`a]b`](https://example.com/a_(b)", `See ${pending("`a]b`")}`],
      ["foo **", "foo "],
      ["see ![alt](shot.pn", "see "],
      ["- a\n- [x", "- a\n"],
      ["- a\n- [ ] ", "- a\n"],
      ["- a\n- [x] D", "- a\n- [x] D"],
      ["1. a\n2. ``", "1. a\n"],
      ["Intro\nhttps://example.com/clip.mp", "Intro\n"],
      ["call snake_case", "call snake_case"],
      ["x\\*y and \\`z", "x\\*y and \\`z"],
      ["see [docs](https://exa", `see ${pending("docs")}`],
      ["Intro\n\n| a | b |\n| --- |", "Intro\n\n"],
      ["**never closed\nnext *it", "**never closed\nnext *it*"],
      ["Intro\n## **", "Intro\n"],
      ["- a\n- **[", "- a\n"],
      ["- a\n- [x] **", "- a\n"],
      ["- a\n- [x", "- a\n"],
      ["> - a\n> - [x]", "> - a\n"],
      ["## 2026", "## 2026"],
      ["Intro\n\n[docs]: https://exa", "Intro\n\n"],
      ['Intro\n\n[docs]: https://example.com "Do', "Intro\n\n"],
      ["[Note]: this is", "[Note]: this is"],
      ["see <div", "see "],
      ['see <a href="x > y', "see "],
      ["**bold</", "**bold**"],
      ["see **[", "see "],
      ["**see _<b", "**see**"],
      ["Intro\n<div", "Intro\n"],
      ["a < b", "a < b"],
      ["a <b, c", "a <b, c"],
      ["`a <div", "`a <div`"],
      ["while i<n and the", "while i<n and the"],
      ["see https://example.com<br", "see https://example.com"],
      ["- a\n- [x] ## **", "- a\n"],
      ["1. ##", ""],
      ['[id]: /docs "a \\"test\\"', ""],
      ["see [sandbox:/tmp/f.ts](sandbox:/tmp", "see "],
      ["[id]: /docs 'don\\'t st", ""],
      ["[id]: /docs (a \\) b", ""],
      ['[id]: <a\\>b> "te', ""],
      ["see [/tmp/f.ts](sandbox:/tmp", "see "],
      ["see [file](sandbox:/tmp", `see ${pending("file")}`],
    ]) {
      expect(complete(must(input))).toBe(expected);
    }
  });

  it.each([...FIXTURES, CODE_LABELS])(
    "grows monotonically without raw syntax flashes and fades each word at most once: %j",
    (fixture) => {
      let shown = "";
      let batches: FadePlan["batches"] = [];
      const faded = new Set<number>();
      for (let end = 1; end <= fixture.length; end++) {
        const md = complete(fixture.slice(0, end));
        const text = textOf(md);
        expect(renderMarkdownBlocks(md).join("")).not.toMatch(/<(h\d|li)[^>]*>(?:<hr>)?<\/\1>/);
        const rawFlash = fixture !== CODE_LABELS && /\*\*|~~|`|\]\(|\[|!\[|^#|\|/m.test(text);
        expect(rawFlash).toBe(false);
        expect(text.startsWith(shown.trimEnd())).toBe(true);
        const badHrefs =
          fixture === CODE_LABELS
            ? [
                ...renderMarkdownBlocks(md)
                  .join("")
                  .matchAll(/href="([^"]*)"/g),
              ]
                .map(([, href]) => href)
                .filter(
                  (href) => href !== "https://example.com/a" && href !== "https://example.com/b",
                )
            : [];
        expect(badHrefs).toEqual([]);
        const plan = planFade(shown, text, false, batches, end * 1000);
        const repeated: number[] = [];
        for (const word of text.matchAll(/\S+/g)) {
          if (word.index >= plan.fresh) {
            if (faded.has(word.index)) repeated.push(word.index);
            faded.add(word.index);
          }
        }
        expect(repeated).toEqual([]);
        shown = text;
        batches = plan.batches;
      }
    },
  );

  it("scans malformed definitions and tags in linear time", () => {
    const gap = " ".repeat(5_000);
    const start = performance.now();
    complete(`[id]:${gap}"x${gap}end" extra`);
    complete(`[id]: <a${gap}b${gap}< c`);
    complete(`a <b${gap}c=${gap}"x" ${"d=e ".repeat(2_000)},`);
    complete(`${"> ".repeat(5_000)}x`);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it.each([
    { text: "Intro\n\n```sh\nls *.txt\n```\n\nAfter **bold** text.", code: "ls *.txt" },
    { text: "- Run this:\n\n    ```sh\n    ls *.txt\n    ```\n\nDone.", code: "ls *.txt" },
    { text: "> ```sh\n> echo [a](b *c\n> ```\n\nDone.", code: "echo [a](b *c" },
  ])("streams fences without empty cards or partial closers: %j", ({ text, code }) => {
    for (let end = 1; end <= text.length; end++) {
      const prefix = text.slice(0, end);
      const segments = parseMessageSegments(prefix, []);
      const problems: string[] = [];
      segments.forEach((seg, i) => {
        if (seg.kind === "code" && !code.startsWith(seg.code.trimEnd())) {
          problems.push(`code:${seg.code}`);
        }
        if (seg.kind === "markdown") {
          const last = i === segments.length - 1;
          const rendered = textOf(last ? complete(seg.text) : seg.text);
          if (/\*\*/.test(rendered)) problems.push(`markdown:${rendered}`);
        }
      });
      expect(problems).toEqual([]);
    }
  });
});
