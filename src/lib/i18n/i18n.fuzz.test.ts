import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng.ts";
import {
  clearFormatterCaches,
  createFormatters,
  getCollator,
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
  type LanguagePreference,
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
  type PlainToken,
  type PluralCategory,
  type PluralMessage,
  type RichNode,
} from "./messages.ts";
import { createI18nRuntime, type CatalogModule, type I18nSwitchResult } from "./runtime.ts";

const MESSAGE_SEEDS = Array.from({ length: 16 }, (_, i) => 0x1810_0001 + i * 7919);
const LOCALE_SEEDS = Array.from({ length: 8 }, (_, i) => 0x1820_0001 + i * 6151);
const RUNTIME_SEEDS = Array.from({ length: 20 }, (_, i) => 0x1830_0001 + i * 4999);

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

const TEMPLATE_FRAGMENTS = [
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
  "<0>",
  "</0>",
  "</1>",
  "<br/>",
  '<a href="https://evil.test">',
  "<a>",
  "</a>",
  "<b>",
  "</b>",
  "<docs>",
  "</docs>",
  "<strong_1>",
  "</strong_1>",
  "<constructor>",
  "</constructor>",
  "<toString>",
  "</toString>",
  "<__proto__>",
  "</__proto__>",
  "\0",
  "\n",
  "日本語",
] as const;

const LOCALE_FRAGMENTS = [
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

function toSerializable(value: unknown, seen = new WeakSet()): unknown {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (typeof value === "symbol") return String(value);
  if (typeof value === "function") return `[Function:${value.name || "anonymous"}]`;
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => toSerializable(item, seen));
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    try {
      out[key] = toSerializable((value as Record<string, unknown>)[key], seen);
    } catch {
      out[key] = "[ThrowingGetter]";
    }
  }
  return out;
}

function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(toSerializable(value));
  } catch {
    return "[Unserializable]";
  }
}

function failContext(detail: string, input: unknown): never {
  throw new Error(`${detail} | detail=${safeSerialize(input)}`);
}

function withCaseContext<T>(label: string, input: unknown, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${label}: ${msg} | case=${safeSerialize(input)}`, { cause: err });
  }
}

function randomTemplate(rng: SeededPrng): string {
  const parts: string[] = [];
  const count = 1 + rng.int(18);
  for (let i = 0; i < count; i++) {
    const roll = rng.int(10);
    if (roll === 0) {
      const slot = `s${rng.int(6)}`;
      parts.push(rng.bool(0.5) ? `<${slot}>` : `</${slot}>`);
    } else if (roll === 1) {
      parts.push(`{p${rng.int(6)}}`);
    } else {
      parts.push(rng.pick(TEMPLATE_FRAGMENTS));
    }
  }
  return parts.join("");
}

function randomValidRichTemplate(rng: SeededPrng, maxDepth: number): string {
  const openStack: string[] = [];
  const used = new Set<string>();
  const parts: string[] = [];
  const steps = 2 + rng.int(14);
  for (let i = 0; i < steps; i++) {
    const roll = rng.int(4);
    if (roll === 0 && openStack.length < maxDepth) {
      const name = `slot_${i}_${rng.int(100)}`;
      if (!used.has(name)) {
        used.add(name);
        openStack.push(name);
        parts.push(`<${name}>`);
      }
    } else if (roll === 1 && openStack.length > 0) {
      const closing = openStack.pop();
      if (closing) {
        used.delete(closing);
        parts.push(`</${closing}>`);
      }
    } else if (roll === 2) {
      parts.push(
        rng.bool(0.3)
          ? `{${rng.pick(["constructor", "toString", "valueOf"])}}`
          : `{p${rng.int(4)}}`,
      );
    } else {
      parts.push(rng.pick(["hello ", "world", " {{lit}} ", " 'quoted' ", " 100% "]));
    }
  }
  while (openStack.length > 0) {
    const closing = openStack.pop();
    if (closing) parts.push(`</${closing}>`);
  }
  return parts.join("");
}

function assertRichAstWellFormed(
  nodes: readonly RichNode[],
  ancestors: ReadonlySet<string>,
  depth: number,
  template: string,
): { params: Set<string>; slots: Set<string>; maxDepth: number } {
  if (depth > MAX_RICH_DEPTH) {
    failContext(`rich AST depth ${depth} exceeded ${MAX_RICH_DEPTH}`, template);
  }
  const params = new Set<string>();
  const slots = new Set<string>();
  let maxDepth = depth;
  for (const node of nodes) {
    if (node.type === "text") {
      if (typeof node.value !== "string" || node.value.length === 0) {
        failContext("invalid text node", { node, template });
      }
    } else if (node.type === "param") {
      if (!PARAM_NAME_RE.test(node.name)) {
        failContext("invalid param node", { node, template });
      }
      params.add(node.name);
    } else {
      if (!SLOT_NAME_RE.test(node.name)) {
        failContext("invalid slot name", { node, template });
      }
      if (ancestors.has(node.name)) {
        failContext("duplicate nested slot", { node, template });
      }
      slots.add(node.name);
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(node.name);
      const child = assertRichAstWellFormed(node.children, nextAncestors, depth + 1, template);
      for (const p of child.params) params.add(p);
      for (const s of child.slots) slots.add(s);
      if (child.maxDepth > maxDepth) maxDepth = child.maxDepth;
    }
  }
  return { params, slots, maxDepth };
}

function assertPrototypeClean(baselineNames: readonly string[]): void {
  expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(baselineNames);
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

describe("i18n message, locale, formatter, and runtime fuzzing", () => {
  it("fuzzes plain and rich message parsers, plurals, and param formatting without stack overflows or prototype leaks", async () => {
    let checked = 0;
    for (const seed of MESSAGE_SEEDS) {
      await runSeeded("i18n-messages", seed, (rng) => {
        for (let i = 0; i < 160; i++) {
          const template = rng.bool(0.25)
            ? randomValidRichTemplate(rng, rng.bool(0.15) ? 40 : 8)
            : randomTemplate(rng);
          const count = rng.pick(EXTREME_COUNTS);
          const locale = rng.pick(ALL_RUNTIME_LOCALES);

          withCaseContext(`iter=${i}`, { template, count, locale }, () => {
            let plainTokens: readonly PlainToken[] | null = null;
            try {
              plainTokens = parsePlainMessage(template);
            } catch (err) {
              if (
                !(err instanceof Error) ||
                err instanceof RangeError ||
                err instanceof TypeError
              ) {
                failContext(`unexpected plain parser error: ${String(err)}`, template);
              }
            }
            if (plainTokens !== null) {
              const expectedParams = new Set<string>();
              for (const token of plainTokens) {
                if (token.type === "text") {
                  if (token.value.length === 0) failContext("empty plain text token", template);
                } else {
                  if (!PARAM_NAME_RE.test(token.name)) {
                    failContext("invalid plain param token", { token, template });
                  }
                  expectedParams.add(token.name);
                }
              }
              const extracted = extractPlainParams(template);
              const expectedSorted = [...expectedParams].sort((a, b) => a.localeCompare(b));
              if (JSON.stringify(extracted) !== JSON.stringify(expectedSorted)) {
                failContext("extractPlainParams mismatch", {
                  extracted,
                  expectedSorted,
                  template,
                });
              }
            }

            let richAst: readonly RichNode[] | null = null;
            try {
              richAst = parseRichMessage(template);
            } catch (err) {
              if (
                !(err instanceof Error) ||
                err instanceof RangeError ||
                err instanceof TypeError
              ) {
                failContext(`unexpected rich parser error: ${String(err)}`, template);
              }
            }
            if (richAst !== null) {
              const walk = assertRichAstWellFormed(richAst, new Set(), 0, template);
              if (walk.maxDepth > MAX_RICH_DEPTH) {
                failContext("rich AST exceeded max depth", { depth: walk.maxDepth, template });
              }
              const structure = extractRichStructure(template);
              const expectedParams = [...walk.params].sort((a, b) => a.localeCompare(b));
              const expectedSlots = [...walk.slots].sort((a, b) => a.localeCompare(b));
              if (
                JSON.stringify(structure.params) !== JSON.stringify(expectedParams) ||
                JSON.stringify(structure.slots) !== JSON.stringify(expectedSlots)
              ) {
                failContext("extractRichStructure mismatch", {
                  structure,
                  expectedParams,
                  expectedSlots,
                  template,
                });
              }
            }

            const emptyParams: MessageParams = {};
            const formattedEmpty = formatPlainTemplate(
              template,
              emptyParams,
              getNumberFormat("en"),
            );
            if (
              typeof formattedEmpty !== "string" ||
              formattedEmpty.includes("[native code]") ||
              formattedEmpty.includes("function ")
            ) {
              failContext("prototype function leaked into formatted output", {
                template,
                formattedEmpty,
              });
            }

            const cat = selectPluralCategory(locale, count);
            if (!PLURAL_SET.has(cat)) {
              failContext("invalid plural category", { locale, count, cat });
            }
            const pluralMsg: PluralMessage = {
              ...(rng.bool(0.4) ? { one: "one {count}" } : {}),
              ...(rng.bool(0.3) ? { many: "many {count}" } : {}),
              other: "other {count}",
            };
            const branch = selectPluralBranch(locale, pluralMsg, count);
            if (typeof branch !== "string") {
              failContext("non-string plural branch", { locale, count, branch });
            }
            const formattedNum = formatParamValue(count, getNumberFormat(locale));
            if (typeof formattedNum !== "string") {
              failContext("non-string formatted number", { locale, count, formattedNum });
            }
          });
          checked += 1;
        }
      });
    }

    expect(checked).toBe(MESSAGE_SEEDS.length * 160);
    assertPrototypeClean(BASELINE_OBJECT_PROTO_NAMES);
  });

  it("caps rich slot nesting depth, resists huge inputs, and never leaks Object.prototype keys", () => {
    const deep32Open = Array.from({ length: 32 }, (_, i) => `<s${i}>`).join("");
    const deep32Close = Array.from({ length: 32 }, (_, i) => `</s${31 - i}>`).join("");
    const deep32 = `${deep32Open}ok${deep32Close}`;
    expect(extractRichStructure(deep32).slots).toHaveLength(32);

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

  it("fuzzes locale negotiation and Intl formatter caches across malformed tags and hostile option bags", async () => {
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

    let checked = 0;
    for (const seed of LOCALE_SEEDS) {
      await runSeeded("i18n-locales-format", seed, (rng) => {
        for (let i = 0; i < 60; i++) {
          const nonStringLocales: readonly unknown[] = [null, undefined, 123, {}, []];
          const badNavLangs: readonly unknown[] = [null, undefined, "not-an-array"];
          const rawLocale: unknown = rng.bool(0.15)
            ? `${rng.pick(LOCALE_FRAGMENTS)}-${rng.pick(LOCALE_FRAGMENTS)}`
            : rng.bool(0.1)
              ? nonStringLocales[rng.int(nonStringLocales.length)]
              : rng.pick(LOCALE_FRAGMENTS);
          const rawLocaleStr = rawLocale as string;
          const opts = hostileOptions[rng.int(hostileOptions.length)];
          const countSample = rng.pick(EXTREME_COUNTS);

          withCaseContext(`iter=${i}`, { rawLocale, opts, countSample }, () => {
            expect(typeof isSupportedLocale(rawLocale)).toBe("boolean");
            expect(typeof isRuntimeLocale(rawLocale)).toBe("boolean");
            const canonical = canonicalizeBcp47(rawLocaleStr);
            expect(canonical === null || typeof canonical === "string").toBe(true);
            const matched = matchSupportedLocale(rawLocaleStr, { allowPseudo: rng.bool() });
            expect(matched === null || isRuntimeLocale(matched)).toBe(true);
            const parsedPref = parseLanguagePreference(rawLocaleStr);
            expect(
              parsedPref === null || parsedPref === "system" || isSupportedLocale(parsedPref),
            ).toBe(true);

            const resolved = resolveLocale({
              search: rng.bool(0.4)
                ? `?lang=${encodeURIComponent(typeof rawLocale === "string" ? rawLocale : "")}`
                : null,
              allowQueryOverride: rng.bool(),
              allowPseudo: rng.bool(),
              nativeLocale: rng.bool(0.3) ? rawLocaleStr : null,
              storedPreference: rng.bool(0.3) ? rawLocaleStr : null,
              navigatorLanguages: rng.bool(0.5)
                ? [rawLocaleStr, rng.pick(LOCALE_FRAGMENTS)]
                : (badNavLangs[rng.int(badNavLangs.length)] as readonly string[]),
              navigatorLanguage: rng.bool(0.4) ? rawLocaleStr : null,
            });
            expect(isRuntimeLocale(resolved.locale)).toBe(true);
            expect(typeof resolved.formatLocale).toBe("string");
            expect(resolved.formatLocale.length).toBeGreaterThan(0);

            const dtf = getDateTimeFormat(rawLocaleStr, opts as Intl.DateTimeFormatOptions);
            expect(dtf).toBeInstanceOf(Intl.DateTimeFormat);
            expect(typeof dtf.format(0)).toBe("string");

            const nf = getNumberFormat(rawLocaleStr, opts as Intl.NumberFormatOptions);
            expect(nf).toBeInstanceOf(Intl.NumberFormat);
            expect(typeof nf.format(countSample)).toBe("string");

            const pr = getPluralRules(rawLocaleStr, opts as Intl.PluralRulesOptions);
            expect(pr).toBeInstanceOf(Intl.PluralRules);
            expect(PLURAL_SET.has(pr.select(countSample))).toBe(true);

            const lf = getListFormat(rawLocaleStr, opts as Intl.ListFormatOptions);
            expect(lf).toBeInstanceOf(Intl.ListFormat);
            expect(typeof lf.format(["a", "b"])).toBe("string");

            const rtf = getRelativeTimeFormat(rawLocaleStr, opts as Intl.RelativeTimeFormatOptions);
            expect(rtf).toBeInstanceOf(Intl.RelativeTimeFormat);
            expect(typeof rtf.format(-1, "day")).toBe("string");

            const col = getCollator(rawLocaleStr, opts as Intl.CollatorOptions);
            expect(col).toBeInstanceOf(Intl.Collator);
            expect(typeof col.compare("a", "b")).toBe("number");

            const sizes = getFormatterCacheSizes();
            expect(sizes.dateTime).toBeLessThanOrEqual(64);
            expect(sizes.number).toBeLessThanOrEqual(64);
            expect(sizes.pluralRules).toBeLessThanOrEqual(64);
            expect(sizes.list).toBeLessThanOrEqual(64);
            expect(sizes.relativeTime).toBeLessThanOrEqual(64);
            expect(sizes.collator).toBeLessThanOrEqual(64);
          });
          checked += 1;
        }
      });
    }

    expect(checked).toBe(LOCALE_SEEDS.length * 60);
    const fallbackFormatters = createFormatters("en", "__proto__");
    expect(fallbackFormatters.number(1234)).toBe("1,234");
    expect(fallbackFormatters.date(0, { timeZone: "Mars/Olympus" })).toBeTruthy();
    assertPrototypeClean(BASELINE_OBJECT_PROTO_NAMES);
  });

  it("fuzzes overlapping setLanguagePreference and setLocale switches with per-step stale-overwrite assertions", async () => {
    const enabledSubset: readonly Locale[] = ["en", "ja", "es", "fr", "de"];
    const disabledLocales: readonly Locale[] = ["ko", "pt-BR"];
    const makeCatalog = (locale: RuntimeLocale): CompiledCatalog => ({
      "common.actions.save": `save:${locale}`,
    });

    let totalStaleDrains = 0;
    for (const seed of RUNTIME_SEEDS) {
      await runSeeded("i18n-runtime-concurrency", seed, async (rng) => {
        const storage = createMemoryStorage();
        const doc = { documentElement: { lang: "en" } };
        const cachedLocales = new Set<RuntimeLocale>(["en"]);
        let navLocale: Locale = rng.pick(enabledSubset);

        interface PendingJob {
          readonly seq: number;
          readonly locale: RuntimeLocale;
          readonly deferred: Deferred<CatalogModule>;
          readonly mode: "ok" | "reject" | "malformed";
          readonly nextPreference: LanguagePreference | undefined;
          readonly persistPreference: boolean;
          promise: Promise<I18nSwitchResult> | null;
        }

        const pendingLoads: PendingJob[] = [];
        let activeLoadSeq = 0;
        let expectedActiveLocale: RuntimeLocale = "en";
        let expectedPreference: LanguagePreference = "system";
        let expectedPendingPreference: LanguagePreference | null = null;
        let expectedStatus: "idle" | "loading" | "ready" | "error" = "ready";
        let expectedStoredPref: string | null = null;
        let nextJobMeta: {
          readonly seq: number;
          readonly nextPreference: LanguagePreference | undefined;
          readonly persistPreference: boolean;
        } | null = null;
        const history: string[] = [];

        const assertRuntimeMatchesModel = (point: string) => {
          const actual = {
            locale: runtime.i18n().locale,
            lang: doc.documentElement.lang,
            preference: runtime.preference(),
            pendingPreference: runtime.pendingPreference(),
            status: runtime.status(),
            stored: storage.getItem(LANGUAGE_STORAGE_KEY),
          };
          const expected = {
            locale: expectedActiveLocale,
            lang: expectedActiveLocale,
            preference: expectedPreference,
            pendingPreference: expectedPendingPreference,
            status: expectedStatus,
            stored: expectedStoredPref,
          };
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            failContext(`runtime diverged from model at ${point}`, { actual, expected, history });
          }
          if (!isRuntimeLocale(runtime.i18n().locale)) {
            failContext(`invalid active locale at ${point}`, { actual, history });
          }
          if (typeof runtime.t("common.actions.save") !== "string") {
            failContext(`t() failed at ${point}`, { actual, history });
          }
        };

        const runtime = createI18nRuntime({
          document: doc,
          storage,
          enabledLocales: enabledSubset,
          initialCatalog: makeCatalog("en"),
          readSearch: () => "",
          readNativeLocale: () => null,
          readNavigatorLanguages: () => [navLocale],
          readNavigatorLanguage: () => navLocale,
          loadCatalog: (locale) => {
            if (!nextJobMeta) {
              failContext("unexpected loadCatalog without metadata", { locale, history });
            }
            if (rng.bool(0.1)) {
              history.push(`syncThrow(${locale})`);
              throw new Error(`sync boom ${locale}`);
            }
            const d = createDeferred<CatalogModule>();
            const mode = rng.bool(0.65) ? "ok" : rng.bool(0.7) ? "reject" : "malformed";
            pendingLoads.push({
              seq: nextJobMeta.seq,
              locale,
              deferred: d,
              mode,
              nextPreference: nextJobMeta.nextPreference,
              persistPreference: nextJobMeta.persistPreference,
              promise: null,
            });
            return d.promise;
          },
        });

        const calls: Array<{
          readonly seq: number;
          readonly promise: Promise<I18nSwitchResult>;
        }> = [];

        const drainOne = async (index: number) => {
          const [job] = pendingLoads.splice(index, 1);
          if (!job?.promise) return;
          const isStale = job.seq !== activeLoadSeq;
          const beforeLocale = runtime.i18n().locale;
          const beforeLang = doc.documentElement.lang;
          const beforePref = runtime.preference();
          const beforePending = runtime.pendingPreference();
          const beforeStatus = runtime.status();
          const beforeStored = storage.getItem(LANGUAGE_STORAGE_KEY);

          if (job.mode === "ok") {
            history.push(`resolve#${job.seq}(${job.locale})`);
            job.deferred.resolve({ catalog: makeCatalog(job.locale) });
          } else if (job.mode === "malformed") {
            history.push(`malformed#${job.seq}(${job.locale})`);
            job.deferred.resolve({ catalog: null as unknown as CompiledCatalog });
          } else {
            history.push(`reject#${job.seq}(${job.locale})`);
            job.deferred.reject(new Error(`async fail ${job.locale}`));
          }

          const settled = await job.promise;
          if (isStale) {
            totalStaleDrains += 1;
            if (settled.ok || !settled.stale) {
              failContext("stale load did not settle as stale", { job: job.seq, settled, history });
            }
            if (
              runtime.i18n().locale !== beforeLocale ||
              doc.documentElement.lang !== beforeLang ||
              runtime.preference() !== beforePref ||
              runtime.pendingPreference() !== beforePending ||
              runtime.status() !== beforeStatus ||
              storage.getItem(LANGUAGE_STORAGE_KEY) !== beforeStored
            ) {
              failContext("stale load mutated runtime state", {
                job: job.seq,
                beforeLocale,
                afterLocale: runtime.i18n().locale,
                history,
              });
            }
          } else if (job.mode === "ok") {
            cachedLocales.add(job.locale);
            expectedActiveLocale = job.locale;
            if (job.nextPreference !== undefined) {
              expectedPreference = job.nextPreference;
              if (job.persistPreference) {
                expectedStoredPref = job.nextPreference === "system" ? null : job.nextPreference;
              }
            }
            expectedPendingPreference = null;
            expectedStatus = "ready";
            if (!settled.ok || settled.locale !== job.locale) {
              failContext("winning load did not settle ok", { job: job.seq, settled, history });
            }
          } else {
            expectedPendingPreference = null;
            expectedStatus = "error";
            if (settled.ok || settled.stale) {
              failContext("winning failed load did not settle non-stale error", {
                job: job.seq,
                settled,
                history,
              });
            }
          }
          assertRuntimeMatchesModel(`after-drain#${job.seq}`);
        };

        for (let step = 0; step < 32; step++) {
          const op = rng.int(100);
          if (op < 35 && pendingLoads.length > 0) {
            await drainOne(rng.int(pendingLoads.length));
          } else {
            activeLoadSeq += 1;
            const seq = activeLoadSeq;
            const pendingBefore = pendingLoads.length;
            let promise: Promise<I18nSwitchResult>;
            let targetLocale: RuntimeLocale | null;
            let nextPref: LanguagePreference | undefined;
            let persistPref = false;

            if (op < 65) {
              const currentLocale = runtime.i18n().locale;
              const activeLocalePref: Locale =
                currentLocale === PSEUDO_LOCALE ? "en" : currentLocale;
              const pref: LanguagePreference = rng.bool(0.2)
                ? "system"
                : rng.bool(0.15)
                  ? rng.pick(disabledLocales)
                  : rng.bool(0.3)
                    ? activeLocalePref
                    : rng.pick(enabledSubset);
              if (pref === "system") {
                navLocale = rng.pick(enabledSubset);
                targetLocale = navLocale;
                nextPref = "system";
                persistPref = true;
              } else if (enabledSubset.includes(pref)) {
                targetLocale = pref;
                nextPref = pref;
                persistPref = true;
              } else {
                targetLocale = null;
              }
              history.push(`${seq}:setLanguagePreference(${pref})`);
              nextJobMeta = { seq, nextPreference: nextPref, persistPreference: persistPref };
              promise = runtime.setLanguagePreference(pref);
              nextJobMeta = null;
            } else if (op < 88) {
              const loc = rng.bool(0.1)
                ? ("xx-invalid" as RuntimeLocale)
                : rng.bool(0.15)
                  ? PSEUDO_LOCALE
                  : rng.pick(enabledSubset);
              targetLocale = isRuntimeLocale(loc) ? loc : null;
              nextPref = undefined;
              persistPref = false;
              history.push(`${seq}:setLocale(${loc})`);
              nextJobMeta = { seq, nextPreference: undefined, persistPreference: false };
              promise = runtime.setLocale(loc);
              nextJobMeta = null;
            } else {
              const resolvedInit = runtime.resolveInitialLocale();
              const storedPref = parseLanguagePreference(
                storage.getItem(LANGUAGE_STORAGE_KEY),
                enabledSubset,
              );
              targetLocale = resolvedInit.locale;
              nextPref = storedPref ?? "system";
              persistPref = false;
              history.push(`${seq}:init(${targetLocale})`);
              nextJobMeta = { seq, nextPreference: nextPref, persistPreference: false };
              promise = runtime.init();
              nextJobMeta = null;
            }

            calls.push({ seq, promise });

            const enqueuedJob =
              pendingLoads.length > pendingBefore ? pendingLoads[pendingLoads.length - 1] : null;
            if (enqueuedJob) {
              enqueuedJob.promise = promise;
              expectedPendingPreference = nextPref ?? null;
              expectedStatus = "loading";
            } else if (targetLocale !== null && cachedLocales.has(targetLocale)) {
              const syncResult = await promise;
              if (!syncResult.ok || syncResult.locale !== targetLocale) {
                failContext("cached locale switch did not commit synchronously", {
                  seq,
                  targetLocale,
                  syncResult,
                  history,
                });
              }
              expectedActiveLocale = targetLocale;
              if (nextPref !== undefined) {
                expectedPreference = nextPref;
                if (persistPref) {
                  expectedStoredPref = nextPref === "system" ? null : nextPref;
                }
              }
              expectedPendingPreference = null;
              expectedStatus = "ready";
            } else {
              const immediateFailure = await promise;
              if (immediateFailure.ok || immediateFailure.stale) {
                failContext("immediate rejection did not settle as non-stale error", {
                  seq,
                  immediateFailure,
                  history,
                });
              }
              expectedPendingPreference = null;
              expectedStatus = "error";
            }

            assertRuntimeMatchesModel(`after-step#${seq}`);
          }
        }

        while (pendingLoads.length > 0) {
          await drainOne(rng.int(pendingLoads.length));
        }
        const results = await Promise.all(calls.map((c) => c.promise));
        if (runtime.pendingPreference() !== null) {
          failContext("pendingPreference did not settle to null", {
            pending: runtime.pendingPreference(),
            history,
          });
        }
        for (let idx = 0; idx < calls.length; idx++) {
          const call = calls[idx];
          const res = results[idx];
          if (!call || !res) continue;
          if (call.seq === activeLoadSeq && !res.ok && res.stale) {
            failContext("final call unexpectedly settled as stale", {
              call: call.seq,
              res,
              history,
            });
          }
        }
        assertRuntimeMatchesModel("final");
      });
    }

    expect(totalStaleDrains).toBeGreaterThan(0);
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
