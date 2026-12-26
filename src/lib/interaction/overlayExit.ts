import { onCleanup } from "solid-js";
import { containsAcrossShadows } from "./dialog";
import { isImeKeyEvent } from "./inputGuards";
export const WAAPI_SAFETY_EXIT_MS = 1200;

export const canAnimate = (el: HTMLElement | undefined): el is HTMLElement =>
  typeof el?.animate === "function";

export const setGliding = (els: readonly (HTMLElement | undefined)[], gliding: boolean) => {
  for (const el of els) {
    if (!el) continue;
    if (gliding) el.dataset.gliding = "true";
    else delete el.dataset.gliding;
  }
};

export function bindExitingFocus(
  exiting: HTMLElement,
  onTab: (e: KeyboardEvent, inExiting: (node: Node | null) => boolean) => void,
): void {
  const inExiting = (node: Node | null) => Boolean(node && containsAcrossShadows(exiting, node));
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Tab" && !e.defaultPrevented && !isImeKeyEvent(e)) onTab(e, inExiting);
  };
  const onFocusIn = (e: FocusEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || !inExiting(target)) return;
    const related = e.relatedTarget as HTMLElement | null;
    target.blur();
    if (related && related.isConnected && !inExiting(related) && !related.closest("[inert]")) {
      related.focus({ preventScroll: true });
    }
  };
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", onFocusIn, true);
  onCleanup(() => {
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocusIn, true);
  });
}
