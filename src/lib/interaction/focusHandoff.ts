const FOCUSABLE_SELECTOR =
  'button:not(:disabled):not([aria-disabled="true"]), input:not(:disabled):not([aria-disabled="true"]), select:not(:disabled):not([aria-disabled="true"]), textarea:not(:disabled):not([aria-disabled="true"]), a[href], [tabindex]:not([tabindex="-1"])';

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
  return Boolean(within && within.contains(active));
}

export function isFocusableTarget(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || ("isConnected" in el && !el.isConnected)) return false;
  if (
    el.matches?.(':disabled, [aria-disabled="true"]') ||
    el.closest?.("[inert]") ||
    el.closest?.('[aria-hidden="true"]')
  ) {
    return false;
  }
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === "function") {
    const style = view.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }
  }
  return true;
}

export function focusablesInScope(root: ParentNode | null | undefined): HTMLElement[] {
  if (!root || typeof (root as { querySelectorAll?: unknown }).querySelectorAll !== "function") {
    return [];
  }
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => isFocusableTarget(el) && (!el.hasAttribute("tabindex") || el.tabIndex >= 0),
  );
}

export function focusFirstAvailable(
  candidates: readonly (HTMLElement | null | undefined)[],
  options?: { reveal?: boolean },
): boolean {
  for (const candidate of candidates) {
    if (!isFocusableTarget(candidate)) continue;
    candidate.focus({ preventScroll: true });
    if (typeof document === "undefined" || document.activeElement === candidate) {
      if (options?.reveal) candidate.scrollIntoView?.({ block: "nearest" });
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
