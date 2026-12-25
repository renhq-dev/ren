import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalizedReleaseNotes, ReleaseMetadata } from "../../platform/changelog.ts";
import type { RuntimeLocale } from "../locales.ts";
import { initI18n, setLocale } from "../runtime.ts";
import {
  createWhatsNewLoader,
  createWhatsNewState,
  formatWhatsNewDate,
  warmWhatsNew,
  type LazyWhatsNewModule,
} from "./loader.ts";

const META: ReleaseMetadata = {
  version: "0.3.0",
  date: "2026-12-25",
  itemCount: 1,
  sourceDigest: "digest-030",
};

function makeNotes(locale: string, heading: string): LocalizedReleaseNotes {
  return {
    version: META.version,
    locale,
    date: META.date,
    sourceDigest: META.sourceDigest,
    intro: [],
    groups: [
      {
        id: "added",
        heading,
        items: [
          {
            id: "added.item",
            title: [{ kind: "text", text: `${heading}:` }],
            paragraphs: [[{ kind: "text", text: "details" }]],
          },
        ],
      },
    ],
  };
}

let dispose: (() => void) | null = null;

afterEach(async () => {
  dispose?.();
  dispose = null;
  await setLocale("en");
  vi.restoreAllMocks();
});

describe("whats-new lazy loader and reactive state", () => {
  it("caches successful loads by (version, locale), deduplicates inflight requests, and evicts rejected promises for retry", async () => {
    const enNotes = makeNotes("en", "Added");
    let attempts = 0;
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async (locale) => {
        attempts++;
        if (attempts === 1) throw new Error("offline");
        return { notes: locale === "en" ? enNotes : null };
      },
    });

    await expect(loader.load(META, "en")).rejects.toThrow("offline");
    expect(loader.getCached(META, "en")).toBeNull();

    const [first, second] = await Promise.all([loader.load(META, "en"), loader.load(META, "en")]);
    expect(first).toEqual(enNotes);
    expect(second).toEqual(enNotes);
    expect(attempts).toBe(2);
    expect(loader.getCached(META, "en")).toEqual(enNotes);

    expect(await loader.load(META, "en")).toEqual(enNotes);
    expect(attempts).toBe(2);
  });

  it("falls back gracefully to English when a non-English locale is unavailable while ENABLED_LOCALES is ['en']", async () => {
    const enNotes = makeNotes("en", "Added");
    const calls: RuntimeLocale[] = [];
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async (locale) => {
        calls.push(locale);
        if (locale === "ja") return { notes: null };
        if (locale === "es") throw new Error("chunk missing");
        return { notes: enNotes };
      },
    });

    expect(await loader.load(META, "ja")).toEqual(enNotes);
    expect(await loader.load(META, "es")).toEqual(enNotes);
    expect(calls).toEqual(["ja", "en", "es"]);

    const enabledJaLoader = createWhatsNewLoader({
      enabledLocales: ["en", "ja"],
      loadModule: async (locale) => {
        if (locale === "ja") throw new Error("network failed");
        return { notes: enNotes };
      },
    });
    await expect(enabledJaLoader.load(META, "ja")).rejects.toThrow("network failed");
  });

  it("cancels stale responses on close or locale switch and fires onDisplayed only after clean display", async () => {
    const jaDeferred = Promise.withResolvers<LazyWhatsNewModule>();
    const esDeferred = Promise.withResolvers<LazyWhatsNewModule>();
    const enDeferred = Promise.withResolvers<LazyWhatsNewModule>();
    const jaNotes = makeNotes("ja", "追加");
    const esNotes = makeNotes("es", "Añadido");
    const enNotes = makeNotes("en", "Added");

    const loader = createWhatsNewLoader({
      enabledLocales: ["en", "ja", "es"],
      loadModule: (locale) => {
        if (locale === "ja") return jaDeferred.promise;
        if (locale === "es") return esDeferred.promise;
        return enDeferred.promise;
      },
    });

    const onDisplayed = vi.fn();
    const [open, setOpen] = createSignal(false);
    const [locale, setLoc] = createSignal<RuntimeLocale>("ja");

    const controller = createRoot((stop) => {
      dispose = stop;
      return createWhatsNewState({
        open,
        meta: () => META,
        locale,
        loader,
        onDisplayed,
      });
    });

    expect(controller.state()).toEqual({ kind: "idle" });

    setOpen(true);
    expect(controller.state()).toEqual({ kind: "loading" });
    expect(onDisplayed).not.toHaveBeenCalled();

    setLoc("es");
    esDeferred.resolve({ notes: esNotes });
    await vi.waitFor(() => expect(controller.state()).toEqual({ kind: "ready", notes: esNotes }));
    expect(onDisplayed).toHaveBeenCalledOnce();

    jaDeferred.resolve({ notes: jaNotes });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state()).toEqual({ kind: "ready", notes: esNotes });

    setOpen(false);
    expect(controller.state()).toEqual({ kind: "idle" });

    onDisplayed.mockClear();
    setLoc("en");
    setOpen(true);
    expect(controller.state()).toEqual({ kind: "loading" });
    setOpen(false);
    enDeferred.resolve({ notes: enNotes });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state()).toEqual({ kind: "idle" });
    expect(onDisplayed).not.toHaveBeenCalled();
  });

  it("warms the cache quietly without throwing and formats release dates with the active i18n locale", async () => {
    await initI18n();
    const failingLoader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async () => {
        throw new Error("offline");
      },
    });
    await expect(warmWhatsNew(META, "en", failingLoader)).resolves.toBeUndefined();

    expect(formatWhatsNewDate("2026-12-25")).toBe("Dec 25, 2026");
    await setLocale("ja");
    expect(formatWhatsNewDate("2026-12-25")).toContain("2026");
    expect(formatWhatsNewDate("2026-12-25")).not.toBe("Dec 25, 2026");
  });
});
