import { getOwner, onCleanup } from "solid-js";
import { isImeKeyEvent, isPlainKey } from "./inputGuards";
import { allEnabled, HORIZONTAL_LIST_KEYS, moveListIndex, VERTICAL_LIST_KEYS } from "./listNav";
import { createTypeahead, isTypeaheadKey, matchTypeahead, type Typeahead } from "./typeahead";

export const MENU_ITEMS = ["menuitem", "menuitemradio", "menuitemcheckbox"]
  .map((role) => `[role="${role}"]:not(:disabled):not([aria-disabled="true"])`)
  .join(", ");
export const LISTBOX_OPTIONS = '[role="option"]:not(:disabled):not([aria-disabled="true"])';
export const TOOLBAR_ITEMS = 'button:not(:disabled):not([aria-disabled="true"])';

type RovingKey = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey"> & {
  shiftKey?: boolean;
};

interface RovingIndexOptions {
  axis?: "vertical" | "horizontal";
  typeahead?: boolean;
}

export function rovingFocusIndex(
  e: RovingKey,
  labels: readonly string[],
  current: number,
  typeahead: Typeahead,
  options: RovingIndexOptions = {},
): number | null {
  const keys = options.axis === "horizontal" ? HORIZONTAL_LIST_KEYS : VERTICAL_LIST_KEYS;
  const move = isPlainKey(e) ? keys[e.key] : undefined;
  if (move) {
    typeahead.reset();
    const next = moveListIndex(allEnabled(labels.length), current, move, true);
    return next < 0 ? null : next;
  }
  if (options.typeahead === false || !isTypeaheadKey(e) || labels.length === 0) return null;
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

const DEFAULT_PREFERRED = '[aria-selected="true"], [aria-checked="true"], [aria-current="true"]';

const isVisibleItem = (el: HTMLElement) => !el.closest("[hidden], [inert]");

const isEnabledItem = (el: HTMLElement) =>
  !el.matches(":disabled") && el.getAttribute("aria-disabled") !== "true";

interface RovingFocusOptions extends RovingIndexOptions {
  items: string;
  reveal?: boolean | undefined;
}

export function createRovingFocus(options: RovingFocusOptions): (e: KeyboardEvent) => void {
  const typeahead = createTypeahead();
  return (e) => {
    if (e.defaultPrevented || isImeKeyEvent(e) || isTextEntry(e.target)) return;
    const list = e.currentTarget;
    if (!(list instanceof HTMLElement)) return;
    const rows = [...list.querySelectorAll<HTMLElement>(options.items)].filter(isVisibleItem);
    const active = document.activeElement;
    const current = rows.findIndex((row) => row === active);
    const next = rovingFocusIndex(e, rows.map(rowLabel), current, typeahead, options);
    if (next === null) return;
    e.preventDefault();
    const row = next >= 0 ? rows.at(next) : undefined;
    if (!row) return;
    row.focus({ preventScroll: true });
    if (options.reveal !== false && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };
}

interface RovingTabIndexOptions {
  items: string;
  preferred?: string | undefined;
}

export function attachRovingTabIndex(
  container: HTMLElement,
  options: RovingTabIndexOptions,
): () => void {
  const preferred = options.preferred ?? DEFAULT_PREFERRED;
  const disabledSelector = options.items.includes(':not([aria-disabled="true"])')
    ? options.items
        .replaceAll(":not(:disabled)", "")
        .replaceAll(':not([aria-disabled="true"])', '[aria-disabled="true"]')
    : null;
  let lastActive: HTMLElement | null = null;
  let focusedIndex = -1;
  let disposed = false;

  const sync = () => {
    if (disposed) return;
    if (disabledSelector) {
      for (const el of container.querySelectorAll<HTMLElement>(disabledSelector)) {
        if (el.tabIndex !== -1) el.tabIndex = -1;
      }
    }
    const rows = [...container.querySelectorAll<HTMLElement>(options.items)].filter(isVisibleItem);
    const focused = document.activeElement;
    const previousIndex = focusedIndex;
    focusedIndex = rows.findIndex((row) => row === focused);
    if (
      previousIndex >= 0 &&
      lastActive &&
      !rows.includes(lastActive) &&
      (focused === document.body ||
        (focused === lastActive && (lastActive.matches(":disabled") || !isVisibleItem(lastActive))))
    ) {
      const next = rows[Math.min(previousIndex, rows.length - 1)];
      if (next && !next.closest('[aria-hidden="true"]')) next.focus({ preventScroll: true });
      if (document.activeElement !== focused) return;
    }
    if (rows.length === 0) return;
    let active: HTMLElement | undefined;
    if (focused instanceof HTMLElement && focusedIndex >= 0) {
      active = focused;
      lastActive = focused;
    } else if (lastActive && rows.includes(lastActive) && isEnabledItem(lastActive)) {
      active = lastActive;
    } else {
      active =
        rows.find((row) => isEnabledItem(row) && row.matches(preferred)) ??
        rows.find(isEnabledItem) ??
        rows[0];
    }
    for (const row of rows) {
      const next = row === active ? 0 : -1;
      if (row.tabIndex !== next) row.tabIndex = next;
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    if (!(e.target instanceof HTMLElement)) return;
    const item = e.target.closest<HTMLElement>(options.items);
    if (!item || !container.contains(item)) return;
    lastActive = item;
    sync();
  };

  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget) focusedIndex = -1;
    else queueMicrotask(sync);
  };
  container.addEventListener("focusout", onFocusOut);
  container.addEventListener("focusin", onFocusIn);
  const observer = new MutationObserver(sync);
  observer.observe(container, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "disabled",
      "aria-disabled",
      "aria-selected",
      "aria-checked",
      "aria-current",
      "hidden",
      "inert",
    ],
  });
  sync();
  queueMicrotask(sync);

  const cleanup = () => {
    disposed = true;
    container.removeEventListener("focusout", onFocusOut);
    container.removeEventListener("focusin", onFocusIn);
    observer.disconnect();
  };
  return cleanup;
}

export function rovingTabIndexRef(
  options: RovingTabIndexOptions,
): (container: HTMLElement) => void {
  let cleanup: (() => void) | null = null;
  if (getOwner()) {
    onCleanup(() => {
      cleanup?.();
      cleanup = null;
    });
  }
  return (container) => {
    cleanup?.();
    cleanup = attachRovingTabIndex(container, options);
  };
}
