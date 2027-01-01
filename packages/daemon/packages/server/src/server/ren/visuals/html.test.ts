import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildVisual,
  buildVisualHtml,
  CANVAS_WIDTH,
  MAX_HTML_BYTES,
  sniffImageMime,
  srcsetUrls,
  VisualValidationError,
} from "./html.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const APP_TOKENS_PATH = resolve(
  import.meta.dirname,
  "../../../../../../../../src/styles/tokens.css",
);

function extractRootVars(css: string): Record<string, string> {
  const root = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const vars: Record<string, string> = {};
  for (const [, name, value] of root.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (name && value !== undefined) vars[name] = value.trim();
  }
  return vars;
}

describe("visual sandbox", () => {
  it("accepts self-contained HTML with outbound links and data images", async () => {
    await expect(
      buildVisualHtml(
        '<style>.a{height:40px;background:url("data:image/png;base64,AA")}</style><a href="https://example.com">x</a><img src="data:image/png;base64,AA">',
      ),
    ).resolves.toEqual(expect.any(String));
  });

  it.each([
    ['<img src="https://cdn.test/a.png">', "https://cdn.test/a.png"],
    ['<script src="//cdn.test/a.js"></script>', "//cdn.test/a.js"],
    ['<link rel="stylesheet" href="https://cdn.test/a.css">', "https://cdn.test/a.css"],
    ["<style>@import 'https://fonts.test/x.css';</style>", "https://fonts.test/x.css"],
    ['<div style="background:url(https://cdn.test/bg.png)"></div>', "https://cdn.test/bg.png"],
    ['<img srcset="a.png 1x, https://cdn.test/b.png 2x">', "https://cdn.test/b.png"],
    ['<img src="&#104;ttps://cdn.test/e.png">', "https://cdn.test/e.png"],
  ])("rejects the external asset in %s", async (html, url) => {
    await expect(buildVisualHtml(html)).rejects.toThrow(VisualValidationError);
    await expect(buildVisualHtml(html)).rejects.toThrow(url);
  });

  it.each([
    "<style>.a{height:100vh}</style>",
    '<div style="min-height: 50dvh"></div>',
    '<svg height="20svh"></svg>',
    "<style>.a{max-height:calc(10vmax - 2px)}</style>",
  ])("rejects viewport-height units in %s", async (html) => {
    await expect(buildVisualHtml(html)).rejects.toThrow(/Viewport-height unit/);
  });

  it.each([
    ['<script src="app.js"></script>', "app.js"],
    ['<link rel="stylesheet" href="./theme.css">', "./theme.css"],
    ["<style>.a{background:url(bg.png)}</style>", "bg.png"],
    ["<div style=\"background:url('/abs/bg.png')\"></div>", "/abs/bg.png"],
    ["<style>@import 'local.css';</style>", "local.css"],
    ['<svg><image href="chart.png"/></svg>', "chart.png"],
    ['<svg><image xlink:href="#frag"/></svg>', "#frag"],
    ['<svg><use href="sprite.svg#icon"/></svg>', "sprite.svg#icon"],
    ['<video src="clip.mp4"></video>', "clip.mp4"],
    ['<img srcset="/abs/a.png 2x">', "/abs/a.png"],
  ])("rejects the unresolved asset reference in %s", async (html, ref) => {
    await expect(buildVisualHtml(html)).rejects.toThrow(/can't resolve inside visuals/);
    await expect(buildVisualHtml(html)).rejects.toThrow(ref);
  });

  it("keeps fragments, data: assets, and outbound links", async () => {
    await expect(
      buildVisualHtml(
        [
          '<a href="https://example.com/docs">docs</a><a href="#notes">notes</a><a href="relative/page">x</a>',
          '<svg><defs><linearGradient id="g"></linearGradient></defs><rect fill="url(#g)"/>',
          '<use href="#icon"/><use xlink:href="#icon"/><image href="data:image/png;base64,AA"/></svg>',
          "<style>@font-face{src:url(data:font/woff2;base64,AA)} .a{mask:url('#m')}</style>",
          '<script src="data:text/javascript,1"></script><img src="data:image/png;base64,AA" srcset="data:image/png;base64,AA 2x">',
        ].join(""),
      ),
    ).resolves.toEqual(expect.any(String));
  });

  it("ignores viewport units inside CSS strings, comments, and url()", async () => {
    await expect(
      buildVisualHtml(
        '<style>/* 100vh */ .a::after{content:"10vh"} .b{background:url(data:x/10vh)}</style>',
      ),
    ).resolves.toEqual(expect.any(String));
  });
});

describe("static mode", () => {
  it.each([
    "<p>hi</p>",
    "<style>.a:hover{color:red}</style><svg><rect/></svg>",
    '<details><summary>More</summary><input type="checkbox" id="t"><label for="t">x</label></details>',
    '<script type="application/json">{"a":1}</script><script type=" Application/LD+JSON ">{}</script>',
    '<meta name="ren-visual-mode" content="static">',
    '<script id="ren-visual-links">document.addEventListener("click",function(){})</script>',
    '<p data-one="x" title="online">x</p>',
  ])("reads %s as static", async (html) => {
    await expect(buildVisualHtml(html, "static")).resolves.toEqual(expect.any(String));
  });

  it.each([
    '<meta name="ren-visual-mode" content="interactive">',
    '<META NAME="Ren-Visual-Mode" CONTENT=" Interactive ">',
    "<script>let x = 1</script>",
    '<script type="module">import x from "y"</script>',
    '<script src="data:text/javascript,1"></script>',
    "<svg><script>alert(1)</script></svg>",
    '<button onclick="go()">Go</button>',
    '<svg ONLOAD="go()"></svg>',
    "<canvas></canvas>",
  ])("reads %s as interactive", async (html) => {
    await expect(buildVisualHtml(html, "static")).rejects.toThrow(/static visual/);
  });
});

describe("visual theme", () => {
  it("wraps a fragment in a themed document", async () => {
    const html = await buildVisualHtml("<p>hi</p>");
    expect(html.startsWith("<!DOCTYPE html><html><head>")).toBe(true);
    expect(html).toContain('<style id="ren-visual-theme">');
    expect(html).toContain("<body><p>hi</p></body>");
  });

  it("puts the theme first inside an existing head", async () => {
    const html = await buildVisualHtml(
      "<!doctype html><html><head>\n<title>x</title></head><body>y</body></html>",
    );
    expect(html.indexOf('id="ren-visual-theme"')).toBeLessThan(html.indexOf("<title>"));
  });

  it("replaces an earlier theme instead of stacking a second one", async () => {
    const once = await buildVisualHtml("<p>hi</p>");
    const twice = await buildVisualHtml(once);
    expect(twice.match(/id="ren-visual-theme"/g)).toHaveLength(1);
    expect(twice.match(/id="ren-visual-links"/g)).toHaveLength(1);
  });

  it("locks bar rows onto a shared subgrid track with square blue marks and mobile wrapping", async () => {
    const html = await buildVisualHtml("<p>x</p>");
    const bars = /:where\(\.bars\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    const row = /:where\(\.bar-row\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    const subgridRow = /:where\(\.bars > \.bar-row\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    const label = /:where\(\.bar-row > :first-child\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    const track = /:where\(\.bar-track\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    const fill = /:where\(\.bar-fill\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    expect(bars).toContain(
      "grid-template-columns: minmax(0, var(--bar-label, 116px)) minmax(0, 1fr) minmax(var(--bar-val, 68px), max-content);",
    );
    expect(row).toContain(
      "grid-template-columns: minmax(0, var(--bar-label, 116px)) minmax(0, 1fr) var(--bar-val, 68px);",
    );
    expect(row).not.toMatch(/,\s*auto\)/);
    expect(row).toContain("font-size: 13px;");
    expect(subgridRow).toContain("grid-template-columns: subgrid;");
    expect(label).toContain("min-width: 0;");
    expect(label).toContain("overflow-wrap: anywhere;");
    expect(track).toContain("border-radius: 0;");
    expect(fill).toContain("border-radius: 0;");
    expect(fill).toContain("background: var(--accent);");
    expect(fill).toContain("z-index: 1;");
    expect(CANVAS_WIDTH).toBe(640);
    expect(html).toContain("--canvas-width: 640px;");
    expect(html).toContain("max-width: 640px;");
  });

  it("matches semantic and surface tokens with src/styles/tokens.css", async () => {
    const appVars = extractRootVars(await readFile(APP_TOKENS_PATH, "utf8"));
    const visualVars = extractRootVars(await buildVisualHtml("<p>x</p>"));
    expect(visualVars["--accent"]).toBe(appVars["--accent"]);
    expect(visualVars["--accent"]).toBe("#7db1f2");
    expect(visualVars["--success"]).toBe(appVars["--success"]);
    expect(visualVars["--success"]).toBe("#65b89e");
    expect(visualVars["--warn"]).toBe(appVars["--warn"]);
    expect(visualVars["--danger"]).toBe(appVars["--danger"]);
    expect(visualVars["--danger"]).toBe("#e48896");
    expect(visualVars["--ring"]).toBe(appVars["--ring"]);
    expect(visualVars["--bg"]).toBe(appVars["--bg-raised"]);
    expect(visualVars["--surface"]).toBe(appVars["--bg-control"]);
    expect(visualVars["--surface-subtle"]).toBe(appVars["--bg-surface-3"]);
    expect(visualVars["--ink"]).toBe(appVars["--text-primary"]);
    expect(visualVars["--muted"]).toBe(appVars["--text-secondary"]);
    expect(visualVars["--hairline"]).toBe(appVars["--border-default"]);
    expect(visualVars["--blue"]).toBe("var(--accent)");
    expect(visualVars["--blue-soft"]).toBe("var(--accent-soft)");
  });

  it("emits table, stat-strip, delta-row, reference-line, and dark-control primitives that pass sandbox checks", async () => {
    const html = await buildVisualHtml("<p>x</p>");

    const th = /:where\(th\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    const td = /:where\(td\) \{([^}]*)\}/.exec(html)?.[1] ?? "";
    expect(th).toContain("vertical-align: bottom;");
    expect(th).toContain("font-weight: 500;");
    expect(td).toContain("vertical-align: baseline;");
    expect(td).toContain("font-variant-numeric: tabular-nums;");
    expect(html).toContain(":where(.table-wrap)");
    expect(html).toContain(":where(.num)");
    expect(html).toContain(':where(th[align="right" i], td[align="right" i])');
    expect(html).toContain(":where(.stat-strip)");
    expect(html).toContain(":where(.stat)");
    expect(html).toContain(":where(.deltas)");
    expect(html).toContain(":where(.delta-row)");
    expect(html).toContain(":where(.delta-arrow)");
    expect(html).toContain(":where(.ref-line:not(svg *))");
    expect(html).toContain(":where(.ref-line-h:not(svg *))");
    expect(html).not.toMatch(/:where\(svg \.ref-line[^}]*transform:/);
    expect(html).toContain(":where(input, textarea)::placeholder");
    expect(html).toContain(":where(.field-unit)");
    expect(html).toContain("outline: 2px solid var(--ring);");

    const specimen = [
      '<div class="stat-strip"><div class="stat"><span class="stat-label">P95</span><span class="stat-value">142 ms</span><span class="stat-note">n = 1,240</span></div></div>',
      '<div class="bars"><div class="bar-row"><span>API</span><div class="bar-track"><div class="ref-line" style="left:50%"></div><div class="bar-fill" style="width:65%"></div></div><span class="bar-val">142 ms</span></div></div>',
      '<div class="table-wrap"><table><thead><tr><th>Route</th><th align="right">P95</th></tr></thead><tbody><tr><td>/api</td><td class="num">142 ms</td></tr></tbody></table></div>',
      '<div class="deltas"><div class="delta-row"><span class="delta-label">Cold start</span><span class="delta-before">420 ms</span><span class="delta-arrow">→</span><span class="delta-after">180 ms</span><span class="delta-diff">−57%</span></div></div>',
      '<div class="field-unit"><input type="text" value="120"><span class="unit">ms</span></div><select><option>a</option></select><button type="button">Apply</button>',
    ].join("");
    const built = await buildVisualHtml(specimen, "static");
    expect(built).toContain("stat-strip");
  });

  it("keeps the link bridge message ren's frame listens for", async () => {
    expect(await buildVisualHtml("<p>x</p>")).toContain('type: "ren-visual:open-url"');
  });
});

describe("srcsetUrls", () => {
  it("splits candidates without cutting the commas inside data: URIs", () => {
    expect(srcsetUrls("data:image/png;base64,AA 1x, data:image/png;base64,BB 2x")).toEqual([
      "data:image/png;base64,AA",
      "data:image/png;base64,BB",
    ]);
    expect(srcsetUrls("a.png 480w,b.png 800w , c.png, d.png,")).toEqual([
      "a.png",
      "b.png",
      "c.png",
      "d.png",
    ]);
    expect(srcsetUrls("c.png,d.png 2x")).toEqual(["c.png,d.png"]);
    expect(srcsetUrls("  ")).toEqual([]);
  });
});

describe("sniffImageMime", () => {
  it.each([
    [PNG, "image/png"],
    [Buffer.from([0xff, 0xd8, 0xff, 0xdb]), "image/jpeg"],
    [Buffer.from("GIF89a\x01\x00", "latin1"), "image/gif"],
    [Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 ", "latin1"), "image/webp"],
    [Buffer.from("\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1avifmiaf", "latin1"), "image/avif"],
    [
      Buffer.from(
        '\ufeff<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg"/>',
      ),
      "image/svg+xml",
    ],
    [Buffer.from("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom", "latin1"), null],
    [Buffer.from("hello <svg> later"), null],
    [Buffer.from(""), null],
  ])("detects %#", (bytes, mime) => {
    expect(sniffImageMime(bytes)).toBe(mime);
  });
});

describe("buildVisualHtml", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-visuals-html-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("rejects empty HTML", async () => {
    await expect(buildVisualHtml("  \n")).rejects.toThrow("HTML is empty.");
  });

  it("rejects interactive HTML in static mode and keeps auto unmarked", async () => {
    await expect(buildVisualHtml("<canvas></canvas>", "static")).rejects.toThrow(
      VisualValidationError,
    );
    await expect(buildVisualHtml('<p onclick="x()">x</p>', "static")).rejects.toThrow(
      'pass mode "interactive"',
    );
    const fixed = await buildVisual("<p>x</p>", "static");
    const autoStatic = await buildVisual("<p>x</p>", "auto");
    const autoInteractive = await buildVisual("<script>1</script>");
    expect([fixed.mode, autoStatic.mode, autoInteractive.mode]).toEqual([
      "static",
      "static",
      "interactive",
    ]);
    for (const html of [fixed.html, autoStatic.html, autoInteractive.html]) {
      expect(html).not.toContain("ren-visual-mode");
    }
  });

  it("marks interactive mode once inside the head, ahead of the theme", async () => {
    const fragment = await buildVisualHtml("<p>x</p>", "interactive");
    expect(
      fragment.startsWith(
        '<!DOCTYPE html><html><head>\n<meta charset="utf-8">\n<meta name="ren-visual-mode" content="interactive">\n<style id="ren-visual-theme">',
      ),
    ).toBe(true);
    await expect(buildVisualHtml(fragment, "static")).rejects.toThrow(/static visual/);
    const documentHtml = await buildVisualHtml(
      "<!doctype html><html><head><title>t</title></head><body>y</body></html>",
      "interactive",
    );
    expect(documentHtml.match(/ren-visual-mode/g)).toHaveLength(1);
    expect(documentHtml.indexOf("ren-visual-mode")).toBeLessThan(documentHtml.indexOf("<title>"));
    expect(documentHtml.indexOf("ren-visual-mode")).toBeGreaterThan(documentHtml.indexOf("<head>"));
  });

  it("inlines local images from absolute paths and file URLs", async () => {
    const png = join(dir, "shot.png");
    await writeFile(png, PNG);
    const html = await buildVisualHtml(
      `<img src="${png}" alt="a"><img src='${pathToFileURL(png).href}'>`,
    );
    const uri = `src="data:image/png;base64,${PNG.toString("base64")}"`;
    expect(html.split(uri)).toHaveLength(3);
    expect(html).not.toContain(png);
  });

  it("follows a symlink to a real image and labels it by its content", async () => {
    const jpeg = join(dir, "photo.jpg");
    await writeFile(jpeg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]));
    await symlink(jpeg, join(dir, "alias.jpeg"));
    const html = await buildVisualHtml(`<img src="${join(dir, "alias.jpeg")}">`);
    expect(html).toContain('src="data:image/jpeg;base64,');
  });

  it("rejects a symlink with an image name that points at another kind of file", async () => {
    await writeFile(join(dir, "note.txt"), "secret notes");
    await symlink(join(dir, "note.txt"), join(dir, "image.png"));
    const target = join(await realpath(dir), "note.txt");
    await expect(buildVisualHtml(`<img src="${join(dir, "image.png")}">`)).rejects.toThrow(
      `Unsupported image type: ${target}`,
    );
  });

  it("rejects a file whose bytes are not the image its name claims", async () => {
    await writeFile(join(dir, "fake.png"), "just some text, not a picture");
    await expect(buildVisualHtml(`<img src="${join(dir, "fake.png")}">`)).rejects.toThrow(
      "File is not a supported image",
    );
  });

  it("fails fast once repeated large images would pass the HTML budget", async () => {
    const big = join(dir, "big.png");
    await writeFile(big, Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]));
    const html = Array.from({ length: 12 }, () => `<img src="${big}">`).join("");
    await expect(buildVisualHtml(html)).rejects.toThrow(`exceeds ${MAX_HTML_BYTES / 1048576} MiB`);
    await expect(buildVisualHtml(`<img src="${big}">`)).resolves.toContain(
      "data:image/png;base64,",
    );
  });

  it.each([
    ['<img src="shot.png">', "must be an absolute path"],
    ['<img src="/nope/missing.png">', "Image not found"],
    ['<img src="/etc/hosts">', "Unsupported image type"],
  ])("rejects the image in %s", async (html, message) => {
    await expect(buildVisualHtml(html)).rejects.toThrow(message);
  });
});
