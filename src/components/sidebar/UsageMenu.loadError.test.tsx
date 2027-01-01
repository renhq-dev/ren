import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";
import { UsageMenu } from "./UsageMenu";

vi.mock("./UsageMenuView", () => ({
  default() {
    throw new Error("render failed");
  },
}));

const disposers: (() => void)[] = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.innerHTML = "";
});

it("keeps the title and × on the sheet when the usage panel fails to render, and still closes", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <UsageMenu
          reports={[]}
          antigravityKeyView={null}
          loaded
          refreshingAll={false}
          refreshingIds={new Set<string>()}
          error={null}
          nowMs={0}
          isMobile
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
  const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
  await vi.waitFor(() => expect(dialog.textContent).toContain("Couldn't load usage"));
  dialog.querySelector<HTMLButtonElement>('button[aria-label="Close usage"]')!.click();
  flushSync();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
