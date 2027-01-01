import { afterAll, describe, expect, it, vi } from "vitest";

interface Jsdom {
  window: Window & typeof globalThis;
}

const { JSDOM } = (await import("jsdom")) as {
  JSDOM: new (html: string) => Jsdom;
};

const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
vi.stubGlobal("window", dom.window);

const { default: sharedPurify } = await import("dompurify");
const { clearMarkdownCache, renderMarkdownBlocks } = await import("./markdown");
const renderMarkdown = (markdown: string, options?: { remote?: boolean }) =>
  renderMarkdownBlocks(markdown, options).join("");

afterAll(() => {
  vi.unstubAllGlobals();
  dom.window.close();
});

describe("markdown DOMPurify isolation", () => {
  it("uses a dedicated DOMPurify instance so UsageMenu SVG sanitization still works after markdown renders", () => {
    expect(sharedPurify.isSupported).toBe(true);

    const rendered = renderMarkdown(
      '[ext](https://example.com) <span data-word="0">ok</span><script>alert(1)</script>',
    );
    expect(rendered).toContain('target="_blank"');
    expect(rendered).toContain('rel="noopener noreferrer"');
    expect(rendered).not.toContain("data-word");
    expect(rendered).not.toContain("<script");

    const blocks = renderMarkdownBlocks(
      '![shot](/Users/dev/a.png)\n\n<span data-word="1">next</span>',
    );
    expect(blocks[0]).toContain('decoding="async"');
    expect(blocks[1]).not.toContain("data-word");

    const svg =
      '<svg viewBox="0 0 16 16"><path d="M1 1" style="fill:red"/><style>.x{}</style></svg>';
    const cleanSvg = sharedPurify
      .sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: false },
        FORBID_TAGS: ["style", "script", "foreignObject", "image", "use", "a"],
        FORBID_ATTR: ["style"],
      })
      .trim();

    expect(cleanSvg.startsWith("<svg")).toBe(true);
    expect(cleanSvg).toContain("<path");
    expect(cleanSvg).not.toContain("<style");
    expect(cleanSvg).not.toContain("fill:red");
  });

  it("sanitizes a message's uncached blocks in one pass with the same output as block by block", () => {
    const parts = [
      "## Heading with `code`",
      "A paragraph with **bold**, a [link](https://example.com/a) and a [bad](javascript:alert(1)) one.",
      "- first\n- second with `x`\n  - nested",
      "> quoted\n> lines",
      '```ts\nconst a = 1 < 2 && "</div>";\n```',
      "| a | b |\n| - | - |\n| 1 | <2> |",
      "![shot](/Users/dev/a.png)",
      "   indented paragraph after a table",
    ];
    clearMarkdownCache();
    const one = parts.map((part) => renderMarkdownBlocks(part)[0]);
    clearMarkdownCache();
    const parse = vi.spyOn(dom.window.DOMParser.prototype, "parseFromString");
    try {
      const batched = renderMarkdownBlocks(parts.join("\n\n"));
      expect(parse).toHaveBeenCalledTimes(1);
      expect(batched).toEqual(one);
      expect(batched.join("")).not.toContain("javascript:");
    } finally {
      parse.mockRestore();
    }
  });

  it("only promotes Markdown file destinations when a thread directory is known", () => {
    const text = [
      "[file](./notes.md) [local](file://localhost/tmp/report.txt)",
      "[http](http://example.com) [https](https://example.com) [mail](mailto:a@b.com) [thread](thread://abc)",
      "[js](javascript:alert) [data](data:text/plain,abc) [anchor](#notes) [host](//example.com)",
      "[foreign](file://other/tmp/report.txt) [absolute](/api/daemon) [encoded](%2F%2Fhost/path)",
      "[bad](file%3A//other/a) [nul](bad%00name) [query](?q=123) [scheme](custom:thing)",
      '<a href="relative.md" data-file-path="/fake">forged</a>',
    ].join("\n\n");
    const root = dom.window.document.createElement("div");
    for (const cwd of [null, "/work", "/other", null]) {
      root.innerHTML = renderMarkdownBlocks(text, { cwd, remote: true }).join("");
      const paths = [...root.querySelectorAll("[data-file-path]")].map((el) =>
        el.getAttribute("data-file-path"),
      );
      expect(paths).toEqual(cwd ? [`${cwd}/notes.md`, "/tmp/report.txt"] : ["/tmp/report.txt"]);
      expect([...root.querySelectorAll("a[href]")].map((el) => el.getAttribute("href"))).toEqual([
        "http://example.com",
        "https://example.com",
        "mailto:a@b.com",
        "#notes",
      ]);
      expect(root.querySelector("[data-thread-id]")?.getAttribute("data-thread-id")).toBe("abc");
    }
  });

  it("strips forged data-host-id and UI hook data attributes from untrusted Markdown while keeping rendered file and thread attrs", () => {
    const forged = [
      '<div data-host-id="" data-context-scope=""><button data-file-path="/Users/me/secret.txt">secret</button></div>',
      "",
      '<span data-host-id="" data-media-viewer-video-src="/local-video?path=%2FUsers%2Fme%2Fclip.mp4" data-media-viewer-video-path="/Users/me/clip.mp4">play</span>',
      "",
      "[notes](file:///Users/me/notes:1.md) [@peer](thread://srv_gpu:abc-123) ![shot](/home/dev/shot:1.png)",
    ].join("\n");

    clearMarkdownCache();
    const single = renderMarkdown(forged, { remote: true });
    clearMarkdownCache();
    const blocks = renderMarkdownBlocks(forged, { remote: true }).join("\n");

    for (const html of [single, blocks]) {
      expect(html).not.toContain("data-host-id");
      expect(html).not.toContain("data-context-scope");
      expect(html).not.toContain("data-media-viewer-video-src");
      expect(html).not.toContain("data-media-viewer-video-path");
      expect(html).toContain('data-file-path="/Users/me/notes:1.md"');
      expect(html).toContain('data-thread-id="srv_gpu:abc-123"');
      expect(html).toContain('data-remote-image-path="/home/dev/shot:1.png"');
    }
  });

  it("marks links by their actual destination, independently of the label or fragment", () => {
    const root = dom.window.document.createElement("div");
    const paths = [
      "app.TSX#L2-L5",
      "a.CSS",
      "config.yaml",
      ".env",
      "README.md#intro",
      "data.csv",
      "plot.SVG",
      "verify.zsh",
      "Makefile",
      "Dockerfile",
      "LICENSE",
      "a.bin",
    ];
    root.innerHTML = renderMarkdown(
      paths.map((path) => `[link.txt](file:///repo/${path})`).join(" "),
    );
    const links = Array.from(root.querySelectorAll<HTMLButtonElement>("button.ren-file-link"));
    expect(links.map((el) => el.dataset.fileKind)).toEqual([
      "code",
      "config",
      "config",
      "config",
      "doc",
      "table",
      "image",
      "shell",
      "shell",
      "shell",
      "fallback",
      "fallback",
    ]);
    expect(links[0]?.dataset.fileLineEnd).toBe("5");
  });

  it("marks folders from the path or visible label while line ranges always identify files", () => {
    const root = dom.window.document.createElement("div");
    root.innerHTML = renderMarkdown(
      "[source](file:///repo/src/) [`docs/`](file:///repo/docs) [bin](file:///repo/bin) [src/](file:///repo/src/#L3-L5)",
      { remote: true },
    );
    const links = Array.from(root.querySelectorAll<HTMLButtonElement>("button[data-file-path]"));
    expect(
      links.map((link) => [link.dataset.filePath, link.hasAttribute("data-file-folder")]),
    ).toEqual([
      ["/repo/src/", true],
      ["/repo/docs", true],
      ["/repo/bin", false],
      ["/repo/src/", false],
    ]);
    expect(links.map((link) => link.dataset.fileKind)).toEqual([
      "folder",
      "folder",
      "fallback",
      "fallback",
    ]);
    expect(links[3]?.dataset.fileLineEnd).toBe("5");
  });

  it("keeps an image-only thread link free of the text mention prefix", () => {
    const root = dom.window.document.createElement("div");
    root.innerHTML = renderMarkdown("[![Notes](https://example.org/notes.png)](thread://notes)");
    const link = root.querySelector("button[data-thread-id]");
    expect(link?.querySelector("img")?.alt).toBe("Notes");
    expect(link?.textContent).toBe("");
  });

  it("falls back safely when window lacks a DOM implementation", () => {
    vi.stubGlobal("window", {});
    try {
      expect(renderMarkdown("**fallback-safe**")).toContain("<strong>fallback-safe</strong>");
    } finally {
      vi.stubGlobal("window", dom.window);
    }
  });
});
