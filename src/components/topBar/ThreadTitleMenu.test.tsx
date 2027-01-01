import { asHostId } from "../../lib/daemon/hostRef";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { setLocale } from "../../lib/i18n/runtime";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { HostLabelContext } from "../ui/HostTag";
import { ThreadTitleMenu } from "./ThreadTitleMenu";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(async () => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  await setLocale("en", "en");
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
    flushSync();
    await frame();
    await frame();

    const menu = document.querySelector<HTMLElement>("[role='menu'][aria-label='Thread actions']")!;
    expect(menu).not.toBeNull();
    expect(document.getElementById(trigger.getAttribute("aria-controls")!)).toBe(
      menu.closest('[role="dialog"]'),
    );
    const findItem = menu.querySelector<HTMLButtonElement>("[role='menuitem']")!;
    expect(document.activeElement).toBe(findItem);
    expect(trigger.querySelector("[data-disclosure-chevron]")?.getAttribute("data-open")).toBe(
      "true",
    );

    findItem.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    expect(onFindInThread).toHaveBeenLastCalledWith(true);
    expect(trigger.hasAttribute("aria-controls")).toBe(false);

    setOpen(true);
    flushSync();
    await frame();
    await frame();
    const findItem2 = document.querySelector<HTMLButtonElement>(
      "[role='menu'][aria-label='Thread actions'] [role='menuitem']",
    )!;
    findItem2.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    expect(onFindInThread).toHaveBeenLastCalledWith(false);

    setOpen(false);
    flushSync();
    await frame();
    trigger.focus();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    await frame();
    await frame();
    const menuAfterPointer = document.querySelector<HTMLElement>(
      "[role='menu'][aria-label='Thread actions']",
    )!;
    expect(menuAfterPointer).not.toBeNull();
    expect(menuAfterPointer.contains(document.activeElement)).toBe(false);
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
    await setLocale("en-XA", "en");
    expect(trigger.textContent).toContain("retry-spec");
    expect(trigger.textContent).toContain("oauth-tests");
    expect(trigger.textContent).not.toBe("retry-spec in oauth-tests");
    await setLocale("en", "en");
    expect(trigger.textContent).toBe("retry-spec in oauth-tests");
    trigger.click();
    flushSync();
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
          host={{
            hostId: asHostId("srv_build"),
            label: "buildbox",
            enabled: true,
            status: "offline",
            isPrimary: false,
            nextRetryAt: null,
          }}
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
    const tag = trigger.querySelector("[data-host-tag]");
    expect(tag?.getAttribute("data-tooltip")).toBe("buildbox");
    expect(tag?.getAttribute("data-tooltip-detail")).toBeTruthy();
  });

  it.each([
    ["worker", "mini:parent", "MBP", "mini"],
    ["mini:worker", "parent", "mini", "MBP"],
    ["mini:worker", "mini:parent", "mini", null],
    ["worker", "parent", null, null],
  ] as const)(
    "identifies the execution host and Back destination for %s in %s",
    (id, parentId, label, destination) => {
      const root = document.createElement("div");
      document.body.append(root);
      dispose = render(
        () => (
          <HostLabelContext value={(hostId) => hostId ?? "MBP"}>
            <ThreadTitleMenu
              thread={{ id, status: "idle", title: "profile" } as RenAgent}
              isSubagent
              parentTitle="animation"
              host={
                label && {
                  hostId: asHostId(label),
                  label,
                  enabled: true,
                  status: "online",
                  isPrimary: label === "MBP",
                  nextRetryAt: null,
                }
              }
              returnTarget={{ id: parentId, title: "animation", source: "parent" }}
              onReturn={vi.fn()}
              sidebarState={DEFAULT_SIDEBAR_STATE}
              actions={{} as ThreadActionHandlers}
              onFindInThread={vi.fn()}
              open={false}
              onOpenChange={vi.fn()}
            />
          </HostLabelContext>
        ),
        root,
      );
      const trigger = root.querySelector("button[aria-haspopup]")!;
      expect(trigger.querySelector("[data-host-tag]")?.textContent ?? null).toBe(label);
      expect(trigger.textContent).toMatch(new RegExp(`profile.*${label ?? ""}.*animation`));
      const back = root.querySelector<HTMLButtonElement>("button[data-tooltip-detail]")!;
      expect(back.dataset.tooltipDetail).toBe(
        destination ? `animation on ${destination}` : "animation",
      );
      expect(back.getAttribute("aria-label")).toContain(back.dataset.tooltipDetail);
    },
  );

  it("integrates the leading back segment inside the unified pill and toggles cleanly", async () => {
    const [open, setOpen] = createSignal(false);
    const [returnTarget, setReturnTarget] = createSignal<{
      id: string;
      title: string;
      source: "origin" | "parent";
    } | null>({ id: "parent-1", title: "oauth-tests", source: "parent" });
    const onReturn = vi.fn();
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
          returnTarget={returnTarget()}
          onReturn={onReturn}
          sidebarState={DEFAULT_SIDEBAR_STATE}
          actions={actions}
          onFindInThread={vi.fn()}
          open={open()}
          onOpenChange={setOpen}
        />
      ),
      host,
    );

    const back = host.querySelector<HTMLButtonElement>('button[aria-label="Back to oauth-tests"]')!;
    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for retry-spec in oauth-tests"]',
    )!;
    expect(back).not.toBeNull();
    expect(back.parentElement).toBe(trigger.parentElement);
    expect([back.dataset.tooltip, back.dataset.tooltipDetail]).toEqual(["Back", "oauth-tests"]);

    back.click();
    flushSync();
    expect(onReturn).toHaveBeenLastCalledWith(
      { id: "parent-1", title: "oauth-tests", source: "parent" },
      false,
    );

    back.focus();
    back.click();
    flushSync();
    expect(onReturn).toHaveBeenLastCalledWith(
      { id: "parent-1", title: "oauth-tests", source: "parent" },
      true,
    );

    trigger.click();
    flushSync();
    await frame();
    expect(document.querySelector('[role="menu"][aria-label="Thread actions"]')).not.toBeNull();

    setOpen(false);
    setReturnTarget(null);
    flushSync();
    expect(host.querySelector('button[aria-label="Back to oauth-tests"]')).toBeNull();
    expect(
      host.querySelector('button[aria-label="Actions for retry-spec in oauth-tests"]'),
    ).not.toBeNull();
  });

  it("shows the quiet project prefix outside the trigger on top-level threads and hides it on subagents", () => {
    const [parentTitle, setParentTitle] = createSignal<string | null>(null);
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
          thread={{ id: "t1", status: "idle", title: "Refactor daemon sync" } as RenAgent}
          projectLabel="ren"
          isSubagent={Boolean(parentTitle())}
          parentTitle={parentTitle()}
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
      'button[aria-label="Actions for Refactor daemon sync"]',
    )!;
    expect(trigger.textContent).toBe("Refactor daemon sync");
    expect(host.querySelector('[translate="no"]')?.textContent).toBe("ren");
    expect(trigger.contains(host.querySelector('[translate="no"]'))).toBe(false);

    setParentTitle("Parent thread");
    flushSync();
    expect(host.querySelector('[translate="no"]')).toBeNull();
  });
});
