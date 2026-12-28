import type * as LinksModule from "../links";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import { injectVisualBridge, stripVisualBridge, VISUAL_CSP } from "./visualBridge";
import { cssValueIsSafe, sanitizeInlineStyle, sanitizeStylesheet } from "./visualCss";
import {
  BLOCKED_CSS_FUNCTIONS,
  BLOCKED_CSS_PROPERTIES,
  isSafeCssUrl,
  isSafeSvgDataUrl,
} from "./visualCssPolicy";
import {
  parseComponents,
  significantNodes,
  tokenizeCss,
  type CssNode,
} from "@ren/protocol/ren/visual-css-syntax";
import { XLINK_NS } from "@ren/protocol/ren/visual-policy";
import { instantiateVisualDoc, isAbsoluteUrl, prepareVisualDoc } from "./visualDocs";
import {
  analyzeVisual,
  detectVisualMode,
  mountVisualShadow,
  sanitizeVisual,
  verifyCss,
} from "./visualShadow";
import {
  clampVisualHeight,
  createVisualDialogMessageSession,
  sanitizeVisualDraftText,
  VISUAL_MAX_COPY_CHARS,
  VISUAL_MAX_DRAFT_CHARS,
} from "./visualInteract";
import { preloadVisuals } from "./visualPreload";
import { safeImageSrc, safeLinkHref, SVG_ANIMATABLE_ATTRS } from "./visualShadowPolicy";

vi.mock("../links", async (importOriginal) => ({
  ...(await importOriginal<typeof LinksModule>()),
  openExternalUrl: vi.fn(() => true),
}));

const BANNED_ELEMENTS = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "form",
  "meta",
  "link",
  "noscript",
  "noembed",
  "noframes",
  "template",
  "canvas",
  "video",
  "audio",
  "portal",
  "fencedframe",
  "annotation-xml",
  "handler",
  "listener",
  "xmp",
  "plaintext",
]);

const BANNED_ATTRS = new Set([
  "srcdoc",
  "formaction",
  "action",
  "ping",
  "srcset",
  "autofocus",
  "popover",
  "popovertarget",
]);

const SAFE_PNG = "data:image/png;base64,iVBORw0KGgo=";
const SAFE_SVG_B64 = "data:image/svg+xml;base64,PHN2Zz48cmVjdC8+PC9zdmc+";
const EVIL_SVG_SCRIPT_B64 = `data:image/svg+xml;base64,${btoa("<svg><script>alert(1)</script></svg>")}`;
const EVIL_SVG_ONLOAD_B64 = `data:image/svg+xml;base64,${btoa("<svg onload=alert(1)></svg>")}`;
const EVIL_SVG_FO_B64 = `data:image/svg+xml;base64,${btoa("<svg><foreignObject><script>alert(1)</script></foreignObject></svg>")}`;
const EVIL_SVG_HREF_B64 = `data:image/svg+xml;base64,${btoa('<svg><a href="javascript:alert(1)"><rect/></a></svg>')}`;
const EVIL_SVG_DOTTED_NS_B64 = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" xmlns:a.b="http://www.w3.org/2000/svg"><a.b:script>alert(1)</a.b:script></svg>')}`;
const EVIL_SVG_CUSTOM_XLINK_B64 = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xl="http://www.w3.org/1999/xlink"><a xl:href="javascript:alert(1)"><rect/></a></svg>')}`;

function mutateCase(rng: SeededPrng, text: string): string {
  let out = "";
  for (const ch of text) {
    out += rng.bool(0.45) ? ch.toUpperCase() : ch.toLowerCase();
  }
  return out;
}

function obfuscateUrl(rng: SeededPrng, url: string): string {
  const mode = rng.int(6);
  if (mode === 0) return mutateCase(rng, url);
  if (mode === 1) return `${rng.pick([" ", "\t", "\n", "\r", "\x01", "\x0c"])}${url}`;
  if (mode === 2 && url.length > 4) {
    const cut = 1 + rng.int(Math.min(6, url.length - 1));
    return `${url.slice(0, cut)}${rng.pick(["\t", "\n", "\r", "&#9;", "&#10;", "&#13;"])}${url.slice(cut)}`;
  }
  if (mode === 3) {
    const code = url.charCodeAt(0);
    return `&#${code};${url.slice(1)}`;
  }
  if (mode === 4) {
    const code = url.charCodeAt(0).toString(16);
    return `&#x${code};${url.slice(1)}`;
  }
  return url;
}

function randomBadUrl(rng: SeededPrng): string {
  const raw = rng.pick([
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    "data:image/svg+xml,<svg onload=alert(1)>",
    "data:image/svg+xml;utf8,%3Csvg%20onload%3Dalert(1)%3E",
    EVIL_SVG_SCRIPT_B64,
    EVIL_SVG_ONLOAD_B64,
    EVIL_SVG_FO_B64,
    EVIL_SVG_HREF_B64,
    "https://evil.test/x.png",
    "http://evil.test/x.png",
    "//evil.test/x.png",
    "file:///etc/passwd",
    "/api/daemon",
    "blob:https://ren.test/1234",
  ]);
  return obfuscateUrl(rng, raw);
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
      "onbegin",
      "onend",
      "onrepeat",
      "onanimationstart",
      "onpointerenter",
    ]),
  );
  return `${name}="alert(1)"`;
}

function randomAdversarialHtml(rng: SeededPrng): string {
  const fragments: string[] = [];
  const count = 3 + rng.int(6);
  for (let i = 0; i < count; i++) {
    const url = randomBadUrl(rng);
    const ev = randomEventAttr(rng);
    const pick = rng.int(16);
    switch (pick) {
      case 0:
        fragments.push(`<${mutateCase(rng, "script")}>alert(1)</script>`);
        break;
      case 1:
        fragments.push(`<iframe src="${url}" srcdoc="<script>alert(1)</script>"></iframe>`);
        break;
      case 2:
        fragments.push(
          `<object data="${url}"><param name="x" value="y"></object><embed src="${url}">`,
        );
        break;
      case 3:
        fragments.push(
          `<base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test">`,
        );
        break;
      case 4:
        fragments.push(
          `<form action="/api/open-local"><button formaction="${url}" ${ev}>Go</button></form>`,
        );
        break;
      case 5:
        fragments.push(`<a href="${url}" ping="https://evil.test/p" ${ev}>link</a>`);
        break;
      case 6:
        fragments.push(`<img src="${url}" srcset="https://evil.test/a.png 2x" ${ev}>`);
        break;
      case 7:
        fragments.push(
          `<svg ${ev}><script>alert(1)</script><a xlink:href="${url}" href="${url}"><text>x</text></a></svg>`,
        );
        break;
      case 8:
        fragments.push(
          `<svg><foreignObject><iframe srcdoc="<script>alert(1)</script>"></iframe><img src="${url}" ${ev}></foreignObject></svg>`,
        );
        break;
      case 9:
        fragments.push(
          `<svg><image href="${url}" xlink:href="${url}"/><feImage href="${url}"/><use href="${url}" xlink:href="${url}"/></svg>`,
        );
        break;
      case 10:
        fragments.push(
          `<svg><set attributeName="${rng.pick(["href", "xlink:href", "onmouseover", "onclick"])}" to="javascript:alert(1)"/><animate attributeName="fill" to="url(${url})" begin="click" ${ev}/></svg>`,
        );
        break;
      case 11:
        fragments.push(
          `<math><annotation-xml encoding="text/html"><script>alert(1)</script></annotation-xml><mi href="${url}" mathbackground="url(${url})" ${ev}>x</mi></math>`,
        );
        break;
      case 12:
        fragments.push(
          `<noscript><style>body{background:url(https://evil.test/ns.png)}</style><img src="${url}" ${ev}></noscript>`,
        );
        break;
      case 13:
        fragments.push(
          `<style media="${rng.pick(["screen", "screen{} @import url(https://evil.test/a.css); @media screen", "all"])}">@import "${url}"; .x{background:url("${url}");behavior:url(#a);width:expression(alert(1))}</style>`,
        );
        break;
      case 14:
        fragments.push(
          `<div data-x="https://evil.test/e.png" style="background:attr(data-x url);color:red;background-image:\\75 rl(https://evil.test/b.png)" ${ev}><constructor foo="1"><p>ok</p></constructor></div>`,
        );
        break;
      default:
        fragments.push(
          `<!--><script>alert(1)</script><!-- --><template><script>alert(1)</script></template><a href="https://example.com/ok">ok</a><img src="${SAFE_PNG}">`,
        );
        break;
    }
  }
  return `<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1a1f26}</style></head><body>${fragments.join("")}</body></html>`;
}

const ALLOWED_AT_RULES = new Set([
  "media",
  "supports",
  "container",
  "layer",
  "keyframes",
  "-webkit-keyframes",
  "font-face",
]);

function collectCssNodeViolations(
  nodes: readonly CssNode[],
  inFontFace: boolean,
  violations: string[],
  checkBlockedProps = false,
): void {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    if (node.t === "at") {
      const name = node.v.toLowerCase();
      if (!ALLOWED_AT_RULES.has(name)) violations.push(`disallowed @${name}`);
    }
    if (
      checkBlockedProps &&
      node.t === "ident" &&
      BLOCKED_CSS_PROPERTIES.has(node.v.toLowerCase())
    ) {
      let next = i + 1;
      while (nodes[next]?.t === "ws") next++;
      if (nodes[next]?.t === ":") violations.push(`blocked prop ${node.v.toLowerCase()}`);
    }
    if (node.t === "url") {
      if (!isSafeCssUrl(node.v, inFontFace ? "font" : "image")) {
        violations.push(`unsafe url(${node.v})`);
      }
    }
    if (node.t === "func") {
      const fn = node.v.toLowerCase();
      if (BLOCKED_CSS_FUNCTIONS.has(fn)) violations.push(`blocked fn ${fn}`);
      if (fn === "url") {
        const args = significantNodes(node.kids);
        const arg = args[0];
        if (
          args.length !== 1 ||
          arg?.t !== "str" ||
          !isSafeCssUrl(arg.v, inFontFace ? "font" : "image")
        ) {
          violations.push("unsafe url() func");
        }
      } else if (fn === "attr") {
        const args = significantNodes(node.kids);
        if (args.length !== 1 || args[0]?.t !== "ident") {
          violations.push("unsafe attr() func");
        }
      } else {
        collectCssNodeViolations(
          node.kids,
          inFontFace,
          violations,
          fn === "selector" ? false : checkBlockedProps,
        );
      }
    }
    if (node.t === "block") {
      collectCssNodeViolations(node.kids, inFontFace, violations, true);
    }
  }
}

function collectCssViolations(css: string, checkSheet = true): string[] {
  const violations: string[] = [];
  const nodes = parseComponents(tokenizeCss(css));
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    if (node.t === "at") {
      const name = node.v.toLowerCase();
      if (!ALLOWED_AT_RULES.has(name)) violations.push(`disallowed @${name}`);
      const next = nodes[i + 1];
      if (name === "font-face" && next?.t === "block") {
        collectCssNodeViolations(next.kids, true, violations, true);
        i++;
        continue;
      }
    }
    collectCssNodeViolations([node], false, violations, false);
  }
  if (checkSheet && !verifyCss(css)) violations.push("verifyCss failed");
  return violations;
}

function collectDomViolations(root: ParentNode, skipRootStyles: boolean): string[] {
  const violations: string[] = [];
  for (const el of Array.from(root.querySelectorAll("*"))) {
    const tag = el.localName.toLowerCase();
    if (skipRootStyles && tag === "style" && el.parentNode === root) {
      violations.push(...collectCssViolations(el.textContent ?? "", false));
      continue;
    }
    if (BANNED_ELEMENTS.has(tag)) violations.push(`banned element <${tag}>`);
    for (const attr of Array.from(el.attributes)) {
      const lower = attr.name.toLowerCase();
      if (lower.startsWith("on")) violations.push(`event attr ${attr.name} on <${tag}>`);
      if (BANNED_ATTRS.has(lower)) violations.push(`banned attr ${attr.name} on <${tag}>`);
      if (lower === "style") {
        violations.push(...collectCssViolations(`.x{${attr.value}}`, false));
      }
      if (lower === "href" || lower === "xlink:href") {
        const val = attr.value.trim();
        if (tag === "a" || tag === "area") {
          if (safeLinkHref(val) === null) violations.push(`unsafe link ${val}`);
        } else if (tag === "image" || tag === "feimage") {
          if (!val.startsWith("#") && safeImageSrc(val) === null) {
            violations.push(`unsafe svg image ${val}`);
          }
        } else if (!val.startsWith("#")) {
          violations.push(`unsafe svg ref ${val}`);
        }
      }
      if (lower === "src") {
        if (tag !== "img" || safeImageSrc(attr.value) === null) {
          violations.push(`unsafe src ${attr.value} on <${tag}>`);
        }
      }
      if (lower === "attributename" && !SVG_ANIMATABLE_ATTRS.has(attr.value.trim())) {
        violations.push(`unsafe animate ${attr.value}`);
      }
    }
  }
  return violations;
}

function randomAdversarialCss(rng: SeededPrng): string {
  const parts: string[] = [];
  const count = 2 + rng.int(5);
  for (let i = 0; i < count; i++) {
    const url = rng.pick([
      "https://evil.test/x.png",
      "//evil.test/x.png",
      "/api/daemon",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml;utf8,<svg onload=alert(1)>",
      EVIL_SVG_SCRIPT_B64,
      EVIL_SVG_ONLOAD_B64,
      SAFE_PNG,
      SAFE_SVG_B64,
      "#grad",
    ]);
    const urlFn = rng.pick(["url", "URL", "\\75 rl", "u\\72l", "u\\72 l"]);
    const imp = rng.pick(["@import", "@IMPORT", "@\\69 mport", "@i\\6dport"]);
    const pick = rng.int(14);
    switch (pick) {
      case 0:
        parts.push(`${imp} "${url}";`);
        break;
      case 1:
        parts.push(`${imp} ${urlFn}("${url}");`);
        break;
      case 2:
        parts.push(`.a{background:${urlFn}(${url});color:red}`);
        break;
      case 3:
        parts.push(`.a{background:${urlFn}("${url}");--v:${urlFn}(${url})}`);
        break;
      case 4:
        parts.push(
          `.a{background:${rng.pick(["image-set", "-webkit-image-set", "\\69 mage-set", "cross-fade", "-webkit-cross-fade", "src", "image", "expression", "\\65 xpression"])}("${url}" 1x)}`,
        );
        break;
      case 5:
        parts.push(`.a{${rng.pick(["behavior", "\\62 ehavior", "-moz-binding"])}:url(#x)}`);
        break;
      case 6:
        parts.push(
          `.a{background:${rng.pick(["attr(data-x url)", "attr(data-x type(<url>))", "\\61 ttr(data-x url)", "attr(data-x, url(https://evil.test/x.png))"])}}`,
        );
        break;
      case 7:
        parts.push(`@font-face{font-family:X;src:${urlFn}("${url}")}`);
        break;
      case 8:
        parts.push(`@supports (background:${urlFn}("${url}")){.g{color:red}}`);
        break;
      case 9:
        parts.push(`@media (max-width:480px){body{background:${urlFn}(/*c*/${url});padding:8px}}`);
        break;
      case 10:
        parts.push(`.a{content:"/*"}.b{background:${urlFn}("${url}")}.c{content:"*/"}`);
        break;
      case 11:
        parts.push(
          `:root:hover, html.dark, body > .x{color:red;background:url(data:image/png;base64,AA)}`,
        );
        break;
      case 12:
        parts.push(`.a{content:"</style><script>alert(1)</script>";color:"unterminated\n}`);
        break;
      default:
        parts.push(
          `${"(".repeat(20 + rng.int(80))}${urlFn}("${url}")${")".repeat(20 + rng.int(80))}`,
        );
        break;
    }
  }
  return parts.join("\n");
}

function randomAdversarialInlineStyle(rng: SeededPrng): string {
  const url = rng.pick([
    "https://evil.test/x.png",
    "//evil.test/x.png",
    "/api/daemon",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:image/svg+xml;utf8,<svg onload=alert(1)>",
    EVIL_SVG_SCRIPT_B64,
    EVIL_SVG_DOTTED_NS_B64,
    SAFE_PNG,
    "#grad",
  ]);
  const urlFn = rng.pick(["url", "URL", "\\75 rl", "u\\72l"]);
  const decls: string[] = ["color:red"];
  const count = 2 + rng.int(4);
  for (let i = 0; i < count; i++) {
    const pick = rng.int(8);
    if (pick === 0) decls.push(`background:${urlFn}(${url})`);
    else if (pick === 1) decls.push(`background-image:${urlFn}("${url}")`);
    else if (pick === 2) {
      decls.push(
        `background:${rng.pick(["image-set", "-webkit-image-set", "\\69 mage-set", "cross-fade", "src", "expression", "\\65 xpression"])}("${url}" 1x)`,
      );
    } else if (pick === 3) {
      decls.push(`${rng.pick(["behavior", "\\62 ehavior", "-moz-binding"])}:url(#x)`);
    } else if (pick === 4) {
      decls.push(
        `background:${rng.pick(["attr(data-x url)", "attr(data-x type(<url>))", "\\61 ttr(data-x url)"])}`,
      );
    } else if (pick === 5) decls.push(`--v:${urlFn}("${url}")`);
    else if (pick === 6) decls.push(`@import "${url}"`);
    else decls.push("a{background:url(https://evil.test/nested.png)}");
  }
  return decls.join(";");
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("visualShadow & visualCss adversarial security fuzzing", () => {
  it("upholds Shadow DOM, URL, SVG, MathML, and CSS invariants across 150 seeded HTML mutations", async () => {
    await runSeeded("visual-shadow-fuzz", 0x51a7_0425, (rng) => {
      const parser = new DOMParser();
      for (let i = 0; i < 150; i++) {
        const html = randomAdversarialHtml(rng);
        const ctx = `case=${i} html=${html}`;
        const doc = parser.parseFromString(html, "text/html");
        const visual = sanitizeVisual(doc, document);
        const violations = collectCssViolations(visual.css, false);
        if (i % 3 === 0) {
          const host = document.createElement("div");
          document.body.appendChild(host);
          const unmount = mountVisualShadow(host, visual);
          try {
            if (!host.shadowRoot) violations.push("missing shadowRoot");
            else violations.push(...collectDomViolations(host.shadowRoot, true));
          } finally {
            unmount();
            host.remove();
          }
        } else {
          violations.push(...collectDomViolations(visual.content, false));
        }
        expect(violations, ctx).toEqual([]);
      }
    });
  });

  it("blocks every obfuscated CSS exfiltration, @import, escape, and nesting vector across 300 seeded mutations", async () => {
    await runSeeded("visual-css-fuzz", 0xc55f_0425, (rng) => {
      for (let i = 0; i < 300; i++) {
        const css = randomAdversarialCss(rng);
        const inlineInput = randomAdversarialInlineStyle(rng);
        const ctx = `case=${i} css=${css} inline=${inlineInput}`;
        const cleaned = sanitizeStylesheet(css);
        const idempotent = sanitizeStylesheet(cleaned, false);
        const inline = sanitizeInlineStyle(inlineInput);
        const violations = [
          ...collectCssViolations(cleaned, true),
          ...collectCssViolations(idempotent, false),
          ...collectCssViolations(`.x{${inline}}`, false),
        ];
        if (!inline.includes("color:red")) violations.push("inline sentinel dropped");
        expect(violations, ctx).toEqual([]);
        expect(() => cssValueIsSafe(css), ctx).not.toThrow();
      }
    });
  });

  it("enforces srcdoc eligibility and bridge isolation across 200 seeded visualDocs mutations", async () => {
    await runSeeded("visual-docs-fuzz", 0xd0c5_0425, (rng) => {
      const parser = new DOMParser();
      const token = "a1b2c3d4-e5f6-4789-a012-3456789abcde";
      const violations: string[] = [];
      for (let i = 0; i < 200; i++) {
        const poison = rng.pick([
          "none",
          "no-doctype",
          "bom",
          "noscript",
          "base",
          "refresh",
          "refresh-ws",
          "rel-a",
          "rel-area",
          "rel-svg-xlink",
          "dup-token",
          "bad-csp",
          "sandbox-only-csp",
        ]);
        const doctype =
          poison === "no-doctype"
            ? ""
            : poison === "bom"
              ? "\uFEFF<!DOCTYPE html>"
              : rng.pick(["<!DOCTYPE html>", "<!-- c --!><!doctype html>", "<!--><!DOCTYPE html>"]);
        let body = '<p>ok</p><a href="https://example.com/a">ok</a>';
        if (poison === "noscript") body += "<noscript><p>x</p></noscript>";
        if (poison === "base") body += '<base href="https://evil.test/">';
        if (poison === "refresh") {
          body += '<meta http-equiv="refresh" content="0;url=https://evil.test">';
        }
        if (poison === "refresh-ws") {
          body += '<meta http-equiv=" refresh " content="0;url=https://evil.test">';
        }
        if (poison === "rel-a") {
          body += `<a href="${rng.pick(["notes.html", "#sec", "/api/daemon", ""])}">x</a>`;
        }
        if (poison === "rel-area") body += '<map name="m"><area href="#a"></map>';
        if (poison === "rel-svg-xlink") {
          body += '<svg><a xlink:href="notes.html"><text>x</text></a></svg>';
        }
        if (poison === "dup-token") body += `<p>var T="${token}"</p>`;
        const raw = `${doctype}<html><head><style id="ren-visual-theme">:root{--bg:#1a1f26}</style></head><body>${body}</body></html>`;
        const served = injectVisualBridge(raw, token);
        const csp =
          poison === "bad-csp"
            ? `default-src 'none'; x="${rng.pick(["<", ">", '"', "&"])}"`
            : poison === "sandbox-only-csp"
              ? "sandbox allow-scripts"
              : VISUAL_CSP;
        const tpl = prepareVisualDoc(served, csp, token);
        const ctx = `case=${i} poison=${poison} html=${served}`;
        if (poison !== "none") {
          if (tpl !== null) violations.push(`${ctx}: expected null template`);
          continue;
        }
        if (tpl === null) {
          violations.push(`${ctx}: expected non-null template`);
          continue;
        }
        const freshTok = `deadbeef-0000-4000-8000-${String(i).padStart(12, "0")}`;
        const instantiated = instantiateVisualDoc(tpl, freshTok, {
          "--bg": "#0f1217",
          "--ink": "red;}</style><script>alert(1)</script>",
        });
        if (instantiated.includes("alert(1)")) violations.push(`${ctx}: theme XSS`);
        if (instantiated.split(`var T="${freshTok}"`).length !== 2) {
          violations.push(`${ctx}: token count`);
        }
        const parsed = parser.parseFromString(instantiated, "text/html");
        if (parsed.compatMode !== "CSS1Compat") violations.push(`${ctx}: quirks mode`);
        const first = parsed.head?.firstElementChild;
        if (
          first?.localName !== "meta" ||
          first.getAttribute("http-equiv")?.toLowerCase() !== "content-security-policy"
        ) {
          violations.push(`${ctx}: missing first CSP meta`);
        }
        if (parsed.querySelector("base") !== null) violations.push(`${ctx}: base survived`);
        for (const a of Array.from(parsed.querySelectorAll("a, area"))) {
          const href = a.getAttribute("href");
          if (href !== null && !isAbsoluteUrl(href)) violations.push(`${ctx}: rel href ${href}`);
          const xh = a.getAttributeNS(XLINK_NS, "href");
          if (xh !== null && !isAbsoluteUrl(xh)) violations.push(`${ctx}: rel xlink ${xh}`);
        }
      }
      expect(violations).toEqual([]);
    });
  });

  it("pins regressions for deep nesting, SVG data-URI scripts, CSS attr(url), SMIL tricks, cloneTree order, and xlink srcdoc", () => {
    expect(() => sanitizeStylesheet("(".repeat(10_000))).not.toThrow();
    expect(() => sanitizeStylesheet("{".repeat(10_000))).not.toThrow();
    expect(() => sanitizeInlineStyle("calc(".repeat(5_000))).not.toThrow();

    const deepDom = new DOMParser().parseFromString(
      `${"<div>".repeat(250)}<span>deep</span>${"</div>".repeat(250)}`,
      "text/html",
    );
    expect(() => sanitizeVisual(deepDom, document)).not.toThrow();

    const orderDoc = new DOMParser().parseFromString(
      "<b>first</b><x-wrap><i>middle</i></x-wrap><u>last</u>",
      "text/html",
    );
    const ordered = sanitizeVisual(orderDoc, document);
    expect(ordered.content.textContent).toBe("firstmiddlelast");

    expect(isSafeSvgDataUrl(SAFE_SVG_B64)).toBe(true);
    for (const evilSvg of [
      EVIL_SVG_SCRIPT_B64,
      EVIL_SVG_ONLOAD_B64,
      EVIL_SVG_FO_B64,
      EVIL_SVG_HREF_B64,
      EVIL_SVG_DOTTED_NS_B64,
      EVIL_SVG_CUSTOM_XLINK_B64,
      "data:image/svg+xml;utf8,%3Csvg%3E%3Cscript%3Ealert(1)%3C/script%3E%3C/svg%3E",
      "data:image/svg+xml;utf8,<svg/onload=alert(1)>",
    ]) {
      expect(isSafeSvgDataUrl(evilSvg), evilSvg).toBe(false);
      expect(isSafeCssUrl(evilSvg, "image"), evilSvg).toBe(false);
      expect(safeImageSrc(evilSvg), evilSvg).toBeNull();
    }

    expect(sanitizeStylesheet(".a{background:attr(data-x url)}")).toBe(".a{}");
    expect(sanitizeStylesheet(".a{background:attr(data-x type(<url>))}")).toBe(".a{}");
    expect(sanitizeStylesheet(".a::after{content:attr(data-label)}")).toBe(
      ".a::after{content:attr(data-label)}",
    );

    const parser = new DOMParser();
    for (const interactiveSvg of [
      '<svg><set attributeName="href" to="javascript:alert(1)"/></svg>',
      '<svg><animate attributeName="onmouseover" to="alert(1)"/></svg>',
      '<svg><animate attributeName="opacity" begin="click" to="0"/></svg>',
      '<svg><animate attributeName="opacity" begin="mouseenter" to="0"/></svg>',
      '<svg><animate attributeName="opacity" begin="btn.mouseover" to="0"/></svg>',
      '<svg><animate attributeName="opacity" begin="accessKey(a)" to="0"/></svg>',
    ]) {
      expect(
        detectVisualMode(parser.parseFromString(interactiveSvg, "text/html")),
        interactiveSvg,
      ).toBe("interactive");
    }
    const sanitizedSmil = sanitizeVisual(
      parser.parseFromString(
        '<svg><animate attributeName="opacity" begin="mouseenter" end="click" values="0;1" dur="1s"/></svg>',
        "text/html",
      ),
      document,
    );
    const animEl = sanitizedSmil.content.querySelector("animate");
    expect(animEl?.hasAttribute("begin")).toBe(false);
    expect(animEl?.hasAttribute("end")).toBe(false);
    expect(
      detectVisualMode(
        parser.parseFromString(
          '<svg><animate attributeName="opacity" values="0;1" dur="1s" begin="0s;a.end"/></svg>',
          "text/html",
        ),
      ),
    ).toBe("static");

    const noscriptCss = sanitizeVisual(
      parser.parseFromString(
        "<noscript><style>p{color:red}</style></noscript><p>hi</p>",
        "text/html",
      ),
      document,
    );
    expect(noscriptCss.css).toBe("");

    const tok = "abcdef12-3456-4789-abcd-ef0123456789";
    const xlinkDoc = injectVisualBridge(
      '<!DOCTYPE html><html><head></head><body><svg><a xlink:href="notes.html"><text>x</text></a></svg></body></html>',
      tok,
    );
    expect(prepareVisualDoc(xlinkDoc, VISUAL_CSP, tok)).toBeNull();

    const dollarTok = "tok$&123";
    const rawDollar = "<!DOCTYPE html><html><body><p>ok</p></body></html>";
    const bridgedDollar = injectVisualBridge(rawDollar, dollarTok);
    expect(stripVisualBridge(bridgedDollar, dollarTok)).toBe(rawDollar);
    expect(stripVisualBridge(bridgedDollar, "")).toBeNull();

    const forgedBridge = injectVisualBridge(
      '<!DOCTYPE html><html><body><script id="ren-visual-bridge">evil()</script><p>x</p></body></html>',
      tok,
    );
    expect(analyzeVisual(forgedBridge, tok)).toEqual({ mode: "interactive", visual: null });
  });

  it("blocks SVG base64 whitespace/CSS-escape bypasses, CSS breakouts, and ReDoS inputs", () => {
    const scriptB64 = btoa("<svg><script>alert(1)</script></svg>");
    for (const variant of [
      `data:image/svg+xml; base64,${scriptB64}`,
      `data:image/svg+xml;\tbase64,${scriptB64}`,
      `data:image/svg+xml;base64 ,${scriptB64}`,
      `data:image/svg+xml;ba\tse64,${scriptB64}`,
      "data:image/svg+xml,<svg><style>@\\69 mport 'https://evil.test/x.css';</style></svg>",
      "data:image/svg+xml,<svg><style>rect{fill:url/*c*/(https://evil.test/x)}</style></svg>",
      "data:image/svg+xml,<svg><style>rect{fill:\\75 rl(https://evil.test/x)}</style></svg>",
    ]) {
      expect(isSafeSvgDataUrl(variant), variant).toBe(false);
    }

    expect(sanitizeInlineStyle('color:red } @import "https://evil.test/x.css"')).toBe("");
    expect(sanitizeStylesheet("@layer foo @import;")).toBe("");
    expect(sanitizeStylesheet("@media screen @import{.a{color:red}}")).toBe("");
    expect(sanitizeStylesheet(".a:is(@import){color:red}")).toBe("");
    expect(sanitizeStylesheet(".behavior:hover{color:red}")).toBe(".behavior:hover{color:red}");
    expect(sanitizeStylesheet("@supports selector(.behavior:hover){.x{color:red}}")).toBe(
      "@supports selector(.behavior:hover){.x{color:red}}",
    );
    expect(
      sanitizeStylesheet('.a{--x:@import "https://evil.test/x.css";--y:{behavior:url(#x)}}'),
    ).toBe(".a{}");

    const started = performance.now();
    expect(isSafeSvgDataUrl(`data:image/svg+xml,url(${" ".repeat(25_000)}x`)).toBe(true);
    const themeReDosHtml = injectVisualBridge(
      `<!DOCTYPE html><html><head><style id="ren-visual-theme"></style></head><body><div data-x="${"<style ".repeat(15_000)}"></div></body></html>`,
      "tok1234567890",
    );
    expect(prepareVisualDoc(themeReDosHtml, VISUAL_CSP, "tok1234567890")).not.toBeNull();
    const unclosedThemeHtml = injectVisualBridge(
      `<!DOCTYPE html><html><head><style id="ren-visual-theme"></style></head><body><div data-x='${'<style id="ren-visual-theme">'.repeat(5_000)}'></div></body></html>`,
      "tok1234567890",
    );
    expect(prepareVisualDoc(unclosedThemeHtml, VISUAL_CSP, "tok1234567890")).not.toBeNull();

    const prevSheet = globalThis.CSSStyleSheet;
    try {
      class FakeStyleSheet {
        cssRules: unknown[] = [];
        replaceSync(css: string) {
          this.cssRules = [{ cssText: css, style: { cssText: css } }];
        }
      }
      (globalThis as { CSSStyleSheet?: unknown }).CSSStyleSheet = FakeStyleSheet;
      expect(verifyCss(`.a{--x:url(${" ".repeat(25_000)}x}`)).toBe(false);
    } finally {
      (globalThis as { CSSStyleSheet?: unknown }).CSSStyleSheet = prevSheet;
    }
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("fuzzes arbitrary CSS token streams, postMessage sessions, draft sanitization, and preload cleanup", async () => {
    await runSeeded("visual-tokens-and-interact-fuzz", 0x715a_0427, (rng) => {
      const tokens = [
        "{",
        "}",
        "(",
        ")",
        "[",
        "]",
        ";",
        ":",
        ",",
        "\\",
        "@import",
        "@layer",
        "@media",
        "@supports",
        " behavior:url(#x)",
        " -moz-binding:url(#x)",
        " --x:",
        " url(",
        '"',
        "'",
        "/*",
        "*/",
        ":is(",
        " color:red",
        " ",
        "\n",
        "\u0000",
      ];
      for (let i = 0; i < 200; i++) {
        let css = "";
        const n = 2 + rng.int(24);
        for (let k = 0; k < n; k++) css += rng.pick(tokens);
        const sheet = sanitizeStylesheet(css);
        const inline = sanitizeInlineStyle(css);
        expect(collectCssViolations(sheet, false)).toEqual([]);
        expect(collectCssViolations(`.x{${inline}}`, false)).toEqual([]);
        expect(() => cssValueIsSafe(css)).not.toThrow();
      }

      expect(clampVisualHeight(Number.NaN)).toBe(33);
      expect(clampVisualHeight(Number.POSITIVE_INFINITY)).toBe(33);
      const surrogateRaw = `${"\x00".repeat(32_760)}aaaaaaa😀`;
      const cleanedDraft = sanitizeVisualDraftText(surrogateRaw);
      expect(cleanedDraft).toBe("aaaaaaa");
      expect(cleanedDraft?.isWellFormed()).toBe(true);

      const frameWin = {} as MessageEventSource;
      const otherWin = {} as MessageEventSource;
      const calls: string[] = [];
      const session = createVisualDialogMessageSession("tok-1", () => frameWin, {
        onResize: (h) => calls.push(`resize:${h}`),
        onCopyText: (t) => calls.push(`copy:${t.length}`),
        onOpenUrl: (u) => calls.push(`open:${u}`),
        onEscape: () => calls.push("escape"),
        onAddDraft: (d) => calls.push(`draft:${d.length}`),
      });
      session.handleMessage({
        origin: "null",
        source: frameWin,
        data: { type: "ren-visual:ready", token: "tok-1" },
      });
      expect(session.isTrusted()).toBe(true);
      session.handleMessage({
        origin: "null",
        source: frameWin,
        data: { type: "ren-visual:copy-text", text: " ".repeat(VISUAL_MAX_COPY_CHARS + 5000) },
      });
      expect(calls).toEqual([]);

      const msgTypes = [
        "ren-visual:ready",
        "ren-visual:resize",
        "ren-visual:escape",
        "ren-visual:add-draft",
        "ren-visual:copy-text",
        "ren-visual:open-url",
        "__proto__",
      ];
      for (let i = 0; i < 200; i++) {
        session.handleMessage({
          origin: rng.pick(["null", "https://evil.test", "http://localhost:5173"]),
          source: rng.pick([frameWin, otherWin, null]),
          data: rng.bool(0.15)
            ? rng.bool(0.25)
              ? undefined
              : rng.pick([null, 42, "str", []])
            : {
                type: rng.pick(msgTypes),
                token: rng.bool(0.25) ? undefined : rng.pick(["tok-1", "bad", 123]),
                height: rng.pick([Number.NaN, Number.POSITIVE_INFINITY, -10, 0, 50, 999_999]),
                text: rng.pick(["", "   ", "hello", "😀".repeat(VISUAL_MAX_DRAFT_CHARS), 123]),
                url: rng.pick(["https://example.test", "javascript:alert(1)", 123]),
              },
        });
      }
      session.onFrameLoad();
      session.onFrameLoad();
      expect(session.isTrusted()).toBe(false);
    });

    await expect(
      preloadVisuals(
        [
          {
            key: "v1",
            type: "assistant_message",
            text: '[chart](file:///tmp/chart.html "visual")',
          },
        ],
        null,
        {
          docs: { peek: () => null, fetchDoc: () => Promise.reject(new Error("boom")) },
          waitMs: 50,
        },
      ),
    ).rejects.toThrow("boom");
  });
});
