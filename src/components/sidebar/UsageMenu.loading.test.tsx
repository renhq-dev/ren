import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { UsageMenu } from "./UsageMenu";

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

it("opens the mobile sheet immediately and closes it from the header", () => {
  const trigger = openMenu(true);
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.textContent).toContain("Claude");
  expect(dialog.querySelector('[aria-busy="true"]')).toBeNull();
  dialog.querySelector<HTMLButtonElement>('button[aria-label="Close usage"]')!.click();
  flushSync();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

it("focuses Edit when the desktop panel opens", async () => {
  openMenu(false);
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.getAttribute("tabindex")).toBe("-1");
  expect(dialog.textContent).toContain("Claude");
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Edit"));
});
