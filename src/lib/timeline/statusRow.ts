import { createMemo } from "solid-js";

export const STATUS_TIMER_EXIT_MS = 150;
export const REPLY_HANDOFF_MS = 320;
export const REPLY_SETTLE_MS = 2500;

export function createStatusSwap<T>(read: () => T, resetKey?: () => unknown) {
  return createMemo<{ value: T; key: unknown; animate: boolean }>((prev) => {
    const value = read();
    const key = resetKey?.();
    if (prev && prev.key === key && prev.value === value) return prev;
    return { value, key, animate: Boolean(prev && prev.key === key) };
  });
}
