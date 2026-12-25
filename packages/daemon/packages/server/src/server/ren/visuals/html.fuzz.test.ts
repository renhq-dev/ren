import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSandboxSafe,
  buildVisualHtml,
  detectVisualMode,
  VisualValidationError,
} from "./html.js";

interface SeededRng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createRng(seed: number): SeededRng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number) => Math.floor(next() * maxExclusive);
  const bool = (probability = 0.5) => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("Empty pick list");
    return item;
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

function mutateCase(rng: SeededRng, value: string): string {
  let out = "";
  for (const ch of value) out += rng.bool(0.45) ? ch.toUpperCase() : ch.toLowerCase();
  return out;
}

function randomInteractiveVector(rng: SeededRng): string {
  const kind = rng.int(10);
  switch (kind) {
    case 0:
      return `<${mutateCase(rng, "script")}>alert(1)</script>`;
    case 1:
      return `<script type="${mutateCase(rng, "module")}">export const x = 1</script>`;
    case 2:
      return `<script id="ren-visual-theme">alert(1)</script>`;
    case 3:
      return `<${mutateCase(rng, "canvas")} width="10" height="10"></canvas>`;
    case 4:
      return `<div ${mutateCase(rng, rng.pick(["onclick", "onerror", "onload", "onmouseover", "onfocus"]))}="alert(1)">x</div>`;
    case 5:
      return `<meta name="${mutateCase(rng, "ren-visual-mode")}" content="${rng.pick(["interactive", " Interactive ", "&#105;nteractive"])}">`;
    case 6:
      return `<svg><set attributeName="${rng.pick(["href", "xlink:href", "onmouseover", "onclick"])}" to="javascript:alert(1)"/></svg>`;
    case 7:
      return `<svg><animate attributeName="opacity" begin="${rng.pick(["click", "btn.mouseover", "focusin", "accessKey(a)"])}" to="0"/></svg>`;
    case 8:
      return `<svg><animate onbegin="alert(1)" attributeName="opacity" to="0"/></svg>`;
    default:
      return `<svg><script>alert(1)</script></svg>`;
  }
}

function wrapWithParserTrick(rng: SeededRng, payload: string): string {
  const trick = rng.int(12);
  switch (trick) {
    case 0:
      return `<!-->${payload}<!-- -->`;
    case 1:
      return `<!--->${payload}<!-- -->`;
    case 2:
      return `<!-- x --!>${payload}<!-- -->`;
    case 3:
      return `<title>t</title/x>${payload}</title>`;
    case 4:
      return `<textarea>t</textarea foo="1">${payload}</textarea>`;
    case 5:
      return `<style>p{color:red}</style/x>${payload}</style>`;
    case 6:
      return `<div a=b"c>${payload}"></div>`;
    case 7:
      return `<div " >${payload}"></div>`;
    case 8:
      return `<svg><style/>${payload}</svg>`;
    case 9:
      return `<svg><title>${payload}</title></svg>`;
    case 10:
      return `<svg><textarea>${payload}</textarea></svg>`;
    default:
      return `<math><title>${payload}</title></math>`;
  }
}

function randomUnsafeCssSnippet(rng: SeededRng): string {
  const target = rng.pick([
    "https://evil.test/x.png",
    "//evil.test/x.png",
    "local.css",
    "/abs/bg.png",
  ]);
  const urlFn = rng.pick(["url", "URL", "\\75 rl", "u\\72l"]);
  const imp = rng.pick(["@import", "@\\69 mport", "@IMPORT"]);
  const kind = rng.int(8);
  switch (kind) {
    case 0:
      return `${imp} "${target}";`;
    case 1:
      return `${imp} ${urlFn}("${target}");`;
    case 2:
      return `.a{background:${urlFn}(${target})}`;
    case 3:
      return `.a{content:"/*"} .b{background:${urlFn}("${target}")} .c{content:"*/"}`;
    case 4:
      return `.a{background:${rng.pick(["image-set", "-webkit-image-set", "\\69 mage-set", "cross-fade", "-webkit-cross-fade", "src", "image"])}("${target}" 1x)}`;
    case 5:
      return `.a{background:attr(data-bg url)}`;
    case 6:
      return `.a{height:${rng.pick(["100vh", "50dvh", "20svh", "10vmax", "100\\76 h"])}}`;
    default:
      return `.a{background:${urlFn}("https://evil.test/a\\"b.png")}`;
  }
}

describe("daemon visuals html adversarial security fuzzing", () => {
  it("never lets interactive vectors sneak past static detection across 250 seeded parser-differential mutations", async () => {
    const seed = 0xd4e0_0425;
    const rng = createRng(seed);
    for (let i = 0; i < 250; i++) {
      const vector = randomInteractiveVector(rng);
      const html = wrapWithParserTrick(rng, vector);
      const ctx = `[daemon-mode-fuzz seed=${seed} case=${i}] ${html}`;
      expect(detectVisualMode(html), ctx).toBe("interactive");
      await expect(buildVisualHtml(html, "static"), ctx).rejects.toThrow(VisualValidationError);
    }
  });

  it("blocks obfuscated CSS, asset, and viewport-unit vectors across 250 seeded mutations", () => {
    const seed = 0xd4e1_0425;
    const rng = createRng(seed);
    for (let i = 0; i < 250; i++) {
      const mode = rng.int(4);
      let html: string;
      if (mode === 0) {
        html = `<style>${randomUnsafeCssSnippet(rng)}</style>`;
      } else if (mode === 1) {
        html = `<div style='${randomUnsafeCssSnippet(rng).replace(/'/g, '"')}'></div>`;
      } else if (mode === 2) {
        html = wrapWithParserTrick(rng, `<style>${randomUnsafeCssSnippet(rng)}</style>`);
      } else {
        const obfuscated = rng.pick([
          '<img src="ht&#10;tps://evil.test/x.png">',
          '<img src="ht&#9;tp://evil.test/x.png">',
          '<img src="&#47;&#47;evil.test/x.png">',
          '<svg><image href="https://evil.test/x.png"/></svg>',
          "<svg><style>.a{background:url(https://evil.test/x.png)}</style></svg>",
        ]);
        html = wrapWithParserTrick(rng, obfuscated);
      }
      const ctx = `[daemon-sandbox-fuzz seed=${seed} case=${i}] ${html}`;
      expect(() => assertSandboxSafe(html), ctx).toThrow(VisualValidationError);
    }
  });

  it("never throws unhandled errors on malformed or deeply nested inputs", () => {
    const seed = 0xd4e2_0425;
    const rng = createRng(seed);
    const alphabet = [
      "<",
      ">",
      "/",
      '"',
      "'",
      "!",
      "-",
      "?",
      "style",
      "script",
      "svg",
      "math",
      "<!--",
      "--!>",
      "/*",
      "*/",
      "url(",
      "\\75",
      "on=",
      " ",
      "\n",
    ];
    for (let i = 0; i < 150; i++) {
      let html = "";
      const len = 10 + rng.int(80);
      for (let j = 0; j < len; j++) html += rng.pick(alphabet);
      const ctx = `[daemon-crash-fuzz seed=${seed} case=${i}] ${html}`;
      expect(() => detectVisualMode(html), ctx).not.toThrow();
      let unexpected: unknown = null;
      try {
        assertSandboxSafe(html);
      } catch (err) {
        if (!(err instanceof VisualValidationError)) unexpected = err;
      }
      expect(unexpected, ctx).toBeNull();
    }
    const repeatedComments = "<!-- x --".repeat(10_000);
    const start = performance.now();
    expect(detectVisualMode(repeatedComments)).toBe("static");
    expect(performance.now() - start).toBeLessThan(250);
  });

  it("pins regressions for HTML5 comment/attribute/foreign-content/CSS-escape/SMIL bypasses", async () => {
    for (const html of [
      "<!--><script>alert(1)</script><!-- -->",
      "<!---><script>alert(1)</script><!-- -->",
      "<!-- x --!><script>alert(1)</script><!-- -->",
      "<title>x</title/x><script>alert(1)</script></title>",
      "<textarea></textarea foo><script>alert(1)</script></textarea>",
      "<style>a{}</style/x><script>alert(1)</script></style>",
      '<div a=b"c><script>alert(1)</script>">',
      '<div " ><script>alert(1)</script>">',
      "<svg><title><script>alert(1)</script></title></svg>",
      "<svg><style/><script>alert(1)</script></svg>",
      "<svg><style><script>alert(1)</script></style></svg>",
      "<svg><textarea><script>alert(1)</script></textarea></svg>",
      "<svg><iframe/><script>alert(1)</script></svg>",
      "<math><title><script>alert(1)</script></title></math>",
      "<math><style><script>alert(1)</script></style></math>",
      "<div><![CDATA[><script>alert(1)</script>]]></div>",
      '<script id="ren-visual-theme">alert(1)</script>',
      '<svg><set attributeName="href" to="javascript:alert(1)"/></svg>',
      '<svg><animate attributeName="opacity" begin="click" to="0"/></svg>',
      '<svg><animate attributeName="opacity" begin="mouseenter" to="0"/></svg>',
      "<svg></p><![CDATA[><canvas></canvas>]]>",
      "<svg></br><![CDATA[><script>alert(1)</script>]]>",
      "<div><svg></div><![CDATA[><canvas></canvas>]]>",
      "<svg><text><![CDATA[> <!--]]></text></svg><canvas></canvas>",
    ]) {
      expect(detectVisualMode(html), html).toBe("interactive");
      await expect(buildVisualHtml(html, "static"), html).rejects.toThrow(VisualValidationError);
    }

    const deepSvg = `${"<svg>".repeat(4000)}${"</g>".repeat(4000)}${"</svg>".repeat(4000)}`;
    const deepTemplates = "<template>".repeat(10_000);
    const perfStart = performance.now();
    expect(detectVisualMode(deepSvg)).toBe("interactive");
    expect(() => assertSandboxSafe(deepSvg)).toThrow(VisualValidationError);
    expect(detectVisualMode(deepTemplates)).toBe("interactive");
    expect(() => assertSandboxSafe(deepTemplates)).toThrow(VisualValidationError);
    await expect(buildVisualHtml(deepTemplates, "static")).rejects.toThrow(VisualValidationError);
    expect(performance.now() - perfStart).toBeLessThan(100);

    await expect(
      buildVisualHtml("<frameset><canvas></canvas></frameset>", "static"),
    ).rejects.toThrow(VisualValidationError);
    await expect(
      buildVisualHtml('<frameset><img src="https://evil.test/x.png"></frameset>', "static"),
    ).rejects.toThrow(VisualValidationError);
    await expect(
      buildVisualHtml(`<frameset>${"<div>".repeat(520)}${"</div>".repeat(520)}</frameset>`, "auto"),
    ).rejects.toThrow(VisualValidationError);

    const dir = await mkdtemp(join(tmpdir(), "ren-visuals-fuzz-"));
    try {
      const png = join(dir, "icon.png");
      await writeFile(
        png,
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
      );
      await expect(
        buildVisualHtml(`<frameset><img src="/${png}"></frameset>`, "static"),
      ).rejects.toThrow(VisualValidationError);
      const built = await buildVisualHtml(`<img src="${png}"alt="icon">`, "static");
      expect(built).not.toContain(png);
      expect(built).toContain('alt="icon"');
      expect(built).toContain("data:image/png;base64,");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    expect(detectVisualMode("<svg><![CDATA[plain text]]></svg>")).toBe("static");
    expect(
      detectVisualMode(
        '<svg><animate attributeName="opacity" values="0;1" dur="1s" begin="0s;a.end"/></svg>',
      ),
    ).toBe("static");

    for (const unsafe of [
      '<style>.a{content:"/*"} .b{background:url(https://evil.test/x.png)} .c{content:"*/"}</style>',
      "<style>.a{background:\\75 rl(https://evil.test/x.png)}</style>",
      '<style>@\\69 mport "https://evil.test/x.css";</style>',
      '<style>@import url("https://evil.test/x.css");</style>',
      '<style>.a{background:image-set("https://evil.test/x.png" 1x)}</style>',
      '<style>.a{background:cross-fade(url("https://evil.test/x.png"), red)}</style>',
      "<style>.a{background:attr(data-x url)}</style>",
      "<style>.a{height:100\\76 h}</style>",
      '<img src="ht&#10;tps://evil.test/x.png">',
      "<svg><style>.a{background:url(https://evil.test/x.png)}</style></svg>",
      '<svg><style><!-- " --> .a{background:url(https://evil.test/x.png)}</style></svg>',
      "<svg><style><![CDATA[<!-- .a{background:url(https://evil.test/x.png)} -->]]></style></svg>",
    ]) {
      expect(() => assertSandboxSafe(unsafe), unsafe).toThrow(VisualValidationError);
    }
  });
});
