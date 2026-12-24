import { isImeKeyEvent, isModKey } from "../interaction/keyGuards";
import { isMac } from "../interaction/keyboardShortcuts";

type ComposerKeyEvent = Pick<
  KeyboardEvent,
  "key" | "shiftKey" | "metaKey" | "ctrlKey" | "altKey" | "isComposing"
> & { keyCode?: number; repeat?: boolean };

export function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

export function suggestionActionForKey(
  event: ComposerKeyEvent,
): "next" | "previous" | "accept" | null {
  if (isImeKeyEvent(event)) return null;
  if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) return "next";
  if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) return "previous";
  if (event.key !== "Tab" && event.key !== "Enter") return null;
  if (event.repeat) return null;
  return event.shiftKey || event.metaKey || event.ctrlKey || event.altKey ? null : "accept";
}

export function predictionActionForKey(
  event: ComposerKeyEvent,
  hasPrediction: boolean,
): "accept" | null {
  if (!hasPrediction || event.repeat) return null;
  if (isImeKeyEvent(event)) return null;
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return null;
  return event.key === "Tab" ? "accept" : null;
}

export function submitModeForKey(
  event: ComposerKeyEvent,
  {
    touchKeyboard,
    canQueue,
    mac = isMac(),
  }: { touchKeyboard: boolean; canQueue: boolean; mac?: boolean },
): "send" | "queue" | null {
  if (event.key !== "Enter" || event.repeat) return null;
  if (isImeKeyEvent(event)) return null;
  if (event.shiftKey || event.altKey) return null;
  if (isModKey(event, mac)) return "send";
  if (event.metaKey || event.ctrlKey) return null;
  if (touchKeyboard) return null;
  return canQueue ? "queue" : "send";
}
