import { batch, createSignal, onCleanup } from "solid-js";
import { createDelayedPending } from "./pending";

const DONE_LABEL_MS = 1600;

export function createAction(
  run: (isCurrent: () => boolean) => Promise<boolean | void>,
  doneMs = DONE_LABEL_MS,
) {
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    attempt += 1;
    clearTimeout(timer);
  });

  return {
    reset: () => {
      attempt += 1;
      clearTimeout(timer);
      batch(() => {
        setBusy(false);
        setDone(false);
      });
    },
    busy,
    slow: createDelayedPending(busy),
    done,
    start: async () => {
      if (busy()) return;
      const current = (attempt += 1);
      const isCurrent = () => !disposed && current === attempt;
      clearTimeout(timer);
      batch(() => {
        setDone(false);
        setBusy(true);
      });
      const succeeded = (await run(isCurrent).catch(() => false)) === true;
      if (!isCurrent()) return;
      batch(() => {
        setBusy(false);
        setDone(succeeded);
      });
      if (succeeded) timer = setTimeout(() => setDone(false), doneMs);
    },
  };
}
