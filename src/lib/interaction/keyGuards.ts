import { isImeComposing, type ImeKeyEvent } from "./ime";
import { isMac } from "./keyboardShortcuts";

export function isImeKeyEvent(e: ImeKeyEvent): boolean {
  return isImeComposing(e);
}

export function isModKey(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey">, mac = isMac()): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export function isKeyboardActivation(
  e: Pick<MouseEvent, "detail"> & { pointerType?: string },
): boolean {
  return e.detail === 0 && !e.pointerType;
}

export function blockRepeatedEnter(e: KeyboardEvent): boolean {
  if (e.key !== "Enter" || !e.repeat) return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}
