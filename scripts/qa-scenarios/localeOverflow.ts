import type { Locator } from "playwright-core";
import { LOCALE_AUTONYMS } from "../../src/lib/i18n/locales.ts";
import { assertScenario, isMobileViewport, waitForHidden, waitForVisible } from "./helpers.ts";
import type { QaScenario } from "./types.ts";

async function checkLayout(surface: Locator, label: string): Promise<void> {
  await waitForVisible(surface);
  const clipped = await surface.evaluate(async (root) => {
    const doc = root.ownerDocument;
    await doc.fonts.ready;
    const width = doc.documentElement.clientWidth;
    const problems: string[] = [];
    if (doc.documentElement.scrollWidth > width) problems.push("document");
    for (const el of root.querySelectorAll("button, span, h2")) {
      if (el.clientWidth <= 1 || el.closest('[aria-hidden="true"]')) continue;
      const rect = el.getBoundingClientRect();
      const overflow = doc.defaultView?.getComputedStyle(el).overflowX;
      if (
        rect.left < -1 ||
        rect.right > width + 1 ||
        ((overflow === "hidden" || overflow === "clip") && el.scrollWidth > el.clientWidth + 1)
      ) {
        problems.push(el.textContent || el.getAttribute("aria-label") || el.tagName);
      }
    }
    return problems;
  });
  assertScenario(!clipped.length, `${label} overflow: ${clipped.join(", ")}`);
}

export const localeOverflowScenario: QaScenario = {
  name: "locale-overflow",
  description: "Switch languages in Settings and check for clipped host rows and thread actions",
  preset: "multi-host",
  async run({ page, viewport }) {
    const mobile = isMobileViewport(viewport);
    const left = page.locator('[data-top-bar-header] [data-focus-key="left-sidebar"]');
    if (mobile) await left.click();
    await page
      .locator("[data-thread-row] button")
      .filter({ hasText: "Buildbox queue jitter fix" })
      .click();
    if (!mobile) await page.locator('[data-focus-key="left-sidebar"]').first().click();
    const title = page.locator('[data-focus-key="thread-title"]');
    await waitForVisible(title);

    const settings = page.locator("[data-settings-dialog]");
    for (const locale of ["de", "fr", "ja", "pt-BR"] as const) {
      await page.keyboard.press("Meta+,");
      await settings.locator('[data-settings-tab="general"]').click();
      await settings.locator('[data-language-row] [role="combobox"]').click();
      await page.getByRole("option", { name: LOCALE_AUTONYMS[locale], exact: true }).click();
      await waitForVisible(page.locator(`html[lang="${locale}"]`));
      if (mobile) await page.keyboard.press("Escape");
      await settings.locator('[data-settings-tab="hosts"]').click();
      await waitForVisible(settings.locator("[data-host-row]").filter({ hasText: "staging-gpu" }));
      await checkLayout(settings, `${locale} Settings`);
      if (mobile) await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await waitForHidden(settings);
      await title.click();
      const menu = page.getByRole("menu");
      await checkLayout(menu, `${locale} thread menu`);
      await page.keyboard.press("Escape");
      await waitForHidden(menu);
    }
  },
};
