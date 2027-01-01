import type { BrowserContext, Page } from "playwright-core";
import {
  BOOT_DELAY_CONFIG,
  DEFAULT_STABILITY_SELECTOR,
  formatStabilityCulprits,
  installDelayedRpcInitScript,
  installDraftRouteInitScript,
  installStabilityObserverInitScript,
} from "../stability-telemetry.mjs";
import {
  assertScenario,
  isMobileViewport,
  SCENARIO_TIMEOUT,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";
import { checkSettingsStability } from "./settingsStability.ts";
import { checkUsageLoading } from "./sidebarAndKeyboardFlow.ts";
import type { QaScenario } from "./types.ts";

interface StabilityEvent {
  t: number;
  postSplash: boolean;
  kind: string;
  desc: string;
  delta: string;
  score: number;
}

interface StabilityReport {
  syntheticCls: number;
  bootShifts: StabilityEvent[];
  hadSplash: boolean;
  bootComplete: boolean;
}

interface WindowReport {
  label: string;
  syntheticCls: number;
  events: StabilityEvent[];
}

interface StabilityGlobal {
  __renQaStability?: {
    beginWindow: (label: string, opts?: { root?: string }) => void;
    endWindow: () => WindowReport;
    getReport: () => StabilityReport;
  };
}

async function readBootStability(page: Page): Promise<StabilityReport> {
  return page.evaluate(() => {
    const api = (globalThis as unknown as StabilityGlobal).__renQaStability;
    return (
      api?.getReport() ?? {
        syntheticCls: 0,
        bootShifts: [],
        hadSplash: false,
        bootComplete: false,
      }
    );
  });
}

async function checkColdDelayedBoot(
  context: BrowserContext,
  url: string,
  label: string,
  verify: (page: Page) => Promise<void>,
  opts?: { draft?: boolean },
) {
  const probe = await context.newPage();
  try {
    if (opts?.draft) await probe.addInitScript(installDraftRouteInitScript);
    await probe.addInitScript(installDelayedRpcInitScript, BOOT_DELAY_CONFIG);
    await probe.addInitScript(installStabilityObserverInitScript, {
      selector: DEFAULT_STABILITY_SELECTOR,
      bootWindowMs: 1200,
    });
    await probe.goto(url, { waitUntil: "load" });
    await waitForHidden(probe.locator("#ren-boot-splash"));
    await probe.waitForTimeout(800);
    await verify(probe);
    const report = await readBootStability(probe);
    assertScenario(
      report.bootShifts.length === 0 && report.syntheticCls === 0,
      `${label} shifted after splash exit (cls=${report.syntheticCls}, shifts=${report.bootShifts.length}): ${formatStabilityCulprits(report.bootShifts)}`,
    );
  } finally {
    await probe.close();
  }
}

export const layoutStabilityScenario: QaScenario = {
  name: "layout-stability",
  description:
    "Verify zero post-splash layout shifts on new thread, plugin-backed threads, draft switches, and Settings under delayed RPCs",
  preset: "default",
  async run({ page, viewport, sandbox }) {
    assertScenario(sandbox, "layout-stability requires a seeded sandbox");
    const context = page.context();
    const mobile = isMobileViewport(viewport);
    const baseUrl = new URL(sandbox.url);

    await checkColdDelayedBoot(
      context,
      baseUrl.origin,
      "cold new-thread boot",
      async (probe) => {
        await waitForVisible(probe.locator("main h1"));
        await waitForVisible(probe.locator('[data-picker-trigger="model"]'));
        await waitForVisible(probe.locator('[data-picker-trigger="reasoning"]'));
        await waitForVisible(probe.locator('[data-picker-trigger="permissions"]'));
      },
      { draft: true },
    );

    const workflowId = sandbox.threads.workflow;
    if (workflowId) {
      const workflowUrl = new URL(baseUrl.origin);
      workflowUrl.searchParams.set("thread", workflowId);
      await checkColdDelayedBoot(
        context,
        workflowUrl.toString(),
        "cold workflow thread boot",
        async (probe) => {
          const unavailable = await probe.locator("main").getByText("Workflow unavailable").count();
          assertScenario(unavailable === 0, "Workflow thread flashed 'Workflow unavailable'");
          if (!mobile) {
            await waitForVisible(probe.locator('aside section[aria-label="Workflows"]'));
            await waitForVisible(probe.locator('aside section[aria-label="Same worktree"]'));
          }
        },
      );
    }

    const orchestratorId = sandbox.threads.orchestrator;
    if (orchestratorId) {
      const orchestratorUrl = new URL(baseUrl.origin);
      orchestratorUrl.searchParams.set("thread", orchestratorId);
      await checkColdDelayedBoot(
        context,
        orchestratorUrl.toString(),
        "cold orchestrator thread boot",
        async (probe) => {
          const unavailable = await probe.locator("main").getByText("Workflow unavailable").count();
          assertScenario(unavailable === 0, "Orchestrator thread flashed 'Workflow unavailable'");
          if (!mobile) {
            await waitForVisible(probe.locator('aside section[aria-label="Background"]'));
            await waitForVisible(probe.locator('aside section[aria-label="Same worktree"]'));
          }
        },
      );
    }

    await page.keyboard.press("Meta+n");
    await waitForVisible(page.locator('[data-picker-trigger="model"]'));
    await page.waitForTimeout(250);
    await page.evaluate(() => {
      const api = (globalThis as unknown as StabilityGlobal).__renQaStability;
      api?.beginWindow("draft-settle", { root: "main" });
    });
    await page.waitForTimeout(500);
    const switchReport = await page.evaluate(() => {
      const api = (globalThis as unknown as StabilityGlobal).__renQaStability;
      return api?.endWindow() ?? { label: "draft-settle", syntheticCls: 0, events: [] };
    });
    assertScenario(
      switchReport.events.length === 0,
      `New thread switch shifted after settle: ${formatStabilityCulprits(switchReport.events)}`,
    );

    await page.waitForTimeout(50);
    await waitForVisible(page.locator("main"), SCENARIO_TIMEOUT);
    await checkUsageLoading(page, mobile);
    await checkSettingsStability(page, mobile);
  },
};
