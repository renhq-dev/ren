import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManualCheckFeedback } from "../../lib/platform/appUpdateState";
import { stubMatchMedia } from "../../test/domStubs";
import { LeftSidebar } from "./LeftSidebar";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

describe("LeftSidebar", () => {
  it("renders Settings in the footer on both desktop and mobile without a version button and shows the draft dot on mobile NewThreadButton only for background drafts", () => {
    const [isMobile, setIsMobile] = createSignal(false);
    const [newThreadOpen, setNewThreadOpen] = createSignal(false);
    const [hasContent, setHasContent] = createSignal(false);
    const [manualChecking, setManualChecking] = createSignal(false);
    const [updateFeedback, setUpdateFeedback] = createSignal<ManualCheckFeedback>({
      kind: "error",
      title: "Couldn't check for updates",
      detail: null,
    });
    const onOpenSettings = vi.fn();
    const onCheckForUpdates = vi.fn();
    const emptyState = {
      folders: [],
      agentFolders: {},
      pinnedIds: [],
      unreadIds: [],
      sortMode: "attention",
    };

    dispose = render(
      () => (
        <LeftSidebar
          {...({
            layout: {
              refs: { aside: () => {}, paneScroll: () => {} },
              isMobile,
              leftSidebarOpen: () => true,
              leftSidebarVisible: () => true,
              leftSidebarPresent: () => true,
              leftSidebarGliding: () => false,
              mobileLeftSidebarMotion: () => "none",
              toggleLeftSidebar: () => {},
            },
            navigation: {
              displayedSections: () => ({ pinned: [], folders: [], inbox: [] }),
              sidebarNodeMap: () => new Map(),
              openNewThread: () => {},
              selectThread: () => {},
            },
            daemon: {
              selectedId: () => null,
              connState: () => "connected",
              error: () => null,
              connect: async () => {},
              initialLoaded: () => true,
              alternateAccounts: () => [],
              hostPool: {
                primaryHost: () => null,
                multiHost: () => false,
                hostLabelFor: () => null,
              },
            },
            sidebar: {
              state: () => emptyState,
              initialSettled: () => true,
              collapsedFolders: () => new Set(),
              collapsedSections: () => new Set(),
              toggleFolderCollapsed: () => {},
              toggleSectionCollapsed: () => {},
              expandFolder: () => {},
              expandSection: () => {},
            },
            newThread: {
              newThreadOpen,
              hasContent,
              creatingThreadIds: () => new Set(),
              pendingThreadIds: () => new Set(),
              effectiveSidebarState: () => emptyState,
            },
            usage: {
              reports: () => [],
              loaded: () => true,
              refreshingAll: () => false,
              refreshingIds: () => new Set(),
              error: () => null,
              nowMs: () => 0,
              setClockActive: () => {},
              syncClock: () => {},
              ensureFresh: () => {},
              refreshAll: () => {},
              refreshReport: () => {},
            },
            appUpdates: {
              current: { bundleId: "abc", builtAt: "" },
              shell: null,
              notice: () => null,
              latestVersion: () => null,
              hostManifest: () => null,
              nativeUpdateStatus: () => null,
              nativeVersion: () => null,
              nativeBusy: () => false,
              nativeError: () => null,
              manualChecking,
              reload: async () => {},
              checkNow: async () => {},
              relaunchApp: async () => {},
              installNativeUpdate: async () => {},
              dismiss: () => {},
            },
            updateFeedback: updateFeedback(),
            onCheckForUpdates,
            onDismissUpdateError: () => {},
            antigravityKeyView: null,
            claudeKeyView: null,
            reconnecting: false,
            listVisible: true,
            searchActive: false,
            findInThreadId: null,
            threadActions: {},
            onRegisterFlip: () => {},
            onFindInThread: () => {},
            onPeekThread: () => {},
            onOpenQuickSwitcher: () => {},
            onOpenSettings,
            onClick: () => {},
          } as unknown as Parameters<typeof LeftSidebar>[0])}
        />
      ),
      host,
    );

    const desktopSettings = host.querySelector<HTMLButtonElement>(
      'button[data-focus-key="settings"][aria-label="Settings"]',
    );
    expect(desktopSettings).not.toBeNull();
    expect(host.querySelector('button[aria-label*="check for updates"]')).toBeNull();
    desktopSettings!.click();
    expect(onOpenSettings).toHaveBeenCalledWith(desktopSettings, true);

    const retryBtn = [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Retry",
    ) as HTMLButtonElement;
    retryBtn.click();
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);

    setManualChecking(true);
    setUpdateFeedback({ kind: "checking" });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't check for updates",
    );
    expect(
      (
        [...host.querySelectorAll("button")].find(
          (b) => b.textContent?.trim() === "Retry",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    setManualChecking(false);
    setUpdateFeedback({ kind: "up-to-date" });
    const floatingStatus = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(floatingStatus?.dataset.sidebarUpdateStatus).toBe("up-to-date");
    expect(floatingStatus?.dataset.floating).toBe("true");
    expect(floatingStatus?.querySelector('[role="status"]')?.textContent).toContain("Up to date");

    const desktopAside = host.querySelector("aside")!;
    expect(desktopAside.getAttribute("role")).toBeNull();
    expect(desktopAside.getAttribute("aria-modal")).toBeNull();

    setIsMobile(true);
    expect(desktopAside.getAttribute("role")).toBe("dialog");
    expect(desktopAside.getAttribute("aria-modal")).toBe("true");
    const mobileSettings = host.querySelector<HTMLButtonElement>(
      'button[data-focus-key="settings"][aria-label="Settings"]',
    );
    expect(mobileSettings).not.toBeNull();
    expect(host.querySelector('button[aria-label*="check for updates"]')).toBeNull();

    expect(host.querySelector("[data-draft-active]")).toBeNull();
    setHasContent(true);
    expect(host.querySelector("[data-draft-active]")).not.toBeNull();
    expect(host.querySelector('button[aria-label="New thread, draft in progress"]')).not.toBeNull();
    setNewThreadOpen(true);
    expect(host.querySelector("[data-draft-active]")).toBeNull();
    setNewThreadOpen(false);
    expect(host.querySelector("[data-draft-active]")).not.toBeNull();
  });
});
