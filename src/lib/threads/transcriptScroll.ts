import { createEffect, createSignal, onCleanup, onSettled } from "solid-js";
import { isScrollKeyBlocked } from "../interaction/overlay";
import { bindBottomAnchor, type BottomAnchor } from "../motion/scrollAnchor";
import { edgeFadeRef } from "../motion/scrollFade";

export function createTranscriptScroll(
  loaded: () => boolean,
  frameEl: () => HTMLElement | undefined,
) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  const [revealed, setRevealed] = createSignal(false);
  let scrollEl: HTMLDivElement | undefined;
  let columnEl: HTMLDivElement | undefined;
  let anchor: BottomAnchor | null = null;
  let disposed = false;
  let revealFrame = 0;

  const bindFade = edgeFadeRef({
    frameEl,
    contentEl: () => columnEl,
    suppressEnd: stickToBottom,
  });
  const ensureAnchor = (): BottomAnchor | null => {
    if (anchor || disposed || !scrollEl || !columnEl) return anchor;
    anchor = bindBottomAnchor({
      scrollEl,
      contentEl: columnEl,
      isEnabled: revealed,
      isKeyBlocked: isScrollKeyBlocked,
      onChange: setStickToBottom,
    });
    return anchor;
  };
  onSettled(() => {
    ensureAnchor();
    if (scrollEl) bindFade(scrollEl);
  });
  onCleanup(() => {
    disposed = true;
    cancelAnimationFrame(revealFrame);
    anchor?.dispose();
  });

  createEffect(loaded, (isLoaded) => {
    cancelAnimationFrame(revealFrame);
    revealFrame = 0;
    if (!isLoaded) {
      setRevealed(false);
      return;
    }
    ensureAnchor()?.grace(450);
    revealFrame = requestAnimationFrame(() => {
      revealFrame = 0;
      const current = ensureAnchor();
      current?.grace(450);
      if (stickToBottom()) current?.write();
      setRevealed(true);
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0;
        if (stickToBottom()) {
          const settled = ensureAnchor();
          settled?.grace(350);
          settled?.sync();
        }
      });
    });
  });

  return {
    revealed,
    stickToBottom,
    ensureAnchor,
    scrollRef: (el: HTMLDivElement) => {
      scrollEl = el;
    },
    columnRef: (el: HTMLDivElement) => {
      columnEl = el;
    },
  };
}
