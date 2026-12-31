import { flush } from "solid-js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  clearFormatterCaches,
  createFormatters,
  getDateTimeFormat,
  getFormatterCacheSizes,
  getListFormat,
  getNumberFormat,
  getPluralRules,
  getRelativeTimeFormat,
} from "./format.ts";
import {
  LANGUAGE_STORAGE_KEY,
  PSEUDO_LOCALE,
  SUPPORTED_LOCALES,
  canonicalizeBcp47,
  isRuntimeLocale,
  isSupportedLocale,
  matchSupportedLocale,
  parseLanguagePreference,
  resolveLocale,
  type Locale,
  type RuntimeLocale,
} from "./locales.ts";
import {
  PLURAL_CATEGORIES,
  createTranslator,
  extractPlainParams,
  extractRichStructure,
  formatParamValue,
  formatPlainTemplate,
  parsePlainMessage,
  parseRichMessage,
  selectPluralBranch,
  selectPluralCategory,
  type CompiledCatalog,
  type MessageParams,
  type PluralCategory,
  type RichNode,
} from "./messages.ts";
import { createI18nRuntime, type CatalogModule } from "./runtime.ts";

const PROTO_KEYS = [
  "__proto__",
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "prototype",
] as const;

const ALL_RUNTIME_LOCALES: readonly RuntimeLocale[] = [...SUPPORTED_LOCALES, PSEUDO_LOCALE];

const EXTREME_COUNTS: readonly number[] = [
  -0,
  0,
  1,
  2,
  3,
  5,
  10,
  100,
  1_000_000,
  -1,
  -1_000_000,
  0.5,
  1.5,
  2.25,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  1e308,
  -1e308,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  Number.EPSILON,
];

const PARAM_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const SLOT_NAME_RE = /^[a-z][a-zA-Z0-9_]*$/;
const MAX_RICH_DEPTH = 32;
const PLURAL_SET = new Set<PluralCategory>(PLURAL_CATEGORIES);

const TEMPLATE_SAMPLES = [
  "plain ",
  "{",
  "}",
  "{{",
  "}}",
  "{{{",
  "}}}",
  "'",
  "''",
  "'{'",
  "'}'",
  "'{name}'",
  "{name}",
  "{count}",
  "{__proto__}",
  "{constructor}",
  "{toString}",
  "{valueOf}",
  "{hasOwnProperty}",
  "{123}",
  "{a-b}",
  "{}",
  "{a{b}}",
  "<",
  ">",
  "<>",
  "</>",
  "<0></0>",
  "<br/>",
  '<a href="https://evil.test">x</a>',
  "<a>{name}</a>",
  "<a><b>{count}</b></a>",
  "<docs><strong_1>{{lit}} {p0}</strong_1></docs>",
  "<docs><docs>dup</docs></docs>",
  "<docs>unclosed",
  "</a>",
  "<constructor>x</constructor>",
  "<toString>x</toString>",
  "<__proto__>x</__proto__>",
  "plain\0\n日本語",
] as const;

const LOCALE_SAMPLES = [
  "en",
  "ja",
  "es",
  "zh",
  "ko",
  "de",
  "fr",
  "pt",
  "sv",
  "en-US",
  "en-GB",
  "en-XA",
  "en_xa",
  "zh-Hans",
  "zh-Hant",
  "zh-TW",
  "zh-HK",
  "zh-MO",
  "zh-CN",
  "zh_Hant_TW",
  "pt-BR",
  "pt-PT",
  "en-US-u-ca-gregory",
  "en-US-x-private",
  "en-x",
  "en-a-b-a-c",
  "en-fonipa-fonipa",
  "__proto__",
  "constructor",
  "toString",
  "valueOf",
  "",
  "   ",
  "../../etc/passwd",
  "en--US",
  "123",
  "e",
  "system",
  "zh-Hant-x-hans",
  "en-u-ca",
  "a".repeat(65),
  "en-" + "a".repeat(200),
] as const;

function validateRichAst(
  nodes: readonly RichNode[],
  ancestors: ReadonlySet<string>,
  depth: number,
): { params: Set<string>; slots: Set<string> } {
  if (depth > MAX_RICH_DEPTH) throw new Error(`rich AST depth ${depth} exceeded ${MAX_RICH_DEPTH}`);
  const params = new Set<string>();
  const slots = new Set<string>();
  for (const node of nodes) {
    if (node.type === "text") {
      if (node.value.length === 0) throw new Error("empty rich text node");
    } else if (node.type === "param") {
      if (!PARAM_NAME_RE.test(node.name)) throw new Error(`invalid rich param ${node.name}`);
      params.add(node.name);
    } else {
      if (!SLOT_NAME_RE.test(node.name)) throw new Error(`invalid rich slot ${node.name}`);
      if (ancestors.has(node.name)) throw new Error(`duplicate nested slot ${node.name}`);
      slots.add(node.name);
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(node.name);
      const child = validateRichAst(node.children, nextAncestors, depth + 1);
      for (const p of child.params) params.add(p);
      for (const s of child.slots) slots.add(s);
    }
  }
  return { params, slots };
}

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const BASELINE_OBJECT_PROTO_NAMES = Object.getOwnPropertyNames(Object.prototype).sort();

beforeEach(() => {
  clearFormatterCaches();
});

afterAll(() => {
  clearFormatterCaches();
});

describe("i18n message, locale, formatter, and runtime adversarial boundary checks", () => {
  it("parses and formats adversarial plain/rich templates, plurals, and extreme numbers without prototype leaks", () => {
    for (const template of TEMPLATE_SAMPLES) {
      let plainError: unknown = null;
      let plainTokens = null;
      try {
        plainTokens = parsePlainMessage(template);
      } catch (err) {
        plainError = err;
      }
      expect(
        plainError === null ||
          (plainError instanceof Error &&
            !(plainError instanceof RangeError) &&
            !(plainError instanceof TypeError)),
      ).toBe(true);

      const plainValid =
        plainTokens === null ||
        (plainTokens.every((token) =>
          token.type === "text" ? token.value.length > 0 : PARAM_NAME_RE.test(token.name),
        ) &&
          JSON.stringify(extractPlainParams(template)) ===
            JSON.stringify(
              [...new Set(plainTokens.filter((t) => t.type === "param").map((t) => t.name))].sort(
                (a, b) => a.localeCompare(b),
              ),
            ));
      expect(plainValid, `plain ${template}`).toBe(true);

      let richError: unknown = null;
      let richAst = null;
      try {
        richAst = parseRichMessage(template);
      } catch (err) {
        richError = err;
      }
      expect(
        richError === null ||
          (richError instanceof Error &&
            !(richError instanceof RangeError) &&
            !(richError instanceof TypeError)),
      ).toBe(true);

      const richWalk = richAst !== null ? validateRichAst(richAst, new Set(), 0) : null;
      const richStructure = richWalk !== null ? extractRichStructure(template) : null;
      expect(
        richWalk === null ||
          (JSON.stringify(richStructure?.params) ===
            JSON.stringify([...richWalk.params].sort((a, b) => a.localeCompare(b))) &&
            JSON.stringify(richStructure?.slots) ===
              JSON.stringify([...richWalk.slots].sort((a, b) => a.localeCompare(b)))),
        `rich ${template}`,
      ).toBe(true);

      const formattedEmpty = formatPlainTemplate(template, {}, getNumberFormat("en"));
      expect(typeof formattedEmpty).toBe("string");
      expect(formattedEmpty).not.toContain("[native code]");
      expect(formattedEmpty).not.toContain("function ");
    }

    for (const locale of ALL_RUNTIME_LOCALES) {
      const nf = getNumberFormat(locale);
      for (const count of EXTREME_COUNTS) {
        expect(PLURAL_SET.has(selectPluralCategory(locale, count))).toBe(true);
        expect(
          typeof selectPluralBranch(locale, { one: "one {count}", other: "other {count}" }, count),
        ).toBe("string");
        expect(typeof formatParamValue(count, nf)).toBe("string");
      }
    }

    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(
      BASELINE_OBJECT_PROTO_NAMES,
    );
  });

  it("caps rich slot nesting depth, resists huge inputs, and never leaks Object.prototype keys", () => {
    const deep32Open = Array.from({ length: 32 }, (_, i) => `<s${i}>`).join("");
    const deep32Close = Array.from({ length: 32 }, (_, i) => `</s${31 - i}>`).join("");
    expect(extractRichStructure(`${deep32Open}ok${deep32Close}`).slots).toHaveLength(32);

    const deep33 = `<s0>${Array.from({ length: 32 }, (_, i) => `<t${i}>`).join("")}x${Array.from({ length: 32 }, (_, i) => `</t${31 - i}>`).join("")}</s0>`;
    expect(() => parseRichMessage(deep33)).toThrow(/rich_slot_depth_exceeded/);

    const deep5000Open = Array.from({ length: 5000 }, (_, i) => `<d${i}>`).join("");
    const deep5000Close = Array.from({ length: 5000 }, (_, i) => `</d${4999 - i}>`).join("");
    let caught: unknown;
    try {
      extractRichStructure(`${deep5000Open}x${deep5000Close}`);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(RangeError);

    const hugeEscapedBraces = "{".repeat(40_000);
    expect(parsePlainMessage(hugeEscapedBraces)).toEqual([
      { type: "text", value: "{".repeat(20_000) },
    ]);
    expect(formatPlainTemplate(hugeEscapedBraces, {})).toBe("{".repeat(20_000));

    const hugeUnclosedBraces = "{".repeat(40_001);
    expect(() => parsePlainMessage(hugeUnclosedBraces)).toThrow(/Unclosed placeholder/);
    expect(formatPlainTemplate(hugeUnclosedBraces, {})).toBe("{".repeat(20_001));

    const hugePlain = "a ".repeat(25_000) + "{name}";
    expect(parsePlainMessage(hugePlain)).toHaveLength(2);
    expect(formatPlainTemplate(hugePlain, { name: "ok" }).endsWith("ok")).toBe(true);

    for (const key of PROTO_KEYS) {
      const rendered = formatPlainTemplate(`{${key}}`, {});
      expect(rendered).toBe(`{${key}}`);
      expect(rendered).not.toContain("[native code]");
    }

    const translator = createTranslator({
      locale: "en",
      catalog: {
        "plural.test": { other: "{count} {constructor} {toString}" },
      },
      fallbackCatalog: {},
    });
    for (const key of PROTO_KEYS) {
      expect(translator.hasKey(key)).toBe(false);
      expect(translator.formatKey(key)).toBe(key);
    }
    for (const badCount of EXTREME_COUNTS) {
      const out = translator.formatKey("plural.test", { count: badCount });
      expect(typeof out).toBe("string");
      expect(out).not.toContain("[native code]");
    }
    expect(formatPlainTemplate("{a}", null as unknown as MessageParams)).toBe("{a}");
  });

  it("bounds Intl formatter caches and handles malformed locale tags and hostile option bags safely", () => {
    const circular: Record<string, unknown> = { style: "decimal" };
    circular.self = circular;
    const throwingGetter = Object.defineProperty({}, "timeZone", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    const protoBag = JSON.parse('{"__proto__":{"polluted":true},"style":"bogus"}') as Record<
      string,
      unknown
    >;

    const hostileOptions: readonly unknown[] = [
      undefined,
      null,
      {},
      [],
      "bad",
      42,
      circular,
      throwingGetter,
      protoBag,
      { numeric: 1n },
      { style: "currency" },
      { style: "bogus" },
      { timeZone: "Mars/Olympus" },
      { dateStyle: "full", hour: "2-digit" },
      { minimumFractionDigits: 99, maximumFractionDigits: -1 },
      { sensitivity: "invalid" },
      { type: "invalid" },
      { month: "short", day: "numeric" },
      { day: "numeric", month: "short" },
      { useGrouping: true, maximumFractionDigits: 2 },
      { maximumFractionDigits: 2, useGrouping: true },
    ];

    const localeInputs: readonly unknown[] = [...LOCALE_SAMPLES, null, undefined, 123, {}, []];
    for (const rawLocale of localeInputs) {
      const rawStr = rawLocale as string;
      expect(typeof isSupportedLocale(rawLocale)).toBe("boolean");
      expect(typeof isRuntimeLocale(rawLocale)).toBe("boolean");
      const canonical = canonicalizeBcp47(rawStr);
      expect(canonical === null || typeof canonical === "string").toBe(true);
      const matched = matchSupportedLocale(rawStr, { allowPseudo: true });
      expect(matched === null || isRuntimeLocale(matched)).toBe(true);
      const parsedPref = parseLanguagePreference(rawStr);
      expect(parsedPref === null || parsedPref === "system" || isSupportedLocale(parsedPref)).toBe(
        true,
      );

      const resolved = resolveLocale({
        search: typeof rawLocale === "string" ? `?lang=${encodeURIComponent(rawLocale)}` : null,
        allowQueryOverride: true,
        allowPseudo: true,
        nativeLocale: rawStr,
        storedPreference: rawStr,
        navigatorLanguages: typeof rawLocale === "string" ? [rawLocale] : (rawLocale as string[]),
        navigatorLanguage: rawStr,
      });
      expect(isRuntimeLocale(resolved.locale)).toBe(true);
      expect(resolved.formatLocale.length).toBeGreaterThan(0);
    }

    for (const locale of LOCALE_SAMPLES) {
      for (const opts of hostileOptions) {
        const dtf = getDateTimeFormat(locale, opts as Intl.DateTimeFormatOptions);
        expect(dtf).toBeInstanceOf(Intl.DateTimeFormat);
        expect(typeof dtf.format(0)).toBe("string");

        const nf = getNumberFormat(locale, opts as Intl.NumberFormatOptions);
        expect(nf).toBeInstanceOf(Intl.NumberFormat);
        expect(typeof nf.format(1234.5)).toBe("string");

        const pr = getPluralRules(locale, opts as Intl.PluralRulesOptions);
        expect(pr).toBeInstanceOf(Intl.PluralRules);
        expect(PLURAL_SET.has(pr.select(1))).toBe(true);

        const lf = getListFormat(locale, opts as Intl.ListFormatOptions);
        expect(lf).toBeInstanceOf(Intl.ListFormat);
        expect(typeof lf.format(["a", "b"])).toBe("string");

        const rtf = getRelativeTimeFormat(locale, opts as Intl.RelativeTimeFormatOptions);
        expect(rtf).toBeInstanceOf(Intl.RelativeTimeFormat);
        expect(typeof rtf.format(-1, "day")).toBe("string");
      }
      const sizes = getFormatterCacheSizes();
      expect(sizes.dateTime).toBeLessThanOrEqual(64);
      expect(sizes.number).toBeLessThanOrEqual(64);
      expect(sizes.pluralRules).toBeLessThanOrEqual(64);
      expect(sizes.list).toBeLessThanOrEqual(64);
      expect(sizes.relativeTime).toBeLessThanOrEqual(64);
    }

    const fallbackFormatters = createFormatters("en", "__proto__");
    expect(fallbackFormatters.number(1234)).toBe("1,234");
    expect(fallbackFormatters.date(0, { timeZone: "Mars/Olympus" })).toBeTruthy();
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(
      BASELINE_OBJECT_PROTO_NAMES,
    );
  });

  it("prevents stale in-flight switches from overwriting newer locale/preference state and handles sync/async failures", async () => {
    const enabledSubset: readonly Locale[] = ["en", "ja", "es", "fr"];
    const makeCatalog = (locale: RuntimeLocale): CompiledCatalog => ({
      "common.actions.save": `save:${locale}`,
    });

    const pending = new Map<RuntimeLocale, Deferred<CatalogModule>>();
    let failSyncLocale: RuntimeLocale | null = null;
    const storage = createMemoryStorage();
    const doc = { documentElement: { lang: "en" } };
    const runtime = createI18nRuntime({
      document: doc,
      storage,
      enabledLocales: enabledSubset,
      initialCatalog: makeCatalog("en"),
      readSearch: () => "",
      readNativeLocale: () => null,
      readNavigatorLanguages: () => ["fr"],
      readNavigatorLanguage: () => "fr",
      loadCatalog: (locale) => {
        if (locale === failSyncLocale) throw new Error(`sync boom ${locale}`);
        const d = createDeferred<CatalogModule>();
        pending.set(locale, d);
        return d.promise;
      },
    });

    const slowJa = runtime.setLanguagePreference("ja");
    flush();
    expect(runtime.pendingPreference()).toBe("ja");
    expect(runtime.status()).toBe("loading");

    const fastEs = runtime.setLanguagePreference("es");
    flush();
    expect(runtime.pendingPreference()).toBe("es");
    expect(runtime.status()).toBe("loading");

    pending.get("ja")!.resolve({ catalog: makeCatalog("ja") });
    expect(await slowJa).toEqual({ ok: false, stale: true });
    expect(runtime.i18n().locale).toBe("en");
    expect(doc.documentElement.lang).toBe("en");
    expect(runtime.preference()).toBe("system");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(runtime.pendingPreference()).toBe("es");
    expect(runtime.status()).toBe("loading");

    pending.get("es")!.resolve({ catalog: makeCatalog("es") });
    expect(await fastEs).toMatchObject({ ok: true, locale: "es" });
    expect(runtime.i18n().locale).toBe("es");
    expect(doc.documentElement.lang).toBe("es");
    expect(runtime.preference()).toBe("es");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("es");
    expect(runtime.pendingPreference()).toBeNull();
    expect(runtime.status()).toBe("ready");

    const staleRejectJa = runtime.setLanguagePreference("ja");
    const pendingFr = runtime.setLanguagePreference("fr");
    flush();
    expect(runtime.pendingPreference()).toBe("fr");
    expect(runtime.status()).toBe("loading");
    pending.get("ja")!.reject(new Error("stale network error"));
    expect(await staleRejectJa).toEqual({ ok: false, stale: true });
    expect(runtime.i18n().locale).toBe("es");
    expect(runtime.pendingPreference()).toBe("fr");
    expect(runtime.status()).toBe("loading");
    pending.get("fr")!.resolve({ catalog: makeCatalog("fr") });
    expect(await pendingFr).toMatchObject({ ok: true, locale: "fr" });

    const slowJaAfterWin = runtime.setLanguagePreference("ja");
    const fastEsAfterWin = runtime.setLanguagePreference("es");
    expect(await fastEsAfterWin).toMatchObject({ ok: true, locale: "es" });
    pending.get("ja")!.resolve({ catalog: makeCatalog("ja") });
    expect(await slowJaAfterWin).toEqual({ ok: false, stale: true });
    expect(runtime.i18n().locale).toBe("es");
    expect(doc.documentElement.lang).toBe("es");
    expect(runtime.preference()).toBe("es");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("es");

    const systemSwitch = runtime.setLanguagePreference("system");
    expect(await systemSwitch).toMatchObject({ ok: true, locale: "fr" });
    expect(runtime.i18n().locale).toBe("fr");
    expect(runtime.preference()).toBe("system");
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();

    const slowJa2 = runtime.setLanguagePreference("ja");
    const cachedEn = await runtime.setLanguagePreference("en");
    expect(cachedEn).toMatchObject({ ok: true, locale: "en" });
    expect(runtime.i18n().locale).toBe("en");
    pending.get("ja")!.reject(new Error("late fail"));
    expect(await slowJa2).toEqual({ ok: false, stale: true });
    expect(runtime.status()).toBe("ready");

    failSyncLocale = "ja";
    const syncFail = await runtime.setLocale("ja");
    expect(syncFail.ok).toBe(false);
    expect(runtime.status()).toBe("error");
    expect(runtime.i18n().locale).toBe("en");
    failSyncLocale = null;

    const asyncFailPromise = runtime.setLocale("ja");
    pending.get("ja")!.reject(new Error("network"));
    const asyncFail = await asyncFailPromise;
    expect(asyncFail.ok).toBe(false);
    expect(runtime.status()).toBe("error");
    expect(runtime.i18n().locale).toBe("en");
  });

  it("supersedes an in-flight switch and clears pendingPreference when selecting a disabled locale or receiving a malformed catalog", async () => {
    const jaDeferred = createDeferred<CatalogModule>();
    const doc = { documentElement: { lang: "en" } };
    const storage = createMemoryStorage();
    const runtime = createI18nRuntime({
      document: doc,
      storage,
      enabledLocales: ["en", "ja"],
      initialCatalog: { "common.actions.save": "Save" },
      loadCatalog: (locale) => {
        if (locale === "ja") return jaDeferred.promise;
        return Promise.resolve({ catalog: null as unknown as CompiledCatalog });
      },
    });

    const slowJa = runtime.setLanguagePreference("ja");
    flush();
    expect(runtime.pendingPreference()).toBe("ja");

    const disabled = await runtime.setLanguagePreference("ko");
    expect(disabled.ok).toBe(false);
    expect(runtime.pendingPreference()).toBeNull();
    expect(runtime.status()).toBe("error");

    jaDeferred.resolve({ catalog: { "common.actions.save": "保存" } });
    expect(await slowJa).toEqual({ ok: false, stale: true });
    expect(runtime.i18n().locale).toBe("en");
    expect(runtime.pendingPreference()).toBeNull();
    expect(doc.documentElement.lang).toBe("en");

    const badMod = await runtime.setLocale("es");
    expect(badMod.ok).toBe(false);
    expect(runtime.i18n().locale).toBe("en");
    expect(runtime.t("common.actions.save")).toBe("Save");
    expect(runtime.pendingPreference()).toBeNull();
  });
});
