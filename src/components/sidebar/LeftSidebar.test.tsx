import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppUpdatesStore } from "../../lib/platform/appUpdates";
import { createFleetUpdates } from "../../lib/daemon/fleetUpdates";
import type { ManualCheckFeedback } from "../../lib/platform/appUpdateState";
import { makeThread } from "../../test/builders";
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

function createLeftSidebarProps(
  overrides: {
    isMobile?: () => boolean;
    leftSidebarOpen?: () => boolean;
    leftSidebarVisible?: () => boolean;
    leftSidebarPresent?: () => boolean;
    paneScrollRef?: (el: HTMLDivElement) => void;
    newThreadOpen?: () => boolean;
    hasContent?: () => boolean;
    manualChecking?: () => boolean;
    updateFeedback?: () => ManualCheckFeedback;
    onCheckForUpdates?: () => void;
    onOpenSettings?: (el: HTMLElement, byKeyboard?: boolean) => void;
  } = {},
) {
  const emptyState = {
    folders: [],
    agentFolders: {},
    pinnedIds: [],
    unreadIds: [],
    sortMode: "attention",
  };
  return {
    layout: {
      refs: { aside: () => {}, paneScroll: overrides.paneScrollRef ?? (() => {}) },
      isMobile: overrides.isMobile ?? (() => false),
      leftSidebarOpen: overrides.leftSidebarOpen ?? (() => true),
      leftSidebarVisible: overrides.leftSidebarVisible ?? (() => true),
      leftSidebarPresent: overrides.leftSidebarPresent ?? (() => true),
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
        multiHostActive: () => false,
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
      newThreadOpen: overrides.newThreadOpen ?? (() => false),
      hasContent: overrides.hasContent ?? (() => false),
      creatingThreadIds: () => new Set(),
      pendingThreadIds: () => new Set(),
      effectiveSidebarState: () => emptyState,
    },
    usage: {
      reports: () => [],
      primaryReports: () => [],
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
      remoteHostUpdate: () => false,
      hostManifest: () => null,
      nativeUpdateStatus: () => null,
      nativeVersion: () => null,
      nativeBusy: () => false,
      nativeError: () => null,
      manualChecking: overrides.manualChecking ?? (() => false),
      reload: async () => {},
      checkNow: async () => {},
      relaunchApp: async () => {},
      installNativeUpdate: async () => {},
      dismiss: () => {},
    },
    get updateFeedback() {
      return overrides.updateFeedback?.() ?? { kind: "idle" };
    },
    onCheckForUpdates: overrides.onCheckForUpdates ?? (() => {}),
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
    onOpenSettings: overrides.onOpenSettings ?? (() => {}),
    onClick: () => {},
  } as unknown as Parameters<typeof LeftSidebar>[0];
}

describe("LeftSidebar", () => {
  it("keeps focus in the sidebar after the last thread is removed", async () => {
    const props = createLeftSidebarProps();
    const node = { thread: makeThread("only"), effectiveStatus: "idle" };
    const [nodes, setNodes] = createSignal([node]);
    Object.assign(props.navigation, {
      displayedSections: () => ({ pinned: [], folders: [], inbox: nodes() }),
      sidebarNodeMap: () => new Map(nodes().map((item) => [item.thread.id, item])),
    });
    dispose = render(() => <LeftSidebar {...props} />, host);
    host.querySelector<HTMLElement>("[data-thread-row] button")!.focus();
    setNodes([]);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(host.querySelector('[data-focus-key="settings"]')),
    );
  });

  it("waits for the drawer to release the keyboard before moving to the opened thread", async () => {
    const props = createLeftSidebarProps({ isMobile: () => true });
    const thread = makeThread("t1");
    const node = { thread, effectiveStatus: "idle" };
    let release!: () => void;
    Object.assign(props.navigation, {
      displayedSections: () => ({ pinned: [], folders: [], inbox: [node] }),
    });
    Object.assign(props.layout, {
      runWhenMainInteractive: (run: () => void) => {
        release = run;
      },
    });
    dispose = render(() => <LeftSidebar {...props} />, host);
    const main = document.createElement("main");
    main.id = "main-content";
    main.tabIndex = -1;
    host.append(main);
    const row = host.querySelector<HTMLButtonElement>("[data-thread-row] button")!;
    row.focus();
    row.click();
    flushSync();
    expect(document.activeElement).toBe(row);
    row.blur();
    release();
    await vi.waitFor(() => expect(document.activeElement).toBe(main));
  });

  it("tracks the connected peer offer on the Settings gear and keeps fleet actions out of the sidebar", async () => {
    const props = createLeftSidebarProps();
    const [online, setOnline] = createSignal(true);
    const client = {
      invokePluginRpc: vi.fn(async () => ({
        ownerKind: "npm",
        canSelfUpdate: false,
        currentVersion: "0.6.0",
        latestVersion: "0.7.0",
        pending: null,
        work: null,
      })),
      observePluginRpc: vi.fn(),
      subscribeConnectionStatus: vi.fn(),
    };
    dispose = render(() => {
      const fleet = createFleetUpdates({
        hosts: () => (online() ? [{ serverId: "peer", client }] : []),
        primaryHostId: () => "primary",
        registeredPeers: () => ["peer"],
      });
      const appUpdates = createAppUpdatesStore({
        current: { appVersion: "0.6.0", bundleId: "current", builtAt: "today", minNativeApi: 1 },
        shell: null,
        autoCheck: false,
        hostname: "studio.local",
        fleet,
      });
      return <LeftSidebar {...props} appUpdates={appUpdates} />;
    }, host);
    const dot = () => host.querySelector('[data-focus-key="settings"] [data-status-dot]');
    await vi.waitFor(() => expect(dot()).not.toBeNull());
    expect(host.querySelector("[data-sidebar-update]")).toBeNull();
    expect(client.invokePluginRpc).toHaveBeenCalledExactlyOnceWith("ren-host-update", "status", {});
    setOnline(false);
    flushSync();
    expect(dot()).toBeNull();
  });

  it("announces a remote host update on Settings without showing a sidebar action", () => {
    const props = createLeftSidebarProps();
    const [available, setAvailable] = createSignal(false);
    Object.assign(props.appUpdates, { remoteHostUpdate: available });
    dispose = render(() => <LeftSidebar {...props} />, host);
    const settings = host.querySelector<HTMLButtonElement>('[data-focus-key="settings"]')!;
    settings.focus();
    setAvailable(true);
    flushSync();
    expect(settings.getAttribute("aria-description")).toBeTruthy();
    expect(host.querySelector("[data-sidebar-update]")).toBeNull();
    expect(document.activeElement).toBe(settings);
    setAvailable(false);
    flushSync();
    expect(settings.hasAttribute("aria-description")).toBe(false);
  });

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

    dispose = render(
      () => (
        <LeftSidebar
          {...createLeftSidebarProps({
            isMobile,
            newThreadOpen,
            hasContent,
            manualChecking,
            updateFeedback,
            onCheckForUpdates,
            onOpenSettings,
          })}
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
    flushSync();
    expect(onOpenSettings).toHaveBeenCalledWith(desktopSettings, true);

    const retryBtn = [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Retry",
    ) as HTMLButtonElement;
    retryBtn.click();
    flushSync();
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);

    setManualChecking(true);
    setUpdateFeedback({ kind: "checking" });
    flushSync();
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
    flushSync();
    const floatingStatus = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(floatingStatus?.dataset.sidebarUpdateStatus).toBe("up-to-date");
    expect(floatingStatus?.dataset.floating).toBe("true");
    expect(floatingStatus?.querySelector('[role="status"]')?.textContent).toContain("Up to date");

    const desktopAside = host.querySelector("aside")!;
    expect(desktopAside.getAttribute("role")).toBeNull();
    expect(desktopAside.getAttribute("aria-modal")).toBeNull();

    setIsMobile(true);
    flushSync();
    expect(desktopAside.getAttribute("role")).toBe("dialog");
    expect(desktopAside.getAttribute("aria-modal")).toBe("true");
    const mobileSettings = host.querySelector<HTMLButtonElement>(
      'button[data-focus-key="settings"][aria-label="Settings"]',
    );
    expect(mobileSettings).not.toBeNull();
    expect(host.querySelector('button[aria-label*="check for updates"]')).toBeNull();

    expect(host.querySelector("[data-draft-active]")).toBeNull();
    setHasContent(true);
    flushSync();
    expect(host.querySelector("[data-draft-active]")).not.toBeNull();
    expect(host.querySelector('button[aria-label="New thread, draft in progress"]')).not.toBeNull();
    setNewThreadOpen(true);
    flushSync();
    expect(host.querySelector("[data-draft-active]")).toBeNull();
    setNewThreadOpen(false);
    flushSync();
    expect(host.querySelector("[data-draft-active]")).not.toBeNull();
  });

  it("attaches and disposes paneScroll scroll-fade observers strictly with leftSidebarPresent", async () => {
    const [leftSidebarPresent, setLeftSidebarPresent] = createSignal(false);
    const [leftSidebarVisible, setLeftSidebarVisible] = createSignal(false);
    const frameCallbacks = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    let scheduledFrames = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      scheduledFrames += 1;
      const id = nextFrameId++;
      frameCallbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frameCallbacks.delete(id);
    });
    const flushFrames = () => {
      const pending = [...frameCallbacks.values()];
      frameCallbacks.clear();
      for (const cb of pending) cb(0);
    };

    const observedTargets = new Set<Node>();
    let observeCalls = 0;
    const NativeMutationObserver = globalThis.MutationObserver;
    class TrackingMutationObserver {
      private inner: MutationObserver;
      private targets = new Set<Node>();
      constructor(cb: MutationCallback) {
        this.inner = new NativeMutationObserver(cb);
      }
      observe(target: Node, options?: MutationObserverInit) {
        observeCalls += 1;
        this.targets.add(target);
        observedTargets.add(target);
        this.inner.observe(target, options);
      }
      disconnect() {
        for (const target of this.targets) observedTargets.delete(target);
        this.targets.clear();
        this.inner.disconnect();
      }
      takeRecords() {
        return this.inner.takeRecords();
      }
    }
    vi.stubGlobal("MutationObserver", TrackingMutationObserver);

    let paneScrollEl: HTMLDivElement | undefined;

    dispose = render(
      () => (
        <LeftSidebar
          {...createLeftSidebarProps({
            isMobile: () => true,
            leftSidebarOpen: leftSidebarVisible,
            leftSidebarVisible,
            leftSidebarPresent,
            paneScrollRef: (el) => {
              paneScrollEl = el;
            },
          })}
        />
      ),
      host,
    );

    expect(paneScrollEl).toBeDefined();
    Object.defineProperties(paneScrollEl!, {
      scrollHeight: { value: 600, configurable: true },
      clientHeight: { value: 200, configurable: true },
      scrollTop: { value: 0, writable: true, configurable: true },
    });

    flushFrames();
    expect(observedTargets.has(paneScrollEl!)).toBe(false);
    expect(paneScrollEl!.hasAttribute("data-scroll-fade")).toBe(false);

    const framesBeforeHiddenMutation = scheduledFrames;
    const probeNode = document.createElement("span");
    paneScrollEl!.append(probeNode);
    await Promise.resolve();
    expect(scheduledFrames).toBe(framesBeforeHiddenMutation);
    expect(paneScrollEl!.hasAttribute("data-scroll-fade")).toBe(false);

    setLeftSidebarVisible(true);
    setLeftSidebarPresent(true);
    flushSync();
    expect(observedTargets.has(paneScrollEl!)).toBe(true);
    flushFrames();
    expect(paneScrollEl!.getAttribute("data-scroll-fade")).toBe("y");

    const framesBeforeOpenMutation = scheduledFrames;
    probeNode.textContent = "updated";
    await Promise.resolve();
    expect(scheduledFrames).toBeGreaterThan(framesBeforeOpenMutation);
    flushFrames();

    setLeftSidebarVisible(false);
    setLeftSidebarPresent(false);
    flushSync();
    expect(observedTargets.has(paneScrollEl!)).toBe(false);
    expect(paneScrollEl!.hasAttribute("data-scroll-fade")).toBe(false);

    const framesAfterHide = scheduledFrames;
    probeNode.textContent = "updated while hidden";
    await Promise.resolve();
    expect(scheduledFrames).toBe(framesAfterHide);
    expect(paneScrollEl!.hasAttribute("data-scroll-fade")).toBe(false);

    const observesBeforeReopen = observeCalls;
    setLeftSidebarVisible(true);
    setLeftSidebarPresent(true);
    flushSync();
    expect(observeCalls).toBe(observesBeforeReopen + 1);
    expect(observedTargets.has(paneScrollEl!)).toBe(true);
    flushFrames();
    expect(paneScrollEl!.getAttribute("data-scroll-fade")).toBe("y");
  });
});
