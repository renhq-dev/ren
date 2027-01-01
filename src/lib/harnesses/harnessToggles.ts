import { createEffect, onSettled as afterFlush } from "solid-js";

export function createSettledToggles(
  pending: () => ReadonlyMap<string, boolean>,
  onSettled: (harnessIds: readonly string[]) => void,
) {
  const waiting = new Set<string>();
  const settle = (active: ReadonlyMap<string, boolean>) => {
    const settled = [...waiting].filter((id) => !active.has(id));
    for (const id of settled) waiting.delete(id);
    if (settled.length) onSettled(settled);
  };
  createEffect(pending, settle);
  return (harnessId: string) => {
    waiting.delete(harnessId);
    waiting.add(harnessId);
    afterFlush(() => settle(pending()));
  };
}
