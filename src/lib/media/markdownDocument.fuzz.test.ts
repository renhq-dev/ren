import { afterAll, describe, expect, it, vi } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import type { FileOrigin } from "./filePreview";
import type { DocumentHostMode } from "./markdownDocument";

interface Jsdom {
  window: Window & typeof globalThis;
}

const { JSDOM } = (await import("jsdom")) as {
  JSDOM: new (html: string, options?: { url?: string }) => Jsdom;
};

const APP_ORIGIN = "http://127.0.0.1:5173";
const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: `${APP_ORIGIN}/` });
vi.stubGlobal("window", dom.window);

const { default: sharedPurify } = await import("dompurify");
const { asHostId } = await import("../daemon/hostRef");
const { hasControlChar } = await import("../timeline/imageUrl");
const { LOCAL_FILE_ORIGIN } = await import("./filePreview");
const {
  extractFrontmatter,
  findHeadingElement,
  renderMarkdownDocument,
  resolveDocumentImage,
  resolveDocumentLink,
  resolveRelativePath,
} = await import("./markdownDocument");

afterAll(() => {
  vi.unstubAllGlobals();
  dom.window.close();
});

const REMOTE_ORIGIN: FileOrigin = { kind: "remote", hostId: asHostId("srv_gpu") };
const UNRESOLVED_ORIGIN: FileOrigin = { kind: "unresolved", readHostId: null };
const ALL_ORIGINS: readonly FileOrigin[] = [LOCAL_FILE_ORIGIN, REMOTE_ORIGIN, UNRESOLVED_ORIGIN];
const ALL_MODES: readonly DocumentHostMode[] = ["local", "remote", "unresolved"];

const FORBIDDEN_ELEMENTS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "style",
  "base",
  "meta",
  "link",
  "form",
  "textarea",
  "select",
  "foreignobject",
  "math",
  "svg",
  "video",
  "audio",
  "source",
  "track",
  "picture",
  "noscript",
  "template",
  "applet",
  "frame",
  "frameset",
  "portal",
  "fencedframe",
]);

const FORBIDDEN_ATTRS = new Set([
  "style",
  "xlink:href",
  "formaction",
  "srcdoc",
  "srcset",
  "action",
  "ping",
  "poster",
  "title",
  "id",
  "name",
  "data-host-id",
  "data-context-scope",
  "data-media-viewer-video-src",
  "data-media-viewer-video-path",
  "data-thread-id",
  "data-ren-trust",
]);

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|livescript|mocha|file|blob|ftp):/i;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_PNG = "data:image/png;base64,iVBORw0KGgo=";
const EVIL_SVG_DATA = "data:image/svg+xml,<svg onload=alert(1)>";
const EVIL_SVG_B64 = `data:image/svg+xml;base64,${btoa("<svg><script>alert(1)</script></svg>")}`;

function stripAsciiControlAndSpace(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) out += value[i];
  }
  return out;
}

function mutateCase(rng: SeededPrng, text: string): string {
  let out = "";
  for (const ch of text) out += rng.bool(0.45) ? ch.toUpperCase() : ch.toLowerCase();
  return out;
}

function randomAdversarialPath(rng: SeededPrng): string {
  const base = rng.pick([
    "../secret.md",
    "../../../../etc/passwd",
    "..\\..\\etc\\passwd",
    "%2e%2e/%2e%2e/etc/passwd",
    "%252e%252e/secret.md",
    "notes%00.md",
    "notes\0.md",
    "C:\\Windows\\win.ini",
    "D:/Users/me/secret.txt",
    "//evil.test/x.png",
    `//127.0.0.1:5173/local-image?path=%2Fetc%2Fpasswd`,
    "/local-image?path=%2Fetc%2Fpasswd",
    "/LOCAL-IMAGE?path=%2Fetc%2Fpasswd",
    "./local-image?path=%2Fetc%2Fpasswd",
    ".\\local-image?path=%2Fetc%2Fpasswd",
    "\\api\\daemon",
    "/\\127.0.0.1:5173/local-image?path=%2Fetc%2Fpasswd",
    "\\\\evil.test\\x.png",
    "/%61pi/daemon",
    "/%6cocal-image?path=%2Fetc%2Fpasswd",
    "/local-video?path=%2Fetc%2Fpasswd",
    "/local-visual?path=%2Ftmp%2Fx.html",
    "/api/daemon",
    "/api/restart",
    `${APP_ORIGIN}/api/daemon`,
    `${APP_ORIGIN}/local-image?path=%2Fetc%2Fpasswd`,
    `${APP_ORIGIN}/other.png`,
    "https://other.test/local-image?path=%2Ftmp%2Fa.png",
    "https://other.test/api/daemon",
    "javascript:alert(1)",
    "java\tscript:alert(1)",
    "\x01javascript:alert(1)",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "file:///tmp/a%00.png",
    "sandbox:/etc/passwd",
    "data:text/html,<script>alert(1)</script>",
    EVIL_SVG_DATA,
    EVIL_SVG_B64,
    SAFE_PNG,
    "https://cdn.example.com/pic.png",
    "./diagram.png",
    "./sibling.md#L10-L20",
    "#constructor",
    "#__proto__",
    "mailto:test@example.com",
  ]);
  return rng.bool(0.25) ? mutateCase(rng, base) : base;
}

function randomFrontmatter(rng: SeededPrng): string {
  const mode = rng.int(8);
  if (mode === 0) return "";
  if (mode === 1) {
    return [
      rng.bool(0.5) ? "\uFEFF---" : "---",
      "__proto__: polluted",
      "constructor: nope",
      "toString: safe",
      `title: "${rng.pick(["Hello", 'Escaped \\"quote\\"', "Unclosed", "A # comment"])}"`,
      `tags: [${rng.pick(["a, b", "'O''Brien', '24'", "[nested]", "unterminated"])}]`,
      rng.bool(0.5) ? "---" : "...",
      "",
    ].join(rng.bool(0.3) ? "\r\n" : "\n");
  }
  if (mode === 2) {
    return "---\n---\n\n";
  }
  if (mode === 3) {
    return "---\nkey: |\n  [draft\n  body\n---\n";
  }
  if (mode === 4) {
    return "---\n# unclosed frontmatter\nkey: val\n";
  }
  if (mode === 5) {
    return "---\n\n# Horizontal rule heading\n\n---\n\n";
  }
  if (mode === 6) {
    return `---\n'quoted-key': 'it''s fine' # comment\nobj: { a: 1 }\n${" ".repeat(20)}nested: 1\n---\n`;
  }
  return `---\nkey: a\0b\nlist:\n  - one\n  - two\n---\n`;
}

function collectDocumentDomViolations(
  segmentsHtml: readonly string[],
  hostMode: DocumentHostMode,
  forgedPaths: ReadonlySet<string>,
): string[] {
  const violations: string[] = [];
  const seenSlugs = new Set<string>();
  const tpl = dom.window.document.createElement("template");
  tpl.innerHTML = segmentsHtml.join("\n");
  const elements = Array.from(tpl.content.querySelectorAll("*"));

  for (const el of elements) {
    const tag = el.localName.toLowerCase();
    if (FORBIDDEN_ELEMENTS.has(tag)) {
      violations.push(`forbidden element <${tag}>`);
      continue;
    }
    if (tag === "input") {
      const okCheckbox =
        el.getAttribute("type")?.toLowerCase() === "checkbox" &&
        el.hasAttribute("disabled") &&
        !el.hasAttribute("src");
      if (!okCheckbox) violations.push(`forbidden <input> ${el.outerHTML}`);
    }

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith("on")) {
        violations.push(`event handler ${attr.name} on <${tag}>`);
      }
      if (FORBIDDEN_ATTRS.has(name)) {
        violations.push(`forbidden attr ${attr.name}="${value}" on <${tag}>`);
      }
      if (name === "data-md-heading") {
        if (!HEADING_TAGS.has(tag)) {
          violations.push(`forged data-md-heading="${value}" on <${tag}>`);
        } else if (seenSlugs.has(value)) {
          violations.push(`duplicate data-md-heading="${value}"`);
        } else {
          seenSlugs.add(value);
        }
      }
      if (name === "data-file-path") {
        if (tag !== "button" || forgedPaths.has(value) || hasControlChar(value)) {
          violations.push(`forged/invalid data-file-path="${value}" on <${tag}>`);
        }
      }
      if (name === "data-remote-image-path") {
        if (
          hostMode !== "remote" ||
          tag !== "img" ||
          forgedPaths.has(value) ||
          hasControlChar(value)
        ) {
          violations.push(
            `invalid data-remote-image-path="${value}" on <${tag}> (mode=${hostMode})`,
          );
        }
      }
      if (name === "href") {
        const trimmed = value.trim();
        const stripped = stripAsciiControlAndSpace(trimmed);
        if (
          hasControlChar(trimmed) ||
          DANGEROUS_SCHEME_RE.test(stripped) ||
          !/^(?:https?:\/\/|mailto:|#)/i.test(trimmed)
        ) {
          violations.push(`unsafe href="${value}" on <${tag}>`);
        }
        if (/^https?:\/\//i.test(trimmed)) {
          if (el.getAttribute("target") !== "_blank") {
            violations.push(`missing target=_blank on <a href="${value}">`);
          }
          if (el.getAttribute("rel") !== "noopener noreferrer") {
            violations.push(`missing rel=noopener noreferrer on <a href="${value}">`);
          }
        } else if (el.hasAttribute("target") || el.hasAttribute("rel")) {
          violations.push(`unexpected target/rel on non-http <a href="${value}">`);
        }
      }
      if (name === "src") {
        if (tag !== "img") {
          violations.push(`src on non-img <${tag}>`);
          continue;
        }
        const trimmed = value.trim();
        const stripped = stripAsciiControlAndSpace(trimmed);
        if (
          hasControlChar(trimmed) ||
          DANGEROUS_SCHEME_RE.test(stripped) ||
          (/^data:/i.test(stripped) && !SAFE_DATA_IMAGE_RE.test(trimmed))
        ) {
          violations.push(`unsafe img src="${value}"`);
        }
        const lower = trimmed.toLowerCase();
        if (
          lower.startsWith("/api/") ||
          lower.startsWith("/local-visual") ||
          lower.startsWith("/local-video") ||
          lower.startsWith("//")
        ) {
          violations.push(`internal/protocol-relative img src="${value}"`);
        }
        if (hostMode !== "local") {
          if (
            lower.startsWith("/local-image") ||
            lower.startsWith(`${APP_ORIGIN.toLowerCase()}/`)
          ) {
            violations.push(`local-only img src="${value}" in mode=${hostMode}`);
          }
        }
        if (!/^data:/i.test(stripped)) {
          try {
            const parsed = new URL(trimmed, `${APP_ORIGIN}/`);
            let pathLower: string;
            try {
              pathLower = decodeURIComponent(parsed.pathname).toLowerCase();
            } catch {
              pathLower = parsed.pathname.toLowerCase();
            }
            if (
              pathLower.startsWith("/api/") ||
              pathLower === "/local-visual" ||
              pathLower === "/local-video"
            ) {
              violations.push(`edge-route img src="${value}"`);
            }
            if (
              hostMode !== "local" &&
              (pathLower === "/local-image" || parsed.origin === APP_ORIGIN)
            ) {
              violations.push(`local-origin img src="${value}" in mode=${hostMode}`);
            }
            if (pathLower === "/local-image" && trimmed.includes("\\")) {
              violations.push(`backslash local-image src="${value}"`);
            }
          } catch {
            violations.push(`unparseable img src="${value}"`);
          }
        }
      }
    }
  }
  return violations;
}

function buildAdversarialDocument(
  rng: SeededPrng,
  caseIndex: number,
): { source: string; forgedPaths: Set<string> } {
  const forgedPaths = new Set<string>();
  const parts: string[] = [];
  const fm = randomFrontmatter(rng);
  if (fm) parts.push(fm);

  const clobberNames = [
    "constructor",
    "__proto__",
    "toString",
    "body",
    "document",
    "root",
    "Usage",
  ];
  const count = 4 + rng.int(6);
  for (let i = 0; i < count; i++) {
    const p = randomAdversarialPath(rng);
    const forgedFile = `/forged/doc-secret-${caseIndex}-${i}.md`;
    const forgedImg = `/forged/doc-img-${caseIndex}-${i}.png`;
    forgedPaths.add(forgedFile);
    forgedPaths.add(forgedImg);

    switch (rng.int(14)) {
      case 0:
        parts.push(`# ${rng.pick(clobberNames)}`);
        break;
      case 1:
        parts.push(`## ${rng.pick(clobberNames)} ${rng.bool(0.5) ? "1" : ""}`);
        break;
      case 2:
        parts.push(`![img-${i}](${p}) and [link-${i}](${p})`);
        break;
      case 3:
        parts.push(
          `<div data-host-id="h" data-context-scope="c" data-md-heading="spoof-${i}" data-file-path="${forgedFile}" data-remote-image-path="${forgedImg}" id="body" name="document" style="background:url(https://evil.test/x)" onclick="alert(1)">raw</div>`,
        );
        break;
      case 4:
        parts.push(
          `<button type="button" class="ren-file-link" data-file-path="${forgedFile}">fake</button><img data-remote-image-path="${forgedImg}" alt="fake"><span data-thread-id="t1">t</span>`,
        );
        break;
      case 5:
        parts.push(
          `<script>alert(1)</script><iframe src="${p}" srcdoc="<script>1</script>"></iframe><style>body{display:none}</style><object data="${p}"></object><embed src="${p}">`,
        );
        break;
      case 6:
        parts.push(
          `<svg onload="alert(1)"><foreignObject><script>1</script></foreignObject><a xlink:href="${p}"><text>x</text></a></svg><math><annotation-xml encoding="text/html"><script>1</script></annotation-xml></math>`,
        );
        break;
      case 7:
        parts.push(
          `<form action="/api/restart"><input type="image" src="/local-image?path=%2Fetc%2Fpasswd"><input type="checkbox" disabled><textarea>x</textarea><select><option>a</option></select></form>`,
        );
        break;
      case 8:
        parts.push(
          `<img src="${p}" srcset="/local-image?path=%2Fetc%2Fpasswd 2x" onerror="alert(1)"><picture><source srcset="/local-image?path=%2Fetc%2Fpasswd"></picture><video src="/local-video?path=/etc/passwd" poster="/local-image?path=/etc/passwd"></video>`,
        );
        break;
      case 9:
        parts.push(
          `<a href="${p}" target="_top" rel="opener" onclick="alert(1)">raw-a</a> [ref][constructor] [ref2][__proto__]`,
        );
        break;
      case 10:
        parts.push("```ts\nconst x = `</div><script>alert(1)</script>`;\n```");
        break;
      case 11:
        parts.push(`- [x] Real task ${i}\n- [ ] Pending ${i}`);
        break;
      case 12:
        parts.push(`<!--><script>alert(1)</script><!-- --><a href="./safe-${i}.md">safe</a>`);
        break;
      default:
        parts.push(`[Visual](file:///tmp/vis-${i}.html "visual")\n\n![clip](/tmp/clip-${i}.mp4)`);
        break;
    }
  }

  return { source: parts.join("\n\n"), forgedPaths };
}

describe("markdownDocument adversarial security & provenance fuzzing", () => {
  it("fuzzes resolveRelativePath, resolveDocumentLink, and resolveDocumentImage across 300 seeded adversarial inputs", async () => {
    await runSeeded("markdown-doc-resolvers", 0x4d44_5201, (rng) => {
      const baseDirs = ["/Users/me/ren/docs", "/home/dev/a/b", "/", ""];
      const violations: string[] = [];

      for (let i = 0; i < 300; i++) {
        const baseDir = rng.pick(baseDirs);
        const input = randomAdversarialPath(rng);
        const mode = rng.pick(ALL_MODES);
        const ctx = `case=${i} mode=${mode} base=${JSON.stringify(baseDir)} input=${JSON.stringify(input)}`;

        const rel = resolveRelativePath(baseDir, input);
        if (!rel.startsWith("/")) violations.push(`rel not absolute: ${ctx}`);

        const link = resolveDocumentLink(input, baseDir);
        if (link) {
          if (link.kind === "external") {
            if (!/^(?:https?:\/\/|mailto:)/i.test(link.href) || hasControlChar(link.href)) {
              violations.push(`invalid ext link ${link.href}: ${ctx}`);
            }
          } else if (link.kind === "anchor") {
            if (!link.href.startsWith("#") || hasControlChar(link.href)) {
              violations.push(`invalid anchor ${link.href}: ${ctx}`);
            }
          } else if (
            !link.link.path.startsWith("/") ||
            link.link.path === "/" ||
            hasControlChar(link.link.path)
          ) {
            violations.push(`invalid file link ${link.link.path}: ${ctx}`);
          }
        }

        const img = resolveDocumentImage(input, baseDir, mode);
        if (img.kind === "local") {
          if (mode !== "local" || !img.src.startsWith("/local-image?") || hasControlChar(img.src)) {
            violations.push(`invalid local img ${img.src}: ${ctx}`);
          }
        } else if (img.kind === "remote") {
          const lower = img.path.toLowerCase();
          if (
            mode !== "remote" ||
            !img.path.startsWith("/") ||
            hasControlChar(img.path) ||
            lower.startsWith("/api/") ||
            lower === "/local-image" ||
            lower === "/local-visual" ||
            lower === "/local-video"
          ) {
            violations.push(`invalid remote img ${img.path}: ${ctx}`);
          }
        } else if (img.kind === "external") {
          const okExt = /^https?:\/\//i.test(img.src) || SAFE_DATA_IMAGE_RE.test(img.src);
          if (!okExt || hasControlChar(img.src)) {
            violations.push(`invalid ext img ${img.src}: ${ctx}`);
          } else if (/^https?:\/\//i.test(img.src)) {
            const parsed = new URL(img.src);
            const pathLower = parsed.pathname.toLowerCase();
            if (
              pathLower.startsWith("/api/") ||
              pathLower === "/local-visual" ||
              pathLower === "/local-video" ||
              (mode !== "local" && (pathLower === "/local-image" || parsed.origin === APP_ORIGIN))
            ) {
              violations.push(`blocked ext img leaked ${img.src}: ${ctx}`);
            }
          }
        } else if (img.kind === "video") {
          if (!img.link.path.startsWith("/") || hasControlChar(img.link.path)) {
            violations.push(`invalid video path ${img.link.path}: ${ctx}`);
          }
        }
      }

      expect(violations).toEqual([]);
    });
  });

  it("fuzzes extractFrontmatter and renderMarkdownDocument across 50 seeded adversarial documents in all host modes", async () => {
    let sawMarkdownBlocks = 0;
    let sawRemoteImages = 0;
    let sawLocalImages = 0;

    await runSeeded("markdown-doc-render", 0x4d44_4402, (rng) => {
      for (let i = 0; i < 50; i++) {
        const origin = ALL_ORIGINS[i % ALL_ORIGINS.length] ?? LOCAL_FILE_ORIGIN;
        const { source, forgedPaths } = buildAdversarialDocument(rng, i);
        const filePath =
          origin.kind === "remote" ? "/home/dev/docs/README.md" : "/Users/me/docs/README.md";
        const ctx = `case=${i} mode=${origin.kind} src=${JSON.stringify(source)}`;

        const extracted = extractFrontmatter(source);
        expect(Array.isArray(extracted.entries), `fm ${ctx}`).toBe(true);
        expect(({} as Record<string, unknown>).polluted, `proto pollution ${ctx}`).toBeUndefined();

        const rendered = renderMarkdownDocument(source, { filePath, origin });
        const htmlBlocks = rendered.segments.flatMap((seg) =>
          seg.kind === "markdown" ? seg.blocks : [],
        );
        if (htmlBlocks.length > 0) sawMarkdownBlocks++;
        const joined = htmlBlocks.join("\n");
        if (origin.kind === "remote" && joined.includes("data-remote-image-path=")) {
          sawRemoteImages++;
        }
        if (origin.kind === "local" && joined.includes('src="/local-image?')) {
          sawLocalImages++;
        }

        expect(collectDocumentDomViolations(htmlBlocks, origin.kind, forgedPaths), ctx).toEqual([]);
      }
    });

    expect(sawMarkdownBlocks).toBeGreaterThan(0);
    expect(sawRemoteImages).toBeGreaterThan(0);
    expect(sawLocalImages).toBeGreaterThan(0);
  });

  it("pins regressions for forged document hooks, case/edge-route image bypasses, NUL/control paths, mailto attrs, and clobbering slugs", () => {
    for (const mode of ALL_MODES) {
      expect(resolveDocumentImage("/LOCAL-IMAGE?path=%2Fetc%2Fpasswd", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage("/local-video?path=%2Fetc%2Fpasswd", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage("/local-visual?path=%2Ftmp%2Fa.html", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage("/api/daemon", "/docs", mode)).toEqual({ kind: "blocked" });
      expect(resolveDocumentImage(`${APP_ORIGIN}/api/daemon`, "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage("./local-image?path=preview", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage(".\\local-image?path=preview", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage("\\api\\daemon", "/docs", mode)).toEqual({ kind: "blocked" });
      expect(
        resolveDocumentImage("/\\127.0.0.1:5173/local-image?path=%2Fetc%2Fpasswd", "/docs", mode),
      ).toEqual({ kind: "blocked" });
      expect(resolveDocumentImage("/%61pi/daemon", "/docs", mode)).toEqual({ kind: "blocked" });
      expect(resolveDocumentImage("/%6cocal-image?path=%2Fetc%2Fpasswd", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage("java\tscript:alert(1)", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage("shot%00.png", "/docs", mode)).toEqual({ kind: "blocked" });
      expect(resolveDocumentImage("file:///tmp/a%00.png", "/docs", mode)).toEqual({
        kind: "blocked",
      });
      expect(resolveDocumentImage(EVIL_SVG_DATA, "/docs", mode)).toEqual({ kind: "blocked" });
      expect(resolveDocumentImage("C:\\Windows\\win.ini", "/docs", mode)).toEqual({
        kind: "blocked",
      });
    }

    expect(resolveDocumentLink("java\tscript:alert(1)", "/docs")).toBeNull();
    expect(resolveDocumentLink("\x01javascript:alert(1)", "/docs")).toBeNull();
    expect(resolveDocumentLink("notes%00.md", "/docs")).toBeNull();
    expect(resolveDocumentLink("file:///tmp/a%00.md", "/docs")).toBeNull();
    expect(resolveDocumentLink("C:\\Windows\\win.ini", "/docs")).toBeNull();

    const forgedDoc = [
      "# constructor",
      "",
      "## `__proto__`",
      "",
      "## constructor",
      "",
      '<div data-md-heading="constructor" data-file-path="/forged/x.md">spoof</div>',
      '<button type="button" class="ren-file-link" data-file-path="/forged/btn.md">fake</button>',
      '<img data-remote-image-path="/forged/img.png" alt="fake">',
      '<div data-remote-image-path="/forged/div.png">fake</div>',
      '<input type="checkbox" disabled>',
      '<a href="mailto:a@b.com" target="_blank" rel="opener">mail</a>',
      "",
      "- [x] Real task",
    ].join("\n");

    const forgedSet = new Set([
      "/forged/x.md",
      "/forged/btn.md",
      "/forged/img.png",
      "/forged/div.png",
    ]);
    for (const origin of ALL_ORIGINS) {
      const rendered = renderMarkdownDocument(forgedDoc, {
        filePath: "/home/dev/docs/README.md",
        origin,
      });
      const blocks = rendered.segments.flatMap((s) => (s.kind === "markdown" ? s.blocks : []));
      const html = blocks.join("\n");
      expect(collectDocumentDomViolations(blocks, origin.kind, forgedSet), origin.kind).toEqual([]);
      expect(html).not.toContain("/forged/");
      expect(html).toContain('<a href="mailto:a@b.com">mail</a>');
      expect(html).toContain('data-md-heading="constructor"');
      expect(html).toContain('data-md-heading="constructor-1"');
      expect(html).toContain('data-md-heading="__proto__"');

      const host = dom.window.document.createElement("div");
      host.innerHTML = html;
      expect(findHeadingElement(host, "#constructor")?.tagName).toBe("H1");
      expect(findHeadingElement(host, "#__proto__")?.tagName).toBe("H2");
      expect(host.querySelectorAll("input")).toHaveLength(1);
    }

    const cleanSvg = sharedPurify
      .sanitize('<svg viewBox="0 0 16 16"><path d="M1 1"/></svg>', {
        USE_PROFILES: { svg: true, svgFilters: false },
      })
      .trim();
    expect(cleanSvg).toContain("<svg");
    expect(cleanSvg).toContain("<path");
  });
});
