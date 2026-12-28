import { describe, expect, it } from "vitest";
import {
  ENABLED_LOCALES,
  LANGUAGE_STORAGE_KEY,
  LOCALE_AUTONYMS,
  PSEUDO_LOCALE,
  PSEUDO_LOCALE_AUTONYM,
  SUPPORTED_LOCALES,
  canonicalizeBcp47,
  isRuntimeLocale,
  isSupportedLocale,
  matchSupportedLocale,
  parseLanguagePreference,
  resolveLocale,
} from "./locales.ts";

describe("i18n locales and negotiation", () => {
  it("registers and enables all 9 launch locales with native autonyms while excluding en-XA", () => {
    expect(SUPPORTED_LOCALES).toEqual([
      "en",
      "ja",
      "es",
      "zh-Hans",
      "zh-Hant",
      "ko",
      "de",
      "fr",
      "pt-BR",
    ]);
    expect(ENABLED_LOCALES).toEqual(SUPPORTED_LOCALES);
    expect(LANGUAGE_STORAGE_KEY).toBe("ren:language:v1");
    expect(PSEUDO_LOCALE_AUTONYM).toContain(PSEUDO_LOCALE);
    for (const locale of SUPPORTED_LOCALES) {
      expect(LOCALE_AUTONYMS[locale].length).toBeGreaterThan(0);
      expect(isSupportedLocale(locale)).toBe(true);
      expect(isRuntimeLocale(locale)).toBe(true);
    }
    expect(isSupportedLocale(PSEUDO_LOCALE)).toBe(false);
    expect(isRuntimeLocale(PSEUDO_LOCALE)).toBe(true);
    expect(isRuntimeLocale("xx")).toBe(false);
  });

  it("matches all 9 launch locales including regional tags, Chinese script/region precedence, and Portuguese fallback", () => {
    expect(matchSupportedLocale("en")).toBe("en");
    expect(matchSupportedLocale("en-GB")).toBe("en");
    expect(matchSupportedLocale("ja-JP")).toBe("ja");
    expect(matchSupportedLocale("es-MX")).toBe("es");
    expect(matchSupportedLocale("ko-KR")).toBe("ko");
    expect(matchSupportedLocale("de-AT")).toBe("de");
    expect(matchSupportedLocale("fr-CA")).toBe("fr");

    expect(matchSupportedLocale("zh")).toBe("zh-Hans");
    expect(matchSupportedLocale("zh-CN")).toBe("zh-Hans");
    expect(matchSupportedLocale("zh-SG")).toBe("zh-Hans");
    expect(matchSupportedLocale("zh-Hans")).toBe("zh-Hans");
    expect(matchSupportedLocale("zh-Hans-TW")).toBe("zh-Hans");
    expect(matchSupportedLocale("zh-Hans-HK")).toBe("zh-Hans");

    expect(matchSupportedLocale("zh-Hant")).toBe("zh-Hant");
    expect(matchSupportedLocale("zh-Hant-CN")).toBe("zh-Hant");
    expect(matchSupportedLocale("zh-Hant-SG")).toBe("zh-Hant");
    expect(matchSupportedLocale("zh-TW")).toBe("zh-Hant");
    expect(matchSupportedLocale("zh-HK")).toBe("zh-Hant");
    expect(matchSupportedLocale("zh-MO")).toBe("zh-Hant");
    expect(matchSupportedLocale("zh_Hant_TW")).toBe("zh-Hant");

    expect(matchSupportedLocale("pt")).toBe("pt-BR");
    expect(matchSupportedLocale("pt-PT")).toBe("pt-BR");
    expect(matchSupportedLocale("pt-BR")).toBe("pt-BR");
    expect(matchSupportedLocale("pt_PT")).toBe("pt-BR");
  });

  it("negotiates canonical language and region aliases before falling through the browser list", () => {
    expect(resolveLocale({ navigatorLanguages: ["sv-SE", "zh-158", "en"] })).toEqual({
      locale: "zh-Hant",
      formatLocale: "zh-TW",
      source: "navigator",
    });
    expect(resolveLocale({ navigatorLanguage: "cmn-Hans-344-u-nu-hanidec" })).toEqual({
      locale: "zh-Hans",
      formatLocale: "zh-Hans-HK-u-nu-hanidec",
      source: "navigator",
    });
    expect(matchSupportedLocale("cmn-Hant")).toBe("zh-Hant");
    expect(matchSupportedLocale("zh-446")).toBe("zh-Hant");
    expect(matchSupportedLocale("jpn-JP", { allowed: ["en"] })).toBeNull();
    expect(matchSupportedLocale("jpn-JP")).toBe("ja");
  });

  it("rejects malformed, overly long, traversal, and disallowed tags", () => {
    for (const bad of [
      "",
      "   ",
      "../../etc/passwd",
      "en/ja",
      "en--US",
      "123",
      "e",
      "a".repeat(65),
      "sv-SE",
      null,
      undefined,
    ]) {
      expect(matchSupportedLocale(bad)).toBeNull();
    }
    expect(canonicalizeBcp47("en_gb")).toBe("en-GB");
    expect(canonicalizeBcp47("../../etc/passwd")).toBeNull();
    expect(matchSupportedLocale("en-XA", { allowPseudo: false })).toBeNull();
    expect(matchSupportedLocale("en-XA", { allowPseudo: true })).toBe("en-XA");
    expect(matchSupportedLocale("en_xa", { allowPseudo: true })).toBe("en-XA");
  });

  it("parses stored language preferences safely", () => {
    expect(parseLanguagePreference("system")).toBe("system");
    expect(parseLanguagePreference("ja")).toBe("ja");
    expect(parseLanguagePreference("zh-TW")).toBe("zh-Hant");
    expect(parseLanguagePreference("en-XA")).toBeNull();
    expect(parseLanguagePreference("ja", ["en"])).toBeNull();
    expect(parseLanguagePreference("")).toBeNull();
  });

  it("follows exact precedence: ?lang -> nativeShell -> storage -> navigator -> en", () => {
    expect(
      resolveLocale({
        search: "?lang=ja",
        allowQueryOverride: true,
        nativeLocale: "de-DE",
        storedPreference: "fr",
        navigatorLanguages: ["ko-KR"],
        enabledLocales: SUPPORTED_LOCALES,
      }),
    ).toEqual({ locale: "ja", formatLocale: "ja", source: "query" });

    expect(
      resolveLocale({
        search: "?lang=ja",
        allowQueryOverride: false,
        nativeLocale: "de-DE",
        storedPreference: "fr",
        navigatorLanguages: ["ko-KR"],
        enabledLocales: SUPPORTED_LOCALES,
      }),
    ).toEqual({ locale: "de", formatLocale: "de-DE", source: "native" });

    expect(
      resolveLocale({
        nativeLocale: null,
        storedPreference: "fr",
        navigatorLanguages: ["ko-KR"],
        enabledLocales: SUPPORTED_LOCALES,
      }),
    ).toEqual({ locale: "fr", formatLocale: "fr", source: "storage" });

    expect(
      resolveLocale({
        storedPreference: "system",
        navigatorLanguages: ["sv-SE", "pt-PT", "en-US"],
        enabledLocales: SUPPORTED_LOCALES,
      }),
    ).toEqual({ locale: "pt-BR", formatLocale: "pt-PT", source: "navigator" });

    expect(
      resolveLocale({
        navigatorLanguages: [],
        navigatorLanguage: "zh-Hant-CN",
        enabledLocales: SUPPORTED_LOCALES,
      }),
    ).toEqual({ locale: "zh-Hant", formatLocale: "zh-Hant-CN", source: "navigator" });

    expect(
      resolveLocale({
        navigatorLanguages: ["sv-SE"],
        enabledLocales: SUPPORTED_LOCALES,
      }),
    ).toEqual({ locale: "en", formatLocale: "en", source: "default" });
  });

  it("gates en-XA to dev/QA query overrides and enforces ENABLED_LOCALES for non-query sources", () => {
    expect(
      resolveLocale({
        search: "?lang=en-XA",
        allowQueryOverride: true,
        allowPseudo: true,
      }),
    ).toEqual({ locale: "en-XA", formatLocale: "en", source: "query" });

    expect(
      resolveLocale({
        search: "?lang=en-XA",
        allowQueryOverride: true,
        allowPseudo: false,
        navigatorLanguages: ["ja-JP"],
        enabledLocales: SUPPORTED_LOCALES,
      }),
    ).toEqual({ locale: "ja", formatLocale: "ja-JP", source: "navigator" });

    expect(
      resolveLocale({
        nativeLocale: "ja-JP",
        storedPreference: "ja",
        navigatorLanguages: ["ja-JP"],
      }),
    ).toEqual({ locale: "ja", formatLocale: "ja-JP", source: "native" });

    expect(
      resolveLocale({
        nativeLocale: "ja-JP",
        storedPreference: "ja",
        navigatorLanguages: ["ja-JP"],
        enabledLocales: ["en"],
      }),
    ).toEqual({ locale: "en", formatLocale: "en", source: "default" });

    expect(
      resolveLocale({
        search: "?lang=ja",
        allowQueryOverride: true,
      }),
    ).toEqual({ locale: "ja", formatLocale: "ja", source: "query" });
  });
});
