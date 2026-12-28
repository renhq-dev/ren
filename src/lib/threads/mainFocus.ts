import { focusFirstAvailable, isFocusLost } from "../interaction/focusHandoff";
import { isCoarsePointer } from "../platform/media";

export const STAGE_TITLE_FOCUS_KEY = "thread-title";

export function suppressStageMouseFocus(e: MouseEvent & { currentTarget: HTMLElement }): void {
  if (e.defaultPrevented) return;
  const main = e.currentTarget;
  const timeline =
    e.target instanceof Element && isCoarsePointer()
      ? e.target.closest<HTMLElement>("[data-timeline-scroll]")
      : null;
  main.removeAttribute("tabindex");
  timeline?.removeAttribute("tabindex");
  setTimeout(() => {
    main.tabIndex = -1;
    if (timeline) timeline.tabIndex = 0;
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
