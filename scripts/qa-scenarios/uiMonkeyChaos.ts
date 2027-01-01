import type { Locator, Page } from "playwright-core";
import { runSeeded } from "../../src/test/prng.ts";
import { assertDomLeakBounds, captureDomSnapshot, OVERLAY_SELECTOR } from "./domLeakCycle.ts";
import {
  assertScenario,
  isMobileViewport,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";
import { routeDaemonDrop } from "./offlineReconnectRecovery.ts";
import type { QaScenario } from "./types.ts";

const SEED = 0xa57a;
const LOCAL = { title: "Local host coordination", sentinel: "Local worktree changes are ready:" };
const REMOTE = { title: "Buildbox queue jitter fix", sentinel: "Added jitter support" };

async function checkSurfaces(page: Page, host: string, depth: number) {
  if (!depth)
    await page.locator(OVERLAY_SELECTOR).first().waitFor({ state: "detached", timeout: 2500 });
  await page.locator(":root").evaluate(
    (root, { host, depth }) => {
      const doc = root.ownerDocument;
      const dialogs = doc.querySelectorAll('[role="dialog"],[role="alertdialog"]');
      if (dialogs.length !== depth)
        throw new Error(`Expected ${depth} dialogs, found ${dialogs.length}`);
      for (const dialog of dialogs) {
        if (
          dialog.getAttribute("aria-modal") === "true" &&
          !dialog.closest("[inert]") &&
          !dialog.contains(doc.activeElement)
        ) {
          throw new Error(
            `Focus escaped ${dialog.getAttribute("aria-label")} to ${doc.activeElement?.outerHTML.slice(0, 130)}`,
          );
        }
      }
      const thread = doc.querySelector("main [data-timeline-scroll]");
      const composer = doc.querySelector("main textarea");
      if (!thread || !composer) throw new Error("Lost main thread or composer");
      if (!depth && [thread, composer].some((el) => el.closest('[inert],[aria-hidden="true"]')))
        throw new Error("Thread still blocked");
      const surfaces = doc.querySelectorAll(
        'main [data-timeline-scroll], main textarea, section[aria-label="Location"], [data-peek-body], [data-context-scope], [data-host-id]:not([data-settings-dialog] [data-host-row])',
      );
      for (const el of surfaces) {
        const expected = el.closest('[role="dialog"][aria-label^="Peek:"]') ? "" : host;
        const actual = el.closest("[data-host-id]")?.getAttribute("data-host-id");
        if (actual !== expected)
          throw new Error(
            `${el.outerHTML.slice(0, 100)} expected host "${expected}", got ${JSON.stringify(actual)}`,
          );
      }
    },
    { host, depth },
  );
}

export const uiMonkeyChaosScenario: QaScenario = {
  name: "ui-monkey-chaos",
  description:
    "Exercise seeded cross-host switches, stacked dialogs, keyboard focus, draft recovery and DOM growth",
  preset: "multi-host",
  async run({ page, viewport, name, sandbox }) {
    const peer = sandbox?.hosts.buildbox?.serverId;
    assertScenario(peer, "expected an online buildbox");
    const mobile = isMobileViewport(viewport);
    const history: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.setDefaultTimeout(4000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const main = page.locator("main");
    const composer = main.locator("textarea").first();
    const drawer = page.getByRole("dialog", { name: "Threads" });
    const switcher = page.getByRole("dialog", { name: "Quick switcher" });
    const peek = page.getByRole("dialog", { name: /^Peek:/ });
    const settings = page.locator("[data-settings-dialog]");
    const rename = page.getByRole("dialog", { name: "Rename primary host" });
    const menu = page.getByRole("dialog", { name: "Thread menu" });
    let host = "";
    const step = async (
      label: string,
      act: () => Promise<void>,
      top?: Locator,
      depth = top ? 1 : 0,
    ) => {
      history.push(label);
      await act();
      if (top) {
        await waitForVisible(top, 3000);
        if ((await top.getAttribute("aria-modal")) === "true")
          await top
            .locator("css=:scope:focus-within")
            .waitFor({ state: "attached", timeout: 2000 });
      }
      await checkSurfaces(page, host, depth);
      assertScenario(!errors.length, errors.join("\n"));
    };
    const press = (key: string, top?: Locator, depth?: number) =>
      step(key, () => page.keyboard.press(key), top, depth);
    const select = async (target: typeof LOCAL) => {
      if (mobile) await press("Meta+b", drawer);
      await step(target.title, async () => {
        if (mobile)
          await drawer.getByRole("button", { name: new RegExp("^" + target.title) }).press("Enter");
        else await selectSidebarThread(page, false, target.title);
        await waitForVisible(main.getByText(target.sentinel));
        host = target === LOCAL ? "" : peer;
      });
    };
    await runSeeded("ui monkey", SEED, async (rng) => {
      try {
        history.push("reload and select " + LOCAL.title);
        const disconnect = await routeDaemonDrop(page);
        await selectSidebarThread(page, mobile, LOCAL.title);
        await waitForVisible(main.getByText(LOCAL.sentinel));
        await checkSurfaces(page, host, 0);
        await press("Meta+,", settings);
        await step(
          "hosts",
          async () => {
            await settings.locator('[data-settings-tab="hosts"]').click();
            await waitForVisible(
              settings.locator(`[data-host-row][data-host-id="${peer}"]`, { hasText: "buildbox" }),
            );
          },
          settings,
        );
        await step(
          "rename primary",
          () => settings.getByRole("button", { name: "Rename primary host" }).click(),
          rename,
          2,
        );
        await press("Shift+Tab", rename, 2);
        await press("Tab", rename, 2);
        await step(
          "Escape rename",
          async () => {
            await page.keyboard.press("Escape");
            await page.locator('[role="dialog"][data-exiting]').waitFor({ state: "detached" });
          },
          settings,
        );
        if (mobile) await press("Escape", settings);
        await press("Escape");

        const editDraft = async () => {
          const text = rng.pick(["🪐", "abc", "字\n2"]);
          await step("type " + JSON.stringify(text), () => composer.fill(text));
          assertScenario((await composer.inputValue()) === text, "draft did not reach composer");
          await step("clear", () => composer.fill(""));
          assertScenario((await composer.inputValue()) === "", "draft did not clear");
        };
        const cycle = async () => {
          await select(REMOTE);
          await editDraft();
          await step(
            "peek local",
            async () => {
              await main.getByRole("button", { name: /local follow-up/i }).click();
              await waitForVisible(peek.getByText("Local host transport accepts"));
            },
            peek,
          );
          await press(rng.pick(["Tab", "Shift+Tab"]), peek);
          await press("Escape");
          await select(LOCAL);
          await press("Meta+k", switcher);
          const filter = rng.pick(["Buildbox", "Local", "queue"]);
          await step(
            "filter " + filter,
            () => switcher.getByRole("combobox").fill(filter),
            switcher,
          );
          await press("Escape");
        };
        await cycle();
        const baseline = await captureDomSnapshot(page);
        const samples = [];
        for (let i = 0; i < 5; i++) {
          const actions = [
            async () => {
              await step(
                "thread menu",
                () =>
                  mobile
                    ? page.locator('[data-focus-key="thread-title"]').click()
                    : main
                        .getByRole("button", {
                          name: "Actions for Local host coordination",
                          exact: true,
                        })
                        .press("Enter"),
                menu,
              );
              await press("Escape");
            },
            editDraft,
            async () => {
              await press("Meta+b", mobile ? drawer : undefined);
              if (!mobile)
                await waitForVisible(page.getByRole("button", { name: /^Open left sidebar/ }));
              await press(mobile ? "Escape" : "Meta+b");
              if (!mobile)
                await waitForVisible(page.getByRole("button", { name: "Close left sidebar" }));
            },
            async () => {
              await press("Meta+k", switcher);
              for (let j = 0; j < 6; j++)
                await press(rng.pick(["Tab", "Shift+Tab", "ArrowDown", "ArrowUp"]), switcher);
              await press("Escape");
            },
          ];
          while (actions.length) {
            const action = rng.pick(actions);
            actions.splice(actions.indexOf(action), 1);
            await action();
          }
          await cycle();
          samples.push(await captureDomSnapshot(page));
        }
        assertDomLeakBounds(baseline, samples);
        const draft = "Unsent " + name;
        await step("compose offline draft", () => composer.fill(draft));
        const notice = page.getByText(/Reconnecting…|Disconnected/).first();
        history.push("disconnect");
        const reconnect = disconnect();
        await waitForVisible(notice);
        await checkSurfaces(page, host, 0);
        assertScenario(!errors.length, errors.join("\n"));
        assertScenario((await composer.inputValue()) === draft, "lost offline draft");
        await step("reconnect", async () => {
          reconnect();
          await waitForHidden(notice);
          await waitForVisible(main.getByRole("button", { name: /^Send/ }).first());
        });
        assertScenario((await composer.inputValue()) === draft, "lost reconnected draft");
        await step("clear draft", () => composer.fill(""));
        await select(REMOTE);
        await select(LOCAL);
      } catch (error) {
        throw new Error(
          `${name} step ${history.length}: ${history.join(" → ")}\n${errors.join("\n")}\n${String(error)}`,
          { cause: error },
        );
      }
    });
  },
};
