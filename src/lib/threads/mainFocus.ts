import { focusFirstAvailable, isFocusLost } from "../interaction/focusHandoff";

export const STAGE_TITLE_FOCUS_KEY = "thread-title";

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
