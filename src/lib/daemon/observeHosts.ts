import { createEffect, createRoot, onCleanup, untrack, type Accessor } from "solid-js";

export function observeHosts<Entry extends { key: string; client: object }>(
  entries: Accessor<readonly Entry[]>,
  open: (entry: Entry, current: () => boolean) => () => void,
) {
  const active = new Map<string, { client: object; close: () => void }>();
  let stopped = false;

  createEffect(() => {
    if (stopped) return;
    const wanted = new Map(entries().map((entry) => [entry.key, { entry, client: entry.client }]));
    untrack(() => {
      for (const [key, opening] of active) {
        if (wanted.get(key)?.client === opening.client) continue;
        active.delete(key);
        opening.close();
      }
      for (const [key, { entry, client }] of wanted) {
        if (active.has(key)) continue;
        let current = true;
        const dispose = createRoot((release) => {
          try {
            onCleanup(open(entry, () => current));
            return release;
          } catch (error) {
            current = false;
            release();
            throw error;
          }
        });
        active.set(key, {
          client,
          close() {
            current = false;
            dispose();
          },
        });
      }
    });
  });

  const stop = () => {
    stopped = true;
    for (const opening of active.values()) opening.close();
    active.clear();
  };
  onCleanup(stop);
  return stop;
}
