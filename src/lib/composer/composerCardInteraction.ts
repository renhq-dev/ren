import { isCoarsePointer } from "../platform/media";

interface ComposerCardInteractionOptions {
  isDictating: () => boolean;
  isMenuOpen: () => boolean;
  shouldReturnFocusToInput: () => boolean;
  getTextarea: () => HTMLTextAreaElement | undefined;
  focusInput: () => void;
}

export function createComposerCardHandlers(options: ComposerCardInteractionOptions) {
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || options.isDictating() || !options.isMenuOpen()) return;
    const target = e.target as HTMLElement | null;
    if (!target || target.closest("[data-picker-popover]")) return;
    if (target.closest('[aria-expanded="true"]')) return;
    if (options.shouldReturnFocusToInput()) options.focusInput();
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || options.isDictating() || isCoarsePointer()) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        'textarea, select, [contenteditable], input:not([type="checkbox"], [type="radio"])',
      )
    ) {
      return;
    }
    const active = document.activeElement;
    const textarea = options.getTextarea();
    const inTextarea = Boolean(textarea && active === textarea);
    const inPopover = Boolean(active?.closest("[data-picker-popover]"));
    if (!inTextarea && !inPopover) return;
    if (target.closest("[data-picker-popover], [data-suggestion-popover]")) {
      if (!inPopover) return;
      const tab = target.closest<HTMLElement>('[role="tab"], [role="radio"]');
      if (tab) {
        if (!tab.matches(':disabled, [aria-disabled="true"]')) {
          e.preventDefault();
          tab.focus({ preventScroll: true });
        }
        return;
      }
      const inScrollbar =
        (target.scrollHeight > target.clientHeight && e.offsetX >= target.clientWidth) ||
        (target.scrollWidth > target.clientWidth && e.offsetY >= target.clientHeight);
      if (!inScrollbar) e.preventDefault();
      return;
    }
    e.preventDefault();
  };

  const onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || options.isDictating()) return;
    if (
      target.closest(
        "button, a, input, textarea, [data-picker-popover], [data-suggestion-popover], [data-zoomable='true']",
      )
    ) {
      return;
    }
    options.focusInput();
  };

  return { onPointerDown, onMouseDown, onClick };
}
