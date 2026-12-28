import { ignoreHeldKey, isKeyboardActivation } from "./inputGuards";
import { canTakeFocus, tabbableIn, topModalPanel } from "./overlay";

const COMPOSER_INPUT_SELECTOR = '[data-composer-input]:not(:disabled):not([aria-disabled="true"])';
const FALLBACK_COMPOSER_SELECTOR = 'textarea:not(:disabled):not([aria-disabled="true"])';

export function queryComposerInput(
  scope: ParentNode | null | undefined,
): HTMLTextAreaElement | null {
  if (!scope || typeof (scope as { querySelector?: unknown }).querySelector !== "function") {
    return null;
  }
  const marked = scope.querySelector<HTMLTextAreaElement>(COMPOSER_INPUT_SELECTOR);
  if (marked) return marked;
  if (scope.querySelector("[data-composer-input]")) return null;
  return scope.querySelector<HTMLTextAreaElement>(FALLBACK_COMPOSER_SELECTOR);
}

export function isFocusLost(within?: Node | null): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active || active === document.body || ("isConnected" in active && !active.isConnected)) {
    return true;
  }
  return Boolean(within?.contains(active));
}

export function focusOverlayFallback(): void {
  if (!isFocusLost()) return;
  (topModalPanel() ?? document.getElementById("main-content"))?.focus({ preventScroll: true });
}

export function isFocusableTarget(el: HTMLElement | null | undefined): el is HTMLElement {
  return canTakeFocus(el, { includeAriaDisabled: false, requireLayout: false });
}

export function focusablesInScope(root: ParentNode | null | undefined): HTMLElement[] {
  if (!root || typeof (root as { querySelectorAll?: unknown }).querySelectorAll !== "function") {
    return [];
  }
  return tabbableIn(root, { includeAriaDisabled: false, requireLayout: false });
}

export function focusFirstAvailable(
  candidates: readonly (HTMLElement | null | undefined)[],
  options?: { reveal?: boolean },
): boolean {
  for (const candidate of candidates) {
    if (!isFocusableTarget(candidate)) continue;
    candidate.focus({ preventScroll: true });
    if (typeof document === "undefined" || document.activeElement === candidate) {
      if (options?.reveal && typeof candidate.scrollIntoView === "function") {
        candidate.scrollIntoView({ block: "nearest" });
      }
      return true;
    }
  }
  return false;
}

export function pickNeighbor<T>(items: readonly T[], index: number): T | null {
  if (index < 0 || items.length <= 1) return null;
  return items[index + 1] ?? items[index - 1] ?? null;
}

export function findComposerInput(from?: Element | null): HTMLTextAreaElement | null {
  if (typeof document === "undefined") return null;
  const dialog = from?.closest('[role="dialog"]');
  if (dialog) return null;
  const scope = from?.closest("main") ?? document;
  const el = queryComposerInput(scope);
  return isFocusableTarget(el) ? el : null;
}

export function findNextNoticeAction(scope: ParentNode | null | undefined): HTMLElement | null {
  if (!scope || typeof (scope as { querySelectorAll?: unknown }).querySelectorAll !== "function") {
    return null;
  }
  for (const notice of scope.querySelectorAll<HTMLElement>("[data-floating-notice]:not([inert])")) {
    if (notice.inert) continue;
    const action = notice.querySelector<HTMLElement>(
      '[data-notice-dismiss]:not(:disabled, [aria-disabled="true"]), button:not(:disabled, [aria-disabled="true"])',
    );
    if (action) return action;
  }
  return null;
}

export function dismissSwipedFloatingNotice(
  noticeEl: HTMLElement | undefined,
  dismiss: () => void,
  restore: (scope: HTMLElement | null) => void,
): void {
  const scope =
    noticeEl?.closest<HTMLElement>('[role="dialog"]') ??
    noticeEl?.closest<HTMLElement>("main") ??
    null;
  const owned = Boolean(noticeEl?.contains(document.activeElement));
  dismiss();
  if (!owned) return;
  queueMicrotask(() => {
    if (!isFocusLost(noticeEl)) return;
    restore(scope);
  });
}

export function dismissFloatingNotice(
  e: MouseEvent & { currentTarget: HTMLElement },
  dismiss: () => void,
  restore: (scope: HTMLElement | null) => void,
): void {
  const noticeEl = e.currentTarget.closest<HTMLElement>("[data-floating-notice]") ?? undefined;
  if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
  dismissSwipedFloatingNotice(noticeEl, dismiss, restore);
}
