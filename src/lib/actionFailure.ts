import { createSignal } from "solid-js";

const [actionFailure, setFailure] = createSignal<string | null>(null);

export { actionFailure };

export function reportActionFailure(message: string): void {
  setFailure(message);
}

export function dismissActionFailure(): void {
  setFailure(null);
}
