import type { Page } from "playwright-core";
import { assertScenario, openSettingsDialog, waitForHidden, waitForVisible } from "./helpers.ts";

export async function checkSettingsStability(page: Page, mobile: boolean) {
  const summary = Promise.withResolvers<void>();
  const access = Promise.withResolvers<void>();
  await page.routeWebSocket(/\/ws(?:\?.*)?$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage(async (message) => {
      if (message.includes("daemon.get_status.request")) await summary.promise;
      server.send(message);
    });
  });
  const endpoint = "**/api/remote-access";
  await page.route(endpoint, async (route) => {
    await access.promise;
    await route.continue();
  });
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await waitForHidden(page.locator("#ren-boot-splash"));
    const settings = await openSettingsDialog(page, mobile);
    await settings.locator('[data-settings-tab="hosts"]').click();
    const card = settings.locator("[data-self-host]");
    await waitForVisible(card.locator('[aria-busy="true"]'));
    const status = card.locator("[data-remote-access] [data-tone]");
    assertScenario(!(await status.count()), "Remote access resolved before the test released it");
    const positions = () =>
      card.locator("button").evaluateAll((buttons) =>
        buttons.flatMap((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return [x, y, width, height];
        }),
      );
    const before = await positions();
    summary.resolve();
    await waitForVisible(card.locator("[data-host-summary]"));
    const partial = await positions();
    access.resolve();
    await waitForVisible(status);
    const ready = await positions();
    assertScenario(
      before.length > 0 &&
        before.length === partial.length &&
        before.length === ready.length &&
        before.every((value, i) => value === partial[i] && value === ready[i]),
      `Host actions moved during load: ${before} → ${partial} → ${ready}`,
    );
    if (mobile) await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await waitForHidden(settings);
  } finally {
    summary.resolve();
    access.resolve();
    await page.unroute(endpoint);
  }
}
