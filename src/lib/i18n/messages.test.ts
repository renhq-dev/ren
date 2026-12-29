import { describe, expect, it } from "vitest";
import { catalog as enCatalog } from "./generated/catalogs/en.ts";
import { catalog as esCatalog } from "./generated/catalogs/es.ts";
import { catalog as frCatalog } from "./generated/catalogs/fr.ts";
import { catalog as jaCatalog } from "./generated/catalogs/ja.ts";
import { catalog as ptCatalog } from "./generated/catalogs/pt-BR.ts";
import { SUPPORTED_LOCALES, type Locale } from "./locales.ts";
import {
  createTranslator,
  extractPlainParams,
  extractRichStructure,
  formatPlainTemplate,
  parsePlainMessage,
  parseRichMessage,
  selectPluralBranch,
  selectPluralCategory,
} from "./messages.ts";
import { startupText } from "./startup.ts";

describe("i18n message parsing, plurals, and formatting", () => {
  it("parses and formats plain placeholders and escaped braces", () => {
    expect(parsePlainMessage("Hello {name}, use {{braces}}")).toEqual([
      { type: "text", value: "Hello " },
      { type: "param", name: "name" },
      { type: "text", value: ", use {braces}" },
    ]);
    expect(extractPlainParams("{b} and {a} and {b}")).toEqual(["a", "b"]);
    expect(formatPlainTemplate("Use {{x}} for {name}", { name: "ren" })).toBe("Use {x} for ren");
    expect(formatPlainTemplate("Missing {unknown}", {})).toBe("Missing {unknown}");

    expect(() => parsePlainMessage("Unclosed {name")).toThrow(/Unclosed placeholder/);
    expect(() => parsePlainMessage("Stray } brace")).toThrow(/Unmatched "}"/);
    expect(() => parsePlainMessage("Bad {123}")).toThrow(/Invalid placeholder/);
    expect(() => parsePlainMessage("Bad {foo-bar}")).toThrow(/Invalid placeholder/);
  });

  it("selects CLDR plural categories across all 9 launch locales including 0 and 1_000_000", () => {
    const expectations: Readonly<Record<Locale, readonly [number, string][]>> = {
      en: [
        [0, "other"],
        [1, "one"],
        [2, "other"],
        [1_000_000, "other"],
      ],
      de: [
        [0, "other"],
        [1, "one"],
        [2, "other"],
        [1_000_000, "other"],
      ],
      ja: [
        [0, "other"],
        [1, "other"],
        [1_000_000, "other"],
      ],
      ko: [
        [0, "other"],
        [1, "other"],
        [1_000_000, "other"],
      ],
      "zh-Hans": [
        [0, "other"],
        [1, "other"],
        [1_000_000, "other"],
      ],
      "zh-Hant": [
        [0, "other"],
        [1, "other"],
        [1_000_000, "other"],
      ],
      es: [
        [0, "other"],
        [1, "one"],
        [2, "other"],
        [1_000_000, "many"],
      ],
      fr: [
        [0, "one"],
        [1, "one"],
        [2, "other"],
        [1_000_000, "many"],
      ],
      "pt-BR": [
        [0, "one"],
        [1, "one"],
        [2, "other"],
        [1_000_000, "many"],
      ],
    };

    for (const locale of SUPPORTED_LOCALES) {
      for (const [count, expected] of expectations[locale]) {
        expect(selectPluralCategory(locale, count), `${locale}(${count})`).toBe(expected);
      }
    }
    expect(selectPluralCategory("en-XA", 1)).toBe("one");
    expect(selectPluralCategory("en-XA", 0)).toBe("other");
  });

  it("falls back to other when a plural branch is absent and formats localized counts", () => {
    expect(selectPluralBranch("es", { other: "{count} elementos" }, 1_000_000)).toBe(
      "{count} elementos",
    );

    const en = createTranslator({ locale: "en", catalog: enCatalog });
    expect(en.t("common.items.count", { count: 1 })).toBe("1 item");
    expect(en.t("common.items.count", { count: 1000 })).toBe("1,000 items");
    expect(en.t("common.changes.summary", { count: 1 })).toBe("One change");
    expect(en.t("common.changes.summary", { count: 0 })).toBe("0 changes");

    const es = createTranslator({ locale: "es", catalog: esCatalog });
    expect(es.t("common.items.count", { count: 1_000_000 })).toContain("de elementos");

    const fr = createTranslator({ locale: "fr", catalog: frCatalog });
    expect(fr.t("common.items.count", { count: 0 })).toBe("0 élément");
    expect(fr.t("common.items.count", { count: 1_000_000 })).toContain("d'éléments");

    const pt = createTranslator({ locale: "pt-BR", catalog: ptCatalog });
    expect(pt.t("common.items.count", { count: 0 })).toBe("0 item");
    expect(pt.t("common.items.count", { count: 1_000_000 })).toContain("de itens");

    const ja = createTranslator({ locale: "ja", catalog: jaCatalog });
    expect(ja.t("common.items.count", { count: 1 })).toBe("1件の項目");
  });

  it("parses valid rich inline slot ASTs and rejects unsafe or malformed markup", () => {
    expect(parseRichMessage("Read <docs>the <strong>{topic}</strong> guide</docs>.")).toEqual([
      { type: "text", value: "Read " },
      {
        type: "slot",
        name: "docs",
        children: [
          { type: "text", value: "the " },
          {
            type: "slot",
            name: "strong",
            children: [{ type: "param", name: "topic" }],
          },
          { type: "text", value: " guide" },
        ],
      },
      { type: "text", value: "." },
    ]);
    expect(extractRichStructure("Open <docs>{topic}</docs> or <help>help</help>")).toEqual({
      params: ["topic"],
      slots: ["docs", "help"],
    });

    expect(() => parseRichMessage('<docs href="https://evil.test">x</docs>')).toThrow(
      /attributes and raw HTML are forbidden/,
    );
    expect(() => parseRichMessage("<docs>unclosed")).toThrow(/Unclosed slot tag/);
    expect(() => parseRichMessage("orphan</docs>")).toThrow(/Unbalanced closing tag/);
    expect(() => parseRichMessage("<a><b>cross</a></b>")).toThrow(/Unbalanced closing tag/);
    expect(() => parseRichMessage("<docs><docs>self</docs></docs>")).toThrow(
      /Nested duplicate slot/,
    );
    expect(() => parseRichMessage("<br/>")).toThrow(/Invalid opening slot tag/);
    expect(() => parseRichMessage("stray > angle")).toThrow(/Unexpected ">"/);
  });

  it("creates frozen translator snapshots with fallback catalog and startup text", () => {
    const partial = createTranslator({
      locale: "ja",
      catalog: { "common.actions.save": "保存" },
      fallbackCatalog: enCatalog,
    });
    expect(Object.isFrozen(partial)).toBe(true);
    expect(partial.t("common.actions.save")).toBe("保存");
    expect(partial.t("common.actions.cancel")).toBe("Cancel");
    expect(partial.t("common.items.count", { count: 1 })).toBe("1 item");
    expect(partial.hasKey("common.actions.cancel")).toBe(true);
    expect(partial.hasKey("nonexistent.key")).toBe(false);

    const partialFr = createTranslator({
      locale: "fr",
      catalog: {},
      fallbackCatalog: enCatalog,
    });
    expect(partialFr.t("common.changes.summary", { count: 0 })).toBe("0 changes");
    expect(partialFr.t("common.changes.summary", { count: 1 })).toBe("One change");

    for (const locale of SUPPORTED_LOCALES) {
      expect(startupText(locale, "startup.reload").length).toBeGreaterThan(0);
    }
    expect(startupText("en-XA", "startup.reload")).toBe("[Reload ren]");
  });
});
