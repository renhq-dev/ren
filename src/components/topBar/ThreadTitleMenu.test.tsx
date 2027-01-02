import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import type { Thread } from "../../lib/daemon/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { setLocale } from "../../lib/i18n/runtime";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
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
          thread={{ id: "t1", status: "idle", title: "Fix focus" } as Thread}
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
          thread={{ id: "retry", status: "idle", title: "retry-spec" } as Thread}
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

  it.each([
    ["worker", "mini:parent", "mini", ["MBP", "mini"], "Actions for profile MBP in animation mini"],
    ["mini:worker", "parent", "MBP", ["mini", "MBP"], "Actions for profile mini in animation MBP"],
    ["mini:worker", "mini:parent", null, ["mini"], "Actions for profile in animation"],
    ["worker", "parent", null, [], "Actions for profile in animation"],
  ] as const)(
    "renders cross-host and remote provenance tags alongside Back destinations for %s in %s",
    (id, parentId, destination, expectedTags, expectedAria) => {
      const root = document.createElement("div");
      document.body.append(root);
      dispose = render(
        () => (
          <HostRuntimeContext
            value={{
              ...defaultHostRuntime,
              multiHostActive: () => id.includes(":") || parentId.includes(":"),
              hostLabel: (hostId) => hostId ?? "MBP",
            }}
          >
            <ThreadTitleMenu
              thread={{ id, status: "idle", title: "profile" } as Thread}
              isSubagent
              parentId={parentId}
              parentTitle="animation"
              returnTarget={{ id: parentId, title: "animation", source: "parent" }}
              onReturn={vi.fn()}
              sidebarState={DEFAULT_SIDEBAR_STATE}
              actions={{} as ThreadActionHandlers}
              onFindInThread={vi.fn()}
              open={false}
              onOpenChange={vi.fn()}
            />
          </HostRuntimeContext>
        ),
        root,
      );
      const trigger = root.querySelector("button[aria-haspopup]")!;
      expect([...root.querySelectorAll("[data-host-tag]")].map((el) => el.textContent)).toEqual(
        expectedTags,
      );
      expect(trigger.getAttribute("aria-label")).toBe(expectedAria);
      const back = root.querySelector<HTMLButtonElement>("button[data-tooltip-detail]")!;
      expect(back.dataset.tooltipDetail).toBe(
        destination ? `animation on ${destination}` : "animation",
      );
      expect(back.getAttribute("aria-label")).toContain(back.dataset.tooltipDetail);
    },
  );

  it("shows trailing desktop host tag, inline phone subtitle host tag, and quiet menu host fact in multi-host mode", async () => {
    const [open, setOpen] = createSignal(false);
    const [isMobile, setIsMobile] = createSignal(false);
    const actions = {
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
    } as unknown as ThreadActionHandlers;
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (hostId) => (hostId === "srv_bbx" ? "buildbox" : "Mac Mini"),
            hostStatus: (hostId) =>
              hostId === "srv_bbx"
                ? { tone: "retrying", label: "Retrying in 9s" }
                : { tone: "online", label: "Online" },
          }}
        >
          <ThreadTitleMenu
            thread={{ id: "srv_bbx:t1", status: "idle", title: "Queue jitter fix" } as Thread}
            projectLabel="worker-service"
            isSubagent={false}
            isMobile={isMobile()}
            sidebarState={DEFAULT_SIDEBAR_STATE}
            actions={actions}
            onFindInThread={vi.fn()}
            open={open()}
            onOpenChange={setOpen}
          />
        </HostRuntimeContext>
      ),
      root,
    );

    const desktopTag = root.querySelector<HTMLElement>("[data-host-tag]")!;
    expect(desktopTag.textContent).toBe("buildbox");
    expect(desktopTag.getAttribute("data-size")).toBe("default");
    expect(desktopTag.getAttribute("data-tone")).toBe("retrying");

    setIsMobile(true);
    flushSync();
    const mobileTag = root.querySelector<HTMLElement>("[data-host-tag]")!;
    expect(mobileTag.textContent).toBe("buildbox");
    expect(mobileTag.getAttribute("data-size")).toBe("compact");
    expect(mobileTag.parentElement?.textContent).toContain("worker-service");

    setOpen(true);
    flushSync();
    await frame();
    const fact = document.querySelector<HTMLElement>("[data-thread-host-fact]")!;
    expect(fact.textContent).toContain("buildbox");
    expect(fact.textContent).toContain("Retrying in 9s");
    expect(fact.querySelector("[data-status-dot]")).toBeNull();
  });

  it("keeps cross-host child and offline parent tags when parentTitle drops after outage grace without inventing a Back button", () => {
    const [isMobile, setIsMobile] = createSignal(false);
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (hostId) => (hostId === "srv_bbx" ? "buildbox" : "Mac Mini"),
            hostStatus: (hostId) =>
              hostId === "srv_bbx"
                ? { tone: "offline", label: "Offline" }
                : { tone: "online", label: "Online" },
          }}
        >
          <ThreadTitleMenu
            thread={{ id: "local-child", status: "idle", title: "Local follow-up" } as Thread}
            projectLabel="horizon-stream"
            isSubagent
            parentId="srv_bbx:parent-1"
            parentTitle={null}
            returnTarget={null}
            isMobile={isMobile()}
            sidebarState={DEFAULT_SIDEBAR_STATE}
            actions={{} as ThreadActionHandlers}
            onFindInThread={vi.fn()}
            open={false}
            onOpenChange={vi.fn()}
          />
        </HostRuntimeContext>
      ),
      root,
    );

    expect(root.querySelector("button[data-top-bar-back]")).toBeNull();
    const desktopTags = [...root.querySelectorAll<HTMLElement>("[data-host-tag]")];
    expect(desktopTags.map((el) => el.textContent)).toEqual(["Mac Mini", "buildbox"]);
    expect(desktopTags[1]?.getAttribute("data-tone")).toBe("offline");
    expect(desktopTags[1]?.hasAttribute("data-muted")).toBe(true);

    setIsMobile(true);
    flushSync();
    const mobileTags = [...root.querySelectorAll<HTMLElement>("[data-host-tag]")];
    expect(mobileTags.map((el) => el.textContent)).toEqual(["Mac Mini"]);
    expect(mobileTags[0]?.getAttribute("data-size")).toBe("compact");
  });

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
          thread={{ id: "retry", status: "idle", title: "retry-spec" } as Thread}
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
          thread={{ id: "t1", status: "idle", title: "Refactor daemon sync" } as Thread}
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

  it("places the portaled menu below a taller header wrapper when a leading subtitle sits below the trigger", () => {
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
          thread={{ id: "t1", status: "idle", title: "Queue jitter fix" } as Thread}
          projectLabel="worker-service"
          isSubagent={false}
          isMobile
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
      'button[aria-label="Actions for Queue jitter fix"]',
    )!;
    const wrap = trigger.parentElement as HTMLDivElement;
    trigger.style.width = "140px";
    trigger.style.height = "22px";
    trigger.getBoundingClientRect = () => new DOMRect(125, 10, 140, 22);
    let wrapRect = new DOMRect(100, 10, 190, 36);
    wrap.getBoundingClientRect = () => wrapRect;

    setOpen(true);
    flushSync();
    const dialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Thread menu"]',
    )!;
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.style.top).toBe("54px");

    setOpen(false);
    flushSync();
    wrapRect = new DOMRect(100, 10, 190, 22);
    setOpen(true);
    flushSync();
    const desktopDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Thread menu"]',
    )!;
    expect(desktopDialog.style.top).toBe("40px");
  });

  it("renders a clickable inline parent link on desktop subagents and preserves stacked trigger on phone", () => {
    const [isMobile, setIsMobile] = createSignal(false);
    const [open, setOpen] = createSignal(true);
    const onOpenChange = vi.fn((next: boolean) => setOpen(next));
    const onOpenParent = vi.fn();
    const actions = {
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
    } as unknown as ThreadActionHandlers;
    const host = document.createElement("div");
    document.body.append(host);
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (hostId) => hostId ?? "MBP",
          }}
        >
          <ThreadTitleMenu
            thread={{ id: "worker", status: "idle", title: "audit auth" } as Thread}
            isSubagent
            parentId="mini:parent"
            parentTitle="Plan"
            isMobile={isMobile()}
            onOpenParent={onOpenParent}
            sidebarState={DEFAULT_SIDEBAR_STATE}
            actions={actions}
            onFindInThread={vi.fn()}
            open={open()}
            onOpenChange={onOpenChange}
          />
        </HostRuntimeContext>
      ),
      host,
    );

    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for audit auth MBP"]',
    )!;
    const parentLink = host.querySelector<HTMLButtonElement>(
      'button[data-parent-link][aria-label="in Plan on mini"]',
    )!;
    expect(trigger).not.toBeNull();
    expect(parentLink).not.toBeNull();
    expect(parentLink.textContent).toBe("in Plan");
    expect(parentLink.dataset.tooltip).toBe("in Plan on mini");
    expect(parentLink.dataset.tooltipOverflow).toBe("true");
    expect([...host.querySelectorAll("[data-host-tag]")].map((el) => el.textContent)).toEqual([
      "MBP",
      "mini",
    ]);

    parentLink.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    expect(onOpenParent).toHaveBeenLastCalledWith("mini:parent", false);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    parentLink.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    expect(onOpenParent).toHaveBeenLastCalledWith("mini:parent", true);

    setIsMobile(true);
    flushSync();
    expect(host.querySelector("button[data-parent-link]")).toBeNull();
    expect(
      host.querySelector('button[aria-label="Actions for audit auth MBP in Plan"]'),
    ).not.toBeNull();
  });
});
