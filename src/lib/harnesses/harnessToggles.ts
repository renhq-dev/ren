import { createEffect, createSignal, untrack } from "solid-js";

export function createSettledToggles(
  pending: () => ReadonlyMap<string, boolean>,
  onSettled: (harnessIds: readonly string[]) => void,
) {
  const [waiting, setWaiting] = createSignal<readonly string[]>([]);
  createEffect(() => {
    const settled = waiting().filter((harnessId) => !pending().has(harnessId));
    if (settled.length === 0) return;
    setWaiting((list) => list.filter((harnessId) => !settled.includes(harnessId)));
    untrack(() => onSettled(settled));
  });
  return (harnessId: string) =>
    setWaiting((list) => [...list.filter((p) => p !== harnessId), harnessId]);
}
