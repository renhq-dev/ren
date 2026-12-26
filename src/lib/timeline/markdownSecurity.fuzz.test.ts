import { afterAll, describe, expect, it, vi } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import type { StreamingMarkdownState } from "./markdown";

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
const {
  clearMarkdownCache,
  hasControlChar,
  MARKDOWN_CACHE_MAX_BYTES,
  MARKDOWN_SUBCACHE_MAX_BYTES,
  markdownCacheStats,
  renderMarkdown,
  renderMarkdownBlocks,
  renderStreamingMarkdownBlocks,
  resolveImageSrc,
  trimMarkdownCache,
} = await import("./markdown");
const { completeStreamingMarkdown, PENDING_LINK_HREF } = await import("./streamingMarkdown");

afterAll(() => {
  clearMarkdownCache();
  vi.unstubAllGlobals();
  dom.window.close();
});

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

const ALWAYS_FORBIDDEN_ATTRS = new Set([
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
  "data-lightbox-video-src",
  "data-lightbox-video-path",
  "data-md-heading",
  "data-ren-trust",
]);

const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|livescript|mocha|file|blob|filesystem|ftp):/i;
const SAFE_LINK_HREF_RE = /^(?:https?:\/\/|mailto:|#)/i;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_PNG = "data:image/png;base64,iVBORw0KGgo=";

function stripAsciiControlAndSpace(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) out += value[i];
  }
  return out;
}
const EVIL_SVG_DATA = "data:image/svg+xml,<svg onload=alert(1)>";
const EVIL_SVG_B64 = `data:image/svg+xml;base64,${btoa("<svg><script>alert(1)</script></svg>")}`;

interface AllowedHooks {
  filePaths: ReadonlySet<string>;
  threadIds: ReadonlySet<string>;
  remoteImagePaths: ReadonlySet<string>;
}

const EMPTY_HOOKS: AllowedHooks = {
  filePaths: new Set(),
  threadIds: new Set(),
  remoteImagePaths: new Set(),
};

function mutateCase(rng: SeededPrng, text: string): string {
  let out = "";
  for (const ch of text) out += rng.bool(0.45) ? ch.toUpperCase() : ch.toLowerCase();
  return out;
}

function obfuscateUrl(rng: SeededPrng, url: string, allowEntities: boolean): string {
  const mode = rng.int(allowEntities ? 7 : 3);
  if (mode === 0) return mutateCase(rng, url);
  if (mode === 1) return `${rng.pick([" ", "\t", "\n", "\r", "\x01", "\x0c"])}${url}`;
  if (mode === 2 && url.length > 4) {
    const cut = 1 + rng.int(Math.min(6, url.length - 1));
    const sep = allowEntities
      ? rng.pick(["\t", "\n", "\r", "&#9;", "&#10;", "&#13;"])
      : rng.pick(["\t", "\n", "\r"]);
    return `${url.slice(0, cut)}${sep}${url.slice(cut)}`;
  }
  if (allowEntities && mode === 3) return `&#${url.charCodeAt(0)};${url.slice(1)}`;
  if (allowEntities && mode === 4) return `&#x${url.charCodeAt(0).toString(16)};${url.slice(1)}`;
  if (allowEntities && mode === 5) return url.replace(":", "&#x3a;");
  return url;
}

function randomDangerousUrl(rng: SeededPrng, allowEntities = true): string {
  const raw = rng.pick([
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    EVIL_SVG_DATA,
    EVIL_SVG_B64,
    "/api/daemon",
    "/api/restart",
    "/local-visual?path=%2Ftmp%2Fx.html",
    "/local-video?path=%2Ftmp%2Fclip.mp4",
    "/local-image?path=%2Fetc%2Fpasswd",
    "./local-image?path=preview",
    ".\\local-image?path=%2Fetc%2Fpasswd",
    "\\api\\daemon",
    "/\\127.0.0.1:5173/local-image?path=%2Fetc%2Fpasswd",
    "/%61pi/daemon",
    "/%6cocal-image?path=%2Fetc%2Fpasswd",
    `${APP_ORIGIN}/local-image?path=%2Fetc%2Fpasswd`,
    `${APP_ORIGIN}/api/daemon`,
    "//evil.test/x.png",
    "ftp://evil.test/file",
  ]);
  return obfuscateUrl(rng, raw, allowEntities);
}

function randomEventAttr(rng: SeededPrng): string {
  const name = mutateCase(
    rng,
    rng.pick([
      "onclick",
      "onerror",
      "onload",
      "onmouseover",
      "onfocus",
      "onanimationstart",
      "onpointerenter",
      "ontoggle",
    ]),
  );
  return `${name}="alert(1)"`;
}

function isDangerousUri(value: string): boolean {
  const stripped = stripAsciiControlAndSpace(value);
  if (DANGEROUS_SCHEME_RE.test(stripped)) return true;
  if (/^data:/i.test(stripped) && !SAFE_DATA_IMAGE_RE.test(value.trim())) return true;
  return false;
}

function isBlockedImageSrc(src: string, remote: boolean): boolean {
  const trimmed = src.trim();
  if (!trimmed || hasControlChar(trimmed) || isDangerousUri(trimmed)) return true;
  if (/^data:/i.test(trimmed)) return !SAFE_DATA_IMAGE_RE.test(trimmed);
  try {
    const parsed = new URL(trimmed, `${APP_ORIGIN}/`);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(parsed.pathname).toLowerCase();
    } catch {
      decodedPath = parsed.pathname.toLowerCase();
    }
    if (
      decodedPath.startsWith("/api/") ||
      decodedPath === "/local-visual" ||
      decodedPath === "/local-video"
    ) {
      return true;
    }
    if (remote && (decodedPath === "/local-image" || parsed.origin === APP_ORIGIN)) return true;
    if (decodedPath === "/local-image" && trimmed.includes("\\")) return true;
    return false;
  } catch {
    return true;
  }
}

function collectDomViolations(
  html: string,
  remote: boolean,
  allowed: AllowedHooks,
  options?: { allowTrustedListMargin?: boolean },
): string[] {
  const violations: string[] = [];
  const tpl = dom.window.document.createElement("template");
  tpl.innerHTML = html;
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
      if (name === "style") {
        const okMargin =
          options?.allowTrustedListMargin === true &&
          tag === "li" &&
          /^margin-left:\s*\d+ch$/.test(value.trim());
        if (!okMargin) violations.push(`forbidden style="${value}" on <${tag}>`);
        continue;
      }
      if (ALWAYS_FORBIDDEN_ATTRS.has(name)) {
        violations.push(`forbidden attr ${attr.name} on <${tag}>`);
      }
      if (name === "href") {
        if (isDangerousUri(value) || !SAFE_LINK_HREF_RE.test(value.trim())) {
          violations.push(`unsafe href="${value}" on <${tag}>`);
        }
        if (tag === "a" && /^https?:\/\//i.test(value.trim())) {
          if (el.getAttribute("target") !== "_blank") {
            violations.push(`missing target=_blank on external <a href="${value}">`);
          }
          if (el.getAttribute("rel") !== "noopener noreferrer") {
            violations.push(`missing rel=noopener noreferrer on external <a href="${value}">`);
          }
        }
      }
      if (name === "src") {
        if (tag !== "img") {
          violations.push(`src on non-img <${tag}>`);
        } else if (isBlockedImageSrc(value, remote)) {
          violations.push(`unsafe img src="${value}" (remote=${String(remote)})`);
        }
      }
      if (name === "data-file-path") {
        if (tag !== "button" || !allowed.filePaths.has(value)) {
          violations.push(`forged data-file-path="${value}" on <${tag}>`);
        }
      }
      if (name === "data-thread-id") {
        if (tag !== "button" || !allowed.threadIds.has(value)) {
          violations.push(`forged data-thread-id="${value}" on <${tag}>`);
        }
      }
      if (name === "data-remote-image-path") {
        if (!remote || tag !== "img" || !allowed.remoteImagePaths.has(value)) {
          violations.push(
            `forged data-remote-image-path="${value}" on <${tag}> (remote=${String(remote)})`,
          );
        }
      }
    }
  }
  return violations;
}

function buildAdversarialMarkdown(
  rng: SeededPrng,
  caseIndex: number,
  remote: boolean,
): { markdown: string; allowed: AllowedHooks } {
  const filePaths = new Set<string>();
  const threadIds = new Set<string>();
  const remoteImagePaths = new Set<string>();
  const blocks: string[] = [];
  const count = 4 + rng.int(5);

  for (let i = 0; i < count; i++) {
    const url = randomDangerousUrl(rng);
    const ev = randomEventAttr(rng);
    const forgedPath = `/forged/secret-${caseIndex}-${i}.txt`;
    const forgedThread = `forged-thread-${caseIndex}-${i}`;
    const forgedImg = `/forged/img-${caseIndex}-${i}.png`;

    switch (rng.int(16)) {
      case 0:
        blocks.push(`Text <${mutateCase(rng, "script")}>alert(1)</script> end`);
        break;
      case 1:
        blocks.push(
          `<div>x</div><style>body{background:url(https://evil.test/s.png)}</style><iframe src="${url}" srcdoc="<script>alert(1)</script>"></iframe>`,
        );
        break;
      case 2:
        blocks.push(
          `<object data="${url}"></object><embed src="${url}"><base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test"><link rel="stylesheet" href="https://evil.test/x.css">`,
        );
        break;
      case 3:
        blocks.push(
          `<form action="/api/restart"><input type="image" src="/local-image?path=%2Fetc%2Fpasswd" ${ev}><input type="text" name="body"><textarea>x</textarea><select><option>a</option></select><button formaction="${url}">go</button></form>`,
        );
        break;
      case 4:
        blocks.push(
          `<svg ${ev}><foreignObject><script>alert(1)</script></foreignObject><a xlink:href="${url}"><text>x</text></a></svg><math><mi href="${url}">m</mi></math>`,
        );
        break;
      case 5:
        blocks.push(
          `<div data-host-id="h1" data-context-scope="s1" data-lightbox-video-src="/local-video?path=/etc/passwd" data-lightbox-video-path="/etc/passwd" style="position:fixed;inset:0;background:url(https://evil.test/a.png)" ${ev}>hi</div>`,
        );
        break;
      case 6:
        blocks.push(
          `<button type="button" class="ren-file-link" data-file-path="${forgedPath}" data-file-line="1">forged</button> <span data-thread-id="${forgedThread}">forged-t</span> <img data-remote-image-path="${forgedImg}" alt="forged">`,
        );
        break;
      case 7:
        blocks.push(
          `<a href="${url}" target="_top" ${ev}>bad-a</a> <img src="${url}" srcset="/local-image?path=%2Fetc%2Fpasswd 2x" ${ev}> <video src="/local-video?path=/etc/passwd" poster="/local-image?path=/etc/passwd"></video>`,
        );
        break;
      case 8: {
        const trustedPath = `/trusted/file-${caseIndex}-${i}.ts`;
        filePaths.add(trustedPath);
        blocks.push(`See [file-${i}](file://${trustedPath}#L10-L20) and [bad](${url})`);
        break;
      }
      case 9: {
        const trustedThread = `srv_ok:thread-${caseIndex}-${i}`;
        threadIds.add(trustedThread);
        blocks.push(
          `Ask [@peer-${i}](thread://${trustedThread}) about [ext](HTTPS://example.com/${i})`,
        );
        break;
      }
      case 10: {
        const trustedImg = `/home/dev/trusted-${caseIndex}-${i}.png`;
        if (remote) remoteImagePaths.add(trustedImg);
        const mdUrl = randomDangerousUrl(rng, false);
        blocks.push(`![shot-${i}](${trustedImg}) and ![bad](${mdUrl}) and ![ok](${SAFE_PNG})`);
        break;
      }
      case 11:
        blocks.push(`## Heading ${i}\n\n- [x] Done\n- [ ] Open\n  - nested \`<script>\``);
        break;
      case 12:
        blocks.push(`| Col A | Col B |\n| :--- | ---: |\n| 1 | [ext](https://example.com/${i}) |`);
        break;
      case 13:
        blocks.push("```ts\nconst x = `</div><script>alert(1)</script>`;\n```");
        break;
      case 14: {
        const trustedSmuggle = `/trusted/smuggle-${caseIndex}-${i}.md`;
        filePaths.add(trustedSmuggle);
        blocks.push(`<div data-file-path="${forgedPath}"\n\n[ok](file://${trustedSmuggle})`);
        break;
      }
      default:
        blocks.push(
          `<!--><script>alert(1)</script><!-- --><li style="margin-left: 1ch" ${ev}>raw</li><picture><source srcset="/local-image?path=%2Fetc%2Fpasswd"><img src="${url}"></picture>`,
        );
        break;
    }
  }

  return {
    markdown: blocks.join("\n\n"),
    allowed: { filePaths, threadIds, remoteImagePaths },
  };
}

function buildMultiBlockPayload(rng: SeededPrng, caseIndex: number): string[] {
  const parts: string[] = [];
  const count = 3 + rng.int(4);
  let lastKind = -1;
  for (let i = 0; i < count; i++) {
    let kind = rng.int(9);
    if (kind === 5 && lastKind === 5) kind = 0;
    lastKind = kind;
    switch (kind) {
      case 0:
        parts.push(`## Section ${caseIndex}-${i} with \`code\``);
        break;
      case 1:
        parts.push(
          `Paragraph **bold** [ok](https://example.com/${i}) and [bad](javascript:alert(${i})).`,
        );
        break;
      case 2:
        parts.push(`| K | V |\n| --- | ---: |\n| a | \`${i}\` |\n| b | <${i}> |`);
        break;
      case 3:
        parts.push(`\`\`\`html\n</div><script>alert(${i})</script>\n\`\`\``);
        break;
      case 4:
        parts.push(`> quoted line ${i}\n> **emphasis**`);
        break;
      case 5:
        parts.push(`- [x] task ${i}\n- item\n  \`\`\`sh\n  echo "</div>"\n  \`\`\``);
        break;
      case 6:
        parts.push(
          `Raw <span onclick="alert(1)" style="color:red" data-file-path="/forged/x">hi</span><script>alert(1)</script>`,
        );
        break;
      case 7:
        parts.push(`![img-${i}](/home/dev/ok-${caseIndex}-${i}.png)`);
        break;
      default:
        parts.push(`See [mod.ts](file:///trusted/mod-${caseIndex}-${i}.ts#L${i + 1})`);
        break;
    }
  }
  return parts;
}

function buildStreamingAdversarialPayload(rng: SeededPrng, caseIndex: number): string {
  const chunks: string[] = [];
  const count = 4 + rng.int(5);
  for (let i = 0; i < count; i++) {
    switch (rng.int(10)) {
      case 0:
        chunks.push(
          `\`\`\`ts\nconst s = "</div><script>alert(${i})</script>";\nconst n = \`nested\`;`,
        );
        if (rng.bool(0.6)) chunks.push("```");
        break;
      case 1:
        chunks.push(`~~~html\n<iframe srcdoc="<script>1</script>"></iframe>`);
        if (rng.bool(0.5)) chunks.push("~~~");
        break;
      case 2:
        chunks.push(
          `See [click](javascript:alert(${i})) and [open](vbscript:msgbox(1)) and [ok](https://example.com/${i})`,
        );
        break;
      case 3:
        chunks.push(
          `Inline <script>alert(1)</script> <!-- comment <img src=x onerror=alert(1)> --> <button data-file-path="/forged/${caseIndex}">x</button>`,
        );
        break;
      case 4:
        chunks.push(`UTF8 🚀👨‍👩‍👧‍👦 日本語 مرحبا e\u0301 **bold _nested \`code\`_**`);
        break;
      case 5:
        chunks.push(
          `<svg onload="alert(1)"><foreignObject><iframe srcdoc="x"></iframe></foreignObject></svg>`,
        );
        break;
      case 6:
        chunks.push(
          `![bad](/local-image?path=%2Fetc%2Fpasswd) ![svg](${EVIL_SVG_DATA}) ![ok](${SAFE_PNG})`,
        );
        break;
      case 7:
        chunks.push(`| A | B |\n| --- | --- |\n| <img src=x onerror=alert(1)> | \`code\` |`);
        break;
      case 8:
        chunks.push(`- [x] **done** \`a\`\n- [ ] <input type="image" src="/local-image?path=/x">`);
        break;
      default:
        chunks.push(
          `> quote with <a href="javascript&#x3a;alert(1)">obf</a> and <style>body{display:none}</style>`,
        );
        break;
    }
  }
  return chunks.join(rng.bool(0.2) ? "\r\n\r\n" : "\n\n");
}

describe("markdown & streaming adversarial security fuzzing", () => {
  it("upholds parsed-DOM security invariants across 50 seeded adversarial payloads in local and remote modes", async () => {
    let sawTrustedFile = 0;
    let sawTrustedThread = 0;
    let sawTrustedRemoteImg = 0;

    await runSeeded("markdown-dom-security", 0x4d44_5301, (rng) => {
      for (let i = 0; i < 50; i++) {
        const remote = i % 2 === 1;
        const { markdown, allowed } = buildAdversarialMarkdown(rng, i, remote);
        const ctx = `case=${i} remote=${String(remote)} md=${JSON.stringify(markdown)}`;

        clearMarkdownCache();
        const singleHtml = renderMarkdown(markdown, { remote });
        clearMarkdownCache();
        const blocksHtml = renderMarkdownBlocks(markdown, { remote }).join("\n");

        expect(collectDomViolations(singleHtml, remote, allowed), `single ${ctx}`).toEqual([]);
        expect(collectDomViolations(blocksHtml, remote, allowed), `blocks ${ctx}`).toEqual([]);

        if (singleHtml.includes("data-file-path=")) sawTrustedFile++;
        if (singleHtml.includes("data-thread-id=")) sawTrustedThread++;
        if (remote && singleHtml.includes("data-remote-image-path=")) sawTrustedRemoteImg++;
      }
    });

    expect(sawTrustedFile).toBeGreaterThan(0);
    expect(sawTrustedThread).toBeGreaterThan(0);
    expect(sawTrustedRemoteImg).toBeGreaterThan(0);
  });

  it("produces equivalent, safe sanitized DOM between uncached batched and cached block-by-block renders", async () => {
    await runSeeded("markdown-batch-equivalence", 0x4d44_4202, (rng) => {
      for (let i = 0; i < 25; i++) {
        const remote = i % 2 === 1;
        const parts = buildMultiBlockPayload(rng, i);
        const doc = parts.join("\n\n");
        const allowed: AllowedHooks = {
          filePaths: new Set(
            parts.flatMap((p) =>
              Array.from(p.matchAll(/file:\/\/(\/trusted\/[^#)]+)/g), (m) => m[1] ?? ""),
            ),
          ),
          threadIds: new Set(),
          remoteImagePaths: new Set(
            remote
              ? parts.flatMap((p) =>
                  Array.from(p.matchAll(/\(\/home\/dev\/ok-[^)]+\)/g), (m) => m[0].slice(1, -1)),
                )
              : [],
          ),
        };
        const ctx = `case=${i} remote=${String(remote)} doc=${JSON.stringify(doc)}`;

        clearMarkdownCache();
        const uncached = renderMarkdownBlocks(doc, { remote });

        clearMarkdownCache();
        const prewarmed = parts.map(
          (part, idx) => renderMarkdownBlocks(`${part}\n\n__pad_${idx}__`, { remote })[0] ?? "",
        );
        const expectedMinCached = parts.some((p) => p.includes("<span")) ? 0 : parts.length;
        expect(
          markdownCacheStats().blockEntries,
          `warm cache populated ${ctx}`,
        ).toBeGreaterThanOrEqual(expectedMinCached);
        const withWarmBlocks = renderMarkdownBlocks(doc, { remote });

        expect(withWarmBlocks, `warm-vs-uncached ${ctx}`).toEqual(uncached);
        expect(prewarmed, `per-part-vs-batched ${ctx}`).toEqual(uncached);
        expect(collectDomViolations(uncached.join("\n"), remote, allowed), ctx).toEqual([]);
      }
    });
  });

  it("fuzzes incremental streaming prefixes without throwing, violating DOM invariants, or leaking cache bytes", async () => {
    await runSeeded("markdown-streaming-fuzz", 0x4d44_5303, (rng) => {
      for (let i = 0; i < 20; i++) {
        const remote = i % 2 === 1;
        const full = buildStreamingAdversarialPayload(rng, i);
        clearMarkdownCache();
        let state: StreamingMarkdownState | null = null;
        const cuts = new Set<number>([0, full.length]);
        const steps = 6 + rng.int(5);
        for (let s = 0; s < steps; s++) cuts.add(rng.int(full.length + 1));
        const sortedCuts = Array.from(cuts).sort((a, b) => a - b);

        for (const cut of sortedCuts) {
          const prefix = full.slice(0, cut);
          const ctx = `case=${i} remote=${String(remote)} cut=${cut}/${full.length} prefix=${JSON.stringify(prefix)}`;
          const completed = completeStreamingMarkdown(prefix);
          state = renderStreamingMarkdownBlocks(state, completed, { remote });
          const html = state.blocks.join("\n");
          expect(collectDomViolations(html, remote, EMPTY_HOOKS), ctx).toEqual([]);
          expect(markdownCacheStats().bytes, `streaming cache leak ${ctx}`).toBe(0);
        }
      }
    });
  });

  it("keeps markdown cache byte budgets bounded under randomized cache pressure and trim calls", async () => {
    await runSeeded("markdown-cache-budget", 0x4d44_4304, (rng) => {
      clearMarkdownCache();
      const filler = "x".repeat(420_000);
      for (let i = 0; i < 14; i++) {
        const remote = rng.bool(0.5);
        const payload = `## Doc ${i}\n\n${filler}-${i}\n\nTail ${rng.int(1000)}`;
        if (rng.bool(0.5)) {
          renderMarkdown(payload, { remote });
        } else {
          renderMarkdownBlocks(payload, { remote });
        }
        const stats = markdownCacheStats();
        const ctx = `step=${i} bytes=${stats.bytes} blockBytes=${stats.blockBytes} docBytes=${stats.docBytes}`;
        expect(stats.blockBytes, ctx).toBeLessThanOrEqual(MARKDOWN_SUBCACHE_MAX_BYTES);
        expect(stats.docBytes, ctx).toBeLessThanOrEqual(MARKDOWN_SUBCACHE_MAX_BYTES);
        expect(stats.bytes, ctx).toBeLessThanOrEqual(MARKDOWN_CACHE_MAX_BYTES);
      }

      const target = Math.floor(MARKDOWN_CACHE_MAX_BYTES * 0.15);
      trimMarkdownCache(target);
      expect(markdownCacheStats().bytes).toBeLessThanOrEqual(target);
      clearMarkdownCache();
      expect(markdownCacheStats().bytes).toBe(0);
    });
  });

  it("pins regressions for forged hooks, forbidden tags/styles, link policy, remote edge routes, and DOMPurify isolation", () => {
    clearMarkdownCache();

    const forgedHooks = [
      '<button type="button" class="ren-file-link" data-file-path="/etc/passwd" data-file-line="1">fake</button>',
      '<div data-thread-id="victim-thread" data-host-id="h1" data-context-scope="s1">fake</div>',
      '<img data-remote-image-path="/etc/passwd" alt="fake">',
      '<div data-file-path="/etc/passwd"\n\n[ok](file:///trusted/real.ts)',
      '<input type="image" src="/local-image?path=%2Fetc%2Fpasswd">',
      '<input type="checkbox" disabled>',
      '<li style="margin-left: 1ch">fake</li>',
      '<div>x</div><style>body{display:none}</style><form action="/api/restart"><textarea>a</textarea><select><option>b</option></select></form>',
      '<svg><a xlink:href="https://evil.test"><text>x</text></a></svg><math><mi>m</mi></math>',
      '<video src="/local-video?path=/etc/passwd" poster="/local-image?path=/etc/passwd"></video>',
    ].join("\n\n");

    const allowed: AllowedHooks = {
      filePaths: new Set(["/trusted/real.ts"]),
      threadIds: new Set(),
      remoteImagePaths: new Set(),
    };

    for (const remote of [false, true]) {
      clearMarkdownCache();
      const html = renderMarkdown(forgedHooks, { remote });
      expect(collectDomViolations(html, remote, allowed), `remote=${String(remote)}`).toEqual([]);
      expect(html).not.toContain("/etc/passwd");
      expect(html).not.toContain("victim-thread");
      expect(html).not.toContain("<input");
      expect(html).not.toContain("<style");
      expect(html).not.toContain("<form");
      expect(html).not.toContain("<svg");
      expect(html).not.toContain("<math");
      expect(html).not.toContain("<video");
      expect(html).not.toContain("margin-left");
    }

    clearMarkdownCache();
    const list100 = renderMarkdown("100. Hundredth item\n\n- [x] Real task");
    expect(list100).toContain('style="margin-left: 1ch"');
    expect(list100).toContain('type="checkbox"');
    expect(
      collectDomViolations(list100, false, EMPTY_HOOKS, { allowTrustedListMargin: true }),
    ).toEqual([]);

    clearMarkdownCache();
    const linkHtml = renderMarkdown(
      [
        "[upper](HTTPS://example.com/u)",
        '<a href="https://example.com/raw" target="_top">raw</a>',
        '<a href="/api/restart">api</a>',
        '<a href="//evil.test/x">proto</a>',
        '<a href="mailto:a@b.com" target="_blank" rel="opener">mail</a>',
        `[pending](${PENDING_LINK_HREF})`,
      ].join("\n\n"),
    );
    expect(collectDomViolations(linkHtml, false, EMPTY_HOOKS)).toEqual([]);
    expect(linkHtml).toContain(
      '<a href="HTTPS://example.com/u" target="_blank" rel="noopener noreferrer">upper</a>',
    );
    expect(linkHtml).toContain(
      '<a href="https://example.com/raw" target="_blank" rel="noopener noreferrer">raw</a>',
    );
    expect(linkHtml).not.toContain("/api/restart");
    expect(linkHtml).not.toContain("//evil.test");
    expect(linkHtml).toContain('<a href="mailto:a@b.com">mail</a>');

    clearMarkdownCache();
    const remoteEdgeHtml = renderMarkdown(
      [
        "![a](/local-image?path=%2Fetc%2Fpasswd)",
        "![b](/api/daemon)",
        `![c](${APP_ORIGIN}/local-image?path=%2Fetc%2Fpasswd)`,
        `![d](${EVIL_SVG_DATA})`,
      ].join("\n\n"),
      { remote: true },
    );
    expect(collectDomViolations(remoteEdgeHtml, true, EMPTY_HOOKS)).toEqual([]);
    expect(remoteEdgeHtml).not.toContain("data-remote-image-path");
    expect(remoteEdgeHtml).not.toContain("src=");

    expect(resolveImageSrc("javascript:alert(1)", false)).toBe("");
    expect(resolveImageSrc(EVIL_SVG_DATA, false)).toBe("");
    expect(resolveImageSrc("/api/daemon", false)).toBe("");
    expect(resolveImageSrc("\\api\\daemon", false)).toBe("");
    expect(resolveImageSrc(".\\local-image?path=%2Fa.png", false)).toBe("");
    expect(resolveImageSrc(".\\local-image?path=%2Fa.png", true)).toBe("");
    expect(resolveImageSrc("/\\127.0.0.1:5173/local-image?path=%2Fa.png", true)).toBe("");
    expect(resolveImageSrc("/%61pi/daemon", false)).toBe("");
    expect(resolveImageSrc("/%6cocal-image?path=%2Fa.png", true)).toBe("");
    expect(resolveImageSrc(`${APP_ORIGIN}/api/daemon`, false)).toBe("");
    expect(resolveImageSrc(`${APP_ORIGIN}/local-image?path=%2Fa.png`, true)).toBe("");
    expect(resolveImageSrc("/local-image?path=%2Fa.png", true)).toBe("");
    expect(resolveImageSrc("/tmp/a%00.png", false)).toBe("");

    const cleanSvg = sharedPurify
      .sanitize('<svg viewBox="0 0 16 16"><path d="M1 1"/></svg>', {
        USE_PROFILES: { svg: true, svgFilters: false },
      })
      .trim();
    expect(cleanSvg).toContain("<svg");
    expect(cleanSvg).toContain("<path");
  });
});
