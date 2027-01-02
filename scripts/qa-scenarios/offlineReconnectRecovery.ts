import type { Page } from "playwright-core";
import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  isMobileViewport,
  SCENARIO_TIMEOUT,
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

    const scroll = main.locator("[data-timeline-scroll]").first();
    const reply = scroll.locator("[data-timeline-key]").last();
    const jump = main.getByRole("button", { name: "Top of last reply" });
    if (name === "desktop") {
      await waitForVisible(scroll.getByRole("figure"));
      const height = await scroll.evaluate(
        (el, row) => {
          const win = el.ownerDocument.defaultView;
          if (!win) throw new Error("Missing defaultView");
          const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
          const padding = parseFloat(win.getComputedStyle(el).scrollPaddingTop);
          return Math.round(el.scrollHeight - el.scrollTop - top + padding);
        },
        await reply.elementHandle(),
      );
      await page.setViewportSize({ width: viewport.width, height });
      await waitForHidden(jump);
    }

    await scroll.evaluate((el) => {
      const win = el.ownerDocument.defaultView;
      if (!win) throw new Error("Missing defaultView");
      return new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
      );
    });
    await page.waitForFunction(
      (el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 2,
      await scroll.elementHandle(),
      { timeout: SCENARIO_TIMEOUT },
    );
    const beforeMetrics = await scroll.evaluate(
      (el, row) => ({
        scrollTop: el.scrollTop,
        replyTop: row.getBoundingClientRect().top,
      }),
      await reply.elementHandle(),
    );

    const reconnect = disconnect();
    const reconnectNotice = page.getByText(/Reconnecting…|Disconnected/);
    await waitForVisible(reconnectNotice);

    if (name === "desktop") {
      await waitForVisible(jump);
    }
    await page.waitForFunction(
      ({ el, row, before }) =>
        el.scrollHeight - el.clientHeight - el.scrollTop <= 2 &&
        Math.abs(el.scrollTop - before.scrollTop) <= 1 &&
        Math.abs(row.getBoundingClientRect().top - before.replyTop) <= 1,
      {
        el: await scroll.elementHandle(),
        row: await reply.elementHandle(),
        before: beforeMetrics,
      },
      { timeout: SCENARIO_TIMEOUT },
    );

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
    if (name === "desktop") {
      await waitForHidden(jump);
    }
    await page.waitForFunction(
      ({ el, row, before }) =>
        Math.abs(el.scrollTop - before.scrollTop) <= 1 &&
        Math.abs(row.getBoundingClientRect().top - before.replyTop) <= 1,
      {
        el: await scroll.elementHandle(),
        row: await reply.elementHandle(),
        before: beforeMetrics,
      },
      { timeout: SCENARIO_TIMEOUT },
    );
    if (name === "desktop") {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
    }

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
