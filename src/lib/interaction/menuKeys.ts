import { LISTBOX_OPTIONS } from "./rovingFocus";

export const FIRST_MENU_ITEM = "button:not(:disabled), a[href], input:not(:disabled)";
export const MENU_ITEM_FIRST: readonly string[] = [FIRST_MENU_ITEM];
export const SELECTED_OPTION_FIRST: readonly string[] = [
  '[role="option"][aria-selected="true"]:not(:disabled)',
  LISTBOX_OPTIONS,
];
export const CHECKED_CHOICE_FIRST: readonly string[] = [
  '[role="radio"][aria-checked="true"]:not(:disabled), input[type="radio"]:checked:not(:disabled)',
  FIRST_MENU_ITEM,
];

export interface MenuFocusEnv {
  requestFrame: (callback: () => void) => number;
  cancelFrame: (handle: number) => void;
  activeElement: () => Element | null;
}

const browserFocusEnv: MenuFocusEnv = {
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  activeElement: () => {
    const active = document.activeElement;
    return active === document.body ? null : active;
  },
};

type MenuFocusOpener = Element | null | undefined | readonly (Element | null | undefined)[];

function matchesOpener(active: Element, opener: MenuFocusOpener): boolean {
  if (Array.isArray(opener)) return opener.includes(active);
  return active === opener;
}

interface FocusableMenuItem {
  focus: (options?: FocusOptions) => void;
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
}

export function focusFirstMenuItem(
  panel: () =>
    | { querySelector: (selector: string) => Element | FocusableMenuItem | null }
    | null
    | undefined,
  opener: MenuFocusOpener,
  env: MenuFocusEnv = browserFocusEnv,
  targets: readonly string[] = MENU_ITEM_FIRST,
): () => void {
  const handle = env.requestFrame(() => {
    const active = env.activeElement();
    if (active && !matchesOpener(active, opener)) return;
    const root = panel();
    if (!root) return;
    for (const target of targets) {
      const el =
        (root.querySelector(target) as FocusableMenuItem | null) ??
        (typeof HTMLElement !== "undefined" && root instanceof HTMLElement && root.matches(target)
          ? root
          : null);
      if (!el) continue;
      el.focus({ preventScroll: true });
      el.scrollIntoView?.({ block: "nearest" });
      return;
    }
  });
  return () => env.cancelFrame(handle);
}
