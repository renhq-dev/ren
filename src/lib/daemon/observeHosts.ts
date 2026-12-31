import {
  createEffect,
  createRoot,
  onCleanup,
  onSettled,
  isDisposed,
  getOwner,
  runWithOwner,
  type Accessor,
} from "solid-js";

export function observeHosts<Entry extends { key: string; client: object }>(
  entries: Accessor<readonly Entry[]>,
  open: (entry: Entry, current: () => boolean, setup: (bind: () => void) => void) => () => void,
) {
  const active = new Map<string, { client: object; close: () => void }>();
  let stopped = false;

  const owner = getOwner();
  createEffect(
    () => new Map(entries().map((entry) => [entry.key, { entry, client: entry.client }])),
    (wanted) => {
      if (stopped) return;
      for (const [key, opening] of active) {
        if (wanted.get(key)?.client === opening.client) continue;
        active.delete(key);
        opening.close();
      }
      for (const [key, { entry, client }] of wanted) {
        if (active.has(key)) continue;
        const { scope, dispose } = runWithOwner(owner, () =>
          createRoot((dispose) => ({ scope: getOwner(), dispose })),
        );
        try {
          const release = open(
            entry,
            () => !!scope && !isDisposed(scope),
            (bind) => runWithOwner(scope, bind),
          );
          active.set(key, {
            client,
            close() {
              dispose();
              release();
            },
          });
        } catch (error) {
          dispose();
          throw error;
        }
      }
    },
  );

  const stop = () => {
    stopped = true;
    for (const opening of active.values()) opening.close();
    active.clear();
  };
  if (getOwner()) {
    let settled = false;
    onSettled(() => {
      settled = true;
      return stop;
    });
    onCleanup(() => {
      if (!settled) queueMicrotask(stop);
    });
  }
  return stop;
}
