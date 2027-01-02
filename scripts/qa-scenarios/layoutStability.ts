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
  openNewThreadDraft,
  SCENARIO_TIMEOUT,
  selectSidebarThread,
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
  syntheticCls: number | null;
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
    const report = api?.getReport();
    if (!report || report.syntheticCls === null)
      throw new Error("Missing boot geometry measurements");
    return report;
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

export async function checkDraftSwitchStability(
  context: BrowserContext,
  baseOrigin: string,
  sourceThreadId: string,
  mobile: boolean,
) {
  const probe = await context.newPage();
  const runtimeErrors: string[] = [];
  probe.on("pageerror", (error) => runtimeErrors.push(`pageerror: ${error.message}`));
  probe.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console.error: ${message.text()}`);
  });
  try {
    await probe.addInitScript(installDelayedRpcInitScript, BOOT_DELAY_CONFIG);
    await probe.addInitScript(installStabilityObserverInitScript, {
      selector: DEFAULT_STABILITY_SELECTOR,
      bootWindowMs: 1200,
    });
    const threadUrl = new URL(baseOrigin);
    threadUrl.searchParams.set("thread", sourceThreadId);
    await probe.goto(threadUrl.toString(), { waitUntil: "load" });
    await waitForHidden(probe.locator("#ren-boot-splash"));
    await waitForVisible(probe.locator("[data-timeline-scroll]"));
    assertScenario(
      (await probe.locator("main h1").count()) === 0,
      "Draft switch check must start on an existing thread, not a draft",
    );
    const sourceTitle = (await probe.locator('[data-focus-key="thread-title"]').innerText()).trim();

    await openNewThreadDraft(probe, mobile);
    await waitForVisible(probe.locator("main h1"));
    const started = await probe.evaluate(() => {
      const api = (globalThis as unknown as StabilityGlobal).__renQaStability;
      if (!api) return false;
      api.beginWindow("draft-switch", { root: "main" });
      return true;
    });
    assertScenario(started, "Stability observer missing during draft switch check");
    await probe.waitForTimeout(700);
    const optionControl = mobile
      ? probe.getByRole("button", { name: /^Options:/ })
      : probe.locator('button[aria-label="Fast mode"]');
    await waitForVisible(optionControl);
    if (mobile) {
      const clearTarget = await optionControl.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return [-21, 21].every((offset) => {
          const hits = button.ownerDocument
            .elementsFromPoint(rect.x + rect.width / 2 + offset, rect.y + rect.height / 2)
            .filter((el: { tagName: string }) => el.tagName === "BUTTON");
          return hits.length === 1 && hits[0] === button;
        });
      });
      assertScenario(
        clearTarget,
        "Options must have its own 44px touch target in the draft toolbar",
      );
    }
    const switchReport = await probe.evaluate(() => {
      const api = (globalThis as unknown as StabilityGlobal).__renQaStability;
      return api ? api.endWindow() : null;
    });
    assertScenario(
      switchReport?.label === "draft-switch",
      "Stability observer did not produce a draft-switch report",
    );
    assertScenario(
      switchReport.events.length === 0 && switchReport.syntheticCls === 0,
      `Thread -> draft switch shifted after reveal (cls=${switchReport.syntheticCls}): ${formatStabilityCulprits(switchReport.events)}`,
    );

    if (mobile) await selectSidebarThread(probe, true, sourceTitle);
    else await probe.goBack();
    await waitForVisible(probe.locator("[data-timeline-scroll]"));
    await probe.waitForTimeout(300);
    assertScenario(
      (await probe.getByRole("button", { name: "Reload ren" }).count()) === 0,
      "Draft -> thread return crashed into ErrorBoundary",
    );
    assertScenario(
      runtimeErrors.length === 0,
      `Draft switch roundtrip logged runtime errors:\n${runtimeErrors.join("\n")}`,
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

    const cliId = sandbox.threads.cli || sandbox.threads.workflow;
    assertScenario(cliId, "layout-stability requires a non-claude seeded thread alias");
    await checkDraftSwitchStability(context, baseUrl.origin, cliId, mobile);

    await page.waitForTimeout(50);
    await waitForVisible(page.locator("main"), SCENARIO_TIMEOUT);
    await checkUsageLoading(page, mobile);
    await checkSettingsStability(page, mobile);
  },
};
