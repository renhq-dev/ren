import { readTranslateY } from "../platform/keyboardFlight";

interface ReadingAnchor {
  el: Element;
  key: string | null;
  top: number;
}

interface ReadingPosition {
  anchors: ReadingAnchor[];
  height: number;
  scrollTop: number;
}

const VERTICAL_STACK_TAGS = new Set(["UL", "OL", "BLOCKQUOTE"]);
const LI_ANCHOR_CHILD_TAGS = new Set(["UL", "OL", "BLOCKQUOTE", "P", "DIV", "PRE"]);
const MAX_ANCHOR_DEPTH = 12;

function findReadingAnchor(
  contentEl: Pick<Element, "children">,
  viewTop: number,
  inset: number,
): ReadingAnchor | null {
  const children = contentEl.children;
  if (!children.length) return null;
  let low = 0;
  let high = children.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const child = children[mid];
    if (!child || typeof child.getBoundingClientRect !== "function") return null;
    if (child.getBoundingClientRect().bottom <= viewTop + inset + 1) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < children.length; i++) {
    const child = children[i];
    if (!child || typeof child.getBoundingClientRect !== "function") continue;
    const rect = child.getBoundingClientRect();
    if (rect.height > 0) {
      return {
        el: child,
        key:
          typeof child.getAttribute === "function" ? child.getAttribute("data-timeline-key") : null,
        top: rect.top - viewTop,
      };
    }
  }
  return null;
}

function markedStack(el: Element): boolean {
  return (
    typeof el.hasAttribute === "function" &&
    (el.hasAttribute("data-timeline-anchor-stack") ||
      el.hasAttribute("data-timeline-segments") ||
      el.hasAttribute("data-markdown-blocks"))
  );
}

function nextAnchorContainer(el: Element): Element | null {
  if (markedStack(el) || VERTICAL_STACK_TAGS.has(el.tagName)) return el;
  const first = el.firstElementChild;
  if (!first) return null;
  if (markedStack(first)) return first;
  if (el.children.length === 1 && VERTICAL_STACK_TAGS.has(first.tagName)) return first;
  return null;
}

function nextAnchorChild(el: Element, viewTop: number, inset: number): ReadingAnchor | null {
  if (el.tagName === "LI") {
    for (let i = 0; i < el.children.length; i++) {
      const child = el.children[i];
      if (!child || typeof child.getBoundingClientRect !== "function") continue;
      const rect = child.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= viewTop + inset + 1) continue;
      if (!LI_ANCHOR_CHILD_TAGS.has(child.tagName)) return null;
      return { el: child, key: null, top: rect.top - viewTop };
    }
    return null;
  }
  const container = nextAnchorContainer(el);
  return container ? findReadingAnchor(container, viewTop, inset) : null;
}

type ReadingContentElement = Pick<HTMLElement, "children"> & {
  style?: Pick<CSSStyleDeclaration, "translate">;
};

function resolveReadingAnchorElement(
  contentEl: ReadingContentElement,
  anchor: ReadingAnchor,
): Element | null {
  if (anchor.el.isConnected) return anchor.el;
  if (!anchor.key) return null;
  for (let i = 0; i < contentEl.children.length; i++) {
    const child = contentEl.children[i];
    if (
      child &&
      typeof child.getAttribute === "function" &&
      child.getAttribute("data-timeline-key") === anchor.key
    ) {
      return child;
    }
  }
  return null;
}

interface ReadingAnchorOptions {
  scrollEl: HTMLElement;
  contentEl: ReadingContentElement;
  isEnabled: () => boolean;
  adjustBy: (delta: number) => void;
}

export function createReadingAnchor({
  scrollEl,
  contentEl,
  isEnabled,
  adjustBy,
}: ReadingAnchorOptions) {
  const scrollStyle = typeof getComputedStyle === "function" ? getComputedStyle(scrollEl) : null;
  const needsFallback = () =>
    typeof scrollEl.getBoundingClientRect === "function" &&
    scrollStyle?.getPropertyValue("overflow-anchor") !== "auto";
  let saved: ReadingPosition | null = null;

  const anchorViewTop = () =>
    scrollEl.getBoundingClientRect().top + readTranslateY(contentEl.style?.translate);

  const captureReadingAnchor = (): ReadingPosition | null => {
    if (typeof scrollEl.getBoundingClientRect !== "function") return null;
    const top = anchorViewTop();
    const inset = Number.parseFloat(scrollStyle?.scrollPaddingTop ?? "") || 0;
    const row = findReadingAnchor(contentEl, top, inset);
    if (!row) return null;
    const anchors: ReadingAnchor[] = [row];
    let current = row;
    for (let depth = 0; depth < MAX_ANCHOR_DEPTH && current.top < inset; depth++) {
      const child = nextAnchorChild(current.el, top, inset);
      if (!child || child.el === current.el) break;
      anchors.push(child);
      current = child;
    }
    return { anchors, height: scrollEl.scrollHeight, scrollTop: scrollEl.scrollTop };
  };

  const restoreReadingAnchor = (position: ReadingPosition, movement = 0): boolean => {
    const viewTop = anchorViewTop();
    for (let i = position.anchors.length - 1; i >= 0; i--) {
      const anchor = position.anchors[i];
      if (!anchor) continue;
      const el =
        i === 0
          ? resolveReadingAnchorElement(contentEl, anchor)
          : anchor.el.isConnected
            ? anchor.el
            : null;
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (i > 0 && rect.height <= 0) continue;
      const top = rect.top - viewTop;
      const delta = top - anchor.top + movement;
      if (Math.abs(delta) > 0.5) {
        adjustBy(delta);
        return true;
      }
      return false;
    }
    return false;
  };

  const compensate = (lastScrollTop: number, force = false, observedHeight?: number): boolean => {
    if (!saved || !isEnabled() || document.hidden || !needsFallback()) return false;
    if (!force) {
      const currentHeight = observedHeight ?? scrollEl.scrollHeight;
      if (currentHeight === saved.height) return false;
    }
    const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const clampedTop = Math.min(lastScrollTop, maxTop);
    const movement = lastScrollTop - saved.scrollTop + (scrollEl.scrollTop - clampedTop);
    const adjusted = restoreReadingAnchor(saved, movement);
    if (adjusted) saved = captureReadingAnchor();
    return adjusted;
  };

  return {
    capture: captureReadingAnchor,
    restore: restoreReadingAnchor,
    compensate,
    needsFallback,
    hasPosition: () => saved !== null,
    remember: () => {
      saved = needsFallback() ? captureReadingAnchor() : null;
    },
    clear: () => {
      saved = null;
    },
  };
}
