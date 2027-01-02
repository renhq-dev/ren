import { describe, expect, it, vi } from "vitest";
import { marked } from "marked";
import {
  clearMarkdownCache,
  extractMarkdownLinks,
  MARKDOWN_CACHE_MAX_BYTES,
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  resolveImageSrc,
  type StreamingMarkdownState,
} from "./markdown";
import { completeStreamingMarkdown } from "./streamingMarkdown";
import { must } from "../../test/assert";

const renderMarkdown = (markdown: string, options?: { remote?: boolean }) =>
  renderMarkdownBlocks(markdown, options).join("");

describe("markdown rendering & security", () => {
  it("rewrites local/file:// image paths to /local-image and passes URLs/app paths through", () => {
    expect(resolveImageSrc("/Users/dev/shot.png")).toBe(
      "/local-image?path=%2FUsers%2Fdev%2Fshot.png",
    );
    expect(resolveImageSrc("file:///tmp/demo.webp")).toBe("/local-image?path=%2Ftmp%2Fdemo.webp");
    expect(resolveImageSrc("sandbox:/tmp/demo.webp")).toBe("/local-image?path=%2Ftmp%2Fdemo.webp");
    expect(resolveImageSrc("sandbox:/tmp/demo.webp", true)).toBe("");
    expect(resolveImageSrc("/home/alice/out.png")).toBe(
      "/local-image?path=%2Fhome%2Falice%2Fout.png",
    );
    for (const href of [
      "/local-image?path=%2Fa.png",
      "/favicon.png",
      "/assets/x.png",
      "//cdn.example.com/a.png",
      "http://example.com/a.png",
      "data:image/png;base64,AAAA",
      "./a.png",
    ]) {
      expect(resolveImageSrc(href)).toBe(href);
    }
  });

  it("renders markdown elements, escapes indented code, and strips unsafe/root-relative link protocols", () => {
    const html = renderMarkdown(
      "## Section\n\n**bold** `code` [link](https://example.com) ![shot](/Users/dev/a.png)",
    );
    expect(html).toContain("<h2>Section</h2>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('target="_blank"');
    expect(html).toContain('src="/local-image?path=%2FUsers%2Fdev%2Fa.png"');

    const unsafe = renderMarkdown(
      "[click](javascript:alert(1)) [file](file:///etc/passwd) [route](/local-visual?path=/a.html)",
    );
    expect(unsafe).not.toContain("javascript:");
    expect(unsafe).not.toContain("file:///etc/passwd");
    expect(unsafe).not.toContain("/local-visual");
    expect(unsafe).toContain("<a>click</a>");
    expect(unsafe).toContain('data-file-path="/etc/passwd"');
    expect(unsafe).toContain("<a>route</a>");
    expect(renderMarkdown("    const x = 1 < 2;")).toContain("<pre><code>const x = 1 &lt; 2;");
  });

  it("strikes only double-tilde pairs", () => {
    expect(renderMarkdown("~~strike~~ and ~~a ~b~ c~~")).toBe(
      "<p><del>strike</del> and <del>a ~b~ c</del></p>\n",
    );
    for (const prose of ["(~$100) to (~$50)", "(~/a) to (~/b)", "~one~"]) {
      expect(renderMarkdown(prose)).toBe(`<p>${prose}</p>\n`);
    }
  });

  it("wraps GFM tables in scroll containers once, preserves column alignment attributes, and isolates raw HTML cache context", () => {
    const table = "| Name | Role | Size |\n| :--- | :---: | ---: |\n| **a** | core | `src/a.ts` |";
    const blocks = renderMarkdownBlocks(`Intro\n\n${table}\n\nOutro`);
    expect(blocks).toHaveLength(3);
    expect(must(blocks[1]).trim()).toMatch(
      /^<div class="ren-table-wrap"><table>[\s\S]*<\/table><\/div>$/,
    );
    expect(blocks[1]).toContain('<th scope="col" align="left">Name</th>');
    expect(blocks[1]).toContain('<th scope="col" align="center">Role</th>');
    expect(blocks[1]).toContain('<th scope="col" align="right">Size</th>');
    expect(blocks[1]).toContain('<td align="center">core</td>');
    expect(blocks[1]).toContain('<td align="right"><code translate="no">src/a.ts</code></td>');
    expect(
      renderMarkdownBlocks(`- item\n\n${table.replace(/^/gm, "  ")}`)
        .join("")
        .match(/ren-table-wrap/g),
    ).toHaveLength(1);

    expect(
      renderMarkdownBlocks('Prefix <a href="https://example.com/a">\n\nhttps://example.com/b')[1],
    ).not.toContain('href="https://example.com/b"');
    expect(renderMarkdownBlocks("Intro paragraph\n\nhttps://example.com/b")[1]).toContain(
      'href="https://example.com/b"',
    );
  });

  it("stabilizes settled blocks, resolves link definitions, and matches full parses during streaming", () => {
    const unresolved = renderMarkdownBlocks("See [docs] here\n\nClosing line");
    const resolved = renderMarkdownBlocks(
      "See [docs] here\n\nClosing line\n\n[docs]: https://example.com/docs",
    );
    expect([
      resolved.length,
      must(resolved[0]).includes('href="https://example.com/docs"'),
      resolved[1] === unresolved[1],
    ]).toEqual([2, true, true]);

    const doc =
      "# Title\n\nIntro **bold**.\n\n```ts\nconst x = 1;\n\nconst y = 2;\n```\n\n| Col | Val |\n| --- | ---: |\n| a | 1 |\n\n- one\n- two\n\nFinal paragraph.";
    let state: StreamingMarkdownState | null = null;
    for (let len = 1; len <= doc.length; len += 7) {
      const partial = doc.slice(0, len);
      state = renderStreamingMarkdownBlocks(state, partial);
      expect(state.blocks).toEqual(renderMarkdownBlocks(partial, { streaming: true }));
    }
    const lexerSpy = vi.spyOn(marked, "lexer");
    try {
      state = renderStreamingMarkdownBlocks(
        state,
        doc.replace("Final paragraph.", "Final paragraph growing"),
      );
      expect(lexerSpy).toHaveBeenCalledTimes(1);
      expect(state.stableRaw).toContain("| Col | Val |");
      expect(state.blocks).toEqual(
        renderMarkdownBlocks(doc.replace("Final paragraph.", "Final paragraph growing"), {
          streaming: true,
        }),
      );
    } finally {
      lexerSpy.mockRestore();
    }

    const cr = renderStreamingMarkdownBlocks(null, "One\r\n\r\nTwo");
    expect([cr.stableRaw, cr.blocks]).toEqual(["", renderMarkdownBlocks("One\r\n\r\nTwo")]);
    const refAdded = renderStreamingMarkdownBlocks(
      renderStreamingMarkdownBlocks(null, "See [d] here\n\nMid"),
      "See [d] here\n\nMid\n\n[d]: https://example.com",
    );
    expect(refAdded.stableRaw).toBe("");
    expect(refAdded.blocks[0]).toContain('href="https://example.com"');
    const links = extractMarkdownLinks("[d]: https://example.com");
    const seeded = renderMarkdownBlocks("See [d] here\nnext\n\n[new]: https://other.test", {
      links,
      streaming: true,
    });
    expect(seeded).toHaveLength(1);
    expect(seeded[0]).toContain('href="https://example.com"');
    expect(seeded[0]).toContain("<br>");
    expect(Object.keys(links)).toEqual(["d"]);
    const htmlAdded = renderStreamingMarkdownBlocks(
      renderStreamingMarkdownBlocks(null, "Intro\n\nMid"),
      'Intro\n\nMid\n\n<a href="https://example.com/a">link</a>',
    );
    expect(htmlAdded.stableRaw).toBe("");
  });

  it.each(["- outer\n  - <kbd>x</kbd>", "| Title |\n| --- |\n| **<kbd>x</kbd>** |"])(
    "invalidates the settled prefix for nested HTML in %s",
    (tail) => {
      const prior = renderStreamingMarkdownBlocks(null, "Intro\n\nTail");
      expect(prior.stableRaw).toBe("Intro\n\n");
      const source = `Intro\n\n${tail}`;
      const next = renderStreamingMarkdownBlocks(prior, source);
      expect(next.stableRaw).toBe("");
      expect(next.blocks).toEqual(renderMarkdownBlocks(source));
    },
  );

  it("matches full renders at every streamed prefix across lists, quotes, code, and mid-stream edits", () => {
    const fragments = [
      "- one\n- two with `code`\n",
      "1. first\n2. second\n",
      "- loose a\n\n- loose b\n",
      "- item\n\n  continued inside the item\n",
      "- outer\n  - inner\n    - deepest\n",
      "1. run\n   ```sh\n   ls\n   ```\n   then wait\n2. next\n",
      "- [x] done\n- [ ] open\n",
      "> quoted line\n> second quoted line\n",
      "> - quoted list\n>\n> after quoted list\n",
      "    indented code\n\n    still indented code\n",
      "```ts\nconst x = 1;\n\nconst y = 2;\n```\n",
      "## Heading\n",
      "Setext heading\n---\n",
      "Plain paragraph with **bold** and a [link](https://example.com).\n",
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n",
      "***\n",
      "3. third\n",
      "+ plus bullet\n",
    ];
    let seed = 7;
    const pick = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return fragments[seed % fragments.length];
    };
    const docs = fragments.map(
      (frag, i) =>
        `${frag}\n${fragments[(i + 1) % fragments.length]}\n${fragments[(i + 5) % fragments.length]}`,
    );
    for (let d = 0; d < 6; d++) {
      docs.push(Array.from({ length: 8 }, () => pick()).join(seed % 3 === 0 ? "\n\n" : "\n"));
    }
    for (const doc of docs) {
      let raw: StreamingMarkdownState | null = null;
      let completed: StreamingMarkdownState | null = null;
      for (let len = 1; len <= doc.length; len++) {
        const partial = doc.slice(0, len);
        raw = renderStreamingMarkdownBlocks(raw, partial);
        expect(raw.blocks).toEqual(renderMarkdownBlocks(partial, { streaming: true }));
        const shown = completeStreamingMarkdown(partial);
        completed = renderStreamingMarkdownBlocks(completed, shown);
        expect(completed.blocks).toEqual(renderMarkdownBlocks(shown, { streaming: true }));
      }
    }

    const listFirst = "- alpha\n- beta\n\n> note\n\n    code\n\nTail paragraph\nthat keeps growing";
    const settled = renderStreamingMarkdownBlocks(null, listFirst);
    expect(settled.stableRaw).toBe("- alpha\n- beta\n\n> note\n\n    code\n\n");
    expect(renderStreamingMarkdownBlocks(null, "1. a\n\n2").stableRaw).toBe("");

    const rewrittenNext = renderStreamingMarkdownBlocks(
      renderStreamingMarkdownBlocks(null, "- first\n\nNext\n"),
      "- first\n\n- second",
    );
    expect(rewrittenNext.blocks).toEqual(
      renderMarkdownBlocks("- first\n\n- second", { streaming: true }),
    );
    expect(rewrittenNext.blocks).toHaveLength(1);
    const codeRewrite = renderStreamingMarkdownBlocks(
      renderStreamingMarkdownBlocks(null, "Intro\n\n    foo\n\nNext line\nMore"),
      "Intro\n\n    foo\n\n    bar",
    );
    expect(codeRewrite.blocks).toEqual(
      renderMarkdownBlocks("Intro\n\n    foo\n\n    bar", { streaming: true }),
    );

    const edits = [
      "- alpha\n- beta\n\nNext",
      "- alpha\n- beta\n\nNext line\n\nMore",
      "- alpha\n- beta changed\n\nNext line\n\nMore",
      "- alpha\n- beta changed\n\n- gamma\n\nMore",
      "> rewritten\n\nMore",
    ];
    let state: StreamingMarkdownState | null = null;
    for (const text of edits) {
      state = renderStreamingMarkdownBlocks(state, text);
      expect(state.blocks).toEqual(renderMarkdownBlocks(text, { streaming: true }));
    }
  });

  it("marks task items, and separates text that follows a block in a tight item", () => {
    const tasks = renderMarkdown("- [x] Done\n- [ ] Open\n  - [x] Nested\n- Plain");
    expect(
      tasks.match(/<li class="ren-task"><input type="checkbox" aria-label="Task" disabled=""/g),
    ).toHaveLength(3);
    expect(tasks.match(/checked=""/g)).toHaveLength(2);
    expect(tasks).toContain("<li>Plain</li>");

    const step = renderMarkdown("1. Run:\n   ```sh\n   ls\n   ```\n   Then wait.\n2. Next");
    expect(step).toContain(
      '<li>Run:<div class="ren-list-code" data-lang="sh"><pre><code class="language-sh">ls\n</code></pre>',
    );
    expect(step).toContain("<p>Then wait.</p>");
    expect(step).toContain("<li>Next</li>");
    expect(
      renderMarkdown("1. ```sh\n   ls\n   ```\n2. Text\n   ### Heading").match(/<li[^>]*>/g),
    ).toEqual(['<li class="ren-block-first">', "<li>"]);
  });

  it("widens only the items whose number needs more than two digits, so earlier items never move", () => {
    const list = (count: number) =>
      renderMarkdown(Array.from({ length: count }, (_, i) => `${98 + i}. Item`).join("\n"));
    expect(list(2)).not.toContain("margin-left");
    expect(list(4).match(/<li[^>]*>/g)).toEqual([
      "<li>",
      "<li>",
      '<li style="margin-left: 1ch">',
      '<li style="margin-left: 1ch">',
    ]);
    expect(renderMarkdown(Array(12).fill("1. Item").join("\n"))).not.toContain("margin-left");
  });

  it("defers remote absolute-path images without hitting /local-image", () => {
    const md =
      "See ![shot](/home/dev/shot.png) and ![chart](/root/chart.png) and ![web](https://example.com/a.png)";
    const remote = renderMarkdownBlocks(md, { remote: true })[0];
    expect(remote).not.toContain("/local-image");
    expect(remote).toContain('data-remote-image-path="/home/dev/shot.png"');
    expect(remote).toContain('data-remote-image-path="/root/chart.png"');
    expect(remote).toContain('src="https://example.com/a.png"');
    expect(renderMarkdownBlocks(md)[0]).toContain(
      'src="/local-image?path=%2Fhome%2Fdev%2Fshot.png"',
    );
  });
});

describe("file links & thread links", () => {
  it("renders file:// links and local videos as escaped chips and preserves line annotations", () => {
    const html = renderMarkdown(
      "See [Composer.tsx](file:///Users/me/src/Composer.tsx#L1018-L1026) and [x](file:///tmp/a%22%3E%3Cimg%20src=x%3E.md) and ![demo](file:///tmp/demo.mp4).",
    );
    expect(html).toContain(
      'data-file-path="/Users/me/src/Composer.tsx" data-file-line="1018" data-file-line-end="1026" translate="no"',
    );
    expect(html).toContain('data-file-path="/tmp/a&quot;&gt;&lt;img src=x&gt;.md"');
    expect(html).toContain('data-file-path="/tmp/demo.mp4"');
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="file:');
    expect(renderMarkdown("[b.ts line 5](file:///a/b.ts#L5)")).toContain(">b.ts line 5</button>");
    expect(renderMarkdown("[v12.ts](file:///a/v12.ts#L12-L40)")).toContain(
      ">v12.ts:12–40</button>",
    );
  });

  it("renders Codex sandbox: links as chips and names raw-path labels after the file", () => {
    const html = renderMarkdown(
      "See [App.tsx](sandbox:/Users/me/App.tsx:12-40) and ![demo](sandbox:/tmp/demo.mp4)",
    );
    expect(html).toContain(
      'data-file-path="/Users/me/App.tsx" data-file-line="12" data-file-line-end="40"',
    );
    expect(html).toContain(">App.tsx:12–40</button>");
    expect(html).toContain('data-file-path="/tmp/demo.mp4"');
    expect(html).not.toContain("<a>");
    expect(
      renderMarkdown("[sandbox:/Users/me/App.tsx:12](sandbox:/Users/me/App.tsx:12)"),
    ).toContain(">App.tsx:12</button>");
    const image = renderMarkdownBlocks("![shot](sandbox:/home/dev/shot.png)", { remote: true })[0];
    expect(image).toContain('data-remote-image-path="/home/dev/shot.png"');
  });

  it("renders thread links, escapes IDs, avoids double @, and skips code/SHAs/external links", async () => {
    const id = "4f8e2b1c-1111-4000-8000-000000000001";
    const button = (ref: string, label: string) =>
      `<button type="button" class="ren-thread-link" data-thread-id="${ref}">@${label}</button>`;
    expect(renderMarkdown(`Ask [@captain](thread://${id}) next.`)).toContain(
      `Ask ${button(id, "captain")} next.`,
    );
    expect(renderMarkdown(`[@@captain](thread://${id})`)).toContain(button(id, "captain"));
    expect(renderMarkdown(`[@](thread://${id})`)).toContain(button(id, "thread"));
    for (const plain of [
      `Run \`[@captain](thread://${id})\``,
      "Merged @main (a1b2c3d4)",
      "[@Beta](https://example.com)",
    ]) {
      expect(renderMarkdown(plain)).not.toContain("ren-thread-link");
    }
    expect(renderMarkdown('[@x](thread://a"b)')).not.toContain('data-thread-id="a"b"');
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
    vi.stubGlobal("window", dom.window);
    try {
      clearMarkdownCache();
      const noTitles = renderMarkdownBlocks(
        '[Docs](https://example.com "caption") ![Alt](https://example.com/a.png "img") <a href="https://example.com" title="raw">x</a>',
      ).join("\n");
      expect(noTitles).not.toContain("title=");

      const scoped = renderMarkdownBlocks(
        [
          "| Plain | Aligned |",
          "| --- | ---: |",
          "| a | 1 |",
          "",
          '<table><tr><th scope="ROW">R</th><th scope="bad" onclick="alert(1)" data-evil="1">X</th><td scope="col">D</td></tr></table><div scope="col">N</div><form scope="col"><input name="hasAttribute"><input name="tagName"><input name="removeAttribute"></form>',
        ].join("\n"),
      ).join("\n");
      expect(scoped).toContain('<th scope="col">Plain</th>');
      expect(scoped).toContain('<th scope="col" align="right">Aligned</th>');
      expect(scoped).toContain('<th scope="row">R</th>');
      expect(scoped).toContain("<th>X</th>");
      expect(scoped).toContain("<td>D</td>");
      expect(scoped).toContain('<div class="ren-html-block">N</div>');
      expect(scoped).not.toContain('scope="bad"');
      expect(scoped).not.toContain('<form scope="col">');
      expect(scoped).not.toContain("onclick");
      expect(scoped).not.toContain("data-evil");

      const htmlBlocks = renderMarkdownBlocks(
        ["<div>First block</div>", "", "Following paragraph"].join("\n"),
      );
      expect(htmlBlocks).toEqual([
        '<div class="ren-html-block">First block</div>',
        "<p>Following paragraph</p>\n",
      ]);

      const consecutiveDivs = renderMarkdownBlocks(
        ['<div class="note"><span>A</span><div>Inner</div></div>', "<div>Second</div>"].join("\n"),
      );
      expect(consecutiveDivs).toEqual([
        '<div class="note ren-html-block"><span>A</span><div>Inner</div></div>\n<div class="ren-html-block">Second</div>',
      ]);
    } finally {
      clearMarkdownCache();
      vi.unstubAllGlobals();
      dom.window.close();
    }
  });
});

describe("markdown byte cache", () => {
  it("parses single-block markdown from already-lexed tokens without calling marked.parse", () => {
    clearMarkdownCache();
    const lexerSpy = vi.spyOn(marked, "lexer");
    const parseSpy = vi.spyOn(marked, "parse");
    try {
      const blocks = renderMarkdownBlocks("Single **block** with `code`");
      expect(blocks).toEqual([
        '<p>Single <strong>block</strong> with <code translate="no">code</code></p>\n',
      ]);
      expect(lexerSpy).toHaveBeenCalledTimes(1);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      lexerSpy.mockRestore();
      parseSpy.mockRestore();
    }
  });

  it("enforces bounded doc cache budget and protects settled docs from streaming churn", () => {
    clearMarkdownCache();
    const settled = "Settled anchor paragraph cache-sentinel-1\n\nSecond settled paragraph";
    const initial = renderMarkdownBlocks(settled);
    let state: StreamingMarkdownState | null = null;
    for (let i = 0; i < 450; i++) {
      state = renderStreamingMarkdownBlocks(state, `Draft prefix\n\nStreaming delta chunk ${i}`);
      renderMarkdownBlocks(`Direct transient streaming doc ${i}\n\nTail ${i}`, { streaming: true });
    }
    const parserSpy = vi.spyOn(marked, "parser");
    try {
      expect(renderMarkdownBlocks(settled)).toBe(initial);
      expect(parserSpy).toHaveBeenCalledTimes(0);
    } finally {
      parserSpy.mockRestore();
    }

    clearMarkdownCache();
    const part = "m".repeat(900_000);
    const firstDoc = `doc-first-${part}`;
    const firstRendered = renderMarkdownBlocks(firstDoc);
    const countToExceedBudget = Math.ceil(MARKDOWN_CACHE_MAX_BYTES / (part.length * 4)) + 2;
    for (let i = 0; i < countToExceedBudget; i++) {
      renderMarkdownBlocks(`doc-fill-${i}-${part}`);
    }
    expect(renderMarkdownBlocks(firstDoc)).not.toBe(firstRendered);

    clearMarkdownCache();
    const fresh = renderMarkdownBlocks(settled);
    expect(fresh).not.toBe(initial);
  });
});
