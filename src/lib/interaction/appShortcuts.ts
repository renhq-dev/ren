import { createEffect, onCleanup, onMount } from "solid-js";
import type { RenAgent } from "@ren/client";
import { createDeferredClose } from "./dialog";
import { queryComposerInput } from "./focusHandoff";
import { dismissTransientPopovers, hasPopover, isModalOpen, isOverlayOpen } from "./overlay";
import { resolveShortcut, type ShortcutAction } from "./shortcuts";
import { isTurnActive } from "../threads/threadActions";

interface AppShortcutsOptions {
  hasBooted: () => boolean;
  isMobile: () => boolean;
  mobileLeftSidebarOpen: () => boolean;
  closeMobileLeftSidebar: (options?: { restoreFocus?: boolean; byKeyboard?: boolean }) => void;
  quickSwitcherOpen: () => boolean;
  setQuickSwitcherOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  newThreadOpen: () => boolean;
  draftHasContent: () => boolean;
  canCloseDraft: () => boolean;
  closeDraft: () => void;
  readyThread: () => RenAgent | null;
  holding: () => boolean;
  afterSwitch: (run: () => void) => void;
  connected: () => boolean;
  stopThread: (threadId: string) => void;
  archiveThread: (threadId: string) => void;
  confirmArchiveRunningThread: (thread: RenAgent) => void;
  findInThread: () => void;
  canDictate: () => boolean;
  toggleDictation: () => void;
  mainEl: () => HTMLElement | undefined;
  runWhenMainInteractive?: (run: () => void) => void;
  focusDraftComposer: () => void;
  terminalOpen: () => boolean;
  isTerminalTopModal?: () => boolean;
  closeTerminal: () => void;
  openTerminal: (byKeyboard?: boolean) => void;
  newThread: () => void;
  toggleRightSidebar: () => void;
  toggleLeftSidebar: () => void;
  isSettingsTopModal?: () => boolean;
  isSubagentPeekTopModal?: () => boolean;
  toggleSettings: (byKeyboard?: boolean) => void;
  nextAttentionThreadId: () => string | null;
  adjacentThreadId: (direction: "next" | "previous") => string | null;
  stepSubagent?: (direction: "next" | "previous") => void;
  selectThread: (threadId: string) => void;
}

export function createAppShortcuts(options: AppShortcutsOptions) {
  const switcherHandoff = createDeferredClose();
  createEffect(() => {
    if (!options.quickSwitcherOpen()) switcherHandoff.cancel();
  });

  const focusField = () => queryComposerInput(options.mainEl())?.focus({ preventScroll: true });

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
    } else if (action === "focusComposer") focusComposer();
    else if (action === "historyBack") window.history.back();
    else if (action === "historyForward") window.history.forward();
    else if (action === "nextSubagent" || action === "previousSubagent") {
      options.stepSubagent?.(action === "nextSubagent" ? "next" : "previous");
    } else {
      const nextId =
        action === "nextAttention"
          ? options.nextAttentionThreadId()
          : options.adjacentThreadId(action === "nextThread" ? "next" : "previous");
      if (nextId) options.selectThread(nextId);
    }
  };

  const mainBlocked = () =>
    (options.isMobile() && options.mobileLeftSidebarOpen()) || Boolean(options.mainEl()?.inert);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!options.hasBooted()) return;
    const switcherOpen = options.quickSwitcherOpen();
    const action = resolveShortcut(e, {
      overlayOpen: isOverlayOpen(),
      otherModalOpen: isModalOpen() && !switcherOpen,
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
      options.stopThread(thread.id);
      return;
    }
    if (action === "archiveThread") {
      const thread = options.readyThread();
      if (!thread || options.holding() || !options.connected() || mainBlocked()) return;
      e.preventDefault();
      if (isTurnActive(thread.status)) options.confirmArchiveRunningThread(thread);
      else options.archiveThread(thread.id);
      return;
    }
    if (action === "findInThread") {
      if (!options.readyThread() || options.holding() || isModalOpen() || mainBlocked()) return;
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
      } else if (isModalOpen() && !switcherOpen) {
        return;
      }
    }
    e.preventDefault();
    if (e.repeat) return;
    if (action === "quickSwitcher") {
      switcherHandoff.cancel();
      options.setQuickSwitcherOpen((open) => !open);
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
      requestAnimationFrame(() => runShortcut(action));
    } else runShortcut(action);
  };

  onMount(() => {
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });
}
