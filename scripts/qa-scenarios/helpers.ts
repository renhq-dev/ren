import type { Locator, Page } from "playwright-core";
import type { QaViewport } from "./types.ts";

export const SCENARIO_TIMEOUT = 15_000;

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

export function assertScenario(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`qa-scenario assertion failed: ${message}`);
}

export function isMobileViewport(viewport: QaViewport): boolean {
  return viewport.isMobile === true || viewport.width < 768;
}

export async function waitForHidden(locator: Locator, timeout = SCENARIO_TIMEOUT): Promise<void> {
  await locator.waitFor({ state: "hidden", timeout });
}

export async function waitForVisible(locator: Locator, timeout = SCENARIO_TIMEOUT): Promise<void> {
  await locator.waitFor({ state: "visible", timeout });
}

export async function ensureLeftSidebarOpen(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    const drawer = page.getByRole("dialog", { name: "Threads" });
    if ((await drawer.count()) === 0) {
      const toggle = page.getByRole("button", { name: /^Open left sidebar/ });
      await waitForVisible(toggle);
      await toggle.click();
    }
    await waitForVisible(drawer);
    return drawer;
  }
  const sidebar = page.locator('aside[aria-label="Threads"]');
  if (!(await sidebar.isVisible()) || (await sidebar.getAttribute("aria-hidden")) === "true") {
    const toggle = page.getByRole("button", { name: /^Open left sidebar/ });
    await waitForVisible(toggle);
    await toggle.click();
  }
  await waitForVisible(sidebar);
  return sidebar;
}

export async function selectSidebarThread(
  page: Page,
  isMobile: boolean,
  title: string,
): Promise<void> {
  const sidebar = await ensureLeftSidebarOpen(page, isMobile);
  const button = sidebar
    .getByRole("button", { name: new RegExp(`^${escapeRegex(title)}`) })
    .first();
  await waitForVisible(button);
  await button.click();
  if (isMobile) {
    await waitForHidden(page.getByRole("dialog", { name: "Threads" }));
  }
}

export async function openRightSidebar(page: Page): Promise<Locator> {
  const locationSection = page.locator('section[aria-label="Location"]').first();
  if (!(await locationSection.isVisible())) {
    const openBtn = page.getByRole("button", { name: "Open right sidebar" });
    await waitForVisible(openBtn);
    await openBtn.click();
    await waitForVisible(locationSection);
  }
  return locationSection.locator("xpath=ancestor::*[@data-host-id][1]");
}

export async function openSettingsDialog(page: Page, isMobile: boolean): Promise<Locator> {
  const dialog = page.locator("[data-settings-dialog]");
  const sidebar = await ensureLeftSidebarOpen(page, isMobile);
  const settingsBtn = sidebar.getByRole("button", { name: "Settings" });
  await waitForVisible(settingsBtn);
  await settingsBtn.click();
  await waitForVisible(dialog);
  return dialog;
}

export async function openNewThreadDraft(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) {
    const sidebar = await ensureLeftSidebarOpen(page, true);
    const button = sidebar.getByRole("button", { name: /^New thread(?:,|$)/ }).first();
    await waitForVisible(button);
    await button.click();
    return;
  }
  const button = page.getByRole("button", { name: /^New thread(?:,|$)/ }).first();
  await waitForVisible(button);
  await button.click();
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
