import { focusFirstAvailable, isFocusLost } from "../interaction/focusHandoff";
import { isCoarsePointer } from "../platform/media";

export const STAGE_TITLE_FOCUS_KEY = "thread-title";

export function suppressStageMouseFocus(e: MouseEvent & { currentTarget: HTMLElement }): void {
  const main = e.currentTarget;
  if (e.defaultPrevented || !(e.target instanceof Element) || !main.contains(e.target)) return;
  const paused = new Map([[main, main.tabIndex]]);
  if (isCoarsePointer()) {
    for (const el of e.composedPath()) {
      if (el === main) break;
      if (!(el instanceof HTMLElement) || !el.hasAttribute("tabindex")) continue;
      const role = el.getAttribute("role");
      if (role === "region" || role === "group" || el.hasAttribute("data-timeline-key")) {
        paused.set(el, el.tabIndex);
      }
    }
  }
  for (const el of paused.keys()) el.setAttribute("tabindex", "");
  setTimeout(() => {
    for (const [el, index] of paused) {
      if (el.getAttribute("tabindex") === "") el.tabIndex = index;
    }
  }, 0);
}

export function focusOpenedThread(fromRow?: Element | null): void {
  requestAnimationFrame(() => {
    if (!isFocusLost(fromRow)) return;
    const title = document.querySelector<HTMLElement>(
      `[data-top-bar-header] [data-focus-key="${STAGE_TITLE_FOCUS_KEY}"]`,
    );
    const row = document.querySelector<HTMLElement>("[data-thread-row-active] button");
    const main = document.querySelector<HTMLElement>("#main-content");
    focusFirstAvailable(fromRow ? [row, title, main] : [title, row, main], { reveal: true });
  });
}
