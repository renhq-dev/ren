import type { Page } from "playwright-core";
import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  isMobileViewport,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

export async function routeDaemonDrop(page: Page) {
  let holdOffline = false;
  const activeSockets = new Set<{ close: (opts?: { code?: number; reason?: string }) => void }>();

  await page.routeWebSocket(/\/ws(?:\?.*)?$/, (ws) => {
    if (holdOffline) {
      setTimeout(() => {
        void ws.close({ code: 1006, reason: "qa-offline" }).catch(() => {});
      }, 40);
      return;
    }
    const server = ws.connectToServer();
    const handle = {
      close: (opts?: { code?: number; reason?: string }) => {
        void ws.close(opts).catch(() => {});
        void server.close().catch(() => {});
      },
    };
    activeSockets.add(handle);
    ws.onClose(() => {
      activeSockets.delete(handle);
    });
  });

  await page.reload({ waitUntil: "load" });
  await waitForHidden(page.locator("#ren-boot-splash"));

  return () => {
    assertScenario(activeSockets.size > 0, "expected active routed daemon WebSocket before drop");

    holdOffline = true;
    for (const sock of activeSockets) {
      sock.close({ code: 1006, reason: "qa-offline" });
    }

    return () => {
      holdOffline = false;
    };
  };
}

export const offlineReconnectRecoveryScenario: QaScenario = {
  name: "offline-reconnect-recovery",
  description:
    "Verify reconnect notice appears on daemon WebSocket drop, preserves thread and composer draft, and recovers cleanly on reconnect",
  preset: "default",
  async run({ page, viewport, name }) {
    const isMobile = isMobileViewport(viewport);
    const main = page.locator("main");

    const disconnect = await routeDaemonDrop(page);

    await selectSidebarThread(page, isMobile, "Stream cache latency");
    await waitForVisible(main.getByText("Replaced the per-token array copy"));

    const draftText = `Keep this unsent draft intact across reconnect (${name})`;
    const textarea = page.locator("main textarea").first();
    await waitForVisible(textarea);
    await textarea.fill(draftText);

    const reconnect = disconnect();
    const reconnectNotice = page.getByText(/Reconnecting…|Disconnected/);
    await waitForVisible(reconnectNotice);

    await waitForVisible(main.getByText("Replaced the per-token array copy"));
    const draftDuringDrop = await textarea.inputValue();
    assertScenario(
      draftDuringDrop === draftText,
      `expected draft preserved during disconnect, got ${JSON.stringify(draftDuringDrop)}`,
    );

    reconnect();
    const retryBtn = page.getByRole("button", { name: "Retry" });
    if (await retryBtn.isVisible().catch(() => false)) {
      await retryBtn.click();
    }

    await waitForHidden(reconnectNotice);

    const draftAfterReconnect = await textarea.inputValue();
    assertScenario(
      draftAfterReconnect === draftText,
      `expected draft preserved after reconnect, got ${JSON.stringify(draftAfterReconnect)}`,
    );

    const sendBtn = page.getByRole("button", { name: /^Send/ }).first();
    await waitForVisible(sendBtn);
    await sendBtn.click();

    await waitForVisible(
      main.getByText(new RegExp(`Acknowledged in sandbox.*\\(${name}\\)`)).last(),
    );
  },
};
