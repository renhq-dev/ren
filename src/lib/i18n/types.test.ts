import { describe, expect, it } from "vitest";
import { catalog as enCatalog } from "./generated/catalogs/en.ts";
import type { MessageKey, PlainMessageArgs } from "./generated/types.ts";
import { createTranslator, type CompiledMessage, type TranslateFn } from "./messages.ts";
import type { CatalogLoader, I18nLoadStatus, I18nSwitchResult } from "./runtime";
import type { PlatformMessageArgs, PlatformMessageKey } from "../platform/platformText.ts";

describe("i18n generated TypeScript safety", () => {
  it("enforces disjoint plain and rich key maps and strict parameter types", () => {
    const translator = createTranslator({ locale: "en", catalog: enCatalog });
    const translate: TranslateFn = translator.t;
    const sampleKey: MessageKey = "common.help.learnMore";
    const sampleCompiled: CompiledMessage = "Cancel";
    const sampleStatus: I18nLoadStatus = "ready";
    const sampleResult: I18nSwitchResult = { ok: true, locale: "en", formatLocale: "en" };
    const sampleLoader: CatalogLoader = async () => ({ catalog: enCatalog });

    expect(translate("common.actions.cancel")).toBe("Cancel");
    expect(translate("common.location.opened", { name: "ren" })).toBe("Opened ren");
    expect(translate("common.items.count", { count: 2 })).toBe("2 items");
    expect(sampleKey).toBe("common.help.learnMore");
    expect(sampleCompiled).toBe("Cancel");
    expect(sampleStatus).toBe("ready");
    expect(sampleResult.ok).toBe(true);
    expect(typeof sampleLoader).toBe("function");

    const verifyTypeRejections = () => {
      // @ts-expect-error invalid message key must fail typecheck
      translator.t("nonexistent.invalid.key");
      // @ts-expect-error missing required placeholder param must fail typecheck
      translator.t("common.location.opened");
      // @ts-expect-error extra param on zero-arg key must fail typecheck
      translator.t("common.actions.cancel", { extra: "nope" });
      // @ts-expect-error wrong plural count type (string instead of number) must fail typecheck
      translator.t("common.items.count", { count: "3" });
      // @ts-expect-error rich key must not be accepted by plain t()
      translator.t("common.help.learnMore", { topic: "Worktrees" });

      const unionKey: "common.location.opened" | "common.items.count" =
        Math.random() > 0.5 ? "common.location.opened" : "common.items.count";
      // @ts-expect-error union key must require all params across union members
      translator.t(unionKey, { count: 1 });
      translator.t(unionKey, { count: 1, name: "ren" });
    };

    expect(typeof verifyTypeRejections).toBe("function");

    type EqualParams<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
    type PlatformArgsMatch = {
      [K in PlatformMessageKey]: EqualParams<PlainMessageArgs[K], PlatformMessageArgs[K]>;
    };
    type MismatchedArgs = Omit<PlatformMessageArgs, "platform.probe.httpStatus"> & {
      "platform.probe.httpStatus": { readonly host: string; readonly status: number };
    };
    type BadMatch = {
      [K in PlatformMessageKey]: EqualParams<PlainMessageArgs[K], MismatchedArgs[K]>;
    };
    const assertAllTrue = <T extends Record<string, true>>(value: T) => value;
    const verifyPlatformParity = (good: PlatformArgsMatch, bad: BadMatch) => {
      assertAllTrue(good);
      // @ts-expect-error mismatched parameter type must evaluate to false and fail assertAllTrue
      assertAllTrue(bad);
    };
    expect(typeof verifyPlatformParity).toBe("function");
  });
});
