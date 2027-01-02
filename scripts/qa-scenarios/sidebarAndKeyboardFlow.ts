import type { Locator, Page } from "playwright-core";
import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  ensureLeftSidebarOpen,
  isMobileViewport,
  openRightSidebar,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

export async function checkUsageLoading(page: Page, mobile: boolean) {
  const sidebar = await ensureLeftSidebarOpen(page, mobile);
  const dialog = page.getByRole("dialog", { name: "Usage" });
  const header = mobile
    ? dialog.getByRole("button", { name: "Close usage" })
    : dialog.getByText("Usage", { exact: true });
  const position = () => header.evaluate((el) => el.getBoundingClientRect().top);
  await sidebar.getByRole("button", { name: /usage/i }).press("Enter");
  const refresh = dialog.getByRole("button", { name: "Refresh usage" });
  await waitForVisible(refresh);
  const start = await position();
  await waitForHidden(dialog.locator('[aria-busy="true"]').first());
  if (!mobile) {
    await refresh.hover();
    const tip = page.getByRole("tooltip");
    await waitForVisible(tip);
    const label = await refresh.getAttribute("aria-label");
    const text = await tip.innerText();
    assertScenario(
      label && text && text.length < label.length,
      "Expected a short usage refresh tooltip",
    );
    await page.keyboard.press("Escape");
    await waitForHidden(tip);
    await waitForVisible(dialog);
  }
  const end = await position();
  assertScenario(Math.abs(start - end) < 1, `Usage header moved on load: ${start} → ${end}`);
  await page.keyboard.press("Escape");
  await waitForHidden(dialog);
}

async function checkSubagentSwitch(page: Page, targetId: string) {
  let holding = true;
  const pending: (() => void)[] = [];
  await page.routeWebSocket(/\/ws(?:\?.*)?$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      if (
        holding &&
        message.includes("fetch_agent_timeline_request") &&
        message.includes(targetId)
      ) {
        pending.push(() => server.send(message));
      } else {
        server.send(message);
      }
    });
  });
  const main = page.locator("main");
  const startedBy = page.getByRole("region", { name: "Started by" });
  const subagents = page.getByRole("region", { name: "Subagents" });
  const parent = startedBy.getByRole("button", { name: /Stream cache latency/ });
  const target = subagents.getByRole("button", { name: /cache review/ });
  try {
    await page.reload({ waitUntil: "load" });
    await waitForHidden(page.locator("#ren-boot-splash"));
    await waitForVisible(main.getByText("Replaced the per-token array copy"));
    await openRightSidebar(page);
    await waitForVisible(target);
    assertScenario(
      (await startedBy.count()) === 0,
      "expected Started by to stay hidden on the root thread",
    );
    assertScenario(
      (await target.getAttribute("aria-current")) === null,
      "expected subagent not to be current before click",
    );
    const sample = await target.evaluate(async (button) => {
      const doc = button.ownerDocument;
      const win = doc.defaultView;
      const section = button.closest("section");
      const column = doc.querySelector("main [data-timeline-scroll] > div");
      if (!win || !section || !column) throw new Error("Missing sidebar DOM elements");
      const fills = () => {
        const painted: string[] = [];
        for (const row of section.querySelectorAll("button[data-thread-key]")) {
          if (win.getComputedStyle(row).backgroundColor !== "rgba(0, 0, 0, 0)")
            painted.push(row.textContent);
        }
        return painted;
      };
      const initial = fills();
      const targetButton = button.closest("button");
      if (!targetButton) throw new Error("Missing clickable thread button");
      targetButton.click();
      await Promise.resolve();
      const current = button.getAttribute("aria-current");
      const connected = button.isConnected;
      await new Promise((resolve) => win.setTimeout(resolve, 50));
      return {
        initial,
        current,
        connected,
        held: column.isConnected && column.getAttribute("aria-hidden") === "true",
        painted: fills(),
        opacity: win.getComputedStyle(column).opacity,
      };
    });
    assertScenario(
      sample.initial.length === 0,
      `expected zero initial fills in Subagents on root: ${sample.initial.join(", ")}`,
    );
    assertScenario(
      pending.length && sample.held,
      "expected an outstanding subagent request and held timeline",
    );
    assertScenario(
      sample.connected && sample.current === "page",
      "subagent must become current immediately on click",
    );
    assertScenario(
      sample.painted.length === 1,
      `expected one active subagent fill: ${sample.painted.join(", ")}`,
    );
    assertScenario(sample.opacity === "1", `timeline dimmed during switch hold: ${sample.opacity}`);
  } finally {
    holding = false;
    for (const release of pending) release();
  }
  await waitForVisible(main.getByText("No correctness regressions found"));
  await waitForVisible(parent);
  await parent.click();
  await waitForVisible(main.getByText("Replaced the per-token array copy"));
  await waitForHidden(startedBy);
  assertScenario(
    (await page
      .locator(
        'link[href*="/SubagentView-"][rel="stylesheet"], style[data-vite-dev-id$="/SubagentView.module.css"]',
      )
      .count()) === 0,
    "switching threads should not load the subagent preview",
  );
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

export const sidebarAndKeyboardFlowScenario: QaScenario = {
  name: "sidebar-and-keyboard-flow",
  description:
    "Verify Quick Switcher open/filter/Escape, folder collapse/expand, and thread switch + return via keyboard and real controls",
  preset: "default",
  async run({ page, viewport, sandbox }) {
    const isMobile = isMobileViewport(viewport);
    const main = page.locator("main");

    await checkUsageLoading(page, isMobile);
    await selectSidebarThread(page, isMobile, "Stream cache latency");
    await waitForVisible(main.getByText("Replaced the per-token array copy"));

    const message = main.getByRole("button", { name: /message from cache review/i });
    await waitForVisible(message);
    const height = () => message.evaluate((el) => el.getBoundingClientRect().height);
    const previewHeight = await height();
    for (const expanded of ["true", "false"]) {
      await message.press("Space");
      assertScenario((await message.getAttribute("aria-expanded")) === expanded, "message toggle");
      assertScenario((await height()) === previewHeight, "one-line message changed height");
    }

    const switcher = await openQuickSwitcher(page, isMobile);
    const searchInput = switcher.getByRole("combobox");
    await waitForVisible(searchInput);
    await searchInput.fill("Spring");

    const results = switcher.getByRole("listbox", { name: "Results" });
    await waitForVisible(results);
    await waitForVisible(results.getByRole("option", { name: /Spring physics playground/ }));
    assertScenario(
      (await results.getByRole("option", { name: /CLI flag autocomplete/ }).count()) === 0,
      'Quick Switcher filter "Spring" must exclude unrelated thread "CLI flag autocomplete"',
    );

    await page.keyboard.press("Escape");
    await waitForHidden(switcher);
    await waitForVisible(main.getByText("Replaced the per-token array copy"));

    const aliasSwitcher = await openQuickSwitcher(page, isMobile);
    const aliasInput = aliasSwitcher.getByRole("combobox");
    await waitForVisible(aliasInput);
    await aliasInput.fill("Details");
    const aliasResults = aliasSwitcher.getByRole("listbox", { name: "Results" });
    await waitForVisible(aliasResults.getByRole("option", { name: /Focus right sidebar/ }));
    await aliasInput.fill("Focus composer");
    await waitForVisible(aliasResults.getByRole("option", { name: /Focus composer/ }));
    await page.keyboard.press("Escape");
    await waitForHidden(aliasSwitcher);
    if (viewport.width >= 920) {
      const collapseLeft = !(await page.locator('aside[aria-label="Right sidebar"]').isVisible());
      if (collapseLeft) await page.getByRole("button", { name: "Close left sidebar" }).click();
      const targetId = sandbox?.threads["subagent-review"];
      assertScenario(targetId, "expected the default preset's cache review subagent");
      await checkSubagentSwitch(page, targetId);
      if (collapseLeft) await page.getByRole("button", { name: /^Open left sidebar/ }).click();
    } else if (!isMobile) {
      await openRightSidebar(page);
      await page.keyboard.press("Escape");
    }

    const switcherAgain = await openQuickSwitcher(page, isMobile);
    const searchAgain = switcherAgain.getByRole("combobox");
    await waitForVisible(searchAgain);
    await searchAgain.fill("Spring");
    const springOption = switcherAgain
      .getByRole("listbox", { name: "Results" })
      .getByRole("option", { name: /Spring physics playground/ });
    await waitForVisible(springOption);
    await page.keyboard.press("Enter");
    await waitForHidden(switcherAgain);
    await waitForVisible(main.getByText("interactive spring tuning envelope"));

    const sidebar = await ensureLeftSidebarOpen(page, isMobile);
    const activeFolderBtn = sidebar
      .locator('[data-folder-id="fld-active"] button[aria-expanded]')
      .first();
    await waitForVisible(activeFolderBtn);
    assertScenario(
      (await activeFolderBtn.getAttribute("aria-expanded")) === "true",
      'expected "Active" folder to start expanded',
    );
    const releaseThreadBtn = sidebar.getByRole("button", { name: /^Release v0\.2 sync/ });
    await waitForVisible(releaseThreadBtn);

    await activeFolderBtn.click();
    assertScenario(
      (await activeFolderBtn.getAttribute("aria-expanded")) === "false",
      'expected "Active" folder to collapse after clicking',
    );
    await waitForHidden(releaseThreadBtn);

    await activeFolderBtn.focus();
    await page.keyboard.press("Space");
    assertScenario(
      (await activeFolderBtn.getAttribute("aria-expanded")) === "true",
      'expected "Active" folder to expand via Space key',
    );
    await waitForVisible(releaseThreadBtn);

    if (!isMobile) {
      await page.keyboard.press("Meta+[");
      await waitForVisible(main.getByText("Replaced the per-token array copy"));
      const currentThreadBtn = sidebar.locator('button[aria-current="page"]');
      await waitForVisible(currentThreadBtn);
      const currentLabel = (await currentThreadBtn.getAttribute("aria-label")) ?? "";
      assertScenario(
        currentLabel.includes("Stream cache latency"),
        `expected history return to select "Stream cache latency", got ${JSON.stringify(currentLabel)}`,
      );
    } else {
      await selectSidebarThread(page, true, "Stream cache latency");
      await waitForVisible(main.getByText("Replaced the per-token array copy"));
    }
  },
};
