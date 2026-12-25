import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  isMobileViewport,
  openRightSidebar,
  openSettingsDialog,
  SCENARIO_TIMEOUT,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

export const multiHostProvenanceScenario: QaScenario = {
  name: "multi-host-provenance",
  description:
    "Verify primary vs remote host [data-host-id] provenance, local file action gating, and offline peer handling",
  preset: "multi-host",
  async run({ page, viewport, sandbox }) {
    const buildboxServerId = sandbox?.hosts.buildbox?.serverId;
    assertScenario(
      typeof buildboxServerId === "string" && buildboxServerId.length > 0,
      "multi-host preset must provide an online buildbox serverId",
    );
    assertScenario(
      sandbox?.hosts["staging-gpu"]?.status === "offline",
      "multi-host preset must include offline peer staging-gpu",
    );

    const isMobile = isMobileViewport(viewport);
    const main = page.locator("main");

    await selectSidebarThread(page, isMobile, "Local host coordination");
    const primaryMessage = main.getByText("Local worktree changes are ready:");
    await waitForVisible(primaryMessage);

    const primaryMessageHostAttr = await primaryMessage
      .locator("xpath=ancestor::*[@data-host-id][1]")
      .getAttribute("data-host-id");
    assertScenario(
      primaryMessageHostAttr === "",
      `expected primary message ancestor data-host-id="", got ${JSON.stringify(primaryMessageHostAttr)}`,
    );

    const primaryRightSidebar = await openRightSidebar(page);
    const primarySidebarHostAttr = await primaryRightSidebar.getAttribute("data-host-id");
    assertScenario(
      primarySidebarHostAttr === "",
      `expected primary right sidebar data-host-id="", got ${JSON.stringify(primarySidebarHostAttr)}`,
    );

    const primaryRevealBtn = primaryRightSidebar.getByRole("button", { name: "Reveal in Finder" });
    if (!isMobile) {
      assertScenario(
        (await primaryRevealBtn.count()) > 0,
        "expected Reveal in Finder action on primary host right sidebar on desktop",
      );
      await waitForVisible(primaryRevealBtn.first());
    }

    const primaryFilesBtn = primaryRightSidebar.getByRole("button", { name: "Files" });
    await waitForVisible(primaryFilesBtn);
    await primaryFilesBtn.click();

    const filePreview = page.getByRole("dialog", { name: "File preview" });
    await waitForVisible(filePreview);
    const primaryPreviewHostAttr = await filePreview.getAttribute("data-host-id");
    assertScenario(
      primaryPreviewHostAttr === "",
      `expected primary File preview data-host-id="", got ${JSON.stringify(primaryPreviewHostAttr)}`,
    );

    if (!isMobile) {
      const fileActionsBtn = filePreview.getByRole("button", { name: "File actions" });
      await waitForVisible(fileActionsBtn);
      await fileActionsBtn.click();
      const fileActionsMenu = page.getByRole("menu", { name: "File actions" });
      await waitForVisible(fileActionsMenu);
      await waitForVisible(fileActionsMenu.getByRole("menuitem", { name: "Reveal in Finder" }));
      await waitForVisible(fileActionsMenu.getByRole("menuitem", { name: "Copy path" }));
      await page.keyboard.press("Escape");
      await waitForHidden(fileActionsMenu);
      await waitForVisible(filePreview);
    }

    await page.keyboard.press("Escape");
    await waitForHidden(filePreview);

    await selectSidebarThread(page, isMobile, "Buildbox queue jitter fix");
    const remoteMessage = main.getByText("Added jitter support");
    await waitForVisible(remoteMessage);

    const remoteMessageHostAttr = await remoteMessage
      .locator("xpath=ancestor::*[@data-host-id][1]")
      .getAttribute("data-host-id");
    assertScenario(
      remoteMessageHostAttr === buildboxServerId,
      `expected remote message ancestor data-host-id="${buildboxServerId}", got ${JSON.stringify(remoteMessageHostAttr)}`,
    );

    const remoteRightSidebar = await openRightSidebar(page);
    await waitForVisible(remoteRightSidebar.locator("[data-host-row]", { hasText: "buildbox" }));
    const remoteSidebarHostAttr = await remoteRightSidebar.getAttribute("data-host-id");
    assertScenario(
      remoteSidebarHostAttr === buildboxServerId,
      `expected remote right sidebar data-host-id="${buildboxServerId}", got ${JSON.stringify(remoteSidebarHostAttr)}`,
    );

    const remoteRevealCount = await remoteRightSidebar
      .getByRole("button", { name: "Reveal in Finder" })
      .count();
    assertScenario(
      remoteRevealCount === 0,
      `expected 0 Reveal in Finder buttons on remote right sidebar, got ${remoteRevealCount}`,
    );

    const remoteFilesBtn = remoteRightSidebar.getByRole("button", { name: "Files" });
    await waitForVisible(remoteFilesBtn);
    await remoteFilesBtn.click();

    await waitForVisible(filePreview);
    await waitForVisible(filePreview.getByText("src", { exact: true }));
    const remotePreviewHostAttr = await filePreview.getAttribute("data-host-id");
    assertScenario(
      remotePreviewHostAttr === buildboxServerId,
      `expected remote File preview data-host-id="${buildboxServerId}", got ${JSON.stringify(remotePreviewHostAttr)}`,
    );

    const remoteFileActionsCount = await filePreview
      .getByRole("button", { name: "File actions" })
      .count();
    assertScenario(
      remoteFileActionsCount === 0,
      `expected 0 local File actions buttons on remote File preview, got ${remoteFileActionsCount}`,
    );

    await page.keyboard.press("Escape");
    await waitForHidden(filePreview);

    const settingsDialog = await openSettingsDialog(page, isMobile);
    const hostsTab = settingsDialog.locator('[data-settings-tab="hosts"]');
    await waitForVisible(hostsTab);
    await hostsTab.click();

    const remoteHostsSection = settingsDialog.locator('section[aria-label="Remote hosts"]');
    await waitForVisible(remoteHostsSection);
    await waitForVisible(remoteHostsSection.getByText("buildbox", { exact: true }));
    await waitForVisible(remoteHostsSection.getByText("staging-gpu", { exact: true }));

    const offlineRow = remoteHostsSection.locator("[data-host-row]", { hasText: "staging-gpu" });
    await waitForVisible(offlineRow);
    const offlineStateText = (await offlineRow.textContent()) ?? "";
    assertScenario(
      /Offline|Retrying|Connecting|Unreachable/i.test(offlineStateText),
      `expected staging-gpu row to show offline/retrying status, got ${JSON.stringify(offlineStateText)}`,
    );

    await page.keyboard.press("Escape");
    if (isMobile) {
      await waitForVisible(settingsDialog.locator('[data-settings-tab="hosts"]'));
      await page.keyboard.press("Escape");
    }
    await waitForHidden(settingsDialog, SCENARIO_TIMEOUT);
  },
};
