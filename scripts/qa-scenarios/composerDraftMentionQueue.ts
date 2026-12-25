import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  isMobileViewport,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

export const composerDraftMentionQueueScenario: QaScenario = {
  name: "composer-draft-mention-queue",
  description:
    "Verify composer draft persistence across thread switches, @ mention selection, follow-up queueing, and Send now steer flow",
  preset: "live",
  async run({ page, viewport, name }) {
    const isMobile = isMobileViewport(viewport);
    const main = page.locator("main");

    await selectSidebarThread(page, isMobile, "Queued follow-up message");
    await waitForVisible(
      main
        .getByText("Running the full regression suite before picking up queued follow-ups")
        .first(),
    );

    const stopBtn = page.getByRole("button", { name: "Stop thread" });
    const textarea = page.locator("main textarea").first();
    await waitForVisible(textarea);

    if (!(await stopBtn.isVisible().catch(() => false))) {
      await textarea.fill("hold queue turn");
      const sendBtn = page.getByRole("button", { name: /^Send/ }).first();
      await waitForVisible(sendBtn);
      await sendBtn.click();
    }
    await waitForVisible(stopBtn);

    await textarea.click();
    await textarea.pressSequentially("Coordinate with @Live");

    const mentionList = page.getByRole("listbox", { name: "Mention thread" });
    await waitForVisible(mentionList);
    const mentionOption = mentionList.getByRole("option", { name: /Live streaming response/ });
    await waitForVisible(mentionOption);
    await mentionOption.click();
    await waitForHidden(mentionList);

    const draftedAfterMention = await textarea.inputValue();
    assertScenario(
      draftedAfterMention.includes("@Live streaming response"),
      `expected @ mention insertion in composer, got ${JSON.stringify(draftedAfterMention)}`,
    );

    await selectSidebarThread(page, isMobile, "Failed turn error banner");
    await waitForVisible(main.getByText("upstream rate limit exceeded"));
    const otherDraft = await textarea.inputValue();
    assertScenario(
      otherDraft === "",
      `expected empty composer on unrelated thread, got ${JSON.stringify(otherDraft)}`,
    );

    await selectSidebarThread(page, isMobile, "Queued follow-up message");
    const queueBtn = page.getByRole("button", { name: "Queue message" });
    await waitForVisible(queueBtn);
    const restoredDraft = await textarea.inputValue();
    assertScenario(
      restoredDraft === draftedAfterMention,
      `expected unsent draft to persist across thread switches (expected=${JSON.stringify(draftedAfterMention)}, got=${JSON.stringify(restoredDraft)})`,
    );

    const tag = `steer-check-${name}`;
    await textarea.focus();
    await textarea.pressSequentially(` ${tag}`);

    await queueBtn.click();

    await waitForVisible(main.getByText(tag).first());
    const clearedDraft = await textarea.inputValue();
    assertScenario(
      clearedDraft === "",
      `expected composer to clear after queueing, got ${JSON.stringify(clearedDraft)}`,
    );

    const sendNowBtn = page.locator('[data-queue-action="send-now"]').last();
    await waitForVisible(sendNowBtn);
    await sendNowBtn.click();

    await waitForVisible(main.getByText(new RegExp(`Acknowledged in sandbox.*${tag}`)).last());
    await waitForHidden(stopBtn);
  },
};
