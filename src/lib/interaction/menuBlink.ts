import { createSignal, getOwner, onCleanup, type Accessor } from "solid-js";
import { prefersReducedMotion } from "../motion/gestures";
import { cancelHoverGlidesWithin } from "../motion/hoverGlide";

export const MENU_SELECTION_BLINK_MS = 85;

export interface MenuSelectionBlink {
  blinkingKey: Accessor<string | null>;
  isBlinking: Accessor<boolean>;
  clear: () => void;
  trigger: (key: string, run: () => void, close: () => void, root?: Node | null) => boolean;
}

export function createMenuSelectionBlink(): MenuSelectionBlink {
  const [blinkingKey, setBlinkingKey] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    setBlinkingKey(null);
  };

  if (getOwner()) onCleanup(clear);

  return {
    blinkingKey,
    isBlinking: () => blinkingKey() !== null,
    clear,
    trigger(key, run, close, root) {
      if (blinkingKey() !== null) return false;
      if (prefersReducedMotion()) {
        run();
        close();
        return true;
      }
      if (root) cancelHoverGlidesWithin(root);
      setBlinkingKey(key);
      run();
      timer = setTimeout(() => {
        timer = undefined;
        setBlinkingKey(null);
        close();
      }, MENU_SELECTION_BLINK_MS);
      return true;
    },
  };
}
