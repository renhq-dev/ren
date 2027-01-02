import { isDisabled } from "../interaction/inputGuards";
import { isCoarsePointer } from "../platform/media";

interface ComposerCardInteractionOptions {
  isDictating: () => boolean;
  isMenuOpen: () => boolean;
  shouldReturnFocusToInput: () => boolean;
  getTextarea: () => HTMLTextAreaElement | undefined;
  focusInput: () => void;
}

export function handleComposerPopoverMouseDown(e: MouseEvent): void {
  if (e.button !== 0 || isCoarsePointer()) return;
  const { target } = e;
  if (!(target instanceof Element)) return;
  if (
    target.closest(
      'textarea, select, [contenteditable], input:not([type="checkbox"], [type="radio"])',
    )
  ) {
    return;
  }
  const active = document.activeElement;
  if (!active?.closest("[data-picker-popover]")) return;
  const tab = target.closest<HTMLElement>('[role="tab"], [role="radio"]');
  if (tab) {
    if (isDisabled(tab)) return;
    e.preventDefault();
    tab.focus({ preventScroll: true });
    return;
  }
  const inScrollbar =
    (target.scrollHeight > target.clientHeight && e.offsetX >= target.clientWidth) ||
    (target.scrollWidth > target.clientWidth && e.offsetY >= target.clientHeight);
  if (!inScrollbar) e.preventDefault();
}

export function createComposerCardHandlers(options: ComposerCardInteractionOptions) {
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || options.isDictating() || !options.isMenuOpen()) return;
    const { target } = e;
    if (
      !(target instanceof Element) ||
      target.closest('[data-popover-backdrop], [data-picker-popover], [aria-expanded="true"]')
    )
      return;
    if (options.shouldReturnFocusToInput()) options.focusInput();
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || options.isDictating() || isCoarsePointer()) return;
    const { target } = e;
    if (!(target instanceof Element)) return;
    if (
      target.closest(
        'textarea, select, [contenteditable], input:not([type="checkbox"], [type="radio"])',
      )
    ) {
      return;
    }
    const active = document.activeElement;
    const inPopover = Boolean(active?.closest("[data-picker-popover]"));
    if (!inPopover && active !== options.getTextarea()) return;
    if (!target.closest("[data-picker-popover], [data-suggestion-popover]")) {
      e.preventDefault();
      return;
    }
    handleComposerPopoverMouseDown(e);
  };

  const onClick = (e: MouseEvent) => {
    const { target } = e;
    if (!(target instanceof Element) || options.isDictating()) return;
    if (
      target.closest(
        "button, a, input, textarea, [data-popover-backdrop], [data-picker-popover], [data-suggestion-popover], [data-zoomable='true']",
      )
    ) {
      return;
    }
    options.focusInput();
  };

  return { onPointerDown, onMouseDown, onClick };
}
