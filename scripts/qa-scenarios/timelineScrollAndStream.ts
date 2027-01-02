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

    const scroller = page.locator("[data-timeline-scroll]").first();
    await waitForVisible(scroller);
    const reply = scroller.locator("[data-timeline-key]").last().filter({
      hasText: "Continuing live frame sampling",
    });
    await waitForVisible(reply);

    const readMetrics = () =>
      scroller.evaluate((el): ScrollMetrics => ({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));
    const atBottom = async () => {
      const { scrollHeight, clientHeight, scrollTop } = await readMetrics();
      return scrollHeight - clientHeight - scrollTop <= 2;
    };

    const topBtn = page.getByRole("button", { name: "Top of last reply" });
    const latestBtn = page.getByRole("button", { name: "Scroll to latest" });
    await waitForVisible(topBtn);
    await topBtn.press("Enter");
    await waitForVisible(latestBtn);
    assertScenario(
      await scroller.evaluate((el) => el === el.ownerDocument.activeElement),
      "expected keyboard activation to return focus to the timeline",
    );

    const readAnchorOffset = () =>
      reply.evaluate((row) => {
        const scroll = row.closest("[data-timeline-scroll]");
        const win = row.ownerDocument.defaultView;
        if (!scroll || !win) throw new Error("Missing timeline scroll container or defaultView");
        const style = win.getComputedStyle(scroll);
        return (
          row.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top -
          Number.parseFloat(style.scrollPaddingTop)
        );
      });
    await waitForCondition(
      async () => Math.abs(await readAnchorOffset()) <= 2,
      "first line of the live reply below the header",
    );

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

    const lateAnchorDrift = await scroller.evaluate(async (el) => {
      const win = el.ownerDocument.defaultView;
      const column = el.firstElementChild;
      if (!win || !column) throw new Error("Missing timeline column or defaultView");
      const rows = column.querySelectorAll("[data-timeline-key]");
      if (rows.length < 2) throw new Error("expected an earlier row above the live reply");
      const firstRow = rows[0];
      const liveRow = rows[rows.length - 1];
      const top = () => liveRow.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const paint = () =>
        new Promise<void>((resolve) =>
          win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
        );
      const waitGrowth = () => {
        const startText = liveRow.textContent;
        return new Promise<void>((resolve, reject) => {
          const deadline = win.performance.now() + 4000;
          const poll = () => {
            if (liveRow.textContent.length > startText.length) {
              resolve();
              return;
            }
            if (win.performance.now() > deadline) {
              reject(new Error("timed out waiting for live stream update during late media probe"));
              return;
            }
            win.requestAnimationFrame(poll);
          };
          poll();
        });
      };
      el.style.setProperty("overflow-anchor", "none");
      el.dispatchEvent(new win.Event("scroll"));
      await paint();
      const baseline = top();
      const samples: number[] = [];
      const observer = new win.ResizeObserver(() => samples.push(Math.abs(top() - baseline)));
      const img = el.ownerDocument.createElement("img");
      img.style.cssText = "display:block;width:96px;height:180px";
      img.src =
        "data:image/svg+xml," +
        encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="180"/>');
      try {
        observer.observe(column);
        firstRow.append(img);
        await img.decode();
        await waitGrowth();
        await paint();
        samples.push(Math.abs(top() - baseline));
        img.style.height = "260px";
        await waitGrowth();
        await paint();
        samples.push(Math.abs(top() - baseline));
        return Math.max(0, ...samples);
      } finally {
        observer.disconnect();
        img.remove();
        await paint();
        el.style.removeProperty("overflow-anchor");
      }
    });
    assertScenario(
      lateAnchorDrift <= 2,
      `expected reading anchor to hold within 2px when late media races with live commits (drift=${lateAnchorDrift})`,
    );

    await latestBtn.click();
    await waitForVisible(topBtn);
    await waitForCondition(atBottom, "Scroll to latest glide to reach bottom");

    await stopBtn.click();
    await waitForHidden(stopBtn);
    await waitForVisible(reply.getByRole("button", { name: "Copy message" }));
    await waitForCondition(async () => {
      const [row, button] = await Promise.all([reply.boundingBox(), topBtn.boundingBox()]);
      return Boolean(row && button && row.y + row.height < button.y);
    }, "reply footer above the jump button");

    await page.keyboard.press("ControlOrMeta+f");
    const closeSearch = page.getByRole("button", { name: "Close search" });
    await waitForVisible(closeSearch);
    const searchInput = page.getByLabel("Find in thread", { exact: true });
    await waitForCondition(
      () => searchInput.evaluate((el) => el === el.ownerDocument.activeElement),
      "search input focus handoff",
    );
    await waitForCondition(atBottom, "search opening at the tail");
    const paddingDelta = await scroller.evaluate((el) => {
      const style = el.ownerDocument.defaultView?.getComputedStyle(el);
      if (!style) throw new Error("Missing timeline style");
      return Number.parseFloat(style.scrollPaddingTop) - Number.parseFloat(style.paddingTop);
    });
    assertScenario(
      Math.abs(paddingDelta) <= 1,
      `search adds ${paddingDelta}px of extra jump clearance`,
    );
    await topBtn.press("Enter");
    await waitForCondition(
      async () => Math.abs(await readAnchorOffset()) <= 2,
      "jump to align the reply with the timeline padding while search is open",
    );
    await closeSearch.click();
    await waitForHidden(closeSearch);
    await latestBtn.click();
    await waitForCondition(atBottom, "resume following after search");

    const settled = await readMetrics();
    await scroller.focus();
    await page.keyboard.press("PageUp");
    await waitForVisible(latestBtn);
    const reading = await readMetrics();
    assertScenario(
      reading.scrollHeight === settled.scrollHeight,
      `jump direction changed the scroll range (before=${settled.scrollHeight}, after=${reading.scrollHeight})`,
    );
    await page.keyboard.press("End");
    await waitForCondition(atBottom, "one End key to reach the bottom of the completed reply");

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
    await waitForHidden(topBtn);
    await waitForHidden(latestBtn);
    await waitForCondition(atBottom, "follow the next send through completion");
  },
};
