import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  isMobileViewport,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

export const workflowOutcomeScenario: QaScenario = {
  name: "workflow-outcome",
  description: "Verify workflow header and summary stay pinned as worker details open and close",
  preset: "default",
  async run({ page, viewport }) {
    await selectSidebarThread(page, isMobileViewport(viewport), "Release v0.2 sync");
    const main = page.locator("main");
    const toggle = main.getByRole("button", { name: "review ready" });
    const summary = main.getByText("Cache invalidation verified", { exact: true });
    const heading = main.getByText("review", { exact: true }).last();
    const worker = main.getByRole("button", { name: /Cache review/ });
    await waitForVisible(toggle);
    await waitForVisible(summary);
    await page.evaluate("document.fonts.ready");
    await toggle.focus();
    const measure = async () => {
      await page.evaluate(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
      );
      return Promise.all(
        [heading, summary].map((locator) =>
          locator.evaluate((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return [x, y, width, height];
          }),
        ),
      );
    };
    const closed = await measure();
    for (const open of [true, false]) {
      await toggle.press("Enter");
      if (open) await waitForVisible(worker);
      else await waitForHidden(worker);
      const current = await measure();
      assertScenario(
        JSON.stringify(current) === JSON.stringify(closed),
        `Workflow moved on ${open ? "open" : "close"}: ${JSON.stringify({ closed, current })}`,
      );
    }
    await toggle.click();
    await waitForVisible(worker);
  },
};
