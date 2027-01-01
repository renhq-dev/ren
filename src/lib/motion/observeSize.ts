import { untrack } from "solid-js";

export function observeSize(
  elements: readonly Element[],
  measure: () => void,
  options?: ResizeObserverOptions,
) {
  if (elements.some((element) => element.isConnected)) untrack(measure);
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
  const watch = (element: Element) =>
    options ? observer?.observe(element, options) : observer?.observe(element);
  for (const element of elements) watch(element);
  return Object.assign(() => observer?.disconnect(), {
    observe: watch,
    unobserve: (element: Element) => observer?.unobserve(element),
  });
}
