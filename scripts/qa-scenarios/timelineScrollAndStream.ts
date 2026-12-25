import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  isMobileViewport,
  SCENARIO_TIMEOUT,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

async function waitForCondition(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + SCENARIO_TIMEOUT;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`qa-scenario timeout waiting for: ${label}`);
}

export const timelineScrollAndStreamScenario: QaScenario = {
  name: "timeline-scroll-and-stream",
  description:
    "Verify timeline scroll-anchor holds steady while reading above an active stream and settles cleanly when the turn finishes",
  preset: "live",
  async run({ page, viewport, name }) {
    const isMobile = isMobileViewport(viewport);
    const main = page.locator("main");

    await selectSidebarThread(page, isMobile, "Live streaming response");
    await waitForVisible(main.getByText("Streaming live benchmark notes").first());

    const stopBtn = page.getByRole("button", { name: "Stop thread" });
    if (!(await stopBtn.isVisible().catch(() => false))) {
      const textarea = page.locator("main textarea").first();
      await waitForVisible(textarea);
      await textarea.fill("start streaming");
      const sendBtn = page.getByRole("button", { name: /^Send/ }).first();
      await waitForVisible(sendBtn);
      await sendBtn.click();
    }
    await waitForVisible(stopBtn);
    await waitForVisible(main.getByText("Continuing live frame sampling").last());

    const scroller = page.locator("[data-timeline-scroll]").first();
    await waitForVisible(scroller);

    const readMetrics = () =>
      scroller.evaluate((el): ScrollMetrics => ({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));

    await waitForCondition(async () => {
      const m = await readMetrics();
      return m.scrollHeight - m.clientHeight > 120;
    }, "timeline overflow > 120px");

    await scroller.evaluate((el) => {
      el.scrollTop = Math.max(0, Math.min(40, el.scrollHeight - el.clientHeight - 120));
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });

    const jumpBtn = page.locator('[data-timeline-jump][data-state="open"]');
    await waitForVisible(jumpBtn);

    const anchorHeading = scroller.locator("h3", { hasText: "Coalescer findings" }).first();
    await waitForVisible(anchorHeading);

    const readAnchorOffset = async (): Promise<number> => {
      const [containerBox, headingBox] = await Promise.all([
        scroller.boundingBox(),
        anchorHeading.boundingBox(),
      ]);
      assertScenario(
        containerBox !== null && headingBox !== null,
        "expected scroller and anchor heading bounding boxes",
      );
      return headingBox.y - containerBox.y;
    };

    const countSamples = async (): Promise<number> => {
      const text = (await scroller.textContent()) ?? "";
      return text.match(/\[sample \d+:/g)?.length ?? 0;
    };

    const beforeOffset = await readAnchorOffset();
    const beforeSamples = await countSamples();

    await waitForCondition(
      async () => (await countSamples()) >= beforeSamples + 2,
      "two additional live stream samples",
    );

    const afterOffset = await readAnchorOffset();
    const afterMetrics = await readMetrics();
    const distanceFromBottom =
      afterMetrics.scrollHeight - afterMetrics.clientHeight - afterMetrics.scrollTop;

    assertScenario(
      Math.abs(afterOffset - beforeOffset) <= 3,
      `expected reading anchor to hold within 3px while streaming (before=${beforeOffset}, after=${afterOffset})`,
    );
    assertScenario(
      distanceFromBottom > 80,
      `expected reader to stay detached from bottom while streaming (distance=${distanceFromBottom})`,
    );

    await jumpBtn.click();
    await waitForHidden(jumpBtn);
    await waitForCondition(async () => {
      const jumpedMetrics = await readMetrics();
      return (
        jumpedMetrics.scrollHeight - jumpedMetrics.clientHeight - jumpedMetrics.scrollTop <= 32
      );
    }, "Scroll to latest glide to reach bottom");

    await stopBtn.click();
    await waitForHidden(stopBtn);

    const input = page.locator("main textarea").first();
    await waitForVisible(input);
    const settlePrompt = `Confirm stream settle (${name})`;
    await input.fill(settlePrompt);
    const sendBtn = page.getByRole("button", { name: /^Send/ }).first();
    await waitForVisible(sendBtn);
    await sendBtn.click();

    await waitForVisible(main.getByText(settlePrompt).last());
    await waitForVisible(
      main
        .getByText(new RegExp(`Acknowledged in sandbox.*Confirm stream settle \\(${name}\\)`))
        .last(),
    );
    await waitForHidden(stopBtn);
  },
};
