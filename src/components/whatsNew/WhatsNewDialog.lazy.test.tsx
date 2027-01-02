import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalog as enWhatsNew } from "virtual:ren-i18n/en/whatsNew";
import { catalog as jaBoot } from "virtual:ren-i18n/ja";
import { catalog as jaWhatsNew } from "virtual:ren-i18n/ja/whatsNew";
import type { LazyI18nNamespace } from "../../lib/i18n/namespaces.ts";
import type { RuntimeLocale } from "../../lib/i18n/locales.ts";
import type * as RuntimeModule from "../../lib/i18n/runtime";
import { setLocale, type CatalogModule } from "../../lib/i18n/runtime";
import { createWhatsNewLoader } from "../../lib/i18n/whats-new/loader";
import type { LocalizedReleaseNotes, ReleaseMetadata } from "../../lib/platform/changelog";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { WhatsNewDialog } from "./WhatsNewDialog";

const control = vi.hoisted(() => ({
  loadNamespace: null as
    | ((locale: RuntimeLocale, namespace: LazyI18nNamespace) => Promise<CatalogModule>)
    | null,
}));

vi.mock("../../lib/i18n/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeModule>();
  const runtime = actual.createI18nRuntime({
    loadCatalog: async (locale) => {
      if (locale === "ja") return { catalog: jaBoot };
      return actual.defaultCatalogLoader(locale);
    },
    loadNamespace: (locale, namespace) => {
      if (control.loadNamespace) return control.loadNamespace(locale, namespace);
      return actual.defaultNamespaceLoader(locale, namespace);
    },
  });
  return {
    ...actual,
    i18n: runtime.i18n,
    t: runtime.t,
    setLocale: runtime.setLocale,
    ensureI18nNamespaces: runtime.ensureNamespaces,
    hasI18nNamespaces: runtime.hasNamespaces,
  };
});

const META: ReleaseMetadata = {
  version: "0.2.0",
  date: "2026-12-24",
  itemCount: 1,
  sourceDigest: "digest-020",
};

const NOTES: LocalizedReleaseNotes = {
  version: "0.2.0",
  locale: "en",
  date: "2026-12-24",
  sourceDigest: "digest-020",
  markdown: "### Added\n\n- Lazy i18n split.",
};

let container: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubFrames();
  stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("WhatsNewDialog lazy i18n loading", () => {
  it("defers render until whatsNew loads, recovers on retry, and switches locale without flashing keys", async () => {
    const firstAttempt = Promise.withResolvers<CatalogModule>();
    const retryAttempt = Promise.withResolvers<CatalogModule>();
    const jaAttempt = Promise.withResolvers<CatalogModule>();
    let enCalls = 0;

    control.loadNamespace = (locale, namespace) => {
      if (namespace === "whatsNew" && locale === "en") {
        enCalls += 1;
        return enCalls === 1 ? firstAttempt.promise : retryAttempt.promise;
      }
      if (namespace === "whatsNew" && locale === "ja") {
        return jaAttempt.promise;
      }
      return Promise.resolve({ catalog: {} });
    };

    const loader = createWhatsNewLoader({
      enabledLocales: ["en", "ja"],
      loadModule: async (locale) => ({
        notes: { ...NOTES, locale: locale === "ja" ? "ja" : "en" },
      }),
    });

    dispose = render(
      () => <WhatsNewDialog open meta={META} loader={loader} isMobile={false} onClose={() => {}} />,
      container,
    );
    flushSync();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.textContent).not.toContain("whatsNew.");

    firstAttempt.reject(new Error("offline"));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Couldn't load ren's interface text.");
    expect(dialog.textContent).not.toContain("whatsNew.");

    const retryButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Retry",
    );
    expect(retryButton).toBeDefined();
    retryButton?.click();
    flushSync();
    expect(dialog.textContent).not.toContain("whatsNew.");

    retryAttempt.resolve({ catalog: enWhatsNew });
    await vi.waitFor(() => expect(dialog.querySelector("h2")?.textContent).toBe("What's new"));
    expect(dialog.textContent).toContain("Full changelog");
    expect(dialog.textContent).toContain("Done");
    expect(dialog.textContent).not.toContain("whatsNew.");

    const switchToJa = setLocale("ja");
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
    expect(dialog.querySelector("h2")?.textContent).toBe("What's new");
    expect(dialog.textContent).not.toContain("whatsNew.");

    jaAttempt.resolve({ catalog: jaWhatsNew });
    expect(await switchToJa).toEqual({ ok: true, locale: "ja", formatLocale: "ja" });
    flushSync();
    expect(dialog.querySelector("h2")?.textContent).toBe(jaWhatsNew["whatsNew.title"]);
    expect(dialog.textContent).not.toContain("whatsNew.");
  });
});
