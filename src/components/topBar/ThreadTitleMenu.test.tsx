import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { ThreadTitleMenu } from "./ThreadTitleMenu";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

describe("ThreadTitleMenu", () => {
  it("moves focus from its trigger to the first action when it opens from the keyboard", async () => {
    const [open, setOpen] = createSignal(false);
    const onFindInThread = vi.fn();
    const actions = {
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
    } as unknown as ThreadActionHandlers;
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <ThreadTitleMenu
          thread={{ id: "t1", status: "idle", title: "Fix focus" } as RenAgent}
          isSubagent={false}
          sidebarState={DEFAULT_SIDEBAR_STATE}
          actions={actions}
          onFindInThread={onFindInThread}
          open={open()}
          onOpenChange={setOpen}
        />
      ),
      host,
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      "button[aria-label='Actions for Fix focus']",
    )!;
    trigger.focus();
    trigger.click();
    await frame();
    await frame();

    const menu = document.querySelector<HTMLElement>("[role='menu'][aria-label='Thread actions']")!;
    expect(menu).not.toBeNull();
    const findItem = menu.querySelector<HTMLButtonElement>("[role='menuitem']")!;
    expect(document.activeElement).toBe(findItem);
    expect(trigger.querySelector("[data-disclosure-chevron]")?.getAttribute("data-open")).toBe(
      "true",
    );

    findItem.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(onFindInThread).toHaveBeenLastCalledWith(true);

    setOpen(true);
    await frame();
    await frame();
    const findItem2 = document.querySelector<HTMLButtonElement>(
      "[role='menu'][aria-label='Thread actions'] [role='menuitem']",
    )!;
    findItem2.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(onFindInThread).toHaveBeenLastCalledWith(false);
  });

  it("shows the parent suffix in the title pill without duplicating a trail switcher in the menu", async () => {
    const [open, setOpen] = createSignal(false);
    const actions = {
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
    } as unknown as ThreadActionHandlers;
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <ThreadTitleMenu
          thread={{ id: "retry", status: "idle", title: "retry-spec" } as RenAgent}
          isSubagent
          parentTitle="oauth-tests"
          sidebarState={DEFAULT_SIDEBAR_STATE}
          actions={actions}
          onFindInThread={vi.fn()}
          open={open()}
          onOpenChange={setOpen}
        />
      ),
      host,
    );

    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for retry-spec in oauth-tests"]',
    )!;
    expect(trigger.textContent).toBe("retry-spec in oauth-tests");
    trigger.click();
    await frame();
    expect(document.querySelector('[role="group"][aria-label="Subagent trail"]')).toBeNull();
  });

  it("separates the host badge from the title text so visible text matches aria-label", () => {
    const actions = {
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
    } as unknown as ThreadActionHandlers;
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <ThreadTitleMenu
          thread={{ id: "r1", status: "idle", title: "Buildbox queue jitter fix" } as RenAgent}
          isSubagent={false}
          hostLabel="buildbox"
          sidebarState={DEFAULT_SIDEBAR_STATE}
          actions={actions}
          onFindInThread={vi.fn()}
          open={false}
          onOpenChange={vi.fn()}
        />
      ),
      host,
    );

    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Buildbox queue jitter fix, buildbox"]',
    )!;
    expect(trigger.textContent).toBe("Buildbox queue jitter fix buildbox");
  });
});
