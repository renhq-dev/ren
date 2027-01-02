import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalog as enSchedules } from "virtual:ren-i18n/en/schedules";
import { catalog as enSettings } from "virtual:ren-i18n/en/settings";
import { catalog as jaBoot } from "virtual:ren-i18n/ja";
import { catalog as jaSchedules } from "virtual:ren-i18n/ja/schedules";
import { catalog as jaSettings } from "virtual:ren-i18n/ja/settings";
import type { SchedulesClient } from "../../lib/daemon/client";
import type { RuntimeLocale } from "../../lib/i18n/locales.ts";
import type { LazyI18nNamespace } from "../../lib/i18n/namespaces.ts";
import type * as RuntimeModule from "../../lib/i18n/runtime";
import { setLocale, type CatalogModule } from "../../lib/i18n/runtime";
import { stubMatchMedia } from "../../test/domStubs";
import { HeartbeatDialog } from "./HeartbeatDialog";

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

const at = "2026-12-15T08:00:00.000Z";
const schedule = {
  id: "h1",
  name: "Watch CI",
  prompt: "Report on tests",
  target: { type: "agent" as const, agentId: "t1" },
  cadence: { type: "cron" as const, expression: "*/15 * * * *" },
  status: "active" as const,
  createdAt: at,
  updatedAt: at,
  nextRunAt: "2026-12-15T08:15:00.000Z",
  lastRunAt: null,
  pausedAt: null,
  maxRuns: 10,
  expiresAt: null,
  runs: [],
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

describe("HeartbeatDialog lazy settings and schedules i18n loading", () => {
  it("loads settings and schedules namespaces in parallel with HeartbeatView and renders ScheduleReadout without raw keys", async () => {
    const enSettingsDeferred = Promise.withResolvers<CatalogModule>();
    const enSchedulesDeferred = Promise.withResolvers<CatalogModule>();
    const jaSettingsDeferred = Promise.withResolvers<CatalogModule>();
    const jaSchedulesDeferred = Promise.withResolvers<CatalogModule>();

    control.loadNamespace = (locale, namespace) => {
      if (namespace === "settings" && locale === "en") return enSettingsDeferred.promise;
      if (namespace === "schedules" && locale === "en") return enSchedulesDeferred.promise;
      if (namespace === "settings" && locale === "ja") return jaSettingsDeferred.promise;
      if (namespace === "schedules" && locale === "ja") return jaSchedulesDeferred.promise;
      return Promise.resolve({ catalog: {} });
    };

    const inspect = vi
      .fn<SchedulesClient["scheduleInspect"]>()
      .mockResolvedValue({ requestId: "r", schedule, error: null });
    const client = {
      schedules: {
        scheduleInspect: inspect,
        scheduleRunOnce: vi.fn(),
        scheduleDelete: vi.fn(),
      },
      readFile: vi.fn(),
    };

    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <HeartbeatDialog
          target={{ threadId: "peer:t1", scheduleId: "h1", title: "Watch CI" }}
          getClientForHost={(id) => (id === "peer" ? client : null)}
          bgItems={() => []}
          isMobile={false}
          byKeyboard={false}
          getReturnFocusEl={() => null}
          onClose={() => {}}
        />
      ),
      host,
    );

    await vi.waitFor(() => {
      expect(control.loads).toContain("en/settings");
      expect(control.loads).toContain("en/schedules");
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).not.toContain("settings.");
    expect(dialog.textContent).not.toContain("schedules.");

    enSettingsDeferred.resolve({ catalog: enSettings });
    enSchedulesDeferred.resolve({ catalog: enSchedules });
    await vi.waitFor(() => expect(dialog.textContent).toContain("No runs yet"));
    expect(dialog.textContent).toContain("Repeats");
    expect(dialog.textContent).toContain("Every 15 min");
    expect(dialog.textContent).toContain("Runs");
    expect(dialog.textContent).toContain("Run now");
    expect(dialog.textContent).not.toContain("settings.");
    expect(dialog.textContent).not.toContain("schedules.");

    const switchToJa = setLocale("ja");
    await vi.waitFor(() => {
      expect(control.loads).toContain("ja/settings");
      expect(control.loads).toContain("ja/schedules");
    });
    expect(dialog.textContent).toContain("No runs yet");
    expect(dialog.textContent).not.toContain("settings.");
    expect(dialog.textContent).not.toContain("schedules.");

    jaSettingsDeferred.resolve({ catalog: jaSettings });
    jaSchedulesDeferred.resolve({ catalog: jaSchedules });
    expect(await switchToJa).toEqual({ ok: true, locale: "ja", formatLocale: "ja" });
    flushSync();
    expect(dialog.textContent).toContain(jaSettings["settings.schedules.detail.noRunsYet"]);
    expect(dialog.textContent).toContain(jaSettings["settings.schedules.fields.repeats"]);
    expect(dialog.textContent).toContain(jaSettings["settings.schedules.detail.runNow"]);
    expect(dialog.textContent).not.toContain("settings.");
    expect(dialog.textContent).not.toContain("schedules.");
  });
});
