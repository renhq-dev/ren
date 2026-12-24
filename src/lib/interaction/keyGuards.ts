import { isMac } from "./keyboardShortcuts";

export function isImeKeyEvent(e: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return e.isComposing || e.keyCode === 229;
}

export function isModKey(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey">, mac = isMac()): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export function blockRepeatedEnter(e: KeyboardEvent): boolean {
  if (e.key !== "Enter" || !e.repeat) return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}
