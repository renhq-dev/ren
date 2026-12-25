import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateI18nCatalogs } from "../../../scripts/i18n/compile.mjs";
import {
  pseudoLocalizePlain,
  pseudoLocalizePlural,
  pseudoLocalizeRich,
} from "../../../scripts/i18n/pseudo.mjs";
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
      "Run `pnpm run verify`, git status --short, or open https://renhq.dev/docs in src/lib/i18n/locales.ts for {name} ({{raw}}).",
    );
    expect(technical).toContain("`pnpm run verify`");
    expect(technical).toContain("git status --short");
    expect(technical).toContain("https://renhq.dev/docs");
    expect(technical).toContain("src/lib/i18n/locales.ts");
    expect(technical).toContain("{name}");
    expect(technical).toContain("{{");
    expect(technical).toContain("}}");
    expect(
      parsePlainMessage(technical).some((token) => token.type === "param" && token.name === "name"),
    ).toBe(true);
    expect(formatPlainTemplate(technical, { name: "ren" })).toContain("ren");
    expect(technical.startsWith("[")).toBe(true);
    expect(technical.endsWith("]")).toBe(true);

    const rich = pseudoLocalizeRich("Read the <docs>documentation</docs> for {topic}.");
    expect(rich).toContain("<docs>");
    expect(rich).toContain("</docs>");
    expect(rich).toContain("{topic}");
    expect(rich).not.toContain("<dööçš>");

    const plural: Record<string, string> = pseudoLocalizePlural({
      one: "{count} item",
      other: "{count} items",
    });
    expect(plural.one).toContain("{count}");
    expect(plural.other).toContain("{count}");
    expect(plural.one?.startsWith("[")).toBe(true);
    expect(plural.other?.endsWith("]")).toBe(true);
  });

  it("rejects missing CLDR plural categories, missing count without flag, bad rich tags, and locale drift", () => {
    const dir = createTempFixture({
      "src/lib/i18n/catalogs/en/common.json": {
        "Bad Key": "Not dotted",
        "common.plain.withSlot": "Hello <docs>world</docs>",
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
        "common.items.count": {
          plural: {
            one: "{count} item",
            other: "{count} items",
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
    expect(errors.some((e: string) => e.includes("contains slot markup"))).toBe(true);
    expect(
      errors.some((e: string) => e.includes('omits {count} without "allowMissingCount": true')),
    ).toBe(true);
    expect(errors.some((e: string) => e.includes("attributes and raw HTML are forbidden"))).toBe(
      true,
    );
    expect(
      errors.some((e: string) =>
        e.includes('locale "es" is missing required CLDR category "many"'),
      ),
    ).toBe(true);
    expect(errors.some((e: string) => e.includes('orphan key "common.orphan.onlyInEs"'))).toBe(
      true,
    );
  });
});
