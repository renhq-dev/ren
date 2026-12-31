import { createEffect, onSettled } from "solid-js";
import type { RenAgent } from "@ren/client";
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
  topPopover,
} from "../interaction/overlay";
import { resolveShortcut, type ShortcutAction } from "../interaction/shortcuts";
import { isTurnActive } from "../daemon/threads";
import { captureRowRemovalFallback, restoreFocusAfterRemoval } from "../sidebar/threadListHelpers";
import { focusOpenedThread } from "../threads/mainFocus";

interface AppShortcutsOptions {
  hasBooted: () => boolean;
  isMobile: () => boolean;
  mobileLeftSidebarOpen: () => boolean;
  closeMobileLeftSidebar: (options?: { restoreFocus?: boolean; byKeyboard?: boolean }) => void;
  quickSwitcherOpen: () => boolean;
  setQuickSwitcherOpen: (open: boolean, byKeyboard?: boolean) => void;
  newThreadOpen: () => boolean;
  draftHasContent: () => boolean;
  canCloseDraft: () => boolean;
  closeDraft: () => void;
  readyThread: () => RenAgent | null;
  failedPendingThreadId: () => string | null;
  holding: () => boolean;
  afterSwitch: (run: () => void) => void;
  connected: () => boolean;
  stopThread: (threadId: string) => void;
  archiveThread: (threadId: string) => Promise<boolean>;
  dismissFailedThread: (threadId: string) => void;
  confirmArchiveRunningThread: (
    thread: RenAgent,
    returnFocus: () => HTMLElement | null,
  ) => Promise<boolean>;
  findInThread: () => void;
  canDictate: () => boolean;
  toggleDictation: () => void;
  mainEl: () => HTMLElement | undefined;
  sidebarEl: () => HTMLElement | undefined;
  runWhenMainInteractive: (run: () => void) => void;
  focusDraftComposer: () => void;
  terminalOpen: () => boolean;
  isTerminalTopModal: () => boolean;
  closeTerminal: () => void;
  openTerminal: (byKeyboard?: boolean) => void;
  newThread: () => void;
  toggleRightSidebar: () => void;
  toggleLeftSidebar: () => void;
  isSettingsTopModal: () => boolean;
  isSubagentPeekTopModal: () => boolean;
  toggleSettings: (byKeyboard?: boolean) => void;
  nextAttentionThreadId: () => string | null;
  adjacentThreadId: (direction: "next" | "previous") => string | null;
  stepSubagent: (direction: "next" | "previous") => void;
  selectThread: (threadId: string) => void;
}

function escapeSelectorValue(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value;
}

export function createAppShortcuts(options: AppShortcutsOptions) {
  const frames = createAnimationFrames();
  const switcherHandoff = createDeferredClose();
  createEffect(options.quickSwitcherOpen, (open) => {
    if (!open) switcherHandoff.cancel();
  });

  const focusField = () => queryComposerInput(options.mainEl())?.focus({ preventScroll: true });

  const focusMainFallback = () => {
    const main = options.mainEl();
    if (!main) return;
    const composer = isCoarsePointer() ? null : queryComposerInput(main);
    focusFirstAvailable([composer, main]);
  };

  const captureArchiveFocus = (threadId: string) => {
    const active = document.activeElement;
    const popoverOrigin =
      (active ? popoverOpener(active) : undefined) ??
      (!active || active === document.body ? topPopover()?.opener?.() : undefined);
    const sidebarEl = options.sidebarEl();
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
      options.afterSwitch(() => {
        if (isModalOpen()) return;
        if (inArchivedRow) restoreFocusAfterRemoval(sidebarEl, rowEl, sidebarFallback);
        else if (!options.newThreadOpen() && options.readyThread()) focusOpenedThread();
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
    options.closeMobileLeftSidebar();
    options.runWhenMainInteractive(() => {
      const from = document.activeElement;
      if (options.newThreadOpen()) options.focusDraftComposer();
      focusField();
      if (!options.holding()) return;
      options.afterSwitch(() => {
        const { activeElement } = document;
        if (activeElement === document.body || activeElement === from) focusField();
      });
    });
  };

  const select = (id: string | null) => {
    if (!id) return;
    const fromRow = document.activeElement?.closest("[data-thread-row]");
    options.selectThread(id);
    options.afterSwitch(() => focusOpenedThread(fromRow));
  };

  const mainBlocked = () =>
    options.holding() ||
    (options.isMobile() && options.mobileLeftSidebarOpen()) ||
    Boolean(options.mainEl()?.inert);

  const afterSwitcher = (run: () => void) => (event: KeyboardEvent, switcherOpen: boolean) => {
    event.preventDefault();
    if (event.repeat) return;
    if (!switcherOpen) {
      run();
      return;
    }
    switcherHandoff.cancel();
    options.setQuickSwitcherOpen(false);
    frames.schedule(run);
  };

  const toggleTerminalPanel = afterSwitcher(() => {
    if (options.terminalOpen()) options.closeTerminal();
    else {
      options.closeMobileLeftSidebar();
      options.openTerminal(true);
    }
  });

  const actions: Record<
    ShortcutAction,
    (e: KeyboardEvent, switcherOpen: boolean, modalOpen: boolean) => void
  > = {
    escape() {
      if (options.isMobile() && options.mobileLeftSidebarOpen()) {
        options.closeMobileLeftSidebar({ restoreFocus: true, byKeyboard: true });
      } else if (options.newThreadOpen() && !options.draftHasContent() && options.canCloseDraft()) {
        options.closeDraft();
      }
    },
    stopTurn(e) {
      const thread = options.readyThread();
      if (!thread || !isTurnActive(thread.status) || !options.connected() || mainBlocked()) return;
      e.preventDefault();
      dismissTransientPopovers();
      options.stopThread(thread.id);
    },
    archiveThread(e) {
      if (mainBlocked()) return;
      const failedId = options.failedPendingThreadId();
      if (failedId) {
        e.preventDefault();
        const { restore } = captureArchiveFocus(failedId);
        options.dismissFailedThread(failedId);
        dismissTransientPopovers();
        restore();
        return;
      }
      const thread = options.readyThread();
      if (!thread || !options.connected()) return;
      e.preventDefault();
      const { restore, returnFocus } = captureArchiveFocus(thread.id);
      const archived = isTurnActive(thread.status)
        ? options.confirmArchiveRunningThread(thread, returnFocus)
        : options.archiveThread(thread.id);
      dismissTransientPopovers();
      void archived.then((done) => {
        if (done) restore();
      });
    },
    findInThread(e, _switcherOpen, modalOpen) {
      if (!options.readyThread() || modalOpen || mainBlocked()) return;
      e.preventDefault();
      if (e.repeat) return;
      options.findInThread();
      dismissTransientPopovers();
    },
    toggleDictation(e, switcherOpen) {
      if (!options.canDictate() || switcherOpen || mainBlocked()) return;
      e.preventDefault();
      options.toggleDictation();
    },
    toggleTerminals(e, switcherOpen, modalOpen) {
      if (options.terminalOpen() ? !options.isTerminalTopModal() : modalOpen && !switcherOpen)
        return;
      toggleTerminalPanel(e, switcherOpen);
    },
    quickSwitcher(e, switcherOpen) {
      e.preventDefault();
      switcherHandoff.cancel();
      options.setQuickSwitcherOpen(!switcherOpen, true);
    },
    newThread(e, switcherOpen) {
      e.preventDefault();
      if (e.repeat) return;
      if (switcherOpen)
        switcherHandoff.handoff(options.newThread, () => {
          options.setQuickSwitcherOpen(false);
          options.focusDraftComposer();
        });
      else options.newThread();
    },
    toggleRightSidebar: afterSwitcher(options.toggleRightSidebar),
    toggleLeftSidebar: afterSwitcher(options.toggleLeftSidebar),
    toggleSettings: afterSwitcher(() => options.toggleSettings(true)),
    focusComposer: afterSwitcher(() => {
      dismissTransientPopovers();
      focusComposer();
    }),
    historyBack: afterSwitcher(() => {
      dismissTransientPopovers();
      window.history.back();
    }),
    historyForward: afterSwitcher(() => {
      dismissTransientPopovers();
      window.history.forward();
    }),
    nextSubagent: afterSwitcher(() => options.stepSubagent("next")),
    previousSubagent: afterSwitcher(() => options.stepSubagent("previous")),
    nextThread: afterSwitcher(() => select(options.adjacentThreadId("next"))),
    previousThread: afterSwitcher(() => select(options.adjacentThreadId("previous"))),
    nextAttention: afterSwitcher(() => select(options.nextAttentionThreadId())),
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!options.hasBooted()) return;
    const switcherOpen = options.quickSwitcherOpen();
    const modalOpen = isModalOpen();
    const action = resolveShortcut(e, {
      overlayOpen: isOverlayOpen(),
      otherModalOpen: modalOpen && !switcherOpen,
      modalOpen: modalOpen || switcherOpen,
      settingsTopModal: options.isSettingsTopModal(),
      subagentPeekTopModal: options.isSubagentPeekTopModal() && !hasPopover(),
    });
    if (action) actions[action](e, switcherOpen, modalOpen);
  };

  onSettled(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
}
