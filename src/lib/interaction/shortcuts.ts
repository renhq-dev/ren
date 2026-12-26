import { isEditableTarget } from "../platform/viewport";
import { isImeKeyEvent, isModKey } from "./inputGuards";
import { isMac, type SingleShortcutAction } from "./keyboardShortcuts";

export type ShortcutAction =
  | SingleShortcutAction
  | "escape"
  | "previousThread"
  | "nextThread"
  | "previousSubagent"
  | "nextSubagent"
  | "historyBack"
  | "historyForward";

type ShortcutEvent = Pick<
  KeyboardEvent,
  | "key"
  | "code"
  | "metaKey"
  | "ctrlKey"
  | "altKey"
  | "shiftKey"
  | "repeat"
  | "isComposing"
  | "defaultPrevented"
  | "target"
> & { keyCode?: number; composedPath?: () => EventTarget[] };

const PRINTABLE_ASCII = /^[\x20-\x7e]$/;

function needsPhysicalFallback(key: string): boolean {
  return !PRINTABLE_ASCII.test(key);
}

function matchesKey(
  e: Pick<KeyboardEvent, "key" | "code">,
  expected: string,
  code: string,
): boolean {
  const key = e.key.toLowerCase();
  if (key === expected) return true;
  return needsPhysicalFallback(e.key) && e.code === code;
}

export function isTerminalShortcut(
  e: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & {
    key?: string;
  },
): boolean {
  return (
    (e.code === "Backquote" || e.key === "`") && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
  );
}

export function isTerminalFocusExitShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & {
    isComposing?: boolean;
    keyCode?: number;
  },
): boolean {
  if (isImeKeyEvent({ isComposing: Boolean(e.isComposing), keyCode: e.keyCode })) return false;
  if (e.metaKey || e.altKey) return false;
  if (e.key === "F6" && !e.ctrlKey && !e.shiftKey) return true;
  return (e.key === "Escape" || e.code === "Escape") && e.ctrlKey && e.shiftKey;
}

export function resolveShortcut(
  e: ShortcutEvent,
  {
    overlayOpen,
    otherModalOpen,
    modalOpen = otherModalOpen,
    settingsTopModal = false,
    subagentPeekTopModal = false,
    mac = isMac(),
  }: {
    overlayOpen: boolean;
    otherModalOpen: boolean;
    modalOpen?: boolean;
    settingsTopModal?: boolean;
    subagentPeekTopModal?: boolean;
    mac?: boolean;
  },
): ShortcutAction | null {
  if (e.defaultPrevented || isImeKeyEvent(e)) return null;
  if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    return e.repeat ? null : "escape";
  }

  if (isTerminalShortcut(e)) return e.repeat ? null : "toggleTerminals";

  const key = e.key.toLowerCase();
  const anyModalOpen = modalOpen || otherModalOpen;
  const mod = isModKey(e, mac);
  if (mod) {
    if (matchesKey(e, "k", "KeyK") && !e.shiftKey && !e.altKey) {
      return otherModalOpen || e.repeat ? null : "quickSwitcher";
    }
    if (matchesKey(e, "f", "KeyF") && !e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "findInThread";
    }
    if (matchesKey(e, "n", "KeyN") && mac && !e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "newThread";
    }
    if ((e.code === "KeyB" || key === "b" || e.key === "∫") && e.altKey && !e.shiftKey) {
      return otherModalOpen ? null : "toggleRightSidebar";
    }
    if (matchesKey(e, "b", "KeyB") && !e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "toggleLeftSidebar";
    }
    if (matchesKey(e, "o", "KeyO") && e.shiftKey && !e.altKey) {
      return otherModalOpen ? null : "newThread";
    }
    if (matchesKey(e, ",", "Comma") && !e.shiftKey && !e.altKey) {
      return otherModalOpen && !settingsTopModal ? null : "toggleSettings";
    }
    if (matchesKey(e, "e", "KeyE") && e.shiftKey && !e.altKey) {
      return anyModalOpen || e.repeat ? null : "archiveThread";
    }
    if (
      !e.altKey &&
      (e.key === "/" || (!e.shiftKey && needsPhysicalFallback(e.key) && e.code === "Slash"))
    ) {
      return anyModalOpen || e.repeat ? null : "focusComposer";
    }
    if (matchesKey(e, ".", "Period") && !e.shiftKey && !e.altKey) {
      return anyModalOpen || e.repeat ? null : "stopTurn";
    }
    if (mac && !e.shiftKey && !e.altKey) {
      if (matchesKey(e, "[", "BracketLeft")) {
        return anyModalOpen || e.repeat ? null : "historyBack";
      }
      if (matchesKey(e, "]", "BracketRight")) {
        return anyModalOpen || e.repeat ? null : "historyForward";
      }
    }
  }

  if (
    (e.code === "Space" || e.key === " " || e.key === "\u00a0") &&
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey
  ) {
    return otherModalOpen || e.repeat ? null : "toggleDictation";
  }

  if (
    subagentPeekTopModal &&
    !e.repeat &&
    e.altKey &&
    e.shiftKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !isEditableTarget(e.composedPath?.()[0] ?? e.target)
  ) {
    if (e.key === "ArrowUp") return "previousSubagent";
    if (e.key === "ArrowDown") return "nextSubagent";
  }

  if (overlayOpen || anyModalOpen || e.repeat) return null;
  if (!e.altKey || e.metaKey || e.ctrlKey || isEditableTarget(e.composedPath?.()[0] ?? e.target)) {
    return null;
  }
  if (e.shiftKey) {
    if (e.code === "KeyU" || key === "u" || e.key === "¨") return "nextAttention";
    if (e.key === "ArrowUp") return "previousSubagent";
    if (e.key === "ArrowDown") return "nextSubagent";
    return null;
  }
  if (e.key === "ArrowUp") return "previousThread";
  if (e.key === "ArrowDown") return "nextThread";
  if (!mac) {
    if (e.key === "ArrowLeft") return "historyBack";
    if (e.key === "ArrowRight") return "historyForward";
  }
  return null;
}
