import { createEffect, createSignal, onSettled } from "solid-js";
import { findHeadingElement } from "./markdownDocument";
import { attachScrollFade, type ScrollFadeHandle } from "../motion/scrollFade";

const HEADING_SCROLL_OFFSET_PX = 16;

function offsetInScroller(el: HTMLElement, root: HTMLElement): number {
  let y = 0;
  let node: Element | null = el;
  while (node instanceof HTMLElement && node !== root) {
    y += node.offsetTop;
    node = node.offsetParent;
  }
  return y;
}

function scrollToHeading(scroller: HTMLElement, heading: HTMLElement) {
  const scrollerRect = scroller.getBoundingClientRect();
  const headingRect = heading.getBoundingClientRect();
  const rectDelta = headingRect.top - scrollerRect.top;
  const offset =
    rectDelta !== 0 || heading.offsetTop === 0
      ? scroller.scrollTop + rectDelta
      : offsetInScroller(heading, scroller);
  scroller.scrollTop = Math.max(0, Math.round(offset - HEADING_SCROLL_OFFSET_PX));
}

function focusHeading(heading: HTMLElement) {
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

export function createMarkdownScroll(
  doc: () => unknown,
  fileIdentity: () => string,
  fragment: () => string | null,
) {
  let scroller: HTMLDivElement | undefined;
  const [fadeHandle, setFadeHandle] = createSignal<ScrollFadeHandle | null>(null);

  onSettled(() => {
    if (!scroller) return undefined;
    const fade = attachScrollFade(scroller, { observeMutations: false });
    setFadeHandle(fade);
    return () => {
      setFadeHandle(null);
      fade.stop();
    };
  });

  createEffect(
    () => ({ doc: doc(), fade: fadeHandle() }),
    ({ fade }) => fade?.update(),
    { defer: true },
  );

  createEffect(
    () => ({ identity: fileIdentity(), fragment: fragment(), doc: doc() }),
    ({ identity, fragment: activeFragment }, previous) => {
      if (!scroller) return;
      const fileChanged = previous !== undefined && previous.identity !== identity;
      if (activeFragment) {
        const heading = findHeadingElement(scroller, activeFragment);
        if (heading) {
          scrollToHeading(scroller, heading);
          return;
        }
      }
      if (fileChanged) scroller.scrollTop = 0;
    },
  );

  const follow = (href: string) => {
    const heading = scroller ? findHeadingElement(scroller, href) : null;
    if (heading && scroller) {
      scrollToHeading(scroller, heading);
      focusHeading(heading);
    }
  };
  return {
    ref: (el: HTMLDivElement) => {
      scroller = el;
    },
    follow,
  };
}
