import { onCleanup } from "solid-js";

const PRELOAD_DELAY_MS = 1500;

export function preloadSoon(load: () => Promise<unknown>): void {
  const timer = setTimeout(() => void load().catch(() => {}), PRELOAD_DELAY_MS);
  onCleanup(() => clearTimeout(timer));
}
