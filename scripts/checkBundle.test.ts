import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib, { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  isPrecompressibleAsset,
  PRECOMPRESS_EXT_RE,
  PRECOMPRESS_MIN_BYTES,
} from "../server/precompress.ts";
import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../src/lib/i18n/locales.ts";
import {
  findLucideRuntimeLeaks,
  measureInitialStaticGraph,
  verifyPrecompressedSidecars,
} from "./check-bundle.mjs";

const script = path.resolve(import.meta.dirname, "check-bundle.mjs");
const dirs: string[] = [];

function createDist(
  files: Record<string, string | Buffer>,
  html: string,
  options?: { sidecars?: boolean },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-bundle-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), html);
  const autoSidecars = options?.sidecars ?? true;
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const raw = typeof content === "string" ? Buffer.from(content) : content;
    fs.writeFileSync(full, raw);
    if (!autoSidecars || !isPrecompressibleAsset(rel) || raw.length < PRECOMPRESS_MIN_BYTES) {
      continue;
    }
    if (!Object.hasOwn(files, `${rel}.br`)) {
      const br = brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 1 },
      });
      if (br.length < raw.length) fs.writeFileSync(`${full}.br`, br);
    }
    if (!Object.hasOwn(files, `${rel}.gz`)) {
      const gz = gzipSync(raw, { level: 1 });
      if (gz.length < raw.length) fs.writeFileSync(`${full}.gz`, gz);
    }
  }
  return dir;
}

function deterministicIncompressibleBytes(length: number): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  let counter = 0;
  while (total < length) {
    const block = crypto.createHash("sha256").update(`incompressible-${counter}`).digest();
    chunks.push(block);
    total += block.length;
    counter += 1;
  }
  return Buffer.concat(chunks).subarray(0, length);
}

function runWithEntry(bytes: number) {
  const dir = createDist(
    { "assets/index-abc123.js": Buffer.alloc(bytes) },
    '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
  );
  return spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
}

function paddedJs(prefix: string, targetBytes: number): string {
  const padLen = Math.max(0, targetBytes - prefix.length - 4);
  return `${prefix}\n"${"a".repeat(padLen)}";`;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("check-bundle", () => {
  it("rejects unlayered lazy module self-rules but allows layers and contextual children", () => {
    const dir = createDist(
      {
        "assets/index-abc123.js": "",
        "assets/index-abc123.css": "@layer primitives{._Ab1_-Z{opacity:1}}.global{color:red}",
        "assets/Peek-123.css": "@media (color){.other,._Ab1_-Z:hover{opacity:0}}",
      },
      '<script type="module" src="/assets/index-abc123.js"></script>',
    );
    const run = () => spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    const failure = run();
    expect(failure.status).toBe(1);
    expect(failure.stderr).toContain("assets/Peek-123.css ._Ab1_-Z");
    expect(failure.stderr).toContain("Wrap composed primitive self-rules in @layer primitives");

    fs.writeFileSync(
      path.join(dir, "assets/Peek-123.css"),
      "@layer primitives{@media (color){._Ab1_-Z{opacity:1}}}._Ab1_-Z>.child,.global,._unique{color:blue}",
    );
    expect(run().status).toBe(0);
  });

  it("passes quietly under the 1.4 MB budget", () => {
    const result = runWithEntry(1_300_000);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "assets/index-abc123.js is 1300.0 kB (limit 1600.0 kB, budget 1400.0 kB)",
    );
    expect(result.stderr).toBe("");
  });

  it("warns without failing between the budget and the tripwire", () => {
    const result = runWithEntry(1_520_000);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("is 1520.0 kB (limit 1600.0 kB");
    expect(result.stderr).toContain("warning");
    expect(result.stderr).toContain("is 1520.0 kB, 120.0 kB over the 1400.0 kB budget");
    expect(result.stderr).toContain("LazyBoundary");
  });

  it("names a sub-kilobyte overage in bytes", () => {
    const result = runWithEntry(1_400_001);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("is 1400.0 kB, 1 B over the 1400.0 kB budget");
  });

  it("fails at the 1.6 MB tripwire", () => {
    const result = runWithEntry(1_600_000);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("over the 1600.0 kB limit");
  });

  it("sums transitive static imports and modulepreload chunks while excluding dynamic imports", () => {
    const dir = createDist(
      {
        "assets/index-abc123.js": paddedJs(
          'import "./shared-111.js";\nexport const loadJa = () => import("./ja-lazy.js");',
          600_000,
        ),
        "assets/shared-111.js": paddedJs('export * from "./extra-222.js";', 400_000),
        "assets/extra-222.js": paddedJs("export const x = 1;", 400_000),
        "assets/preloaded-333.js": paddedJs("export const y = 2;", 300_000),
        "assets/ja-lazy.js": paddedJs("export const catalog = {};", 2_500_000),
      },
      [
        '<link rel="modulepreload" crossorigin href="/assets/preloaded-333.js">',
        '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
      ].join("\n"),
    );

    const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("assets/index-abc123.js (+ 3 static chunks)");
    expect(result.stderr).toContain("over the 1600.0 kB limit");
  });

  it("ignores large dynamic chunks when the initial static graph is under budget", () => {
    const dir = createDist(
      {
        "assets/index-abc123.js": paddedJs(
          'export const loadJa = () => import("./ja-lazy.js");',
          500_000,
        ),
        "assets/ja-lazy.js": paddedJs("export const catalog = {};", 3_500_000),
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );

    const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("assets/index-abc123.js is");
    expect(result.stderr).toBe("");
  });

  it("still parses static imports when the entry bundle contains literal NUL bytes inside strings", () => {
    const dir = createDist(
      {
        "assets/index-abc123.js": paddedJs(
          'import "./heavy-static.js";\nexport const nul = "a\u0000b";',
          900_000,
        ),
        "assets/heavy-static.js": paddedJs("export const big = 1;", 800_000),
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );

    const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("assets/index-abc123.js (+ 1 static chunks)");
    expect(result.stderr).toContain("over the 1600.0 kB limit");
  });

  it("counts gzip per static response and excludes dynamically imported panels", () => {
    const entry = 'import "./shared.js"; export const load = () => import("./GitWindow-Z1.js");';
    const shared = "export const ready = true;";
    const dir = createDist(
      {
        "assets/index-a.js": entry,
        "assets/shared.js": shared,
        "assets/GitWindow-Z1.js": "export default 1;",
      },
      '<link rel="modulepreload" href="/assets/shared.js"><script type="module" src="/assets/index-a.js"></script>',
    );
    expect(measureInitialStaticGraph(dir)).toMatchObject({
      ok: true,
      totalBytes: entry.length + shared.length,
      gzipBytes: gzipSync(entry).length + gzipSync(shared).length,
    });
  });

  it.each([
    "SettingsNav",
    "GitWindow",
    "TerminalCanvas",
    "TerminalView",
    "DesignSystemPage",
    "AddHarnessList",
    "xterm",
    "UsageMenuView",
    "RightSidebar",
    "HostDiagnosticsView",
    "GeneralSettings",
    "InstructionsSettings",
    "HostsSettings",
    "HarnessesSettings",
    "ProfilesSettings",
    "ProjectsSettings",
    "SkillsSettings",
    "SchedulesSettings",
    "ShortcutsView",
    "AboutView",
    "DialogBackdrop",
    "LocationPicker",
    "LocationFormView",
    "OutOfQuotaCard",
    "TimelineSearchBar",
    "DictationSettings",
    "AppNewThreadStage",
  ])("rejects preloading the %s surface at startup", (name) => {
    const file = `assets/${name}-abc_def.js`;
    const dir = createDist(
      { "assets/index-a.js": "", [file]: "export default 1;" },
      `<link rel="modulepreload" href="/${file}"><script type="module" src="/assets/index-a.js"></script>`,
    );
    expect(measureInitialStaticGraph(dir)).toMatchObject({
      ok: false,
      error: expect.stringContaining(file),
    });
  });

  it("rejects @lucide/solid runtime useLucideIcon occurrences across built JS chunks", () => {
    const clean = createDist(
      {
        "assets/index-a.js": "export const icon = createLucideIcon('check', '<path/>');",
        "assets/lazy-b.js": "export const other = 1;",
      },
      '<script type="module" src="/assets/index-a.js"></script>',
    );
    expect(findLucideRuntimeLeaks(clean)).toEqual([]);
    expect(spawnSync(process.execPath, [script, clean], { encoding: "utf8" }).status).toBe(0);

    const leaked = createDist(
      {
        "assets/index-a.js": "export const ok = 1;",
        "assets/lazy-b.js": "function Icon(p){ return useLucideIcon(p); }",
      },
      '<script type="module" src="/assets/index-a.js"></script>',
    );
    expect(findLucideRuntimeLeaks(leaked)).toEqual(["assets/lazy-b.js"]);
    const cli = spawnSync(process.execPath, [script, leaked], { encoding: "utf8" });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("useLucideIcon");
    expect(cli.stderr).toContain("assets/lazy-b.js");
  });

  it("checks the workspace shell for eager catalogs separately from the static budget", () => {
    const dir = createDist(
      {
        "assets/index-start.js": 'import("./AppShell-ui.js");',
        "assets/AppShell-ui.js": 'import "./_i18n-catalog-ja-12345678.js";',
        "assets/_i18n-catalog-ja-12345678.js": "export const catalog = {};",
      },
      '<script type="module" src="/assets/index-start.js"></script>',
    );
    expect(measureInitialStaticGraph(dir).ok).toBe(true);
    const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("_i18n-catalog-ja-12345678.js");
  });

  it("rejects lazy whats-new release-note chunks that leak into the initial static graph or modulepreload", () => {
    const staticLeak = createDist(
      {
        "assets/index-abc123.js": 'import "./_whats-new-en-111.js";',
        "assets/_whats-new-en-111.js": "export const notes = {};",
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );
    const staticResult = spawnSync(process.execPath, [script, staticLeak], { encoding: "utf8" });
    expect(staticResult.status).toBe(1);
    expect(staticResult.stderr).toContain("_whats-new-en-111.js leaked into initial static graph");

    const preloadLeak = createDist(
      {
        "assets/index-abc123.js": "export const meta = {};",
        "assets/whats-new-en-111.js": "export const notes = {};",
      },
      [
        '<link rel="modulepreload" crossorigin href="/assets/whats-new-en-111.js">',
        '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
      ].join("\n"),
    );
    const preloadResult = spawnSync(process.execPath, [script, preloadLeak], { encoding: "utf8" });
    expect(preloadResult.status).toBe(1);
    expect(preloadResult.stderr).toContain("whats-new-en-111.js leaked into initial static graph");

    const dynamicOk = createDist(
      {
        "assets/index-abc123.js": 'export const loadEn = () => import("./whats-new-en-111.js");',
        "assets/whats-new-en-111.js": "export const notes = {};",
      },
      '<script type="module" crossorigin src="/assets/index-abc123.js"></script>',
    );
    const okResult = spawnSync(process.execPath, [script, dynamicOk], { encoding: "utf8" });
    expect(okResult.status).toBe(0);
  });

  it("allows lazy non-English locale catalogs and English or non-locale static chunks", () => {
    const dir = createDist(
      {
        "assets/index-CtmRyyuI.js": [
          'import "./en-Bvwn47mv.js";',
          'import "./core-y2e7eihY.js";',
          'import "./c-9Uu1V0WS.js";',
          'import "./go-UQtpkr2G.js";',
          'import "./de-debug-helper-12345678.js";',
          'export const loaders = [() => import("./ja-CpDegiH9.js"), () => import("./pt-BR-C_pD3chY.js"), () => import("./zh-Hans-CgAgipjI.js"), () => import("./en-XA-Djbi2KO5.js")];',
        ].join("\n"),
        "assets/en-Bvwn47mv.js": "export const catalog = {};",
        "assets/core-y2e7eihY.js": "export const core = 1;",
        "assets/c-9Uu1V0WS.js": "export const cLang = 1;",
        "assets/go-UQtpkr2G.js": "export const goLang = 1;",
        "assets/de-debug-helper-12345678.js": "export const helper = 1;",
        "assets/ja-CpDegiH9.js": "export const catalog = {};",
        "assets/pt-BR-C_pD3chY.js": "export const catalog = {};",
        "assets/zh-Hans-CgAgipjI.js": "export const catalog = {};",
        "assets/en-XA-Djbi2KO5.js": "export const catalog = {};",
      },
      '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
    );

    const measurement = measureInitialStaticGraph(dir);
    expect(measurement.ok).toBe(true);
    const cli = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
    expect(cli.status).toBe(0);
    expect(cli.stderr).toBe("");
  });

  it("rejects non-English locale catalog chunks leaked via static import, re-export, modulepreload, or script tag", () => {
    const nonEnLocales = [...SUPPORTED_LOCALES.filter((locale) => locale !== "en"), PSEUDO_LOCALE];
    for (const locale of nonEnLocales) {
      const chunk = `assets/_i18n-catalog-${locale}-D4oW5v-r.js`;
      const dir = createDist(
        {
          "assets/index-CtmRyyuI.js": `import "./_i18n-catalog-${locale}-D4oW5v-r.js";`,
          [chunk]: "export const catalog = {};",
        },
        '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
      );
      const measurement = measureInitialStaticGraph(dir);
      expect(measurement, locale).toEqual({
        ok: false,
        error: expect.stringContaining(`${chunk} (${locale}) leaked into initial static graph`),
      });
    }

    const transitiveReExport = createDist(
      {
        "assets/index-CtmRyyuI.js": 'import "./shared-Ab12Cd34.js";',
        "assets/shared-Ab12Cd34.js": 'export { catalog } from "./zh-Hant-CbsGYgq7.js";',
        "assets/zh-Hant-CbsGYgq7.js": "export const catalog = {};",
      },
      '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
    );
    const reExportCli = spawnSync(process.execPath, [script, transitiveReExport], {
      encoding: "utf8",
    });
    expect(reExportCli.status).toBe(1);
    expect(reExportCli.stderr).toContain(
      "assets/zh-Hant-CbsGYgq7.js (zh-Hant) leaked into initial static graph",
    );

    const preloadLeak = createDist(
      {
        "assets/index-CtmRyyuI.js": "export const boot = 1;",
        "assets/pt-BR-C_pD3chY.js": "export const catalog = {};",
      },
      [
        '<link href="/assets/pt-BR-C_pD3chY.js" rel="modulepreload" crossorigin>',
        '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
      ].join("\n"),
    );
    const preloadCli = spawnSync(process.execPath, [script, preloadLeak], { encoding: "utf8" });
    expect(preloadCli.status).toBe(1);
    expect(preloadCli.stderr).toContain(
      "assets/pt-BR-C_pD3chY.js (pt-BR) leaked into initial static graph",
    );

    const scriptLeak = createDist(
      {
        "assets/index-CtmRyyuI.js": "export const boot = 1;",
        "assets/en-XA-Djbi2KO5.js": "export const catalog = {};",
      },
      [
        '<script src="/assets/en-XA-Djbi2KO5.js" type="module" crossorigin></script>',
        '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
      ].join("\n"),
    );
    const scriptCli = spawnSync(process.execPath, [script, scriptLeak], { encoding: "utf8" });
    expect(scriptCli.status).toBe(1);
    expect(scriptCli.stderr).toContain(
      "assets/en-XA-Djbi2KO5.js (en-XA) leaked into initial static graph",
    );

    const virtualLeak = createDist(
      {
        "assets/index-CtmRyyuI.js": 'import "./_i18n-catalog-en-XA-BeT0A49y.js";',
        "assets/_i18n-catalog-en-XA-BeT0A49y.js": "export const catalog = {};",
      },
      '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
    );
    expect(measureInitialStaticGraph(virtualLeak)).toEqual({
      ok: false,
      error: expect.stringContaining(
        "assets/_i18n-catalog-en-XA-BeT0A49y.js (en-XA) leaked into initial static graph",
      ),
    });
  });

  it("rejects lazy i18n namespace chunks for en, non-en, and en-XA when leaked into boot or AppShell", () => {
    const dynamicOk = createDist(
      {
        "assets/index-CtmRyyuI.js":
          'export const loaders = [() => import("./_i18n-catalog-en-settings-Ab12Cd34.js"), () => import("./_i18n-catalog-ja-git-Ef56Gh78.js")];',
        "assets/_i18n-catalog-en-settings-Ab12Cd34.js": "export const catalog = {};",
        "assets/_i18n-catalog-ja-git-Ef56Gh78.js": "export const catalog = {};",
      },
      '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
    );
    expect(measureInitialStaticGraph(dynamicOk).ok).toBe(true);

    for (const [locale, namespace] of [
      ["en", "settings"],
      ["en", "whatsNew"],
      ["ja", "switcher"],
      ["pt-BR", "terminals"],
      ["zh-Hans", "git"],
      ["en-XA", "settings"],
    ]) {
      const chunk = `assets/_i18n-catalog-${locale}-${namespace}-Ab12Cd34.js`;
      const dir = createDist(
        {
          "assets/index-CtmRyyuI.js": `import "./_i18n-catalog-${locale}-${namespace}-Ab12Cd34.js";`,
          [chunk]: "export const catalog = {};",
        },
        '<script type="module" crossorigin src="/assets/index-CtmRyyuI.js"></script>',
      );
      expect(measureInitialStaticGraph(dir), `${locale}/${namespace}`).toEqual({
        ok: false,
        error: expect.stringContaining(
          `${chunk} (${locale}/${namespace}) leaked into initial static graph`,
        ),
      });
    }

    const shellLeak = createDist(
      {
        "assets/index-start.js": 'import("./AppShell-ui.js");',
        "assets/AppShell-ui.js": 'import "./_i18n-catalog-en-settings-Ab12Cd34.js";',
        "assets/_i18n-catalog-en-settings-Ab12Cd34.js": "export const catalog = {};",
      },
      '<script type="module" src="/assets/index-start.js"></script>',
    );
    expect(measureInitialStaticGraph(shellLeak).ok).toBe(true);
    const cli = spawnSync(process.execPath, [script, shellLeak], { encoding: "utf8" });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("_i18n-catalog-en-settings-Ab12Cd34.js (en/settings)");
  });

  it("verifies precompressed sidecar presence for assets and root statics while skipping index.html, manifest.json, and incompressible files", () => {
    const faviconSvg = fs.readFileSync(path.resolve(import.meta.dirname, "../public/favicon.svg"));
    expect(faviconSvg.length).toBeGreaterThanOrEqual(PRECOMPRESS_MIN_BYTES);
    expect(PRECOMPRESS_EXT_RE.test("favicon.svg")).toBe(true);

    const jsAsset = Buffer.from(`export const payload = "${"compressible-".repeat(200)}";`);
    const webmanifest = Buffer.from(
      JSON.stringify({ name: "ren", description: "manifest-".repeat(200) }),
    );
    const largeHtml = `<!doctype html><html><body>${"index-".repeat(300)}<script type="module" src="/assets/index-abc123.js"></script></body></html>`;
    const largeManifest = JSON.stringify({ bundleId: "b1", pad: "m".repeat(1500) });
    const incompressibleJs = deterministicIncompressibleBytes(PRECOMPRESS_MIN_BYTES + 512);

    const validDir = createDist(
      {
        "assets/index-abc123.js": jsAsset,
        "assets/random-abc123.js": incompressibleJs,
        "favicon.svg": faviconSvg,
        "manifest.webmanifest": webmanifest,
        "manifest.json": largeManifest,
        "icon-512.png": Buffer.alloc(4096, 0x89),
      },
      largeHtml,
    );
    expect(fs.existsSync(path.join(validDir, "favicon.svg.br"))).toBe(true);
    expect(fs.existsSync(path.join(validDir, "favicon.svg.gz"))).toBe(true);
    expect(fs.existsSync(path.join(validDir, "assets/random-abc123.js.br"))).toBe(false);
    expect(fs.existsSync(path.join(validDir, "assets/random-abc123.js.gz"))).toBe(false);
    expect(verifyPrecompressedSidecars(validDir)).toEqual([]);
    expect(spawnSync(process.execPath, [script, validDir], { encoding: "utf8" }).status).toBe(0);

    const missingSidecarsDir = createDist(
      {
        "assets/index-abc123.js": jsAsset,
        "favicon.svg": faviconSvg,
        "manifest.json": largeManifest,
        "icon-512.png": Buffer.alloc(4096, 0x89),
      },
      largeHtml,
      { sidecars: false },
    );
    expect(verifyPrecompressedSidecars(missingSidecarsDir)).toEqual([
      "assets/index-abc123.js.br (missing sidecar)",
      "assets/index-abc123.js.gz (missing sidecar)",
      "favicon.svg.br (missing sidecar)",
      "favicon.svg.gz (missing sidecar)",
    ]);
    const missingCli = spawnSync(process.execPath, [script, missingSidecarsDir], {
      encoding: "utf8",
    });
    expect(missingCli.status).toBe(1);
    expect(missingCli.stderr).toContain("favicon.svg.br (missing sidecar)");
    expect(missingCli.stderr).toContain("assets/index-abc123.js.gz (missing sidecar)");
  });

  it("rejects corrupt, mismatched, orphan, bloated, below-threshold, and unexpected sidecars", () => {
    const jsAsset = Buffer.from(`export const payload = "${"sidecar-check-".repeat(150)}";`);
    const validBr = brotliCompressSync(jsAsset);
    const validGz = gzipSync(jsAsset);

    const brokenDir = createDist(
      {
        "assets/index-abc123.js": jsAsset,
        "assets/index-abc123.js.br": Buffer.from("not-valid-brotli"),
        "assets/index-abc123.js.gz": gzipSync(Buffer.from("different payload")),
        "assets/bloated-123.js": jsAsset,
        "assets/bloated-123.js.br": Buffer.concat([validBr, Buffer.alloc(jsAsset.length)]),
        "assets/bloated-123.js.gz": validGz,
        "assets/small-123.js": "export const s = 1;",
        "assets/small-123.js.br": brotliCompressSync(Buffer.from("export const s = 1;")),
        "assets/orphan-123.js.gz": validGz,
        "index.html.br": brotliCompressSync(Buffer.from("<!doctype html>")),
        "manifest.json": JSON.stringify({ bundleId: "b1", pad: "m".repeat(1500) }),
        "manifest.json.gz": validGz,
        "icon-512.png": Buffer.alloc(4096, 1),
        "icon-512.png.br": validBr,
      },
      '<script type="module" src="/assets/index-abc123.js"></script>',
      { sidecars: false },
    );

    expect(verifyPrecompressedSidecars(brokenDir)).toEqual([
      "assets/bloated-123.js.br (not smaller than source)",
      "assets/index-abc123.js.br (corrupt)",
      "assets/index-abc123.js.gz",
      "assets/orphan-123.js.gz (missing source)",
      "assets/small-123.js.br (below threshold)",
      "icon-512.png.br (unexpected sidecar)",
      "index.html.br (unexpected sidecar)",
      "manifest.json.gz (unexpected sidecar)",
    ]);
  });
});
