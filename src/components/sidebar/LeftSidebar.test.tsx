import { ShellContext, type ShellRuntime } from "../../lib/shell/shellContext";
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

function createSidebarShell(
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
    onOpenSettings?: ShellRuntime["settings"]["openSettings"];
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
    workspace: {
      navigation: {
        displayedSections: () => ({ pinned: [], folders: [], inbox: [] }),
        sidebarNodeMap: () => new Map(),
        openNewThread: () => {},
        selectThread: () => {},
      },
      newThread: {
        newThreadOpen: overrides.newThreadOpen ?? (() => false),
        hasContent: overrides.hasContent ?? (() => false),
        creatingThreadIds: () => new Set(),
        pendingThreadIds: () => new Set(),
        effectiveSidebarState: () => emptyState,
      },

      locationGit: { changesView: () => null },
      peek: { peek: () => {} },
      threadActions: {},
      registerSidebarFlip: () => {},
      readyThreadId: () => undefined,
    },
    core: {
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
      apiKeys: { antigravity: { view: () => null }, claude: { view: () => null } },
    },
    updates: {
      appUpdates: {
        current: { bundleId: "abc", builtAt: "" },
        shell: null,
        notice: () => null,
        latestVersion: () => null,
        remoteHostUpdate: () => false,
        hostUpdate: () => null,
        nativeAvailableVersion: () => null,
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

      manualUpdateCheck: {
        feedback: overrides.updateFeedback ?? (() => ({ kind: "idle" })),
        dismissError: () => {},
      },
      checkForUpdates: overrides.onCheckForUpdates ?? (() => {}),
      postUpdateNotes: () => null,
    },
    settings: { open: () => false, openSettings: overrides.onOpenSettings },
    boot: { hasBooted: () => true },
    notices: { reconnecting: () => false, connection: { value: () => null } },
    overlays: { quickSwitcherOpen: () => false, whatsNewOpen: () => false },
    threadDialogs: { terminals: { isOpen: () => false } },
    findInThread: () => {},
    openQuickSwitcher: () => {},
    onContentClick: () => {},
  } as unknown as ShellRuntime;
}

describe("LeftSidebar", () => {
  it("keeps focus in the sidebar after the last thread is removed", async () => {
    const shell = createSidebarShell();
    const node = { thread: makeThread("only"), effectiveStatus: "idle" };
    const [nodes, setNodes] = createSignal([node]);
    Object.assign(shell.workspace.navigation, {
      displayedSections: () => ({ pinned: [], folders: [], inbox: nodes() }),
      sidebarNodeMap: () => new Map(nodes().map((item) => [item.thread.id, item])),
    });
    dispose = render(
      () => (
        <ShellContext value={shell}>
          <LeftSidebar />
        </ShellContext>
      ),
      host,
    );
    host.querySelector<HTMLElement>("[data-thread-row] button")!.focus();
    setNodes([]);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(host.querySelector('[data-focus-key="settings"]')),
    );
  });

  it("waits for the drawer to release the keyboard before moving to the opened thread", async () => {
    const shell = createSidebarShell({ isMobile: () => true });
    const thread = makeThread("t1");
    const node = { thread, effectiveStatus: "idle" };
    let release!: () => void;
    Object.assign(shell.workspace.navigation, {
      displayedSections: () => ({ pinned: [], folders: [], inbox: [node] }),
    });
    Object.assign(shell.layout, {
      runWhenMainInteractive: (run: () => void) => {
        release = run;
      },
    });
    dispose = render(
      () => (
        <ShellContext value={shell}>
          <LeftSidebar />
        </ShellContext>
      ),
      host,
    );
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
    const shell = createSidebarShell();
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
      return (
        <ShellContext value={{ ...shell, updates: { ...shell.updates, appUpdates } }}>
          <LeftSidebar />
        </ShellContext>
      );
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
    const shell = createSidebarShell();
    const [available, setAvailable] = createSignal(false);
    Object.assign(shell.updates.appUpdates, { remoteHostUpdate: available });
    dispose = render(
      () => (
        <ShellContext value={shell}>
          <LeftSidebar />
        </ShellContext>
      ),
      host,
    );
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

  it("renders Settings in the footer on both desktop and mobile without a version button and shows the draft dot on mobile NewThreadButton only for background drafts", async () => {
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
        <ShellContext
          value={createSidebarShell({
            isMobile,
            newThreadOpen,
            hasContent,
            manualChecking,
            updateFeedback,
            onCheckForUpdates,
            onOpenSettings,
          })}
        >
          <LeftSidebar />
        </ShellContext>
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
    expect(onOpenSettings).toHaveBeenCalledWith(null, desktopSettings, undefined, true);

    const retryBtn = await vi.waitFor(() => {
      const btn = [...host.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Retry",
      );
      expect(btn).toBeTruthy();
      return btn!;
    });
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
        <ShellContext
          value={createSidebarShell({
            isMobile: () => true,
            leftSidebarOpen: leftSidebarVisible,
            leftSidebarVisible,
            leftSidebarPresent,
            paneScrollRef: (el) => {
              paneScrollEl = el;
            },
          })}
        >
          <LeftSidebar />
        </ShellContext>
      ),
      host,
    );

    expect(paneScrollEl).toBeDefined();
    const scrollFrameEl = paneScrollEl!.parentElement as HTMLElement;
    expect(scrollFrameEl).not.toBeNull();
    expect(scrollFrameEl).not.toBe(host.querySelector("aside"));
    Object.defineProperties(paneScrollEl!, {
      scrollHeight: { value: 600, configurable: true },
      clientHeight: { value: 200, configurable: true },
      scrollTop: { value: 0, writable: true, configurable: true },
    });

    const expectScrollerUnmasked = () => {
      expect(paneScrollEl!.hasAttribute("data-scroll-fade")).toBe(false);
      expect(paneScrollEl!.style.getPropertyValue("mask-image")).toBe("");
      expect(paneScrollEl!.style.getPropertyValue("-webkit-mask-image")).toBe("");
    };

    flushFrames();
    expect(observedTargets.has(paneScrollEl!)).toBe(false);
    expect(scrollFrameEl.hasAttribute("data-scroll-fade")).toBe(false);
    expectScrollerUnmasked();

    const framesBeforeHiddenMutation = scheduledFrames;
    const probeNode = document.createElement("span");
    paneScrollEl!.append(probeNode);
    await Promise.resolve();
    expect(scheduledFrames).toBe(framesBeforeHiddenMutation);
    expect(scrollFrameEl.hasAttribute("data-scroll-fade")).toBe(false);
    expectScrollerUnmasked();

    setLeftSidebarVisible(true);
    setLeftSidebarPresent(true);
    flushSync();
    expect(observedTargets.has(paneScrollEl!)).toBe(true);
    flushFrames();
    expect(scrollFrameEl.getAttribute("data-scroll-fade")).toBe("y");
    expect(scrollFrameEl.style.getPropertyValue("mask-image")).toBeTruthy();
    expect(scrollFrameEl.style.getPropertyValue("-webkit-mask-image")).toBe(
      scrollFrameEl.style.getPropertyValue("mask-image"),
    );
    expectScrollerUnmasked();

    const framesBeforeOpenMutation = scheduledFrames;
    probeNode.textContent = "updated";
    await Promise.resolve();
    expect(scheduledFrames).toBeGreaterThan(framesBeforeOpenMutation);
    flushFrames();
    expectScrollerUnmasked();

    setLeftSidebarVisible(false);
    setLeftSidebarPresent(false);
    flushSync();
    expect(observedTargets.has(paneScrollEl!)).toBe(false);
    expect(scrollFrameEl.hasAttribute("data-scroll-fade")).toBe(false);
    expect(scrollFrameEl.style.getPropertyValue("mask-image")).toBe("");
    expect(scrollFrameEl.style.getPropertyValue("-webkit-mask-image")).toBe("");
    expectScrollerUnmasked();

    const framesAfterHide = scheduledFrames;
    probeNode.textContent = "updated while hidden";
    await Promise.resolve();
    expect(scheduledFrames).toBe(framesAfterHide);
    expect(scrollFrameEl.hasAttribute("data-scroll-fade")).toBe(false);
    expectScrollerUnmasked();

    const observesBeforeReopen = observeCalls;
    setLeftSidebarVisible(true);
    setLeftSidebarPresent(true);
    flushSync();
    expect(observeCalls).toBe(observesBeforeReopen + 1);
    expect(observedTargets.has(paneScrollEl!)).toBe(true);
    flushFrames();
    expect(scrollFrameEl.getAttribute("data-scroll-fade")).toBe("y");
    expect(scrollFrameEl.style.getPropertyValue("mask-image")).toBeTruthy();
    expectScrollerUnmasked();
  });
});
