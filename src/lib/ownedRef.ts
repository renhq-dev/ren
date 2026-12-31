import { getOwner, onCleanup, onSettled } from "solid-js";

export function ownedRef<T extends Element>(
  bind: (element: T) => () => void,
): (element: T) => void {
  let release: (() => void) | undefined;
  let settled = false;
  const dispose = () => {
    const prev = release;
    release = undefined;
    prev?.();
  };
  if (getOwner()) {
    onSettled(() => {
      settled = true;
      return dispose;
    });
    onCleanup(() => {
      if (!settled && release) queueMicrotask(dispose);
    });
  }
  return (element) => {
    dispose();
    release = bind(element);
  };
}
