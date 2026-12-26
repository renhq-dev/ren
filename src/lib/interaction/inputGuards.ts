import { isMac } from "./keyboardShortcuts";

export interface ImeKeyEvent {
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
  target.addEventListener(
    "keydown",
    (e) => {
      const key = e as KeyboardEvent;
      if (key.key !== keyName) return;
      if (!key.repeat) {
        held.abort();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    },
    options,
  );
  target.addEventListener(
    "keyup",
    (e) => {
      if ((e as KeyboardEvent).key === keyName) held.abort();
    },
    options,
  );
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
