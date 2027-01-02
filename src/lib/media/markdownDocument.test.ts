import { afterAll, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";

interface Jsdom {
  window: Window & typeof globalThis;
}

const { JSDOM } = (await import("jsdom")) as {
  JSDOM: new (html: string) => Jsdom;
};

const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
vi.stubGlobal("window", dom.window);

const { asHostId } = await import("../daemon/hostRef");
const { LOCAL_FILE_ORIGIN, MAX_HIGHLIGHT_BYTES } = await import("./filePreview");
const { nextHeadingSlug, slugifyHeading } = await import("./headingSlug");
const {
  canPreviewMarkdown,
  extractFrontmatter,
  isMarkdownFilePath,
  renderMarkdownDocument,
  resolveDocumentImage,
  resolveDocumentLink,
  resolveRelativePath,
} = await import("./markdownDocument");

afterAll(() => {
  vi.unstubAllGlobals();
  dom.window.close();
});

describe("markdownDocument detection", () => {
  it("matches .md and .markdown paths case-insensitively and excludes other extensions", () => {
    for (const path of [
      "README.md",
      "/Users/me/docs/GUIDE.MD",
      "/Users/me/notes.markdown",
      "docs/SPEC.Markdown",
      ".hidden.md",
    ]) {
      expect(isMarkdownFilePath(path), path).toBe(true);
    }
    for (const path of [
      "component.mdx",
      "notes.txt",
      "README.md.bak",
      ".md",
      "/.markdown",
      "",
      "/",
    ]) {
      expect(isMarkdownFilePath(path), path).toBe(false);
    }
    expect(canPreviewMarkdown("README.md", MAX_HIGHLIGHT_BYTES)).toBe(true);
    expect(canPreviewMarkdown("README.md", MAX_HIGHLIGHT_BYTES + 1)).toBe(false);
    expect(canPreviewMarkdown("app.ts", 100)).toBe(false);
  });
});

describe("extractFrontmatter", () => {
  it("extracts simple scalar and inline array YAML frontmatter and strips the delimiter block", () => {
    const src = [
      "\uFEFF---",
      "id: file-viewer-markdown-preview",
      'title: "Markdown Preview"',
      "scope: [client, daemon]",
      "status: active # inline comment",
      "empty: ''",
      "touches:",
      "  - src/a.ts",
      "  - src/b.ts",
      "---",
      "",
      "# Heading",
    ].join("\r\n");

    const extracted = extractFrontmatter(src);
    expect(extracted.hasFrontmatter).toBe(true);
    expect(extracted.entries).toEqual([
      { key: "id", value: "file-viewer-markdown-preview" },
      { key: "title", value: "Markdown Preview" },
      { key: "scope", value: "client · daemon" },
      { key: "status", value: "active" },
    ]);
    expect(extracted.body).toBe("# Heading");
  });

  it("strips empty and complex-only YAML frontmatter without emitting metadata entries", () => {
    expect(extractFrontmatter("---\n---\nBody")).toEqual({
      entries: [],
      hasFrontmatter: true,
      body: "Body",
    });
    expect(extractFrontmatter("---\n\n---\n\nBody")).toEqual({
      entries: [],
      hasFrontmatter: true,
      body: "Body",
    });
    const complex = [
      "---",
      "touches:",
      "  - src/a.ts",
      "nested:",
      "  a: 1",
      "notes: |",
      "  multiline",
      "inlineObj: { a: 1 }",
      "---",
      "# Body",
    ].join("\n");
    expect(extractFrontmatter(complex)).toEqual({
      entries: [],
      hasFrontmatter: true,
      body: "# Body",
    });

    const quotedAndMultiline = [
      "---",
      "title: Hello",
      '"authors": [one, two]',
      "tags: [",
      "  alpha,",
      "  beta",
      "]",
      "---",
      "# Body",
    ].join("\n");
    expect(extractFrontmatter(quotedAndMultiline)).toEqual({
      entries: [
        { key: "title", value: "Hello" },
        { key: "authors", value: "one · two" },
      ],
      hasFrontmatter: true,
      body: "# Body",
    });

    const scalarBracketsAndApostrophe = [
      "---",
      "title: Guide",
      "description: | # literal",
      "  [draft",
      "  Use [ to begin a character class.",
      "tags: [Class of '24, O'Brien, Dev]",
      "---",
      "# Body",
    ].join("\n");
    expect(extractFrontmatter(scalarBracketsAndApostrophe)).toEqual({
      entries: [
        { key: "title", value: "Guide" },
        { key: "tags", value: "Class of '24 · O'Brien · Dev" },
      ],
      hasFrontmatter: true,
      body: "# Body",
    });
  });

  it("leaves non-frontmatter horizontal rules untouched", () => {
    const hrWithProse = "---\n\n# Heading\n\nA regular paragraph.\n\n---\n\nMore text.";
    expect(extractFrontmatter(hrWithProse)).toEqual({
      entries: [],
      hasFrontmatter: false,
      body: hrWithProse,
    });
    const hrUnclosed = "---\n\nHello world";
    expect(extractFrontmatter(hrUnclosed)).toEqual({
      entries: [],
      hasFrontmatter: false,
      body: hrUnclosed,
    });
    const hrHeadingOnly = "---\n\n# Only a heading\n\n---";
    expect(extractFrontmatter(hrHeadingOnly)).toEqual({
      entries: [],
      hasFrontmatter: false,
      body: hrHeadingOnly,
    });
  });
});

describe("path, link, and image resolution", () => {
  it("normalizes relative paths against baseDir and clamps at filesystem root", () => {
    expect(resolveRelativePath("/Users/me/ren/docs", "DESIGN_SYSTEM.md")).toBe(
      "/Users/me/ren/docs/DESIGN_SYSTEM.md",
    );
    expect(resolveRelativePath("/Users/me/ren/docs", "./sub/notes.md")).toBe(
      "/Users/me/ren/docs/sub/notes.md",
    );
    expect(resolveRelativePath("/Users/me/ren/docs", "../AGENTS.md")).toBe(
      "/Users/me/ren/AGENTS.md",
    );
    expect(resolveRelativePath("/Users/me/ren", "my%20notes.md")).toBe("/Users/me/ren/my notes.md");
    expect(resolveRelativePath("/a", "../../../../etc/passwd")).toBe("/etc/passwd");
  });

  it("resolves relative links, line ranges, cross-doc fragments, and blocks unsafe schemes", () => {
    const base = "/Users/me/ren/docs";
    expect(resolveDocumentLink("DESIGN_SYSTEM.md", base)).toEqual({
      kind: "file",
      link: {
        path: "/Users/me/ren/docs/DESIGN_SYSTEM.md",
        line: null,
        endLine: null,
        fragment: null,
      },
    });
    expect(resolveDocumentLink("./notes.md#L10-L20", base)).toEqual({
      kind: "file",
      link: {
        path: "/Users/me/ren/docs/notes.md",
        line: 10,
        endLine: 20,
        fragment: null,
      },
    });
    expect(resolveDocumentLink("../AGENTS.md:42-44", base)).toEqual({
      kind: "file",
      link: {
        path: "/Users/me/ren/AGENTS.md",
        line: 42,
        endLine: 44,
        fragment: null,
      },
    });
    expect(resolveDocumentLink("ARCHITECTURE.md#processes", base)).toEqual({
      kind: "file",
      link: {
        path: "/Users/me/ren/docs/ARCHITECTURE.md",
        line: null,
        endLine: null,
        fragment: "processes",
      },
    });
    expect(resolveDocumentLink("#local-section", base)).toEqual({
      kind: "anchor",
      href: "#local-section",
    });
    expect(resolveDocumentLink("https://example.com/docs", base)).toEqual({
      kind: "external",
      href: "https://example.com/docs",
    });
    for (const blocked of [
      "javascript:alert(1)",
      "javascript:123",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "/local-visual?path=/a.html",
      "//evil.example/x.md",
    ]) {
      expect(resolveDocumentLink(blocked, base), blocked).toBeNull();
    }
  });

  it("resolves images host-safely across local, remote, and unresolved hosts", () => {
    const base = "/Users/me/ren/docs";
    expect(resolveDocumentImage("./diagram.png", base, "local")).toEqual({
      kind: "local",
      src: "/local-image?path=%2FUsers%2Fme%2Fren%2Fdocs%2Fdiagram.png",
    });
    expect(resolveDocumentImage("./diagram.png", base, "remote")).toEqual({
      kind: "remote",
      path: "/Users/me/ren/docs/diagram.png",
    });
    expect(resolveDocumentImage("./diagram.png", base, "unresolved")).toEqual({
      kind: "blocked",
    });
    expect(resolveDocumentImage("https://cdn.example.com/a.png", base, "unresolved")).toEqual({
      kind: "external",
      src: "https://cdn.example.com/a.png",
    });
    expect(resolveDocumentImage("/local-image?path=%2Fetc%2Fpasswd", base, "remote")).toEqual({
      kind: "blocked",
    });
    expect(
      resolveDocumentImage("https://preview.test/local-image?path=%2Ftmp%2Fa.png", base, "remote"),
    ).toEqual({
      kind: "blocked",
    });
    expect(
      resolveDocumentImage(
        "http://127.0.0.1:5173/local-image?path=%2Ftmp%2Fa.png",
        base,
        "unresolved",
      ),
    ).toEqual({
      kind: "blocked",
    });
    expect(
      resolveDocumentImage("https://other.test/local-images/logo.png", base, "remote"),
    ).toEqual({
      kind: "external",
      src: "https://other.test/local-images/logo.png",
    });
    expect(resolveDocumentImage("https://other.test/local-image.png", base, "unresolved")).toEqual({
      kind: "external",
      src: "https://other.test/local-image.png",
    });
    expect(resolveDocumentImage("./demo.mp4", base, "remote")).toEqual({
      kind: "video",
      link: { path: "/Users/me/ren/docs/demo.mp4", line: null, endLine: null },
    });
    expect(resolveDocumentImage("javascript:alert(1)", base, "local")).toEqual({
      kind: "blocked",
    });
  });
});

describe("renderMarkdownDocument", () => {
  it("reflows wrapped paragraphs (breaks: false), enables strikethrough, and deduplicates heading slugs across code blocks", () => {
    const doc = renderMarkdownDocument(
      [
        "# Root",
        "",
        "Line one wrapped",
        "onto line two.",
        "",
        "Explicit break  ",
        "next line with ~~removed~~ text.",
        "",
        "## Usage",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "## Usage",
        "",
        "## Usage 1",
        "",
        "## Usage",
      ].join("\n"),
      { filePath: "/Users/me/ren/README.md", origin: LOCAL_FILE_ORIGIN },
    );

    expect(doc.segments.map((s) => s.kind)).toEqual(["markdown", "code", "markdown"]);
    const firstSeg = must(doc.segments[0]);
    const secondSeg = must(doc.segments[2]);
    const firstHtml = firstSeg.kind === "markdown" ? firstSeg.blocks.join("\n") : "";
    const secondHtml = secondSeg.kind === "markdown" ? secondSeg.blocks.join("\n") : "";

    expect(firstHtml).toContain('<h1 data-md-heading="root">Root</h1>');
    expect(firstHtml).not.toContain('id="root"');
    expect(firstHtml).toContain("<p>Line one wrapped\nonto line two.</p>");
    expect(firstHtml).not.toContain("Line one wrapped<br>");
    expect(firstHtml).toContain("Explicit break<br>\nnext line with <del>removed</del> text.");
    expect(firstHtml).toContain('<h2 data-md-heading="usage">Usage</h2>');
    expect(secondHtml).toContain('<h2 data-md-heading="usage-1">Usage</h2>');
    expect(secondHtml).toContain('<h2 data-md-heading="usage-1-1">Usage 1</h2>');
    expect(secondHtml).toContain('<h2 data-md-heading="usage-2">Usage</h2>');
  });

  it("handles slugifyHeading, heading entities, and nextHeadingSlug collisions deterministically", () => {
    const counts = new Map<string, number>();
    expect(slugifyHeading("Hosts and `data-host-id`")).toBe("hosts-and-data-host-id");
    expect(nextHeadingSlug("Foo", counts)).toBe("foo");
    expect(nextHeadingSlug("Foo 1", counts)).toBe("foo-1");
    expect(nextHeadingSlug("Foo", counts)).toBe("foo-2");

    const entityDoc = renderMarkdownDocument(
      [
        "# Rock &amp; Roll and `&amp;`",
        "",
        "## Caf&eacute; &mdash; Setup",
        "",
        "### Search ?country=CA&region=QC",
        "",
        "# ![App](./app.png) Guide",
        "",
        "# Guide",
        "",
        "# [Parser](./parser.ts#L42)",
      ].join("\n"),
      {
        filePath: "/Users/me/ren/README.md",
        origin: LOCAL_FILE_ORIGIN,
      },
    );
    const entityHtml =
      entityDoc.segments[0]?.kind === "markdown" ? entityDoc.segments[0].blocks.join("\n") : "";
    expect(entityHtml).toContain('data-md-heading="rock--roll-and-amp"');
    expect(entityHtml).toContain('data-md-heading="café--setup"');
    expect(entityHtml).toContain('data-md-heading="search-countrycaregionqc"');
    expect(entityHtml).toContain('data-md-heading="app-guide"');
    expect(entityHtml).toContain('<h1 data-md-heading="guide">Guide</h1>');
    expect(entityHtml).toContain('data-md-heading="parser"');
  });

  it("preserves encoded remote filenames without double-decoding and ignores prototype keys on undefined references", () => {
    const remoteEncoded = renderMarkdownDocument(
      "![screenshot](issue%231.png)\n\n![photo][constructor]",
      {
        filePath: "/home/dev/a/doc.md",
        origin: { kind: "remote", hostId: asHostId("srv_gpu") },
      },
    );
    const html =
      remoteEncoded.segments[0]?.kind === "markdown"
        ? remoteEncoded.segments[0].blocks.join("\n")
        : "";
    expect(html).toContain('data-remote-image-path="/home/dev/a/issue#1.png"');
    expect(html).toContain("![photo][constructor]");
  });

  it("splits CRLF code fences without frontmatter and resolves reference links across code fences", () => {
    const crlfDoc = renderMarkdownDocument("# Demo\r\n\r\n```ts\r\nconst x = 1;\r\n```\r\n", {
      filePath: "/Users/me/ren/README.md",
      origin: LOCAL_FILE_ORIGIN,
    });
    expect(crlfDoc.segments.map((s) => s.kind)).toEqual(["markdown", "code"]);

    const refDoc = renderMarkdownDocument(
      [
        "[Read this][guide] and ![Shot][img]",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "[guide]: ./guide.md",
        "[img]: ./shot.png",
      ].join("\n"),
      { filePath: "/Users/me/ren/docs/README.md", origin: LOCAL_FILE_ORIGIN },
    );
    expect(refDoc.segments.map((s) => s.kind)).toEqual(["markdown", "code"]);
    const firstHtml =
      refDoc.segments[0]?.kind === "markdown" ? refDoc.segments[0].blocks.join("\n") : "";
    expect(firstHtml).toContain('data-file-path="/Users/me/ren/docs/guide.md"');
    expect(firstHtml).toContain('src="/local-image?path=%2FUsers%2Fme%2Fren%2Fdocs%2Fshot.png"');
  });

  it("shares file metadata and resets stale anchor attributes across Markdown and raw HTML", () => {
    const doc = renderMarkdownDocument(
      [
        "## [Guide](../guide.md#L3-L7) [Intro](../guide.md#intro)",
        '<a href="../guide.md#L3-L7">Guide</a> <a href="../guide.md#intro">Intro</a>',
        '[Web](https://example.org) <a href="https://example.org" target="old" rel="opener">Web</a>',
        '<a href="#intro" target="old" rel="opener">Jump</a> <a href="mailto:a@b.test" target="old" rel="opener">Mail</a>',
        '<a href="/blocked" target="old" rel="opener">Blocked</a> <a target="old" rel="opener">Empty</a>',
      ].join("\n\n"),
      { filePath: "/repo/docs/index.md", origin: LOCAL_FILE_ORIGIN },
    );
    const root = dom.window.document.createElement("div");
    root.innerHTML = doc.segments.flatMap((s) => (s.kind === "markdown" ? s.blocks : [])).join("");
    expect(root.querySelector("h2")?.dataset.mdHeading).toBe("guide-intro");
    const range = ["/repo/guide.md", "3", "7", undefined, "no", "/repo/guide.md:3–7"];
    const fragment = [
      "/repo/guide.md",
      undefined,
      undefined,
      "intro",
      "no",
      "/repo/guide.md#intro",
    ];
    const buttons = [...root.querySelectorAll("button")];
    expect(
      buttons.map((button) => [
        button.dataset.filePath,
        button.dataset.fileLine,
        button.dataset.fileLineEnd,
        button.dataset.fileFragment,
        button.getAttribute("translate"),
        button.getAttribute("aria-description"),
      ]),
    ).toEqual([range, fragment, range, fragment]);
    expect(
      [...root.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.target, a.rel]),
    ).toEqual([
      ["https://example.org", "_blank", "noopener noreferrer"],
      ["https://example.org", "_blank", "noopener noreferrer"],
      ["#intro", "", ""],
      ["mailto:a@b.test", "", ""],
      [null, "", ""],
      [null, "", ""],
    ]);
  });

  it("enforces host policy on raw HTML images, inputs, styles, host/context markers, media tags, links, and ids", () => {
    const rawHtml = [
      '<img src="/local-image?path=%2Ftmp%2Fsecret.png" srcset="/local-image?path=%2Ftmp%2Fa.png 2x">',
      "",
      '<img src="./diagram.png" width="120">',
      "",
      '<picture><source srcset="/local-image?path=%2Ftmp%2Fb.png"><img src="./pic.png"></picture>',
      "",
      '<video src="/local-video?path=%2Ftmp%2Fclip.mp4" poster="/local-image?path=%2Ftmp%2Fp.png"></video>',
      "",
      '<input type="image" src="/local-image?path=%2Ftmp%2Fbtn.png"><table background="/local-image?path=%2Ftmp%2Ft.png"><tr><td style="background-image:url(/local-image?path=%2Ftmp%2Fc.png)">cell</td></tr></table>',
      "",
      '<div data-context-scope="" data-host-id=""><a href="./sibling.md">sibling</a></div>',
      "",
      '<a href="/local-visual?path=%2Ftmp%2Fv.html">route</a> <div id="root">safe</div>',
    ].join("\n");

    const remoteDoc = renderMarkdownDocument(rawHtml, {
      filePath: "/home/dev/docs/README.md",
      origin: { kind: "remote", hostId: asHostId("srv_gpu") },
    });
    const remoteHtml =
      remoteDoc.segments[0]?.kind === "markdown" ? remoteDoc.segments[0].blocks.join("\n") : "";
    expect(remoteHtml).not.toContain("/local-image");
    expect(remoteHtml).not.toContain("/local-video");
    expect(remoteHtml).not.toContain("/local-visual");
    expect(remoteHtml).not.toContain("srcset");
    expect(remoteHtml).not.toContain("<video");
    expect(remoteHtml).not.toContain("<source");
    expect(remoteHtml).not.toContain("<input");
    expect(remoteHtml).not.toContain("background=");
    expect(remoteHtml).not.toContain("style=");
    expect(remoteHtml).not.toContain("data-context-scope");
    expect(remoteHtml).not.toContain("data-host-id");
    expect(remoteHtml).not.toContain('id="root"');
    expect(remoteHtml).toContain('data-remote-image-path="/home/dev/docs/diagram.png"');
    expect(remoteHtml).toContain('width="120"');
    expect(remoteHtml).toContain('data-file-path="/home/dev/docs/sibling.md"');

    const localDoc = renderMarkdownDocument('<img src="./diagram.png" width="120">', {
      filePath: "/Users/me/docs/README.md",
      origin: LOCAL_FILE_ORIGIN,
    });
    const localHtml =
      localDoc.segments[0]?.kind === "markdown" ? localDoc.segments[0].blocks.join("\n") : "";
    expect(localHtml).toContain('src="/local-image?path=%2FUsers%2Fme%2Fdocs%2Fdiagram.png"');
    expect(localHtml).toContain('width="120"');
  });

  it("renders standalone and inline images host-safely and strips XSS payloads via DOMPurify", () => {
    const localDoc = renderMarkdownDocument(
      [
        '![Diagram](./diagram.png "Diagram caption")',
        "",
        '[Docs](https://example.com/docs "External title")',
        "",
        '<a href="https://example.com" title="Raw title">raw</a>',
        "",
        'Safe text <script>alert(1)</script><img src=x onerror="alert(2)"><span data-word="0">ok</span> [bad](javascript:alert(3))',
      ].join("\n"),
      {
        filePath: "/Users/me/ren/docs/README.md",
        origin: LOCAL_FILE_ORIGIN,
      },
    );
    const localHtml =
      localDoc.segments[0]?.kind === "markdown" ? localDoc.segments[0].blocks.join("\n") : "";
    expect(localHtml).toContain('src="/local-image?path=%2FUsers%2Fme%2Fren%2Fdocs%2Fdiagram.png"');
    expect(localHtml).not.toContain("title=");
    expect(localHtml).not.toContain("<script");
    expect(localHtml).not.toContain("onerror");
    expect(localHtml).not.toContain("javascript:");
    expect(localHtml).not.toContain("data-word");

    const tableDoc = renderMarkdownDocument(
      [
        "| Field | Value |",
        "| --- | ---: |",
        "| a | 1 |",
        "",
        '<table><tr><th scope="ROW">R</th><th scope="invalid" onclick="alert(1)" data-evil="1">X</th><td scope="col">D</td></tr></table><div scope="col">N</div><form scope="col"><input name="hasAttribute"><input name="tagName"><input name="removeAttribute"></form>',
      ].join("\n"),
      {
        filePath: "/Users/me/ren/docs/README.md",
        origin: LOCAL_FILE_ORIGIN,
      },
    );
    const tableHtml =
      tableDoc.segments[0]?.kind === "markdown" ? tableDoc.segments[0].blocks.join("\n") : "";
    expect(tableHtml).toContain('<th scope="col">Field</th>');
    expect(tableHtml).toContain('<th scope="col" align="right">Value</th>');
    expect(tableHtml).toContain('<th scope="row">R</th>');
    expect(tableHtml).toContain("<th>X</th>");
    expect(tableHtml).toContain("<td>D</td>");
    expect(tableHtml).toContain('<div class="ren-html-block">N</div>');
    expect(tableHtml).not.toContain('scope="invalid"');
    expect(tableHtml).not.toContain('<form scope="col">');
    expect(tableHtml).not.toContain("onclick");
    expect(tableHtml).not.toContain("data-evil");

    const remoteDoc = renderMarkdownDocument("![Diagram](./diagram.png)", {
      filePath: "/home/dev/docs/README.md",
      origin: { kind: "remote", hostId: asHostId("srv_gpu") },
    });
    const remoteHtml =
      remoteDoc.segments[0]?.kind === "markdown" ? remoteDoc.segments[0].blocks.join("\n") : "";
    expect(remoteHtml).not.toContain("/local-image");
    expect(remoteHtml).toContain('data-remote-image-path="/home/dev/docs/diagram.png"');

    const unresolvedDoc = renderMarkdownDocument("![Diagram](./diagram.png)", {
      filePath: "/home/dev/docs/README.md",
      origin: { kind: "unresolved", readHostId: null },
    });
    const unresolvedHtml =
      unresolvedDoc.segments[0]?.kind === "markdown"
        ? unresolvedDoc.segments[0].blocks.join("\n")
        : "";
    expect(unresolvedHtml).not.toContain("/local-image");
    expect(unresolvedHtml).not.toContain("data-remote-image-path");
  });
});
