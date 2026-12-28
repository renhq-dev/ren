import type { Locator, Page } from "playwright-core";
import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  escapeRegex,
  isMobileViewport,
  openSettingsDialog,
  SCENARIO_TIMEOUT,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

async function selectHostScope(
  page: Page,
  settingsDialog: Locator,
  isMobile: boolean,
  hostLabel: string,
): Promise<void> {
  if (isMobile) {
    const picker = settingsDialog.getByRole("combobox", { name: "Configuring host" });
    if ((await picker.count()) === 0) {
      await page.keyboard.press("Escape");
      await waitForVisible(picker);
    }
  }
  const combobox = settingsDialog.getByRole("combobox", { name: "Configuring host" });
  await waitForVisible(combobox);
  await combobox.click();
  const listbox = page.getByRole("listbox", { name: "Configuring host" });
  await waitForVisible(listbox);
  const option = listbox.getByRole("option", { name: new RegExp(escapeRegex(hostLabel)) }).first();
  await waitForVisible(option);
  await option.click();
  await waitForHidden(listbox);
}

async function openProjectsTab(settingsDialog: Locator): Promise<void> {
  const projectsTab = settingsDialog.locator('[data-settings-tab="projects"]');
  await waitForVisible(projectsTab);
  await projectsTab.click();
}

export const hostSettingsIsolationScenario: QaScenario = {
  name: "host-settings-isolation",
  description:
    "Verify host-scoped Settings tabs re-key across hosts without mutating primary settings and Escape closes layers in order",
  preset: "multi-host",
  async run({ page, viewport }) {
    const isMobile = isMobileViewport(viewport);
    const settingsDialog = await openSettingsDialog(page, isMobile);

    const hostCombobox = settingsDialog.getByRole("combobox", { name: "Configuring host" });
    await waitForVisible(hostCombobox);
    const primaryLabelRaw = ((await hostCombobox.textContent()) ?? "")
      .replace(/\s*Online\s*$/, "")
      .trim();
    assertScenario(primaryLabelRaw.length > 0, "expected non-empty primary host label");

    await hostCombobox.click();
    const hostListbox = page.getByRole("listbox", { name: "Configuring host" });
    await waitForVisible(hostListbox);
    await waitForVisible(hostListbox.getByRole("option", { name: /buildbox/ }));
    await waitForVisible(
      hostListbox.getByRole("option", { name: /staging-gpu.*(Offline|Retrying|Connecting|Error)/ }),
    );

    await page.keyboard.press("Escape");
    await waitForHidden(hostListbox);
    assertScenario(
      await settingsDialog.isVisible(),
      "Escape must close the Configuring host popover without closing Settings",
    );

    await openProjectsTab(settingsDialog);
    const horizonRow = settingsDialog.locator("[data-project-row]", { hasText: "horizon" });
    await waitForVisible(horizonRow);
    assertScenario(
      (await settingsDialog
        .locator("[data-project-row]", { hasText: "worker-service" })
        .count()) === 0,
      "primary Projects tab must not list remote buildbox project worker-service",
    );

    const autoUpdateSwitch = settingsDialog.getByRole("switch", {
      name: "Keep main checkout up to date",
    });
    await waitForVisible(autoUpdateSwitch);
    const primaryAutoUpdateBefore = await autoUpdateSwitch.getAttribute("aria-checked");
    assertScenario(
      primaryAutoUpdateBefore === "true" || primaryAutoUpdateBefore === "false",
      `expected boolean aria-checked on primary auto-update switch, got ${JSON.stringify(primaryAutoUpdateBefore)}`,
    );

    await selectHostScope(page, settingsDialog, isMobile, "buildbox");
    if (isMobile) await openProjectsTab(settingsDialog);

    const workerRow = settingsDialog.locator("[data-project-row]", { hasText: "worker-service" });
    await waitForVisible(workerRow);
    assertScenario(
      (await horizonRow.count()) === 0,
      "remote buildbox Projects tab must re-key and drop primary project horizon",
    );

    await waitForVisible(autoUpdateSwitch);
    const remoteAutoUpdateBefore = await autoUpdateSwitch.getAttribute("aria-checked");
    const expectedRemoteAfter = remoteAutoUpdateBefore === "true" ? "false" : "true";
    await autoUpdateSwitch.click();
    await settingsDialog
      .locator(
        `[role="switch"][aria-label="Keep main checkout up to date"][aria-checked="${expectedRemoteAfter}"]:not([disabled]):not([aria-disabled="true"])`,
      )
      .waitFor({ state: "visible", timeout: SCENARIO_TIMEOUT });

    await selectHostScope(page, settingsDialog, isMobile, primaryLabelRaw);
    if (isMobile) await openProjectsTab(settingsDialog);

    await waitForVisible(horizonRow);
    assertScenario(
      (await workerRow.count()) === 0,
      "primary Projects tab must re-key and drop remote project worker-service",
    );

    await waitForVisible(autoUpdateSwitch);
    const primaryAutoUpdateAfter = await autoUpdateSwitch.getAttribute("aria-checked");
    assertScenario(
      primaryAutoUpdateAfter === primaryAutoUpdateBefore,
      `toggling buildbox setting must not mutate primary host (before=${primaryAutoUpdateBefore}, after=${primaryAutoUpdateAfter})`,
    );

    await horizonRow.click();
    const displayNameInput = settingsDialog.getByLabel("Display name");
    await waitForVisible(displayNameInput);

    await page.keyboard.press("Escape");
    await waitForHidden(displayNameInput);
    await waitForVisible(horizonRow);
    assertScenario(
      await settingsDialog.isVisible(),
      "Escape from project detail must return to Projects list before closing Settings",
    );

    if (isMobile) {
      await page.keyboard.press("Escape");
      await waitForVisible(settingsDialog.locator('[data-settings-tab="projects"]'));
      assertScenario(
        await settingsDialog.isVisible(),
        "Escape from mobile Settings tab must return to Settings index before closing dialog",
      );
    }

    await page.keyboard.press("Escape");
    await waitForHidden(settingsDialog);

    const reopened = await openSettingsDialog(page, isMobile);
    await openProjectsTab(reopened);
    await waitForVisible(reopened.locator("[data-project-row]", { hasText: "horizon" }));
  },
};
