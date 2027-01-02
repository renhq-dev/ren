import { createEffect, onSettled } from "solid-js";
import type { Thread } from "../daemon/domain";
import { createAnimationFrames } from "../platform/clock";
import { isCoarsePointer } from "../platform/media";
import { createDeferredClose } from "../interaction/dialog";
import { focusFirstAvailable, isFocusLost, queryComposerInput } from "../interaction/focusHandoff";
import {
  dismissTransientPopovers,
  hasPopover,
  isModalOpen,
  isOverlayOpen,
  popoverOpener,
  topModalPanel,
  topPopover,
} from "../interaction/overlay";
import { resolveShortcut, type ShortcutAction } from "../interaction/shortcuts";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import { isTurnActive, threadDisplayName } from "../daemon/threads";
import type { SidebarNode } from "../sidebar/sidebar";
import { captureRowRemovalFallback, restoreFocusAfterRemoval } from "../sidebar/threadListHelpers";
import { requestArchiveConfirm } from "../threads/archiveConfirm";
import { runningThreadArchiveRequest } from "../threads/archiveWarnings";
import { focusOpenedThread } from "../threads/mainFocus";
import { findAdjacentSubagentTarget } from "../threads/subagentTree";
import type { PeekEntry } from "../threads/threadPeek";

interface AppShortcutsWorkspace {
  newThread: {
    newThreadOpen: () => boolean;
    hasContent: () => boolean;
    closeDraft: () => void;
    selectedPending: () => { phase: string; threadId: string } | null;
    focusComposer: () => void;
  };
  navigation: {
    canCloseDraft: () => boolean;
    openNewThread: () => void;
    nextAttentionThreadId: () => string | null;
    adjacentThreadId: (direction: "next" | "previous") => string | null;
    selectThread: (threadId: string) => void;
    goBack: () => boolean;
    goForward: () => boolean;
    sidebarNodeMap: () => ReadonlyMap<string, SidebarNode>;
    routeThreadId: () => string | null;
  };
  stage: {
    holding: () => boolean;
    afterSwitch: (run: () => void) => void;
  };
  peek: {
    entry: () => PeekEntry | null;
    panel: () => HTMLElement | undefined;
    open: () => boolean;
    close: () => void;
    stepHarness: (parentThreadId: string, subagentId: string, byKeyboard?: boolean) => void;
  };
  harnessSubagents: {
    forThread: (threadId: string | null) => readonly HarnessSubagentInfo[];
  };
  threadActions: {
    runPower: (threadId: string, action: "archive") => Promise<boolean>;
    dismissFailed: (threadId: string) => void;
    powerState: (threadId: string) => { pending: unknown } | null;
  };
  readyThread: () => Thread | null;
  threadScope: {
    connected: () => boolean;
  };
  stopThread: (threadId: string) => void;
  toggleDictation: () => void;
}

interface AppShortcutsShell {
  layout: {
    isMobile: () => boolean;
    mobileLeftSidebarOpen: () => boolean;
    closeMobileLeftSidebar: (options?: { restoreFocus?: boolean; byKeyboard?: boolean }) => void;
    main: () => HTMLElement | undefined;
    aside: () => HTMLElement | undefined;
    runWhenMainInteractive: (run: () => void) => void;
    toggleRightSidebar: (source?: "shortcut") => void;
    toggleLeftSidebar: (source?: "shortcut") => void;
  };
  overlays: {
    quickSwitcherOpen: () => boolean;
    setQuickSwitcherOpen: (open: boolean, byKeyboard?: boolean) => void;
  };
  settings: {
    open: () => boolean;
    toggle: (byKeyboard?: boolean) => void;
  };
  threadDialogs: {
    terminals: {
      isOpen: () => boolean;
    };
    openTerminal: (
      terminalId: string | null,
      returnFocus?: HTMLElement | null,
      byKeyboard?: boolean,
    ) => void;
    closeTerminal: () => void;
  };
  findInThread: (byKeyboard?: boolean) => void;
}

interface AppShortcutsOptions {
  hasBooted: () => boolean;
  canDictate: () => boolean;
  workspace: AppShortcutsWorkspace;
  shell: AppShortcutsShell;
}

function escapeSelectorValue(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value;
}

export function createAppShortcuts(options: AppShortcutsOptions) {
  const { workspace, shell } = options;
  const { layout, overlays, settings, threadDialogs } = shell;
  const { newThread, navigation, stage, peek, harnessSubagents, threadActions } = workspace;
  const frames = createAnimationFrames();
  const switcherHandoff = createDeferredClose();
  createEffect(overlays.quickSwitcherOpen, (open) => {
    if (!open) switcherHandoff.cancel();
  });

  const failedPendingThreadId = () => {
    if (newThread.newThreadOpen()) return null;
    const pending = newThread.selectedPending();
    return pending?.phase === "failed" ? pending.threadId : null;
  };

  const isTerminalTopModal = () =>
    threadDialogs.terminals.isOpen() &&
    Boolean(topModalPanel()?.hasAttribute("data-terminal-dialog"));

  const isSettingsTopModal = () =>
    settings.open() && Boolean(topModalPanel()?.hasAttribute("data-settings-dialog"));

  const isSubagentPeekTopModal = () => {
    const top = peek.entry();
    return Boolean(top?.kind === "harness" && peek.panel() && topModalPanel() === peek.panel());
  };

  const stepSubagent = (direction: "next" | "previous") => {
    const top = peek.entry();
    const currentHarness =
      top?.kind === "harness"
        ? { parentThreadId: top.parentThreadId, subagentId: top.subagentId }
        : null;
    const target = findAdjacentSubagentTarget(
      navigation.sidebarNodeMap(),
      navigation.routeThreadId(),
      currentHarness,
      harnessSubagents.forThread,
      direction,
    );
    if (!target) return;
    if (target.kind === "harness") {
      peek.stepHarness(target.parentThreadId, target.subagentId, true);
      return;
    }
    if (peek.open()) peek.close();
    if (target.threadId !== navigation.routeThreadId()) {
      navigation.selectThread(target.threadId);
    }
  };

  const confirmArchiveRunningThread = (thread: Thread, returnFocus: () => HTMLElement | null) => {
    if (threadActions.powerState(thread.id)?.pending) return Promise.resolve(false);
    return requestArchiveConfirm(
      runningThreadArchiveRequest({
        name: threadDisplayName(thread),
        archive: () => threadActions.runPower(thread.id, "archive"),
        returnFocus,
      }),
    );
  };

  const focusField = () => queryComposerInput(layout.main())?.focus({ preventScroll: true });

  const focusMainFallback = () => {
    const main = layout.main();
    if (!main) return;
    const composer = isCoarsePointer() ? null : queryComposerInput(main);
    focusFirstAvailable([composer, main]);
  };

  const captureArchiveFocus = (threadId: string) => {
    const active = document.activeElement;
    const popoverOrigin =
      (active ? popoverOpener(active) : undefined) ??
      (!active || active === document.body ? topPopover()?.opener?.() : undefined);
    const sidebarEl = layout.aside();
    const rowEl =
      sidebarEl?.querySelector<HTMLElement>(
        `[data-drag-key="thread:${escapeSelectorValue(threadId)}"]`,
      ) ?? null;
    const sidebarMenu = document.querySelector("[data-sidebar-menu]");
    const inSidebarMenu =
      sidebarMenu && (!active || active === document.body || sidebarMenu.contains(active));
    const inArchivedRow =
      rowEl &&
      (rowEl.contains(active) || (inSidebarMenu && popoverOrigin && rowEl.contains(popoverOrigin)));
    const sidebarFallback = inArchivedRow ? captureRowRemovalFallback(sidebarEl, rowEl) : [];

    const restore = () =>
      stage.afterSwitch(() => {
        if (isModalOpen()) return;
        if (inArchivedRow) restoreFocusAfterRemoval(sidebarEl, rowEl, sidebarFallback);
        else if (!newThread.newThreadOpen() && workspace.readyThread()) focusOpenedThread();
        frames.schedule(() => {
          if (!isModalOpen() && isFocusLost(rowEl)) focusMainFallback();
        });
      });
    const returnFocus = () => {
      if (!(active instanceof HTMLElement)) return popoverOrigin ?? null;
      return active !== document.body &&
        active.isConnected &&
        !active.closest('[data-popover-exiting="true"], [inert]')
        ? active
        : (popoverOrigin ?? active);
    };
    return { restore, returnFocus };
  };

  const focusComposer = () => {
    layout.closeMobileLeftSidebar();
    layout.runWhenMainInteractive(() => {
      const from = document.activeElement;
      if (newThread.newThreadOpen()) newThread.focusComposer();
      focusField();
      if (!stage.holding()) return;
      stage.afterSwitch(() => {
        const { activeElement } = document;
        if (activeElement === document.body || activeElement === from) focusField();
      });
    });
  };

  const select = (id: string | null) => {
    if (!id) return;
    const fromRow = document.activeElement?.closest("[data-thread-row]");
    navigation.selectThread(id);
    stage.afterSwitch(() => focusOpenedThread(fromRow));
  };

  const mainBlocked = () =>
    stage.holding() ||
    (layout.isMobile() && layout.mobileLeftSidebarOpen()) ||
    Boolean(layout.main()?.inert);

  const afterSwitcher = (run: () => void) => (event: KeyboardEvent, switcherOpen: boolean) => {
    event.preventDefault();
    if (event.repeat) return;
    if (!switcherOpen) {
      run();
      return;
    }
    switcherHandoff.cancel();
    overlays.setQuickSwitcherOpen(false);
    frames.schedule(run);
  };

  const toggleTerminalPanel = afterSwitcher(() => {
    if (threadDialogs.terminals.isOpen()) threadDialogs.closeTerminal();
    else {
      layout.closeMobileLeftSidebar();
      threadDialogs.openTerminal(null, null, true);
    }
  });

  const actions: Record<
    ShortcutAction,
    (e: KeyboardEvent, switcherOpen: boolean, modalOpen: boolean) => void
  > = {
    escape() {
      if (layout.isMobile() && layout.mobileLeftSidebarOpen()) {
        layout.closeMobileLeftSidebar({ restoreFocus: true, byKeyboard: true });
      } else if (
        newThread.newThreadOpen() &&
        !newThread.hasContent() &&
        navigation.canCloseDraft()
      ) {
        newThread.closeDraft();
      }
    },
    stopTurn(e) {
      const thread = workspace.readyThread();
      if (
        !thread ||
        !isTurnActive(thread.status) ||
        !workspace.threadScope.connected() ||
        mainBlocked()
      )
        return;
      e.preventDefault();
      dismissTransientPopovers();
      workspace.stopThread(thread.id);
    },
    archiveThread(e) {
      if (mainBlocked()) return;
      const failedId = failedPendingThreadId();
      if (failedId) {
        e.preventDefault();
        const { restore } = captureArchiveFocus(failedId);
        threadActions.dismissFailed(failedId);
        dismissTransientPopovers();
        restore();
        return;
      }
      const thread = workspace.readyThread();
      if (!thread || !workspace.threadScope.connected()) return;
      e.preventDefault();
      const { restore, returnFocus } = captureArchiveFocus(thread.id);
      const archived = isTurnActive(thread.status)
        ? confirmArchiveRunningThread(thread, returnFocus)
        : threadActions.runPower(thread.id, "archive");
      dismissTransientPopovers();
      void archived.then((done) => {
        if (done) restore();
      });
    },
    findInThread(e, _switcherOpen, modalOpen) {
      if (!workspace.readyThread() || modalOpen || mainBlocked()) return;
      e.preventDefault();
      if (e.repeat) return;
      shell.findInThread(true);
      dismissTransientPopovers();
    },
    toggleDictation(e, switcherOpen) {
      if (!options.canDictate() || switcherOpen || mainBlocked()) return;
      e.preventDefault();
      workspace.toggleDictation();
    },
    toggleTerminals(e, switcherOpen, modalOpen) {
      if (threadDialogs.terminals.isOpen() ? !isTerminalTopModal() : modalOpen && !switcherOpen)
        return;
      toggleTerminalPanel(e, switcherOpen);
    },
    quickSwitcher(e, switcherOpen) {
      e.preventDefault();
      switcherHandoff.cancel();
      overlays.setQuickSwitcherOpen(!switcherOpen, true);
    },
    newThread(e, switcherOpen) {
      e.preventDefault();
      if (e.repeat) return;
      if (switcherOpen)
        switcherHandoff.handoff(
          () => navigation.openNewThread(),
          () => {
            overlays.setQuickSwitcherOpen(false);
            newThread.focusComposer();
          },
        );
      else navigation.openNewThread();
    },
    toggleRightSidebar: afterSwitcher(() => layout.toggleRightSidebar("shortcut")),
    toggleLeftSidebar: afterSwitcher(() => layout.toggleLeftSidebar("shortcut")),
    toggleSettings: afterSwitcher(() => settings.toggle(true)),
    focusComposer: afterSwitcher(() => {
      dismissTransientPopovers();
      focusComposer();
    }),
    historyBack: afterSwitcher(() => {
      dismissTransientPopovers();
      if (navigation.goBack()) stage.afterSwitch(() => focusOpenedThread());
    }),
    historyForward: afterSwitcher(() => {
      dismissTransientPopovers();
      if (navigation.goForward()) stage.afterSwitch(() => focusOpenedThread());
    }),
    nextSubagent: afterSwitcher(() => stepSubagent("next")),
    previousSubagent: afterSwitcher(() => stepSubagent("previous")),
    nextThread: afterSwitcher(() => select(navigation.adjacentThreadId("next"))),
    previousThread: afterSwitcher(() => select(navigation.adjacentThreadId("previous"))),
    nextAttention: afterSwitcher(() => select(navigation.nextAttentionThreadId())),
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!options.hasBooted()) return;
    const switcherOpen = overlays.quickSwitcherOpen();
    const modalOpen = isModalOpen();
    const action = resolveShortcut(e, {
      overlayOpen: isOverlayOpen(),
      otherModalOpen: modalOpen && !switcherOpen,
      modalOpen: modalOpen || switcherOpen,
      settingsTopModal: isSettingsTopModal(),
      subagentPeekTopModal: isSubagentPeekTopModal() && !hasPopover(),
    });
    if (action) actions[action](e, switcherOpen, modalOpen);
  };

  onSettled(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
}
