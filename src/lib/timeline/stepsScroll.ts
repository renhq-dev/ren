import { flush } from "solid-js";
import { observeSize } from "../motion/observeSize";
import { distanceFromBottom } from "../motion/scrollAnchor";
import { computeStepRevealDelta } from "./turnStatus";

export function bindStepsScroll(
  list: HTMLElement,
  content: HTMLElement,
  onChange: (following: boolean) => void,
) {
  let following = true;
  const sync = () => {
    following = distanceFromBottom(list) <= 2;
    onChange(following);
  };
  const stop = observeSize([list, content], () => {
    if (following) list.scrollTop = list.scrollHeight;
    sync();
  });
  list.addEventListener("scroll", sync, { passive: true });

  return {
    toggle(apply: () => void, opening: boolean, row: HTMLElement, button: HTMLElement) {
      const top = list.scrollTop;
      apply();
      flush();
      list.scrollTop = following && !opening ? list.scrollHeight : top;
      if (opening) {
        const listTop = list.getBoundingClientRect().top;
        const delta = computeStepRevealDelta({
          btnTop: button.getBoundingClientRect().top - listTop,
          rowBottom: row.getBoundingClientRect().bottom - listTop,
          listHeight: list.clientHeight,
        });
        if (Math.abs(delta) > 0.5) list.scrollTop += delta;
      }
      sync();
    },
    dispose() {
      stop();
      list.removeEventListener("scroll", sync);
    },
  };
}
