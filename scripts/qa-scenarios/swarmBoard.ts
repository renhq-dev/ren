import { join } from "node:path";
import type { Locator } from "playwright-core";
import { assertScenario, isMobileViewport, waitForHidden, waitForVisible } from "./helpers.ts";
import type { QaScenario } from "./types.ts";

export const swarmBoardScenario: QaScenario = {
  name: "swarm-board",
  description:
    "Inspect a swarm from coordinator and peer threads, post a note, open Peek, Git and media, and read the finished recap",
  preset: "swarm",
  async run({ page, viewport, name, sandbox, outDir }) {
    const owner = sandbox?.threads.swarm;
    const peerId = sandbox?.threads["astra-1"];
    assertScenario(owner && peerId, "Missing swarm fixtures");
    const mobile = isMobileViewport(viewport);
    const navigate = async (id: string) => {
      const url = new URL(page.url());
      if (url.searchParams.get("thread") === id) return;
      url.searchParams.set("thread", id);
      await page.goto(url.href);
    };
    const capture = async (label: string, root: Locator) => {
      await waitForVisible(root);
      await page.evaluate("document.fonts.ready");
      await page.waitForTimeout(400);
      const fits = await root.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.getBoundingClientRect().right <= el.ownerDocument.documentElement.clientWidth + 1,
      );
      assertScenario(fits, label + " overflows");
      const surface = await page.locator("html").getAttribute("data-surface");
      const locale = await page.locator("html").getAttribute("lang");
      await page.screenshot({
        path: join(outDir, ["swarm", name, surface || "slate", locale, label].join("-") + ".png"),
      });
    };
    const right = page.locator('[data-focus-key="right-sidebar"]').first();
    const reveal = async (row: Locator) => {
      await waitForVisible(right);
      if ((await right.getAttribute("aria-expanded")) !== "true" && !(await row.isVisible()))
        await right.click();
      await waitForVisible(row);
      await row.scrollIntoViewIfNeeded();
    };
    const close = async (surface: Locator) => {
      await page.keyboard.press("Escape");
      await waitForHidden(surface);
    };
    const board = page.getByRole("dialog", { name: "stream-cache", exact: true });
    const finished = page.getByRole("dialog", { name: "cache-baseline", exact: true });
    const sidebar = page.locator("section [data-swarm-id]");
    await navigate(owner);
    const main = page.locator("main");
    const launch = main.locator("[data-swarm-id] > button").filter({ hasText: "stream-cache" });
    const recap = main
      .locator("[data-swarm-id]")
      .filter({ has: page.locator("button[aria-expanded]") });
    const toggle = recap.locator("button[aria-expanded]");
    await waitForVisible(launch);
    await toggle.press("Enter");
    const highlight = recap.locator("button:has(code)");
    await capture("recap", highlight);
    const sha = await highlight.locator("code").innerText();
    await highlight.click();
    const git = page.getByRole("dialog", { name: "Git", exact: true });
    await waitForVisible(git);
    await waitForVisible(git.getByText(sha, { exact: true }).filter({ visible: true }).first());
    if (mobile) {
      await page.keyboard.press("Escape");
      await waitForVisible(
        git
          .getByText("Initial stream cache baseline", { exact: true })
          .filter({ visible: true })
          .first(),
      );
    }
    await git.locator("[data-dialog-close]").click();
    await page.locator('[role="dialog"][aria-label="Git"]').waitFor({ state: "detached" });
    if (!mobile)
      assertScenario(
        await highlight.evaluate((el) => el === el.ownerDocument.activeElement),
        "Git did not return focus to the commit on exit",
      );
    await recap.getByRole("button").last().click();
    await capture("finished", finished.locator("ol li").last());
    assertScenario(!(await finished.getByRole("textbox").count()), "Finished board accepts notes");
    await close(finished);
    await toggle.press("Enter");
    await waitForHidden(highlight);
    await launch.press("Enter");
    await waitForVisible(board.getByRole("textbox"));
    await close(board);
    await reveal(sidebar);
    await capture("coordinator", sidebar);
    const openBoard = sidebar.getByRole("button").last();
    const opener = (await sidebar.locator("xpath=ancestor::aside").count()) ? openBoard : right;
    await openBoard.press("Enter");
    await waitForVisible(board);
    const tabs = board.getByRole("tab");
    assertScenario((await tabs.count()) === (mobile ? 2 : 0), "Incorrect board tabs");
    if (mobile) await tabs.nth(1).click();
    const peer = board.locator("[data-peer-state]").filter({ hasText: "neon-1" });
    await capture("peers", peer);
    await peer.press("Enter");
    const peek = page
      .getByRole("dialog")
      .filter({ hasText: "Waiting for permission to run WebKit." });
    await capture("peek", peek);
    await close(peek);
    await waitForVisible(peer.and(page.locator(":focus")));
    if (mobile) await tabs.first().click();
    const attachment = board.locator("button[data-file-path]");
    await waitForVisible(attachment.locator("img"));
    await attachment.click();
    const media = page.getByRole("dialog", { name: "ren.png" });
    await waitForVisible(media);
    await close(media);
    const input = board.getByRole("textbox");
    const note = "Verified at " + viewport.width + "px.";
    await input.fill(note);
    await input.press("Enter");
    await waitForVisible(board.getByText(note, { exact: true }));
    await capture("note", board);
    await board.locator("[data-arm]").click();
    await page.keyboard.press("Escape");
    assertScenario(await board.isVisible(), "Disarming Stop closed the board");
    await close(board);
    await waitForVisible(opener.and(page.locator(":focus")));
    await navigate(peerId);
    await waitForVisible(main.getByText("I posted my findings to the board.", { exact: true }));
    const link = page.locator("section button[data-swarm-id]");
    await reveal(link);
    await capture("peer-link", link);
    await link.click();
    await waitForVisible(board.getByText(note, { exact: true }));
  },
};
