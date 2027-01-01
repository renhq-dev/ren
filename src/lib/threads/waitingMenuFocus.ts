import { createEffect, untrack } from "solid-js";

const isDisabledEl = (el: Element): boolean =>
  el instanceof HTMLElement &&
  (el.matches(":disabled") ||
    (el.getAttribute("aria-disabled") === "true" && !el.hasAttribute("data-tooltip")));

export function bindWaitingMenuFocus(input: {
  list: () => HTMLElement | undefined;
  asMenu: () => boolean;
  isOpen: () => boolean;
  targets: readonly string[];
  items: () => unknown;
}) {
  const { asMenu, isOpen } = input;
  const focusPopupTarget = (listEl: HTMLElement) => {
    for (const selector of input.targets) {
      for (const el of listEl.querySelectorAll<HTMLElement>(selector)) {
        if (isDisabledEl(el)) continue;
        el.focus({ preventScroll: true });
        if (typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        return;
      }
    }
    const fallback = asMenu() ? listEl.closest<HTMLElement>("[data-waiting-menu]") : listEl;
    if (fallback && document.activeElement !== fallback) {
      fallback.focus({ preventScroll: true });
    }
  };

  createEffect(
    input.items,
    () => {
      if (!untrack(isOpen)) return undefined;
      const recover = () => {
        const listEl = untrack(input.list);
        if (!listEl?.isConnected) return;
        const panel = listEl.closest<HTMLElement>("[data-waiting-menu]");
        const active = document.activeElement;
        const strandedOnDisabled =
          active !== null && listEl.contains(active) && isDisabledEl(active);
        if (
          !strandedOnDisabled &&
          active &&
          active !== document.body &&
          active !== listEl &&
          active !== panel
        ) {
          return;
        }
        untrack(() => focusPopupTarget(listEl));
      };
      recover();
      const frame = requestAnimationFrame(recover);
      return () => cancelAnimationFrame(frame);
    },
    { defer: true },
  );
}
