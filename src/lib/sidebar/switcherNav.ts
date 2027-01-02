import { createEffect } from "solid-js";
import { moveListIndex } from "../interaction/listNav";
import { popoverOpener } from "../interaction/overlay";
import { bindObserver } from "../interaction/reactive";
import { isCoarsePointer } from "../platform/media";

const PAGE_STEP = 8;

export function switcherKeyAction(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "shiftKey" | "ctrlKey" | "altKey">,
): number | "activate" | "peek" | null {
  if (event.shiftKey || event.metaKey) return null;
  const key = event.key;
  if (event.ctrlKey) {
    if (event.altKey) return null;
    if (key.toLowerCase() === "n") return 1;
    if (key.toLowerCase() === "p") return -1;
    return null;
  }
  if (key === "Enter") return event.altKey ? "peek" : "activate";
  if (event.altKey) return null;
  if (key === "ArrowDown") return 1;
  if (key === "ArrowUp") return -1;
  if (key === "PageDown") return PAGE_STEP;
  if (key === "PageUp") return -PAGE_STEP;
  return null;
}

export function moveActiveOption<T extends { key: string }>(
  options: readonly T[],
  current: T | undefined,
  delta: number,
  isLive: (option: T) => boolean = () => true,
): T | undefined {
  if (Math.abs(delta) === 1) {
    const index = moveListIndex(
      options.map(isLive),
      current ? options.indexOf(current) : -1,
      delta > 0 ? "next" : "previous",
      true,
    );
    return index < 0 ? undefined : options[index];
  }
  const live = options.filter(isLive);
  if (live.length === 0) return undefined;
  const currentIdx = current ? live.indexOf(current) : -1;
  const base = currentIdx === -1 ? (delta > 0 ? 0 : live.length - 1) : currentIdx + delta;
  return live[Math.max(0, Math.min(live.length - 1, base))];
}

export function createSwitcherFocus(input: {
  open: () => boolean;
  mobile: () => boolean;
  isActionLocked: () => boolean;
  dialog: () => HTMLElement | undefined;
  field: () => HTMLInputElement | undefined;
  returnFocus?: (() => HTMLElement | null | undefined) | undefined;
  cancelClose: () => void;
}) {
  const { mobile, isActionLocked } = input;
  let openedFromEl: HTMLElement | null = null;
  let lockedFocusTarget: "input" | "dialog" | null = null;

  bindObserver(
    isActionLocked,
    () => {
      const dialogEl = input.dialog();
      const inputEl = input.field();
      const active = document.activeElement;
      if (dialogEl && active instanceof HTMLElement && dialogEl.contains(active)) {
        lockedFocusTarget = active === inputEl ? "input" : "dialog";
        if (active !== dialogEl) dialogEl.focus({ preventScroll: true });
      }
    },
    { defer: true },
  );

  bindObserver(
    () => !isActionLocked() && input.open(),
    () => {
      const target = lockedFocusTarget;
      if (!target) return;
      lockedFocusTarget = null;
      const dialogEl = input.dialog();
      const inputEl = input.field();
      const active = document.activeElement;
      if (
        (!active || active === document.body || active === dialogEl) &&
        (target === "input" || !(mobile() && isCoarsePointer()))
      ) {
        inputEl?.focus({ preventScroll: true });
      }
    },
    { defer: true },
  );

  createEffect(
    () => ({ open: input.open(), active: document.activeElement }),
    ({ open, active }) => {
      input.cancelClose();
      lockedFocusTarget = null;
      if (!open) return;
      const fallback = input.returnFocus?.() ?? null;
      const focusTarget = active instanceof HTMLElement && active !== document.body ? active : null;
      openedFromEl =
        fallback ?? (focusTarget ? popoverOpener(focusTarget) : undefined) ?? focusTarget;
    },
  );

  return () => openedFromEl;
}
