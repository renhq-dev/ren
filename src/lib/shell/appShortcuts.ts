import { createEffect, onCleanup, onMount } from "solid-js";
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
  failedPendingThreadId?: (() => string | null) | undefined;
  holding: () => boolean;
  afterSwitch: (run: () => void) => void;
  connected: () => boolean;
  stopThread: (threadId: string) => void;
  archiveThread: (threadId: string) => void | Promise<boolean>;
  dismissFailedThread?: ((threadId: string) => void) | undefined;
  confirmArchiveRunningThread: (thread: RenAgent) => void | Promise<boolean>;
  findInThread: () => void;
  canDictate: () => boolean;
  toggleDictation: () => void;
  mainEl: () => HTMLElement | undefined;
  sidebarEl?: (() => HTMLElement | undefined) | undefined;
  runWhenMainInteractive?: ((run: () => void) => void) | undefined;
  focusDraftComposer: () => void;
  terminalOpen: () => boolean;
  isTerminalTopModal?: (() => boolean) | undefined;
  closeTerminal: () => void;
  openTerminal: (byKeyboard?: boolean) => void;
  newThread: () => void;
  toggleRightSidebar: () => void;
  toggleLeftSidebar: () => void;
  isSettingsTopModal?: (() => boolean) | undefined;
  isSubagentPeekTopModal?: (() => boolean) | undefined;
  toggleSettings: (byKeyboard?: boolean) => void;
  nextAttentionThreadId: () => string | null;
  adjacentThreadId: (direction: "next" | "previous") => string | null;
  stepSubagent?: ((direction: "next" | "previous") => void) | undefined;
  selectThread: (threadId: string) => void;
}

function escapeSelectorValue(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value;
}

export function createAppShortcuts(options: AppShortcutsOptions) {
  const frames = createAnimationFrames();
  const switcherHandoff = createDeferredClose();
  createEffect(() => {
    if (!options.quickSwitcherOpen()) switcherHandoff.cancel();
  });

  const focusField = () => queryComposerInput(options.mainEl())?.focus({ preventScroll: true });

  const focusMainFallback = () => {
    const main = options.mainEl();
    if (!main) return;
    const composer = isCoarsePointer() ? null : queryComposerInput(main);
    focusFirstAvailable([composer, main]);
  };

  const captureArchiveFocus = (threadId: string) => {
    if (typeof document === "undefined") return () => {};
    const active = document.activeElement as HTMLElement | null;
    const popoverOrigin =
      (active ? popoverOpener(active) : undefined) ??
      (!active || active === document.body ? topPopover()?.opener?.() : undefined);
    const sidebarEl = options.sidebarEl?.();
    const rowEl =
      sidebarEl?.querySelector<HTMLElement>(
        `[data-drag-key="thread:${escapeSelectorValue(threadId)}"]`,
      ) ?? null;
    const sidebarMenu = document.querySelector("[data-sidebar-menu]");
    const inSidebarMenu = Boolean(
      sidebarMenu &&
      ((active && sidebarMenu.contains(active)) || !active || active === document.body),
    );
    const inArchivedRow = Boolean(
      rowEl &&
      ((active && rowEl.contains(active)) ||
        (inSidebarMenu && popoverOrigin && rowEl.contains(popoverOrigin))),
    );
    const sidebarFallback = inArchivedRow ? captureRowRemovalFallback(sidebarEl, rowEl) : [];

    return () => {
      options.afterSwitch(() => {
        if (isModalOpen()) return;
        const scheduleMainFallback = () => {
          frames.schedule(() => {
            if (isModalOpen() || !isFocusLost(rowEl)) return;
            focusMainFallback();
          });
        };
        if (inArchivedRow) {
          restoreFocusAfterRemoval(sidebarEl, rowEl, sidebarFallback);
          scheduleMainFallback();
          return;
        }
        if (!options.newThreadOpen() && options.readyThread()) {
          focusOpenedThread();
        }
        scheduleMainFallback();
      });
    };
  };

  const focusComposer = () => {
    options.closeMobileLeftSidebar();
    const run = () => {
      const from = document.activeElement;
      if (options.newThreadOpen()) options.focusDraftComposer();
      focusField();
      if (!options.holding()) return;
      options.afterSwitch(() => {
        const { activeElement } = document;
        if (activeElement === document.body || activeElement === from) focusField();
      });
    };
    if (options.runWhenMainInteractive) options.runWhenMainInteractive(run);
    else run();
  };

  const runShortcut = (action: ShortcutAction) => {
    if (action === "newThread") options.newThread();
    else if (action === "toggleRightSidebar") options.toggleRightSidebar();
    else if (action === "toggleLeftSidebar") options.toggleLeftSidebar();
    else if (action === "toggleSettings") options.toggleSettings(true);
    else if (action === "toggleTerminals") {
      if (options.terminalOpen()) options.closeTerminal();
      else {
        options.closeMobileLeftSidebar();
        options.openTerminal(true);
      }
    } else if (action === "focusComposer") {
      dismissTransientPopovers();
      focusComposer();
    } else if (action === "historyBack") {
      dismissTransientPopovers();
      window.history.back();
    } else if (action === "historyForward") {
      dismissTransientPopovers();
      window.history.forward();
    } else if (action === "nextSubagent" || action === "previousSubagent") {
      options.stepSubagent?.(action === "nextSubagent" ? "next" : "previous");
    } else {
      const nextId =
        action === "nextAttention"
          ? options.nextAttentionThreadId()
          : options.adjacentThreadId(action === "nextThread" ? "next" : "previous");
      if (nextId) {
        const fromRow = document.activeElement?.closest("[data-thread-row]");
        options.selectThread(nextId);
        options.afterSwitch(() => focusOpenedThread(fromRow));
      }
    }
  };

  const mainBlocked = () =>
    (options.isMobile() && options.mobileLeftSidebarOpen()) || Boolean(options.mainEl()?.inert);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!options.hasBooted()) return;
    const switcherOpen = options.quickSwitcherOpen();
    const modalOpen = isModalOpen();
    const action = resolveShortcut(e, {
      overlayOpen: isOverlayOpen(),
      otherModalOpen: modalOpen && !switcherOpen,
      modalOpen: modalOpen || switcherOpen,
      settingsTopModal: options.isSettingsTopModal?.() ?? false,
      subagentPeekTopModal: (options.isSubagentPeekTopModal?.() ?? false) && !hasPopover(),
    });
    if (!action) return;
    if (action === "escape") {
      if (options.isMobile() && options.mobileLeftSidebarOpen()) {
        options.closeMobileLeftSidebar({ restoreFocus: true, byKeyboard: true });
      } else if (options.newThreadOpen() && !options.draftHasContent() && options.canCloseDraft()) {
        options.closeDraft();
      }
      return;
    }
    if (action === "stopTurn") {
      const thread = options.readyThread();
      if (
        !thread ||
        options.holding() ||
        !isTurnActive(thread.status) ||
        !options.connected() ||
        mainBlocked()
      )
        return;
      e.preventDefault();
      dismissTransientPopovers();
      options.stopThread(thread.id);
      return;
    }
    if (action === "archiveThread") {
      if (options.holding() || mainBlocked()) return;
      const failedId = options.failedPendingThreadId?.() ?? null;
      if (failedId) {
        e.preventDefault();
        const restore = captureArchiveFocus(failedId);
        if (options.dismissFailedThread) {
          options.dismissFailedThread(failedId);
          dismissTransientPopovers();
          restore();
        } else {
          const result = options.archiveThread(failedId);
          dismissTransientPopovers();
          void Promise.resolve(result).then((done) => {
            if (done !== false) restore();
          });
        }
        return;
      }
      const thread = options.readyThread();
      if (!thread || !options.connected()) return;
      e.preventDefault();
      const restore = captureArchiveFocus(thread.id);
      const running = isTurnActive(thread.status);
      const result = running
        ? options.confirmArchiveRunningThread(thread)
        : options.archiveThread(thread.id);
      dismissTransientPopovers();
      if (!running) {
        void Promise.resolve(result).then((done) => {
          if (done !== false) restore();
        });
      } else if (result && typeof result.then === "function") {
        void result.then((confirmed) => {
          if (confirmed) restore();
        });
      }
      return;
    }
    if (action === "findInThread") {
      if (!options.readyThread() || options.holding() || modalOpen || mainBlocked()) return;
      e.preventDefault();
      if (!e.repeat) {
        options.findInThread();
        dismissTransientPopovers();
      }
      return;
    }
    if (action === "toggleDictation") {
      if (!options.canDictate() || options.holding() || switcherOpen || mainBlocked()) return;
      e.preventDefault();
      options.toggleDictation();
      return;
    }
    if (action === "toggleTerminals") {
      if (options.terminalOpen()) {
        if (options.isTerminalTopModal && !options.isTerminalTopModal()) return;
      } else if (modalOpen && !switcherOpen) {
        return;
      }
    }
    e.preventDefault();
    if (e.repeat) return;
    if (action === "quickSwitcher") {
      switcherHandoff.cancel();
      options.setQuickSwitcherOpen(!switcherOpen, true);
    } else if (switcherOpen && action === "newThread") {
      switcherHandoff.handoff(
        () => options.newThread(),
        () => {
          options.setQuickSwitcherOpen(false);
          options.focusDraftComposer();
        },
      );
    } else if (switcherOpen) {
      switcherHandoff.cancel();
      options.setQuickSwitcherOpen(false);
      frames.schedule(() => runShortcut(action));
    } else runShortcut(action);
  };

  onMount(() => {
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });
}
