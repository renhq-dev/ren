import type { Locator, Page } from "playwright-core";
import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  ensureLeftSidebarOpen,
  isMobileViewport,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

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
  async run({ page, viewport }) {
    const isMobile = isMobileViewport(viewport);
    const main = page.locator("main");

    await selectSidebarThread(page, isMobile, "Stream cache latency");
    await waitForVisible(main.getByText("Replaced the per-token array copy"));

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
    if (!isMobile) {
      const rightAside = page.locator('aside[aria-label="Right sidebar"]');
      if ((await rightAside.count()) === 0) {
        await page.getByRole("button", { name: "Open right sidebar" }).click();
      }
      await waitForVisible(rightAside);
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
