export const STAGE_TITLE_FOCUS_KEY = "thread-title";

const LANDINGS = [
  `[data-top-bar-header] [data-focus-key="${STAGE_TITLE_FOCUS_KEY}"]`,
  "[data-thread-row-active] button",
];

export function focusOpenedThread(): void {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    for (const selector of LANDINGS) {
      const el = document.querySelector<HTMLElement>(selector);
      el?.focus({ preventScroll: true });
      if (el && document.activeElement === el) return;
    }
  });
}
