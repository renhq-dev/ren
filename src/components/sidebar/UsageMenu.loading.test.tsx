import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { UsageMenu } from "./UsageMenu";

const panelGate = vi.hoisted(() => {
  let release = () => {};
  return { ready: new Promise<void>((r) => (release = r)), release: () => release() };
});
vi.mock("./UsageMenuView", async (importOriginal) => (await panelGate.ready, importOriginal()));

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.replaceChildren();
});

function openMenu(isMobile: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  const report = {
    id: "claude:1",
    sourceId: "claude",
    sourceLabel: "Claude",
    account: {},
    report: {
      status: "available",
      windows: [{ id: "weekly", label: "Weekly", remainingPct: 80, usedPct: 20, resetsAt: null }],
    },
  } as UsageReportEntry;
  disposers.push(
    render(
      () => (
        <UsageMenu
          reports={[report]}
          antigravityKeyView={null}
          loaded
          refreshingAll={false}
          refreshingIds={new Set<string>()}
          error={null}
          nowMs={0}
          isMobile={isMobile}
          leftSidebarVisible
          onEnsureFresh={() => {}}
          onRefreshAll={() => {}}
          onRefreshReport={() => {}}
          pins={undefined}
          order={undefined}
          hidden={[]}
          onTogglePin={() => {}}
          onMoveReport={() => {}}
          onToggleHidden={() => {}}
        />
      ),
      host,
    ),
  );
  const trigger = host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
  trigger.click();
  flushSync();
  return trigger;
}

it("shows loading stage on mobile/desktop until panel resolves, then focuses Edit", async () => {
  const mobile = openMenu(true);
  expect(document.querySelector('[role=dialog] [aria-busy="true"]')).not.toBeNull();
  document
    .querySelector<HTMLButtonElement>('[role=dialog] button[aria-label="Close usage"]')!
    .click();
  flushSync();
  expect(mobile.getAttribute("aria-expanded")).toBe("false");

  openMenu(false);
  expect(document.querySelector("[role=dialog]")?.getAttribute("tabindex")).toBe("-1");
  expect(document.querySelector('[role=dialog] [aria-busy="true"]')).not.toBeNull();
  panelGate.release();
  await import("./UsageMenuView");
  await vi.waitFor(() =>
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("Claude"),
  );
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Edit"));
});
