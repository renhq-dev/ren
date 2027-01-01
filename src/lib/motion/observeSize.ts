import { untrack } from "solid-js";

export function observeSize(
  elements: readonly Element[],
  measure: (entries?: readonly ResizeObserverEntry[]) => void,
  { immediate = true, box }: ResizeObserverOptions & { immediate?: boolean } = {},
) {
  if (immediate && elements.some((element) => element.isConnected)) untrack(measure);
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
  const options = box ? { box } : undefined;
  const watch = (element: Element, targetOptions: ResizeObserverOptions | undefined = options) =>
    targetOptions ? observer?.observe(element, targetOptions) : observer?.observe(element);
  for (const element of elements) watch(element);
  return Object.assign(() => observer?.disconnect(), {
    observe: watch,
    unobserve: (element: Element) => observer?.unobserve(element),
  });
}
