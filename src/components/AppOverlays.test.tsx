import { createRoot, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { actionFailure, clearActionFailures, reportActionFailure } from "../lib/actionFailure";
import { initI18n } from "../lib/i18n/runtime";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import { PRESENCE_EXIT_MS } from "../lib/motion/presence";
import type { ReleaseMetadata } from "../lib/platform/changelog";
import { registerGlobalNoticeClearanceTarget } from "../lib/interaction/noticeClearance";
import {
  createAppNotices,
  createGlobalNoticeClearance,
  RECONNECT_RETRY_DELAY_MS,
  type OfflineHostNotice,
} from "../lib/shell/appNotices";
import {
  bindContextMenus,
  provideContextMenu,
  takePendingContextMenu,
} from "../lib/interaction/contextMenu";
import { clearNameRequest, requestName } from "../lib/interaction/namePrompt";
import { attachOverlay } from "../lib/interaction/overlay";
import { createAppOverlayStore } from "../lib/shell/appOverlays";
import { RECONNECT_NOTICE_DELAY_MS } from "../lib/pending";
import * as quickSwitcher from "../lib/shell/quickSwitcher";
import { createTopOverlayStack } from "../lib/timeline/timelineEffects";
import { stubMatchMedia } from "../test/domStubs";
import { fakeDaemon } from "../test/fakeDaemon";
import { ShellContext, type ShellRuntime } from "../lib/shell/shellContext";
import { AppOverlays } from "./AppOverlays";

let dispose: (() => void) | null = null;
const rootDisposers: (() => void)[] = [];

beforeAll(async () => {
  await initI18n();
});

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  while (rootDisposers.length) rootDisposers.pop()!();
  clearActionFailures();
  clearNameRequest();
  takePendingContextMenu();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createOwned<T>(build: () => T): T {
  return createRoot((stop) => {
    rootDisposers.push(stop);
    return build();
  });
}

function createTestContext(
  opts: {
    sections?: () => { pinned: never[]; folders: never[]; inbox: never[] };
    hasGit?: () => boolean;
    overlays?: ReturnType<typeof createAppOverlayStore>;
    notices?: ReturnType<typeof createAppNotices>;
    inlineNotice?: () => "connection" | "offline" | null;
    hasModal?: () => boolean;
    suppressQuietConnection?: () => boolean;
    leftSidebarOpen?: () => boolean;
    rightSidebarSlot?: () => boolean;
    isMobile?: () => boolean;
    mobileLeftSidebarOpen?: () => boolean;
    aside?: () => HTMLElement | undefined;
    topBar?: () => { start: boolean; title: boolean; end: boolean } | null;
    noticeBelowBar?: () => boolean;
    stageSearchOpen?: () => boolean;
    stageHasStatusNotice?: () => boolean;
    onOpenHosts?: (opener: HTMLElement) => void;
    whatsNew?: ReleaseMetadata | null;
    onOpenWhatsNew?: (returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  } = {},
) {
  const overlays = opts.overlays ?? createAppOverlayStore();
  overlays.removeSplash();
  flush();
  const emptyCatalog = buildNewThreadCatalog([], [], []);
  const daemon = fakeDaemon({ connState: () => "connected" });
  const notices =
    opts.notices ??
    createOwned(() =>
      createAppNotices({
        hasBooted: () => true,
        connState: () => "connected",
        error: () => null,
        connect: () => {},
        reload: () => {},
        offlineNotice: () => null,
        timelineNotice: () => false,
        actionFailure,
      }),
    );
  const topOverlays = createOwned(() => createTopOverlayStack());

  return {
    core: {
      daemon: daemon as never,
      sidebar: { expandFolder: () => {} } as never,
      harnessCatalog: { catalog: () => [], refresh: () => {} } as never,
      usage: { primaryReports: () => [], refreshAll: async () => {} } as never,
      apiKeys: {} as never,
      skillCache: {} as never,
    } as never,
    workspace: {
      navigation: {
        sidebarSections: opts.sections ?? (() => ({ pinned: [], folders: [], inbox: [] })),
        routeThreadId: () => null,
        selectThread: () => {},
        openLocation: () => {},
        openNewThread: () => {},
        nextAttentionThreadId: () => null,
        isSelectable: () => true,
      } as never,
      newThread: {
        effectiveSidebarState: () => DEFAULT_SIDEBAR_STATE,
        primaryCatalog: () => emptyCatalog,
        newThreadOpen: () => false,
        focusComposer: () => {},
        pendingThreadIds: () => new Set<string>(),
      } as never,
      locationGit: {
        draft: () => null,
        hasGit: opts.hasGit ?? (() => false),
        location: () => null,
        host: () => null,
        changesView: () => null,
        changesMotion: () => undefined,
        locationDiff: {
          mode: () => "working",
          files: () => [],
          branch: () => null,
          baseBranch: () => null,
          hostId: () => null,
          offline: () => false,
          settled: () => true,
          selectedPath: () => null,
          selectFile: () => {},
          setMode: () => {},
          loading: () => false,
          error: () => null,
          refresh: () => {},
        } as never,
        gitHistory: {
          commits: () => [],
          selectedSha: () => null,
          selectedCommit: () => null,
          files: () => [],
          selectedPath: () => null,
          loading: () => false,
          error: () => null,
          selectCommit: () => {},
          selectFile: () => {},
          refresh: () => {},
        } as never,
        changesReturnFocus: () => null,
        setChangesView: () => {},
        closeChanges: () => {},
        openGit: () => {},
      } as never,
      attention: { markThreadRead: () => {} } as never,
      peek: {
        open: () => false,
        entry: () => null,
        previousEntry: () => null,
        threadId: () => null,
        presentedTargetId: () => null,
        openedByKeyboard: () => false,
        depth: () => 0,
        previousThreadId: () => null,
        promoting: () => false,
        exitVariant: () => "dismiss",
        restoreFocus: () => true,
        returnFocusEl: () => null,
        setPanel: () => {},
        setTimeline: () => {},
        setReadyThreadId: () => {},
        back: () => {},
        close: () => {},
        peek: () => {},
        peekHarness: () => {},
      } as never,
      peekScope: {
        catalog: () => [],
        alternateAccounts: () => [],
        hostInfo: () => null,
        hostId: () => null,
        offlineNotice: () => null,
        offlineBusy: () => false,
        offlineConnecting: () => false,
      } as never,
      threadLookup: {
        get: () => null,
        byId: () => null,
        request: () => {},
      } as never,
      harnessSubagents: {
        forThread: () => [],
        subscription: () => null,
        switcherHydratedSubagents: () => new Map(),
        setAllThreadsRequired: () => {},
        recover: () => {},
        onTimeline: () => {},
      } as never,
      threadActivity: { bgItems: () => [] } as never,
      rightSidebar: { remote: () => false } as never,
      worktreeSetup: undefined as never,
      worktreeName: () => null,
      worktreeHostId: () => null,
      threadScope: { hostId: () => null, catalog: () => [] } as never,
      readyThread: () => null,
      selectedThread: () => null,
      presentedId: () => null,
    } as never,
    layout: {
      isMobile: opts.isMobile ?? (() => false),
      mobileLeftSidebarOpen: opts.mobileLeftSidebarOpen ?? (() => false),
      aside: opts.aside ?? (() => undefined),
      leftSidebarOpen: opts.leftSidebarOpen ?? (() => false),
      rightSidebarSlot: opts.rightSidebarSlot ?? (() => false),
      main: () => undefined,
      rightAside: () => undefined,
      revealFolder: () => {},
      toggleLeftSidebar: () => {},
      toggleRightSidebar: () => {},
      rightSidebarAvailable: () => false,
      refs: { globalNotices: () => {} },
    } as never,
    threadDialogs: {
      terminals: {
        isOpen: () => false,
        activeId: () => null,
        quickCreateScope: () => null,
        list: () => [],
        groups: () => ({ local: [], other: [] }),
        summarizeLocation: () => null,
      },
      terminalMotion: () => undefined,
      pendingSignIn: () => null,
      retrySignIn: () => {},
      terminalReturnFocus: () => null,
      closeTerminal: () => {},
      openTerminal: () => {},
      startSignIn: () => {},
    } as never,
    settings: {
      open: () => false,
      motion: () => undefined,
      tab: () => "general",
      setTab: () => {},
      close: () => {},
      returnFocus: () => null,
      restoreFocus: () => true,
      guard: () => true,
      completeDiscard: () => {},
      harnessCatalog: () => [],
      alternateAccounts: () => [],
      hosts: {
        hosts: () => [],
        primaryHost: () => null,
        loaded: () => true,
      } as never,
      hostScope: () => null,
      scope: {
        offlineNotice: () => null,
        offlineBusy: () => false,
        offlineConnecting: () => false,
      } as never,
      primaryClient: () => null,
      entryPage: () => null,
      clearEntryPage: () => {},
      projectDefaults: {} as never,
      client: () => null,
      connected: () => true,
      registerCloseGuard: () => () => {},
      openSettings: () => {},
      schedulesForHost: () => ({}) as never,
      profiles: {} as never,
    } as never,
    overlays,
    notices,
    inlineNotice: opts.inlineNotice ?? (() => null),
    hasModal: opts.hasModal ?? (() => false),
    suppressQuietConnection: opts.suppressQuietConnection ?? (() => false),
    topOverlays,
    noticeBelowBar: opts.noticeBelowBar ?? (() => false),
    stageSearchOpen: opts.stageSearchOpen ?? (() => false),
    stageHasStatusNotice: opts.stageHasStatusNotice ?? (() => false),
    onOpenHosts: opts.onOpenHosts ?? (() => {}),
    topBar: opts.topBar ?? (() => null),
    summarizeThread: () => ({}) as never,
    onOpenPeekedThread: () => {},
    updates: {
      appUpdates: {} as never,
      checkForUpdates: () => {},
      showUpdateInSidebar: () => {},
      openWhatsNew: opts.onOpenWhatsNew ?? (() => {}),
      markWhatsNewViewed: () => {},
      whatsNewReturnFocus: overlays.whatsNewReturnFocus,
    } as never,
    whatsNew: opts.whatsNew ?? null,
    boot: {
      phase: () => "ready",
      splashError: () => ({ title: null, command: null, hint: null }),
    } as never,
    onContentClick: () => {},
  } as unknown as ShellRuntime;
}

describe("AppOverlays", () => {
  it("skips building Quick Switcher items while closed and rebuilds once opened", async () => {
    const buildSpy = vi.spyOn(quickSwitcher, "buildQuickSwitcherItems");
    const [sections, setSections] = createSignal({ pinned: [], folders: [], inbox: [] });
    const [hasGit, setHasGit] = createSignal(false);
    const overlays = createAppOverlayStore();
    const appContext = createTestContext({ sections, hasGit, overlays });

    dispose = render(
      () => (
        <ShellContext value={appContext}>
          <AppOverlays />
        </ShellContext>
      ),
      document.body,
    );

    expect(buildSpy).not.toHaveBeenCalled();

    setSections({ pinned: [], folders: [], inbox: [] });
    setHasGit(true);
    flush();
    expect(buildSpy).not.toHaveBeenCalled();

    overlays.setQuickSwitcherOpen(true);
    await vi.waitFor(() => expect(buildSpy).toHaveBeenCalledTimes(1));

    setHasGit(false);
    flush();
    expect(buildSpy).toHaveBeenCalledTimes(2);

    overlays.setQuickSwitcherOpen(false);
    setSections({ pinned: [], folders: [], inbox: [] });
    setHasGit(true);
    flush();
    expect(buildSpy).toHaveBeenCalledTimes(2);
  });

  it("wires Quick Switcher What's new action to WhatsNewDialog with keyboard motion and omits it when whatsNew is null", async () => {
    const overlays = createAppOverlayStore();
    const onOpenWhatsNew = vi.fn((returnFocusEl?: HTMLElement | null, byKeyboard = false) => {
      overlays.openWhatsNew(returnFocusEl ?? null, byKeyboard);
    });
    const whatsNewMeta: ReleaseMetadata = {
      version: "0.3.0",
      date: "2026-12-25",
      itemCount: 1,
      sourceDigest: "digest-030",
    };

    const withNews = createTestContext({ overlays, whatsNew: whatsNewMeta, onOpenWhatsNew });
    dispose = render(
      () => (
        <ShellContext value={withNews}>
          <AppOverlays />
        </ShellContext>
      ),
      document.body,
    );

    overlays.setQuickSwitcherOpen(true);
    flush();
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(input).not.toBeNull();
    input.value = "changelog";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("What's new"),
    );
    expect(option).toBeDefined();

    const activeInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(activeInput.value).toBe("changelog");
    activeInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flush();
    expect(overlays.quickSwitcherOpen()).toBe(false);
    expect(onOpenWhatsNew).toHaveBeenCalledWith(null, true);
    expect(overlays.whatsNewOpen()).toBe(true);
    expect(overlays.whatsNewByKeyboard()).toBe(true);
    const whatsNewDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="What\'s new"]',
    );
    expect(whatsNewDialog).not.toBeNull();
    expect(whatsNewDialog!.dataset.motion).toBe("none");

    dispose();
    dispose = null;
    document.body.replaceChildren();
    overlays.closeWhatsNew();

    const withoutNews = createTestContext({ overlays, whatsNew: null });
    dispose = render(
      () => (
        <ShellContext value={withoutNews}>
          <AppOverlays />
        </ShellContext>
      ),
      document.body,
    );
    overlays.setQuickSwitcherOpen(true);
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    const nullOptions = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (el) => el.textContent,
    );
    expect(nullOptions.some((text) => text?.includes("What's new"))).toBe(false);
  });

  it("renders brief portaled FloatingNotice feedback for copiedNotice and tracks visualDialog restoreFocus", async () => {
    vi.useFakeTimers();
    const overlays = createAppOverlayStore();
    try {
      const context = createTestContext({ overlays });
      dispose = render(
        () => (
          <ShellContext value={context}>
            <AppOverlays />
          </ShellContext>
        ),
        document.body,
      );

      overlays.openVisualDialog({ title: "Visual", path: "/v/a.html", threadId: "t1" });
      flush();
      expect(overlays.visualDialogRestoreFocus()).toBe(true);
      overlays.closeVisualDialog({ restoreFocus: false });
      flush();
      expect(overlays.visualDialog()).toBeNull();
      expect(overlays.visualDialogRestoreFocus()).toBe(false);

      overlays.showCopiedNotice("Copied", 1500);
      flush();
      const notice = document.querySelector<HTMLElement>('[role="status"][data-floating-notice]');
      expect(notice?.textContent?.trim()).toBe("Copied");

      overlays.showCopiedNotice("Branch copied", 1500);
      flush();
      expect(notice?.isConnected).toBe(true);
      expect(notice?.textContent?.trim()).toBe("Branch copied");

      await vi.advanceTimersByTimeAsync(1500);
      expect(overlays.copiedNotice()).toBeNull();
      await vi.advanceTimersByTimeAsync(300);
      expect(document.querySelector('[role="status"][data-floating-notice]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders one global top-layer notice slot above backdrops for connection, offline, failure, and copy", async () => {
    vi.useFakeTimers();
    try {
      const overlays = createAppOverlayStore();
      const [connState, setConnState] = createSignal<"connected" | "reconnecting" | "error">(
        "connected",
      );
      const [offlineHost, setOfflineHost] = createSignal<OfflineHostNotice | null>(null);
      const [leftOpen, setLeftOpen] = createSignal(true);
      const [rightOpen, setRightOpen] = createSignal(true);
      const connect = vi.fn();
      const onOpenHosts = vi.fn();
      const notices = createOwned(() =>
        createAppNotices({
          hasBooted: () => true,
          connState,
          error: () => "Socket closed",
          connect,
          reload: () => {},
          offlineNotice: offlineHost,
          timelineNotice: () => false,
          actionFailure,
        }),
      );
      const context = createTestContext({
        overlays,
        notices,
        leftSidebarOpen: leftOpen,
        rightSidebarSlot: rightOpen,
        onOpenHosts,
      });
      dispose = render(
        () => (
          <ShellContext value={context}>
            <AppOverlays />
          </ShellContext>
        ),
        document.body,
      );

      setOfflineHost({ message: "mini is offline, retrying in 4s", busy: true, connecting: false });
      flush();
      const host = document.querySelector<HTMLElement>("[data-global-notices]")!;
      expect(host).not.toBeNull();
      expect(host.hasAttribute("data-left-open")).toBe(true);
      expect(host.hasAttribute("data-right-open")).toBe(true);

      const openHostsBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
        (btn) => btn.textContent?.trim() === "Open Hosts",
      )!;
      expect(openHostsBtn).toBeDefined();
      openHostsBtn.focus();
      setOfflineHost({ message: "mini is offline, retrying in 3s", busy: true, connecting: false });
      flush();
      expect(document.activeElement).toBe(openHostsBtn);
      openHostsBtn.click();
      expect(onOpenHosts).toHaveBeenCalledWith(openHostsBtn);

      overlays.showCopiedNotice("Copied", 1500);
      flush();
      expect(host.querySelectorAll("[data-floating-notice]")).toHaveLength(2);
      expect(host.querySelector("[data-transient-notice]")?.textContent?.trim()).toBe("Copied");

      setConnState("error");
      flush();
      await vi.advanceTimersByTimeAsync(PRESENCE_EXIT_MS);
      flush();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Socket closed");
      const retryBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
        (btn) => btn.textContent?.trim() === "Retry",
      )!;
      retryBtn.click();
      expect(connect).toHaveBeenCalledTimes(1);

      setConnState("connected");
      setOfflineHost(null);
      reportActionFailure("Couldn't copy");
      flush();
      await vi.advanceTimersByTimeAsync(PRESENCE_EXIT_MS);
      flush();
      const dismissBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss error"]',
      )!;
      expect(dismissBtn).not.toBeNull();
      dismissBtn.click();
      flush();
      expect(actionFailure()).toBeNull();

      setLeftOpen(false);
      setRightOpen(false);
      flush();
      expect(host.hasAttribute("data-left-open")).toBe(false);
      expect(host.hasAttribute("data-right-open")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps titleless mobile inline slot coordinates on modal open and suppresses quiet reconnect over empty Peek until actionable", async () => {
    vi.useFakeTimers();
    try {
      const [connState, setConnState] = createSignal<"connected" | "reconnecting" | "error">(
        "connected",
      );
      const [hasModal, setHasModal] = createSignal(false);
      const [suppressQuiet, setSuppressQuiet] = createSignal(false);
      const notices = createOwned(() =>
        createAppNotices({
          hasBooted: () => true,
          connState,
          error: () => "Socket closed",
          connect: () => {},
          reload: () => {},
          offlineNotice: () => null,
          timelineNotice: () => false,
          actionFailure,
        }),
      );
      const inlineNotice = () =>
        notices.connection.value()?.actions.length === 0 ? ("connection" as const) : null;
      const context = createTestContext({
        notices,
        inlineNotice,
        hasModal,
        suppressQuietConnection: suppressQuiet,
      });
      dispose = render(
        () => (
          <ShellContext value={context}>
            <AppOverlays />
          </ShellContext>
        ),
        document.body,
      );

      setConnState("reconnecting");
      flush();
      await vi.advanceTimersByTimeAsync(RECONNECT_NOTICE_DELAY_MS);
      flush();
      expect(document.querySelector("[data-global-notices]")).toBeNull();

      setHasModal(true);
      flush();
      const host = document.querySelector<HTMLElement>("[data-global-notices]")!;
      expect(host.hasAttribute("data-inline-slot")).toBe(true);
      expect(host.querySelector('[role="status"]')?.textContent).toContain("Reconnecting");

      setSuppressQuiet(true);
      flush();
      expect(document.querySelector("[data-global-notices]")).toBeNull();

      await vi.advanceTimersByTimeAsync(RECONNECT_RETRY_DELAY_MS - RECONNECT_NOTICE_DELAY_MS);
      flush();
      const actionableHost = document.querySelector<HTMLElement>("[data-global-notices]")!;
      expect(actionableHost.hasAttribute("data-inline-slot")).toBe(false);
      expect(actionableHost.textContent).toContain("Retry");
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates --global-notice-clear synchronously on mount, observes border-box for deferred rAF resize writes, and cleans up on hide", () => {
    const resizeCallbacks: (() => void)[] = [];
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          resizeCallbacks.push(cb);
        }
        observe(target: Element, options?: ResizeObserverOptions) {
          observe(target, options);
        }
        unobserve() {}
        disconnect() {
          disconnect();
        }
      },
    );
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextFrame++;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });

    const el = document.createElement("div");
    let height = 56;
    vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => ({
      height,
      width: 240,
      top: 0,
      bottom: height,
      left: 0,
      right: 240,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }));
    const drawerFrame = document.createElement("div");
    const dialogHost = document.createElement("div");
    document.body.append(el, drawerFrame, dialogHost);
    const stopDrawer = registerGlobalNoticeClearanceTarget(drawerFrame);
    let stopDialog: (() => void) | null = null;

    try {
      const [visible, setVisible] = createSignal(true);
      const bind = createOwned(() => createGlobalNoticeClearance(visible));
      bind(el);
      flush();

      expect(observe).toHaveBeenCalledWith(el, { box: "border-box" });
      expect(document.documentElement.style.getPropertyValue("--global-notice-clear")).toBe("");
      expect(drawerFrame.style.getPropertyValue("--global-notice-clear")).toBe("64px");

      stopDialog = registerGlobalNoticeClearanceTarget(dialogHost);
      expect(dialogHost.style.getPropertyValue("--global-notice-clear")).toBe("64px");

      height = 88;
      for (const cb of resizeCallbacks) cb();
      expect(drawerFrame.style.getPropertyValue("--global-notice-clear")).toBe("64px");
      expect(dialogHost.style.getPropertyValue("--global-notice-clear")).toBe("64px");
      expect(frames.size).toBe(1);

      const pending = [...frames.values()];
      frames.clear();
      for (const cb of pending) cb(16);
      expect(drawerFrame.style.getPropertyValue("--global-notice-clear")).toBe("96px");
      expect(dialogHost.style.getPropertyValue("--global-notice-clear")).toBe("96px");
      expect(document.documentElement.style.getPropertyValue("--global-notice-clear")).toBe("");

      height = 104;
      for (const cb of resizeCallbacks) cb();
      expect(frames.size).toBe(1);
      setVisible(false);
      flush();
      expect(frames.size).toBe(0);
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(drawerFrame.style.getPropertyValue("--global-notice-clear")).toBe("");
      expect(dialogHost.style.getPropertyValue("--global-notice-clear")).toBe("");
      expect(document.documentElement.style.getPropertyValue("--global-notice-clear")).toBe("");
    } finally {
      stopDialog?.();
      stopDrawer();
      el.remove();
      drawerFrame.remove();
      dialogHost.remove();
    }
  });

  it("restores keyboard focus into the open mobile drawer when dismissing the last queued action failure", async () => {
    const aside = document.createElement("aside");
    const firstBtn = document.createElement("button");
    firstBtn.textContent = "Settings";
    const activeThread = document.createElement("button");
    activeThread.setAttribute("aria-current", "page");
    activeThread.textContent = "Current thread";
    for (const el of [aside, firstBtn, activeThread]) {
      Object.defineProperty(el, "offsetParent", { get: () => document.body });
    }
    aside.append(firstBtn, activeThread);
    document.body.append(aside);

    const context = createTestContext({
      isMobile: () => true,
      mobileLeftSidebarOpen: () => true,
      aside: () => aside,
    });
    dispose = render(
      () => (
        <ShellContext value={context}>
          <AppOverlays />
        </ShellContext>
      ),
      document.body,
    );

    reportActionFailure("Couldn't rename folder");
    flush();
    const dismissBtn = document.querySelector<HTMLButtonElement>(
      '[data-global-notices] button[aria-label="Dismiss error"]',
    )!;
    dismissBtn.focus();
    dismissBtn.click();
    flush();
    await Promise.resolve();
    expect(actionFailure()).toBeNull();
    expect(document.activeElement).toBe(activeThread);
  });

  it("defers AppDialogs and ContextMenuHost until triggered by a dialog or context menu", async () => {
    const overlays = createAppOverlayStore();
    const context = createTestContext({ overlays });
    const unbindMenus = bindContextMenus(window, document);
    try {
      const scope = document.createElement("div");
      scope.dataset.contextScope = "";
      const row = document.createElement("div");
      row.textContent = "Hello";
      provideContextMenu(row, () => [{ action: "copy-message", run: () => {} }]);
      scope.append(row);
      document.body.append(scope);

      dispose = render(
        () => (
          <ShellContext value={context}>
            <AppOverlays />
          </ShellContext>
        ),
        document.body,
      );

      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.querySelector("[data-context-menu]")).toBeNull();

      const ev = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 40,
        clientY: 60,
      });
      row.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(document.querySelector("[data-context-menu]")).not.toBeNull());

      requestName({
        title: "Rename thread",
        inputLabel: "Thread title",
        placeholder: "Title",
        maxLength: 80,
        initialValue: "Old",
        submitLabel: "Save",
        errorFallback: "Failed",
        normalize: (v) => v.trim() || null,
        onSubmit: () => {},
      });
      await vi.waitFor(() =>
        expect(
          document.querySelector('[role="dialog"][aria-label="Rename thread"]'),
        ).not.toBeNull(),
      );
    } finally {
      unbindMenus();
    }
  });

  it("marks global notices pointer-passthrough while an absorbing popover is open inside a modal and restores interaction on close", () => {
    const [connState, setConnState] = createSignal<"connected" | "error">("error");
    const notices = createOwned(() =>
      createAppNotices({
        hasBooted: () => true,
        connState,
        error: () => "Socket closed",
        connect: vi.fn(),
        reload: vi.fn(),
        offlineNotice: () => null,
        timelineNotice: () => false,
        actionFailure,
      }),
    );
    const context = createTestContext({ notices });
    dispose = render(
      () => (
        <ShellContext value={context}>
          <AppOverlays />
        </ShellContext>
      ),
      document.body,
    );

    const host = document.querySelector<HTMLElement>("[data-global-notices]")!;
    expect(host).not.toBeNull();
    expect(host.hasAttribute("data-popover-absorbed")).toBe(false);

    const modalPanel = document.createElement("div");
    const opener = document.createElement("button");
    modalPanel.append(opener);
    document.body.append(modalPanel);
    const removeModal = attachOverlay({
      modal: true,
      panel: () => modalPanel,
      onClose: () => {},
    });
    let removeSelect: (() => void) | undefined;
    let removePass: (() => void) | undefined;
    try {
      flush();
      expect(host.hasAttribute("data-popover-absorbed")).toBe(false);

      removeSelect = attachOverlay({
        modal: false,
        absorbs: true,
        contains: () => false,
        opener: () => opener,
        onClose: () => {},
      });
      flush();
      expect(host.hasAttribute("data-popover-absorbed")).toBe(true);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Socket closed");

      removeSelect();
      removeSelect = undefined;
      flush();
      expect(host.hasAttribute("data-popover-absorbed")).toBe(false);

      removePass = attachOverlay({
        modal: false,
        absorbs: false,
        contains: () => false,
        opener: () => opener,
        onClose: () => {},
      });
      flush();
      expect(host.hasAttribute("data-popover-absorbed")).toBe(false);
    } finally {
      removePass?.();
      removeSelect?.();
      removeModal();
      modalPanel.remove();
      setConnState("connected");
    }
  });
});
