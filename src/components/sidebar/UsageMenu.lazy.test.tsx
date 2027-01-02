import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalog as enUsage } from "virtual:ren-i18n/en/usage";
import { catalog as jaBoot } from "virtual:ren-i18n/ja";
import { catalog as jaUsage } from "virtual:ren-i18n/ja/usage";
import type { RuntimeLocale } from "../../lib/i18n/locales.ts";
import type { LazyI18nNamespace } from "../../lib/i18n/namespaces.ts";
import type * as RuntimeModule from "../../lib/i18n/runtime";
import { setLocale, type CatalogModule } from "../../lib/i18n/runtime";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { stubMatchMedia } from "../../test/domStubs";
import { UsageMenu } from "./UsageMenu";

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

const NOW = Date.parse("2026-12-15T04:00:00.000Z");

const report: UsageReportEntry = {
  id: "claude:1",
  sourceId: "claude",
  sourceLabel: "Claude",
  fetchedAt: "2026-12-15T04:00:00.000Z",
  account: {},
  report: {
    status: "available",
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        remainingPct: 80,
        usedPct: 20,
        resetsAt: "2026-12-15T04:00:30.000Z",
      },
    ],
  },
};

const expiredReport: UsageReportEntry = {
  id: "codex:1",
  sourceId: "codex",
  sourceLabel: "Codex",
  fetchedAt: "2026-12-15T04:00:00.000Z",
  account: {},
  report: {
    status: "unavailable",
    problem: { kind: "expired", expiresAt: "2026-12-15T00:00:00.000Z" },
  },
};

let dispose: (() => void) | null = null;

beforeEach(() => {
  control.loads.length = 0;
  stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("UsageMenu lazy usage i18n loading", () => {
  it("loads usage namespace in parallel with UsageMenuView and switches locale without flashing raw keys", async () => {
    const enDeferred = Promise.withResolvers<CatalogModule>();
    const jaDeferred = Promise.withResolvers<CatalogModule>();

    control.loadNamespace = (locale, namespace) => {
      if (namespace === "usage" && locale === "en") return enDeferred.promise;
      if (namespace === "usage" && locale === "ja") return jaDeferred.promise;
      return Promise.resolve({ catalog: {} });
    };

    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <UsageMenu
          reports={[report, expiredReport]}
          antigravityKeyView={null}
          loaded
          refreshingAll={false}
          refreshingIds={new Set<string>()}
          error={null}
          nowMs={NOW}
          isMobile={false}
          leftSidebarVisible
          onEnsureFresh={() => {}}
          onRefreshAll={() => {}}
          onRefreshReport={() => {}}
          pins={undefined}
          order={undefined}
          hidden={[]}
          onTogglePin={() => {}}
          onMoveReport={() => {}}
          onToggleHidden={() => {}}
        />
      ),
      host,
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]");
    expect(trigger).not.toBeNull();
    expect(control.loads).toEqual([]);
    expect(trigger?.getAttribute("aria-label")).not.toMatch(/\busage\.[a-z]/);

    trigger?.click();
    flushSync();

    await vi.waitFor(() => expect(control.loads).toContain("en/usage"));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).not.toMatch(/\busage\.[a-z]/);

    enDeferred.resolve({ catalog: enUsage });
    await vi.waitFor(() =>
      expect(dialog?.textContent).toContain("Sign-in expired. Sign in again to check usage."),
    );
    expect(dialog?.querySelector("time")?.getAttribute("data-tooltip")).toBe("Resets soon");
    expect(dialog?.textContent).not.toMatch(/\busage\.[a-z]/);

    const switchToJa = setLocale("ja");
    await vi.waitFor(() => expect(control.loads).toContain("ja/usage"));
    expect(dialog?.textContent).toContain("Sign-in expired. Sign in again to check usage.");
    expect(dialog?.textContent).not.toMatch(/\busage\.[a-z]/);

    jaDeferred.resolve({ catalog: jaUsage });
    expect(await switchToJa).toEqual({ ok: true, locale: "ja", formatLocale: "ja" });
    flushSync();
    expect(dialog?.textContent).toContain(jaUsage["usage.problem.sessionExpired"]);
    expect(dialog?.querySelector("time")?.getAttribute("data-tooltip")).toBe(
      jaUsage["usage.reset.soon"],
    );
    expect(dialog?.textContent).not.toMatch(/\busage\.[a-z]/);
  });
});
