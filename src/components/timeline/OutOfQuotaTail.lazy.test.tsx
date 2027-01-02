import { flush as flushSync, createRoot } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalog as enUsage } from "virtual:ren-i18n/en/usage";
import { catalog as jaBoot } from "virtual:ren-i18n/ja";
import { catalog as jaUsage } from "virtual:ren-i18n/ja/usage";
import type { Thread } from "../../lib/daemon/domain";
import type { RuntimeLocale } from "../../lib/i18n/locales.ts";
import type { LazyI18nNamespace } from "../../lib/i18n/namespaces.ts";
import type * as RuntimeModule from "../../lib/i18n/runtime";
import { setLocale, type CatalogModule } from "../../lib/i18n/runtime";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { createAntigravityKeyStore } from "../../lib/usage/apiKeyStore";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { makeThread } from "../../test/builders";
import { fakeKeyHost } from "../../test/fakeKeyHost";
import { createOutOfQuotaTail } from "./OutOfQuotaTail";

const control = vi.hoisted(() => ({
  loads: [] as string[],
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
      control.loads.push(`${locale}/${namespace}`);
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

const QUOTA_ERROR: TimelineItem = {
  key: "turn-1-error",
  type: "assistant_message",
  text: "[System Error] You have exhausted your quota on this model.",
  timestamp: "2026-12-18T11:59:30.000Z",
};

const disposers: (() => void)[] = [];

beforeEach(() => {
  control.loads.length = 0;
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("OutOfQuotaTail lazy usage i18n loading", () => {
  it("loads usage namespace in parallel with OutOfQuotaCard and switches locale without raw keys", async () => {
    const enDeferred = Promise.withResolvers<CatalogModule>();
    const jaDeferred = Promise.withResolvers<CatalogModule>();

    control.loadNamespace = (locale, namespace) => {
      if (namespace === "usage" && locale === "en") return enDeferred.promise;
      if (namespace === "usage" && locale === "ja") return jaDeferred.promise;
      return Promise.resolve({ catalog: {} });
    };

    const resetsAt = new Date(Date.now() + 30_000).toISOString();
    const report: UsageReportEntry = {
      id: "antigravity:1",
      sourceId: "antigravity",
      sourceLabel: "Antigravity",
      account: {},
      fetchedAt: "2026-12-18T11:59:00.000Z",
      successfulAt: "2026-12-18T11:59:00.000Z",
      report: {
        status: "available",
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini · Weekly",
            usedPct: 100,
            remainingPct: 0,
            resetsAt,
            tone: "default",
          },
        ],
      },
    };

    const thread: Thread = makeThread("a", {
      title: "Quota thread",
      cwd: "/tmp/repo",
      provider: "antigravity",
      model: "gemini-3-pro",
      createdAt: "2026-12-18T09:00:00.000Z",
      updatedAt: "2026-12-18T09:30:00.000Z",
    });

    const threads = (): readonly Thread[] => [thread];
    const keyHost = fakeKeyHost("antigravity", { key: "AIzaSyKEY1234", mode: "subscription" }, []);
    const store = createRoot((dispose) => {
      disposers.push(dispose);
      return createAntigravityKeyStore({
        client: () => keyHost,
        connected: () => true,
        listThreads: async () => threads(),
        threads,
        reports: () => [report],
        refreshThread: async () => {},
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
    });

    const tail = createOutOfQuotaTail({
      threads,
      store,
      reports: () => [report],
      connected: () => true,
    });

    const host = document.createElement("div");
    document.body.append(host);
    disposers.push(render(() => <>{tail("a", () => [QUOTA_ERROR])}</>, host));

    await vi.waitFor(() => expect(control.loads).toContain("en/usage"));
    expect(host.textContent).not.toMatch(/\busage\.[a-z]/);

    enDeferred.resolve({ catalog: enUsage });
    await vi.waitFor(() => expect(host.querySelector("[data-out-of-quota-reset]")).not.toBeNull());
    expect(host.querySelector("[data-out-of-quota-reset]")?.textContent).toBe("Resets soon");
    expect(host.textContent).not.toMatch(/\busage\.[a-z]/);

    const switchToJa = setLocale("ja");
    await vi.waitFor(() => expect(control.loads).toContain("ja/usage"));
    expect(host.querySelector("[data-out-of-quota-reset]")?.textContent).toBe("Resets soon");

    jaDeferred.resolve({ catalog: jaUsage });
    expect(await switchToJa).toEqual({ ok: true, locale: "ja", formatLocale: "ja" });
    flushSync();
    expect(host.querySelector("[data-out-of-quota-reset]")?.textContent).toBe(
      jaUsage["usage.reset.soon"],
    );
    expect(host.textContent).not.toMatch(/\busage\.[a-z]/);
  });
});
