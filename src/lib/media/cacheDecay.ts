import { onVisibilityChange } from "../platform/wake";

export const CACHE_TRIM_DELAY_MS = 15_000;

export function bindCacheDecay(trim: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const schedule = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      trim();
    }, CACHE_TRIM_DELAY_MS);
  };
  const focus = () => {
    if (document.visibilityState !== "hidden") cancel();
  };
  const stop = onVisibilityChange((hidden) => (hidden ? schedule() : cancel()));
  window.addEventListener("blur", schedule);
  window.addEventListener("focus", focus);
  if (document.visibilityState === "hidden") schedule();
  return () => {
    cancel();
    stop();
    window.removeEventListener("blur", schedule);
    window.removeEventListener("focus", focus);
  };
}
