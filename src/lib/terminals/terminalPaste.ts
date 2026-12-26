import { isImeComposing } from "../interaction/inputGuards";
export interface PasteDraft {
  text: string;
}

export const prefillPasteDraft = (
  current: PasteDraft | null,
  opened: PasteDraft,
  clipboard: string,
): PasteDraft | null => (current === opened ? { text: clipboard } : current);

type PasteKeyAction = "insert" | "close" | null;

export function pasteKeyAction(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing"> & {
    keyCode?: number;
    repeat?: boolean;
  },
  inField: boolean,
): PasteKeyAction {
  if (isImeComposing(e)) return null;
  if (e.key === "Escape") return e.repeat ? null : "close";
  if (e.key === "Enter" && !e.shiftKey && inField) return e.repeat ? null : "insert";
  return null;
}
