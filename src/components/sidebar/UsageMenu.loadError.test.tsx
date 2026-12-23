import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { UsageMenu } from "./UsageMenu";

vi.mock("./UsageMenuView", () => {
  throw new Error("chunk failed");
});

const disposers: (() => void)[] = [];

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.innerHTML = "";
});

it("keeps the title and × on the sheet when the usage panel fails to load, and still closes", async () => {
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
  const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
  await vi.waitFor(() => expect(dialog.textContent).toContain("Couldn't load usage"));
  dialog.querySelector<HTMLButtonElement>('button[aria-label="Close usage"]')!.click();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
