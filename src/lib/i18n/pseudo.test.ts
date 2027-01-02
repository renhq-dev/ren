import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { format as oxfmtFormat } from "oxfmt";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkGeneratedArtifacts,
  generateI18nArtifacts,
  validateI18nCatalogs,
  writeGeneratedArtifacts,
} from "../../../scripts/i18n/compile.mjs";
import { createCatalogPlugin } from "../../../scripts/i18n/catalogs.mjs";
import { pseudoLocalizePlain, pseudoLocalizeRich } from "../../../scripts/i18n/pseudo.mjs";
import { SUPPORTED_LOCALES } from "./locales.ts";
import { formatPlainTemplate, parsePlainMessage } from "./messages.ts";

const tempDirs: string[] = [];

function createTempFixture(
  overrides: Partial<Record<string, Record<string, unknown>>> = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "i18n-validate-"));
  tempDirs.push(dir);
  const glossaryDir = path.join(dir, "src/lib/i18n/glossaries");
  mkdirSync(glossaryDir, { recursive: true });
  writeFileSync(path.join(glossaryDir, "schema.json"), JSON.stringify({ type: "object" }));
  writeFileSync(
    path.join(dir, ".oxfmtrc.json"),
    JSON.stringify({ printWidth: 100, trailingComma: "all", semi: true }),
  );

  for (const locale of SUPPORTED_LOCALES) {
    const localeDir = path.join(dir, "src/lib/i18n/catalogs", locale);
    mkdirSync(localeDir, { recursive: true });
    writeFileSync(
      path.join(localeDir, "startup.json"),
      JSON.stringify({ "startup.reload": "Reload" }),
    );
  }

  for (const [relPath, content] of Object.entries(overrides)) {
    const full = path.join(dir, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, JSON.stringify(content, null, 2));
  }

  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("en-XA pseudo-locale and catalog validator", () => {
  it("generates deterministic accented, expanded en-XA messages while preserving tokens and commands", () => {
    const first = pseudoLocalizePlain("Save");
    const second = pseudoLocalizePlain("Save");
    expect(first).toBe(second);
    expect(first.startsWith("[")).toBe(true);
    expect(first.endsWith("]")).toBe(true);
    expect(first.length).toBeGreaterThanOrEqual(Math.ceil("Save".length * 1.5));

    const technical = pseudoLocalizePlain(
      "Run `pnpm run verify`, `open {path}`, git status --short, or open https://renhq.dev/{slug} in src/lib/i18n/locales.ts for {name} ({{raw}}).",
    );
    expect(technical).toContain("`pnpm run verify`");
    expect(technical).toContain("`open {path}`");
    expect(technical).toContain("git status --short");
    expect(technical).toContain("https://renhq.dev/{slug}");
    expect(technical).toContain("src/lib/i18n/locales.ts");
    expect(technical).toContain("{name}");
    expect(technical).toContain("{{");
    expect(technical).toContain("}}");
    expect(
      parsePlainMessage(technical).some((token) => token.type === "param" && token.name === "path"),
    ).toBe(true);
    expect(formatPlainTemplate(technical, { name: "ren", path: "/tmp/a", slug: "docs" })).toContain(
      "`open /tmp/a`",
    );
    expect(technical.startsWith("[")).toBe(true);
    expect(technical.endsWith("]")).toBe(true);

    const cmdWithProse = pseudoLocalizePlain("Run git checkout {branch} to switch branches");
    expect(cmdWithProse).toContain("git checkout {branch}");
    expect(cmdWithProse).not.toContain("to switch branches");

    const checkoutMain = pseudoLocalizePlain("Run git checkout main to reset");
    expect(checkoutMain).toContain("git checkout main");
    expect(checkoutMain).not.toContain("to reset");

    const vitestRun = pseudoLocalizePlain("Run pnpm vitest run before shipping");
    expect(vitestRun).toContain("pnpm vitest run");
    expect(vitestRun).not.toContain("before shipping");

    const gitDiffFile = pseudoLocalizePlain("Inspect git diff {name}.json now");
    expect(gitDiffFile).toContain("git diff {name}.json");
    expect(gitDiffFile).not.toContain("{name}.jšööñ");

    const placeholderFile = pseudoLocalizePlain("Open {name}.json now");
    expect(placeholderFile).toContain("{name}.json");
    expect(placeholderFile).not.toContain("{name}.jšööñ");

    const rich = pseudoLocalizeRich("Read the <docs>documentation</docs> for {topic}.");
    expect(rich).toContain("<docs>");
    expect(rich).toContain("</docs>");
    expect(rich).toContain("{topic}");
    expect(rich).not.toContain("<dööçš>");
  });

  it("rejects missing CLDR plural categories, forbidden markup, placeholder type drift, and locale drift", () => {
    const dir = createTempFixture({
      "src/lib/i18n/catalogs/en/common.json": {
        "Bad Key": "Not dotted",
        "common.plain.withSlot": "Hello <docs>world</docs>",
        "common.plain.withHtml": 'Click <a href="about:blank">here</a>',
        "common.plain.withMdLink": "Read [docs](https://example.org/save)",
        "common.rich.withMdLink": {
          rich: true,
          message: "Open <docs>[documentation](https://example.org/docs)</docs>.",
        },
        "common.plural.noCount": {
          plural: {
            one: "One item",
            other: "{count} items",
          },
        },
        "common.rich.badAttr": {
          rich: true,
          message: 'Open <docs href="https://evil.test">docs</docs>.',
        },
        "common.location.opened": {
          message: "Opened {name}",
          placeholders: {
            name: { type: "string" },
          },
        },
        "common.items.count": {
          plural: {
            one: "{count} item",
            other: "{count} items",
          },
        },
      },
      "src/lib/i18n/catalogs/ja/common.json": {
        "common.location.opened": {
          message: "{name}を開きました",
          placeholders: {
            name: { type: "number" },
          },
        },
      },
      "src/lib/i18n/catalogs/es/common.json": {
        "common.items.count": {
          plural: {
            one: "{count} elemento",
            other: "{count} elementos",
          },
        },
        "common.orphan.onlyInEs": "Extra",
      },
    });

    const { errors } = validateI18nCatalogs(dir);
    expect(errors.some((e: string) => e.includes('invalid semantic key "Bad Key"'))).toBe(true);
    expect(
      errors.some((e: string) => e.includes('plain key "common.plain.withSlot" contains markup')),
    ).toBe(true);
    expect(
      errors.some((e: string) => e.includes('plain key "common.plain.withHtml" contains markup')),
    ).toBe(true);
    expect(
      errors.some((e: string) =>
        e.includes('plain key "common.plain.withMdLink" contains Markdown link syntax'),
      ),
    ).toBe(true);
    expect(
      errors.some((e: string) =>
        e.includes('rich key "common.rich.withMdLink" contains Markdown link syntax'),
      ),
    ).toBe(true);
    expect(
      errors.some((e: string) => e.includes('omits {count} without "allowMissingCount": true')),
    ).toBe(true);
    expect(errors.some((e: string) => e.includes("attributes and raw HTML are forbidden"))).toBe(
      true,
    );
    expect(
      errors.some((e: string) =>
        e.includes('placeholder "name" type "number" does not match en type "string"'),
      ),
    ).toBe(true);
    expect(
      errors.some((e: string) =>
        e.includes('locale "es" is missing required CLDR category "many"'),
      ),
    ).toBe(true);
    expect(errors.some((e: string) => e.includes('orphan key "common.orphan.onlyInEs"'))).toBe(
      true,
    );
  });

  it("formats long generated RichMessageSpec declarations identically to oxfmt", async () => {
    const richEntry = {
      "common.changes.discardWarning": {
        rich: true,
        message: "Discard changes by {author} in <file>{filename}</file>?",
        slots: { file: "Monospace filename span" },
        placeholders: {
          author: { type: "string" },
          filename: { type: "string" },
        },
      },
    };
    const dir = createTempFixture(
      Object.fromEntries(
        SUPPORTED_LOCALES.map((locale) => [
          `src/lib/i18n/catalogs/${locale}/common.json`,
          richEntry,
        ]),
      ),
    );

    const generated = await generateI18nArtifacts(dir);
    expect(generated.errors).toEqual([]);
    const typesContent: unknown = generated.files.get("src/lib/i18n/generated/types.ts");
    expect(typeof typesContent).toBe("string");
    const formatted = await oxfmtFormat("src/lib/i18n/generated/types.ts", String(typesContent), {
      printWidth: 100,
      trailingComma: "all",
      semi: true,
    });
    expect(typesContent).toBe(formatted.code);
  });

  it("verifies checkGeneratedArtifacts accepts oxfmt-formatted files and detects drift or stale en-XA.ts without running oxfmt", async () => {
    const fixtureEntry = {
      "common.quoted.hint": 'Use "." or ".." paths carefully when selecting a long directory name.',
      "common.changes.discardWarning": {
        rich: true,
        message: "Discard changes by {author} in <file>{filename}</file>?",
        slots: { file: "Monospace filename span" },
        placeholders: {
          author: { type: "string" },
          filename: { type: "string" },
        },
      },
    };
    const dir = createTempFixture(
      Object.fromEntries(
        SUPPORTED_LOCALES.map((locale) => [
          `src/lib/i18n/catalogs/${locale}/common.json`,
          fixtureEntry,
        ]),
      ),
    );

    const written = await writeGeneratedArtifacts(dir);
    expect(written.ok).toBe(true);
    expect(written.written).toEqual([
      "src/lib/i18n/generated/types.ts",
      "src/lib/i18n/generated/startup.ts",
      "src/lib/i18n/generated/loaders.ts",
    ]);
    expect(checkGeneratedArtifacts(dir)).toEqual({ ok: true, errors: [] });

    const stalePseudo = path.join(dir, "src/lib/i18n/generated/catalogs/en-XA.ts");
    mkdirSync(path.dirname(stalePseudo));
    writeFileSync(stalePseudo, "export const catalog = {};\n");
    const staleCheck = checkGeneratedArtifacts(dir);
    expect(staleCheck.ok).toBe(false);
    expect(staleCheck.errors).toContain(
      "unexpected stale generated file: src/lib/i18n/generated/catalogs/en-XA.ts",
    );
    rmSync(stalePseudo);

    writeFileSync(
      path.join(dir, "src/lib/i18n/generated/startup.ts"),
      "export const STARTUP_CATALOGS = {};\n",
    );
    const driftCheck = checkGeneratedArtifacts(dir);
    expect(driftCheck.ok).toBe(false);
    expect(driftCheck.errors).toContain(
      "out-of-date generated file: src/lib/i18n/generated/startup.ts",
    );

    const emptyRichDir = createTempFixture(
      Object.fromEntries(
        SUPPORTED_LOCALES.map((locale) => [
          `src/lib/i18n/catalogs/${locale}/startup.json`,
          { "startup.a": "A", "startup.b": "B" },
        ]),
      ),
    );
    expect((await writeGeneratedArtifacts(emptyRichDir)).ok).toBe(true);
    expect(checkGeneratedArtifacts(emptyRichDir)).toEqual({ ok: true, errors: [] });

    const multiSlotDir = createTempFixture(
      Object.fromEntries(
        SUPPORTED_LOCALES.map((locale) => [
          `src/lib/i18n/catalogs/${locale}/common.json`,
          {
            "common.help.multiSlotLongKeyForWrapCheck": {
              rich: true,
              message:
                "<alpha>a</alpha> <beta>b</beta> <gamma>c</gamma> <delta>d</delta> {first} {second}",
              slots: { alpha: "A", beta: "B", gamma: "C", delta: "D" },
            },
          },
        ]),
      ),
    );
    expect((await writeGeneratedArtifacts(multiSlotDir)).ok).toBe(true);
    expect(checkGeneratedArtifacts(multiSlotDir)).toEqual({ ok: true, errors: [] });
  });

  it("serves isolated virtual boot and lazy namespace catalogs in each mode and excludes en-XA in production", () => {
    const dir = createTempFixture({
      ...Object.fromEntries(
        SUPPORTED_LOCALES.map((locale) => [
          `src/lib/i18n/catalogs/${locale}/settings.json`,
          locale === "ja"
            ? { "settings.actions.clear": "クリア", "settings.about.upToDate": "最新" }
            : { "settings.actions.clear": "Clear", "settings.about.upToDate": "Up to date" },
        ]),
      ),
      "src/lib/i18n/catalogs/ja/startup.json": { "startup.reload": "再読み込み" },
    });
    const plugin = createCatalogPlugin(dir);
    expect(plugin.resolveId("virtual:ren-i18n/../review/ja")).toBeNull();
    expect(plugin.resolveId("virtual:ren-i18n/ja/unknown")).toBeNull();
    expect(plugin.resolveId("virtual:ren-i18n/ja/settings/extra")).toBeNull();
    expect(plugin.load("\0i18n-catalog-unknown.js")).toBeNull();

    for (const cfg of [
      { command: "serve", mode: "development" },
      { command: "build", mode: "gallery" },
      { command: "serve", mode: "test" },
    ]) {
      plugin.configResolved(cfg);
      const ja = plugin.resolveId("virtual:ren-i18n/ja");
      expect(ja).toBe("\0i18n-catalog-ja.js");
      const jaBoot = plugin.load(ja);
      expect(jaBoot).toContain("再読み込み");
      expect(jaBoot).toContain("クリア");
      expect(jaBoot).not.toContain("最新");
      expect(jaBoot).not.toContain("Reload");

      const jaSettings = plugin.resolveId("virtual:ren-i18n/ja/settings");
      expect(jaSettings).toBe("\0i18n-catalog-ja-settings.js");
      const jaLazy = plugin.load(jaSettings);
      expect(jaLazy).toContain("最新");
      expect(jaLazy).not.toContain("クリア");
      expect(jaLazy).not.toContain("再読み込み");

      const pseudo = plugin.resolveId("virtual:ren-i18n/en-XA");
      expect(plugin.load(pseudo)).toContain(pseudoLocalizePlain("Reload"));
      expect(plugin.load(pseudo)).not.toContain("settings.about.upToDate");

      const pseudoSettings = plugin.resolveId("virtual:ren-i18n/en-XA/settings");
      expect(pseudoSettings).toBe("\0i18n-catalog-en-XA-settings.js");
      const pseudoLazy = plugin.load(pseudoSettings);
      expect(pseudoLazy).toContain(pseudoLocalizePlain("Up to date"));
      expect(pseudoLazy).not.toContain("settings.actions.clear");
    }
    plugin.configResolved({ command: "build", mode: "production" });
    expect(plugin.load(plugin.resolveId("virtual:ren-i18n/ja"))).toContain("再読み込み");
    expect(plugin.load(plugin.resolveId("virtual:ren-i18n/ja/settings"))).toContain("最新");
    expect(plugin.resolveId("virtual:ren-i18n/en-XA")).toBeNull();
    expect(plugin.resolveId("virtual:ren-i18n/en-XA/settings")).toBeNull();
    expect(plugin.load("\0i18n-catalog-en-XA.js")).toBeNull();
    expect(plugin.load("\0i18n-catalog-en-XA-settings.js")).toBeNull();
  });

  it("rejects invalid catalog inputs before emitting virtual modules", () => {
    const plugin = createCatalogPlugin(
      createTempFixture({
        "src/lib/i18n/catalogs/ja/startup.json": { "startup.reload": "<script>unsafe</script>" },
      }),
    );
    expect(() => plugin.load(plugin.resolveId("virtual:ren-i18n/ja"))).toThrow(
      /ja\/startup.json: plain key "startup.reload" contains markup/,
    );
  });
});
