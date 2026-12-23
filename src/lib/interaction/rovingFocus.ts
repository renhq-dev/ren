import { allEnabled, moveListIndex, VERTICAL_LIST_KEYS } from "./listNav";
import { createTypeahead, isTypeaheadKey, matchTypeahead, type Typeahead } from "./typeahead";

export const MENU_ITEMS = ["menuitem", "menuitemradio", "menuitemcheckbox"]
  .map((role) => `[role="${role}"]:not(:disabled)`)
  .join(", ");
export const LISTBOX_OPTIONS = '[role="option"]:not(:disabled)';

type RovingKey = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">;

export function rovingFocusIndex(
  e: RovingKey,
  labels: readonly string[],
  current: number,
  typeahead: Typeahead,
): number | null {
  const move = VERTICAL_LIST_KEYS[e.key];
  if (move) {
    typeahead.reset();
    const next = moveListIndex(allEnabled(labels.length), current, move, true);
    return next < 0 ? null : next;
  }
  if (!isTypeaheadKey(e) || labels.length === 0) return null;
  if (e.key === " " && !typeahead.typing()) return null;
  return matchTypeahead(labels, typeahead.type(e.key), current);
}

export function rowLabel(row: Element): string {
  let text = "";
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('svg, [aria-hidden="true"]')) continue;
    text += node.textContent ?? "";
  }
  return text;
}

const TEXT_INPUTS = new Set(["text", "search", "url", "email", "tel", "password", "number"]);

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target.isContentEditable) return true;
  return target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type);
}

interface RovingFocusOptions {
  items: string;
  reveal?: boolean;
}

export function createRovingFocus(options: RovingFocusOptions): (e: KeyboardEvent) => void {
  const typeahead = createTypeahead();
  return (e) => {
    if (e.defaultPrevented || e.isComposing || isTextEntry(e.target)) return;
    const list = e.currentTarget;
    if (!(list instanceof HTMLElement)) return;
    const rows = [...list.querySelectorAll<HTMLElement>(options.items)];
    const current = rows.indexOf(document.activeElement as HTMLElement);
    const next = rovingFocusIndex(e, rows.map(rowLabel), current, typeahead);
    if (next === null) return;
    e.preventDefault();
    const row = rows[next];
    if (!row) return;
    row.focus({ preventScroll: true });
    if (options.reveal) row.scrollIntoView?.({ block: "nearest" });
  };
}
