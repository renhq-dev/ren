import { createSignal, onCleanup } from "solid-js";
import { createDelayedPending } from "./pending";

const DONE_LABEL_MS = 1600;

export function createAction(
  run: (isCurrent: () => boolean) => Promise<boolean | void>,
  doneMs = DONE_LABEL_MS,
) {
  const [busy, publishBusy] = createSignal(false);
  let running = false;
  const setBusy = (value: boolean) => {
    running = value;
    publishBusy(value);
  };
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
      setBusy(false);
      setDone(false);
    },
    busy,
    slow: createDelayedPending(busy),
    done,
    start: async () => {
      if (running) return;
      const current = (attempt += 1);
      const isCurrent = () => !disposed && current === attempt;
      clearTimeout(timer);
      setDone(false);
      setBusy(true);
      const succeeded = (await run(isCurrent).catch(() => false)) === true;
      if (!isCurrent()) return;
      setBusy(false);
      setDone(succeeded);
      if (succeeded) timer = setTimeout(() => setDone(false), doneMs);
    },
  };
}
