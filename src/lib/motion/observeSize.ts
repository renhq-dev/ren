import { untrack } from "solid-js";

export function observeSize(elements: readonly Element[], measure: () => void) {
  if (elements.some((element) => element.isConnected)) untrack(measure);
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
  for (const element of elements) observer?.observe(element);
  return Object.assign(() => observer?.disconnect(), {
    observe: (element: Element) => observer?.observe(element),
    unobserve: (element: Element) => observer?.unobserve(element),
  });
}
