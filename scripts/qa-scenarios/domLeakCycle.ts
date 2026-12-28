import type { Locator, Page } from "playwright-core";
import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  ensureLeftSidebarOpen,
  isMobileViewport,
  openSettingsDialog,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

const WARMUP_CYCLES = 2;
const MEASURED_CYCLES = 10;
const MAX_DOM_NODE_DELTA = 25;
const OVERLAY_SETTLE_TIMEOUT = 2_000;
export const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [data-dialog-backdrop], [data-popover]';

const BASELINE_THREAD = {
  title: "Stream cache latency",
  sentinel: "Replaced the per-token array copy",
  visualLabel: "Frame commit latency",
} as const;

const CYCLE_THREADS = [
  {
    title: "Spring physics playground",
    sentinel: "interactive spring tuning envelope",
  },
  {
    title: "CLI flag autocomplete",
    sentinel: "Added completion specs",
  },
] as const;

export interface DomLeakSnapshot {
  readonly nodeCount: number;
  readonly lingeringOverlays: readonly string[];
}

export function assertDomLeakBounds(
  baseline: DomLeakSnapshot,
  samples: readonly DomLeakSnapshot[],
  maxDelta = MAX_DOM_NODE_DELTA,
): void {
  assertScenario(
    baseline.lingeringOverlays.length === 0,
    `expected zero lingering overlays at baseline, found ${baseline.lingeringOverlays.length}: ${baseline.lingeringOverlays.join(", ")}`,
  );
  assertScenario(samples.length > 0, "expected at least one measured DOM snapshot");

  let peakNodes = baseline.nodeCount;
  let peakCycle = 0;
  let finalNodes = baseline.nodeCount;
  let prevNodes = baseline.nodeCount;
  let increasingSteps = 0;
  let decreasingSteps = 0;
  const midIndex = Math.floor(samples.length / 2) - 1;
  let firstHalfEnd = baseline.nodeCount;
  for (const [index, sample] of samples.entries()) {
    const cycle = index + 1;
    assertScenario(
      sample.lingeringOverlays.length === 0,
      `cycle ${cycle} left ${sample.lingeringOverlays.length} lingering overlay(s): ${sample.lingeringOverlays.join(", ")}`,
    );
    if (sample.nodeCount > prevNodes) increasingSteps++;
    else if (sample.nodeCount < prevNodes) decreasingSteps++;
    prevNodes = sample.nodeCount;
    if (index === midIndex) firstHalfEnd = sample.nodeCount;
    finalNodes = sample.nodeCount;
    if (sample.nodeCount > peakNodes) {
      peakNodes = sample.nodeCount;
      peakCycle = cycle;
    }
  }

  const finalDelta = finalNodes - baseline.nodeCount;
  const peakDelta = peakNodes - baseline.nodeCount;
  const series = [baseline.nodeCount, ...samples.map((sample) => sample.nodeCount)].join(" -> ");

  assertScenario(
    finalDelta <= maxDelta,
    `DOM node count grew by ${finalDelta} across ${samples.length} cycles (limit ${maxDelta}; baseline=${baseline.nodeCount}, final=${finalNodes}, series=[${series}])`,
  );
  assertScenario(
    peakDelta <= maxDelta,
    `DOM node count peaked +${peakDelta} at cycle ${peakCycle} (limit ${maxDelta}; baseline=${baseline.nodeCount}, peak=${peakNodes}, series=[${series}])`,
  );

  const sustainedGrowth =
    samples.length >= 3 &&
    finalNodes > firstHalfEnd &&
    firstHalfEnd > baseline.nodeCount &&
    (decreasingSteps === 0 || increasingSteps >= Math.ceil(samples.length * 0.7));
  assertScenario(
    !sustainedGrowth,
    `DOM node count kept climbing without plateauing across ${samples.length} cycles (baseline=${baseline.nodeCount}, midpoint=${firstHalfEnd}, final=${finalNodes}, series=[${series}])`,
  );
}

async function waitForOverlaysSettled(page: Page): Promise<void> {
  const deadline = Date.now() + OVERLAY_SETTLE_TIMEOUT;
  const overlays = page.locator(OVERLAY_SELECTOR);
  while (Date.now() < deadline) {
    if ((await overlays.count()) === 0) return;
    await page.waitForTimeout(50);
  }
}

async function settleBaselineThread(page: Page, isMobile: boolean): Promise<void> {
  const main = page.locator("main");
  await selectSidebarThread(page, isMobile, BASELINE_THREAD.title);
  await waitForVisible(main.getByText(BASELINE_THREAD.sentinel));
  await waitForVisible(main.getByRole("figure", { name: BASELINE_THREAD.visualLabel }));
  await waitForOverlaysSettled(page);
  await page.locator(":root").evaluate(async (root) => {
    const doc = root.ownerDocument;
    await doc.fonts.ready;
    const win = doc.defaultView;
    if (win) {
      await new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
      );
    }
  });
}

export async function captureDomSnapshot(page: Page): Promise<DomLeakSnapshot> {
  return page.locator(":root").evaluate((root, selector) => {
    const doc = root.ownerDocument;
    const matches = doc.querySelectorAll(selector);
    const lingeringOverlays: string[] = [];
    for (let i = 0; i < matches.length; i++) {
      const el = matches.item(i);
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute("role");
      const label = el.getAttribute("aria-label");
      const attrs = [
        role ? `role="${role}"` : "",
        label ? `aria-label="${label}"` : "",
        el.hasAttribute("data-dialog-backdrop") ? "data-dialog-backdrop" : "",
        el.hasAttribute("data-popover") ? "data-popover" : "",
      ]
        .filter(Boolean)
        .join(" ");
      lingeringOverlays.push(attrs ? `<${tag} ${attrs}>` : `<${tag}>`);
    }
    return {
      nodeCount: doc.querySelectorAll("*").length,
      lingeringOverlays,
    };
  }, OVERLAY_SELECTOR);
}

async function openQuickSwitcher(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    const sidebar = await ensureLeftSidebarOpen(page, true);
    const btn = sidebar.getByRole("button", { name: "Open quick switcher" });
    await waitForVisible(btn);
    await btn.click();
  } else {
    await page.keyboard.press("Meta+k");
  }
  const dialog = page.getByRole("dialog", { name: "Quick switcher" });
  await waitForVisible(dialog);
  return dialog;
}

async function runChurnCycle(page: Page, isMobile: boolean): Promise<void> {
  const main = page.locator("main");
  const [firstThread, secondThread] = CYCLE_THREADS;

  await selectSidebarThread(page, isMobile, firstThread.title);
  await waitForVisible(main.getByText(firstThread.sentinel));

  const switcher = await openQuickSwitcher(page, isMobile);
  const searchInput = switcher.getByRole("combobox");
  await waitForVisible(searchInput);
  await searchInput.fill("Spring");
  await waitForVisible(
    switcher.getByRole("listbox", { name: "Results" }).getByRole("option", { name: /Spring/ }),
  );
  await page.keyboard.press("Escape");
  await waitForHidden(switcher);
  await waitForOverlaysSettled(page);

  await selectSidebarThread(page, isMobile, secondThread.title);
  await waitForVisible(main.getByText(secondThread.sentinel));

  const settingsDialog = await openSettingsDialog(page, isMobile);
  await waitForVisible(settingsDialog);
  await page.keyboard.press("Escape");
  await waitForHidden(settingsDialog);
  await waitForOverlaysSettled(page);

  await settleBaselineThread(page, isMobile);
}

export const domLeakCycleScenario: QaScenario = {
  name: "dom-leak-cycle",
  description:
    "Verify bounded DOM node count and zero lingering overlays across repeated thread switches and dialog open/close cycles",
  preset: "default",
  async run({ page, viewport }) {
    const isMobile = isMobileViewport(viewport);

    await settleBaselineThread(page, isMobile);

    for (let warmup = 0; warmup < WARMUP_CYCLES; warmup++) {
      await runChurnCycle(page, isMobile);
    }

    const baseline = await captureDomSnapshot(page);
    const samples: DomLeakSnapshot[] = [];

    for (let cycle = 0; cycle < MEASURED_CYCLES; cycle++) {
      await runChurnCycle(page, isMobile);
      samples.push(await captureDomSnapshot(page));
    }

    assertDomLeakBounds(baseline, samples, MAX_DOM_NODE_DELTA);
  },
};
