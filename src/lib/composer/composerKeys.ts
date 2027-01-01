import { isImeKeyEvent, isModKey } from "../interaction/inputGuards";
import { isMac } from "../interaction/keyboardShortcuts";

type ComposerKeyEvent = Pick<
  KeyboardEvent,
  "key" | "shiftKey" | "metaKey" | "ctrlKey" | "altKey" | "isComposing"
> & { keyCode?: number; repeat?: boolean };

export function suggestionActionForKey(
  event: ComposerKeyEvent,
): "next" | "previous" | "accept" | null {
  if (isImeKeyEvent(event)) return null;
  const plain = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
  const ctrlOnly = event.ctrlKey && !event.shiftKey && !event.metaKey && !event.altKey;
  const lower = event.key.toLowerCase();
  if ((plain && event.key === "ArrowDown") || (ctrlOnly && lower === "n")) return "next";
  if ((plain && event.key === "ArrowUp") || (ctrlOnly && lower === "p")) return "previous";
  if (event.key !== "Tab" && event.key !== "Enter") return null;
  if (event.repeat) return null;
  return plain ? "accept" : null;
}

export function predictionActionForKey(
  event: ComposerKeyEvent,
  hasPrediction: boolean,
): "accept" | "dismiss" | null {
  if (!hasPrediction || event.repeat) return null;
  if (isImeKeyEvent(event)) return null;
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key === "Tab") return "accept";
  if (event.key === "Escape") return "dismiss";
  return null;
}

export function isPersistentThinking(
  thread:
    | {
        thinkingOptionId?: string | null | undefined;
        effectiveThinkingOptionId?: string | null | undefined;
        runtimeInfo?: { thinkingOptionId?: string | null | undefined } | null | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!thread) return false;
  const reasoning =
    thread.runtimeInfo?.thinkingOptionId ??
    thread.effectiveThinkingOptionId ??
    thread.thinkingOptionId;
  return reasoning?.trim().toLowerCase() === "persistent";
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
