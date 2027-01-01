import { onWake } from "../platform/wake";

const RETRY_DELAYS = [1000, 3000, 10_000];

export function createCatalogRetry(refresh: () => void) {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWake: (() => void) | undefined;

  const cancel = () => {
    clearTimeout(timer);
    stopWake?.();
    stopWake = undefined;
  };
  const reset = () => {
    cancel();
    attempt = 0;
  };
  const run = () => {
    cancel();
    refresh();
  };
  const schedule = () => {
    if (stopWake) return;
    stopWake = onWake(run);
    const delay = RETRY_DELAYS[attempt++];
    if (delay !== undefined) timer = setTimeout(run, delay);
  };
  return { schedule, reset, waiting: () => Boolean(stopWake) };
}
