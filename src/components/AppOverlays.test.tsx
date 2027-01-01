import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { initI18n } from "../lib/i18n/runtime";
import { buildNewThreadCatalog } from "../lib/locations/locationCatalog";
import type { ReleaseMetadata } from "../lib/platform/changelog";
import { createAppOverlayStore } from "../lib/shell/appOverlays";
import * as quickSwitcher from "../lib/shell/quickSwitcher";
import { stubMatchMedia } from "../test/domStubs";
import { fakeDaemon } from "../test/fakeDaemon";
import { AppContext, type AppContextValue } from "./AppContext";
import { AppOverlays } from "./AppOverlays";

let dispose: (() => void) | null = null;

beforeAll(async () => {
  await initI18n();
});

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createTestContext(
  opts: {
    sections?: () => { pinned: never[]; folders: never[]; inbox: never[] };
    hasGit?: () => boolean;
    overlays?: ReturnType<typeof createAppOverlayStore>;
    whatsNew?: ReleaseMetadata | null;
    onOpenWhatsNew?: (returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  } = {},
) {
  const overlays = opts.overlays ?? createAppOverlayStore();
  overlays.removeSplash();
  flush();
  const emptyCatalog = buildNewThreadCatalog([], [], []);
  const daemon = fakeDaemon({ connState: () => "connected" });

  return {
    daemon: daemon as never,
    sidebar: { expandFolder: () => {} },
    layout: {
      isMobile: () => false,
      main: () => undefined,
      revealFolder: () => {},
      toggleLeftSidebar: () => {},
      toggleRightSidebar: () => {},
      rightSidebarAvailable: () => false,
    } as never,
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
      changesView: () => null,
      changesMotion: () => undefined,
      locationDiff: {
        mode: () => "working",
        files: () => [],
        branch: () => null,
        baseBranch: () => null,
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
    attention: { markThreadRead: () => {} } as never,
    overlays,
    notices: {
      connectionNotice: () => null,
    },
    peek: {
      open: () => false,
      entry: () => null,
      previousEntry: () => null,
      threadId: () => null,
      openedByKeyboard: () => false,
      depth: () => 0,
      previousThreadId: () => null,
      promoting: () => false,
      exitVariant: () => "dismiss",
      restoreFocus: () => true,
      returnFocusEl: () => null,
      setPanel: () => {},
      setAtBottom: () => {},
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
    } as never,
    threadLookup: {
      get: () => null,
      byId: () => null,
      request: () => {},
    } as never,
    harnessSubagents: {
      subscription: () => null,
      recover: () => {},
      onTimeline: () => {},
    } as never,
    harnessCatalog: { catalog: () => [], refresh: () => {} } as never,
    usage: { reports: () => [], refreshAll: async () => {} } as never,
    apiKeys: {} as never,
    skillCache: {} as never,
    readyThread: () => null,
    selectedThread: () => null,
    summarizeThread: () => ({}) as never,
    onOpenPeekedThread: () => {},
    appUpdates: {} as never,
    whatsNew: opts.whatsNew ?? null,
    onCheckForUpdates: () => {},
    onShowUpdateInSidebar: () => {},
    onOpenWhatsNew: opts.onOpenWhatsNew ?? (() => {}),
    onWhatsNewViewed: () => {},
    getWhatsNewReturnFocus: overlays.whatsNewReturnFocus,
    bootPhase: () => "ready",
    splashError: () => ({ title: null, command: null, hint: null }),
    onContentClick: () => {},
  } as unknown as AppContextValue;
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
        <AppContext value={appContext}>
          <AppOverlays />
        </AppContext>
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
        <AppContext value={withNews}>
          <AppOverlays />
        </AppContext>
      ),
      document.body,
    );

    overlays.setQuickSwitcherOpen(true);
    flush();
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.value = "changelog";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).toBeTruthy());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("What's new"),
    );
    expect(option).toBeDefined();

    input.dispatchEvent(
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
        <AppContext value={withoutNews}>
          <AppOverlays />
        </AppContext>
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
          <AppContext value={context}>
            <AppOverlays />
          </AppContext>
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
});
