import type { Locator } from "playwright-core";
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

async function expectHost(surface: Locator, expected: string) {
  await waitForVisible(surface);
  const actual = await surface.getAttribute("data-host-id");
  assertScenario(
    actual === expected,
    `${surface.toString()} expected host "${expected}", got ${JSON.stringify(actual)}`,
  );
}

function hostSurface(content: Locator) {
  return content.locator("xpath=ancestor::*[@data-host-id][1]");
}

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
    const childTitle = "Local follow-up for buildbox";
    const parentTitle = "Buildbox queue jitter fix";

    await selectSidebarThread(page, isMobile, "Local host coordination");
    const primaryMessage = main.getByText("Local worktree changes are ready:");
    await expectHost(hostSurface(primaryMessage), "");

    const primaryRightSidebar = await openRightSidebar(page);
    await expectHost(primaryRightSidebar, "");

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
    await expectHost(filePreview, "");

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

    await selectSidebarThread(page, isMobile, parentTitle);
    const remoteMessage = main.getByText("Added jitter support");
    await expectHost(hostSurface(remoteMessage), buildboxServerId);

    const remoteRightSidebar = await openRightSidebar(page);
    await waitForVisible(remoteRightSidebar.locator("[data-host-row]", { hasText: "buildbox" }));
    await expectHost(remoteRightSidebar, buildboxServerId);

    const tree = page.getByRole("region", { name: "Subagents" });
    const childRow = tree.getByRole("button", { name: childTitle });
    const primaryTag = childRow.locator("[data-host-tag]");
    await waitForVisible(primaryTag);
    const primaryLabel = (await primaryTag.innerText()).trim();
    assertScenario(primaryLabel && primaryLabel !== "buildbox", "expected primary child tag");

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
    await expectHost(filePreview, buildboxServerId);

    const remoteFileActionsCount = await filePreview
      .getByRole("button", { name: "File actions" })
      .count();
    assertScenario(
      remoteFileActionsCount === 0,
      `expected 0 local File actions buttons on remote File preview, got ${remoteFileActionsCount}`,
    );

    await page.keyboard.press("Escape");
    await waitForHidden(filePreview);

    const peek = page.getByRole("dialog", { name: /^Peek:/ });
    const closePeek = async () => {
      await page.keyboard.press("Escape");
      await waitForHidden(peek);
    };
    await main.getByRole("button", { name: /local follow-up/i }).click();
    const childMessage = "Local host transport accepts the updated jitter backoff headers.";
    await expectHost(hostSurface(peek.getByText(childMessage)), "");
    await waitForVisible(peek.locator("[data-host-tag]").getByText(primaryLabel, { exact: true }));
    await peek.getByRole("button", { name: "Open thread" }).click();
    await waitForHidden(peek);

    await expectHost(hostSurface(main.getByText(childMessage)), "");
    const title = page.getByRole("button", {
      name: isMobile
        ? `Actions for ${childTitle} ${primaryLabel} in ${parentTitle}`
        : `Actions for ${childTitle} ${primaryLabel} in ${parentTitle} buildbox`,
      exact: true,
    });
    await waitForVisible(title);
    await waitForVisible(title.locator("[data-host-tag]").getByText(primaryLabel, { exact: true }));
    if (isMobile) {
      assertScenario(
        (await title.locator("[data-host-tag]").count()) === 1,
        "expected phone cross-host child title to show only its own host tag",
      );
    } else {
      await waitForVisible(title.locator("[data-host-tag]").getByText("buildbox", { exact: true }));
      assertScenario(
        (await title.locator("[data-host-tag]").count()) === 2,
        "expected desktop cross-host child title to show both own and parent host tags",
      );
    }
    await waitForVisible(page.getByRole("button", { name: `Back to ${parentTitle} on buildbox` }));
    await title.click();
    const menu = page.getByRole("dialog", { name: "Thread menu" });
    await waitForVisible(menu);
    await page.keyboard.press("Escape");
    await waitForHidden(menu);
    const childSidebar = await openRightSidebar(page);
    await expectHost(childSidebar, "");
    await waitForVisible(childSidebar.locator("[data-host-row]", { hasText: primaryLabel }));
    const startedBy = page.getByRole("region", { name: "Started by" });
    const parentRow = startedBy.getByRole("button", { name: parentTitle });
    await waitForVisible(
      parentRow.locator("[data-host-tag]").getByText("buildbox", { exact: true }),
    );
    assertScenario(
      (await childRow.getAttribute("aria-current")) === "page",
      "expected selected child",
    );
    const sidebarDialog = page.getByRole("dialog", { name: "Right sidebar" });
    if (await sidebarDialog.isVisible()) {
      await page.keyboard.press("Escape");
      await waitForHidden(sidebarDialog);
    }

    const remoteLink = main.getByRole("button", { name: /remote fix/i });
    await remoteLink.click();
    await expectHost(hostSurface(peek.getByText("Added jitter support")), buildboxServerId);
    await closePeek();

    const settingsDialog = await openSettingsDialog(page, isMobile);
    const hostsTab = settingsDialog.locator('[data-settings-tab="hosts"]');
    await waitForVisible(hostsTab);
    await hostsTab.click();

    const primaryCard = settingsDialog.locator("[data-self-host]");
    await waitForVisible(primaryCard.getByText(primaryLabel, { exact: true }));
    await waitForVisible(
      primaryCard.locator("[data-host-summary]", { hasText: new URL(page.url()).host }),
    );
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

    const buildbox = remoteHostsSection.getByRole("button", { name: /buildbox.*Online/i });
    await buildbox.click();
    const label = settingsDialog.getByRole("textbox", { name: "Label", exact: true });
    await waitForVisible(label);
    assertScenario((await label.inputValue()) === "buildbox", "expected buildbox edit view");
    await waitForVisible(settingsDialog.locator("form").getByText("Online", { exact: true }));
    await page.keyboard.press("Escape");
    await waitForHidden(label);
    await waitForVisible(primaryCard);
    await waitForVisible(buildbox);

    const toggle = remoteHostsSection.getByRole("switch", { name: "Enable buildbox" });
    const closeHosts = async () => {
      await page.keyboard.press("Escape");
      if (isMobile) {
        await waitForVisible(hostsTab);
        await page.keyboard.press("Escape");
      }
      await waitForHidden(settingsDialog, SCENARIO_TIMEOUT);
    };
    await toggle.click();
    await waitForVisible(remoteHostsSection.getByRole("button", { name: /buildbox.*Disabled/i }));
    await closeHosts();
    await remoteLink.click();
    const offlineNotice = peek.getByText("buildbox is offline");
    await expectHost(hostSurface(offlineNotice), buildboxServerId);
    await waitForVisible(peek.getByText("This thread will load once the host reconnects."));
    await closePeek();

    await openSettingsDialog(page, isMobile);
    await hostsTab.click();
    await toggle.click();
    await waitForVisible(buildbox);
    await closeHosts();

    await selectSidebarThread(page, isMobile, "Buildbox telemetry figure");
    await main.getByRole("figure", { name: "Buildbox queue telemetry" }).click();
    const visual = page.getByRole("dialog", { name: "Buildbox queue telemetry" });
    await expectHost(visual, buildboxServerId);
    await waitForVisible(visual.getByText("Remote buildbox queue telemetry"));
  },
};
