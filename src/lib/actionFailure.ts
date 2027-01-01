import { createRoot, createSignal } from "solid-js";

const [failureQueue, setFailureQueue] = createRoot(() => createSignal<readonly string[]>([]));

export function actionFailure(): string | null {
  return failureQueue()[0] ?? null;
}

export function actionFailureCount(): number {
  return failureQueue().length;
}

export function reportActionFailure(message: string): void {
  if (!message) return;
  setFailureQueue((prev) => (prev.includes(message) ? prev : [...prev, message]));
}

export function dismissActionFailure(): void {
  setFailureQueue((prev) => (prev.length <= 1 ? [] : prev.slice(1)));
}

export function clearActionFailures(): void {
  setFailureQueue([]);
}
