import { isMac } from "./keyboardShortcuts";

interface ImeKeyEvent {
  isComposing: boolean;
  keyCode?: number | undefined;
}

export function isImeComposing(event: ImeKeyEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function isImeKeyEvent(e: ImeKeyEvent): boolean {
  return isImeComposing(e);
}

export function isDisabled(el: Pick<Element, "matches">): boolean {
  return el.matches(':disabled, [aria-disabled="true"]');
}

export function isModKey(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey">, mac = isMac()): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

export function isPlainKey(
  e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey"> & { shiftKey?: boolean },
): boolean {
  return !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
}

export function canHandlePlainKey(e: KeyboardEvent): boolean {
  return !e.defaultPrevented && !isImeKeyEvent(e) && isPlainKey(e);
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

type KeyTarget = Pick<EventTarget, "addEventListener">;

export function ignoreHeldKey(
  keyName = "Enter",
  target: KeyTarget | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!target || typeof target.addEventListener !== "function") return;
  const held = new AbortController();
  const options = { capture: true, signal: held.signal };
  const handle = (e: Event & Partial<Pick<KeyboardEvent, "key" | "repeat">>) => {
    if (e.key !== keyName) return;
    if (e.type === "keyup" || !e.repeat) {
      held.abort();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  target.addEventListener("keydown", handle, options);
  target.addEventListener("keyup", handle, options);
}

export function activateOnEnter(
  e: Pick<KeyboardEvent, "repeat">,
  activate: () => boolean,
  target: KeyTarget = window,
): void {
  if (e.repeat) return;
  if (activate()) ignoreHeldKey("Enter", target);
}

export function createPressToggle(open: () => boolean) {
  let openAtPress = false;
  return {
    press: () => {
      openAtPress = open();
    },
    closes: (e?: MouseEvent): boolean => {
      const closes = openAtPress && Boolean(e?.detail);
      openAtPress = false;
      return closes;
    },
  };
}
