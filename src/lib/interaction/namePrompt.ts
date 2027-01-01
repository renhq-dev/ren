import type { JSX } from "@solidjs/web";
import { createRoot, createSignal } from "solid-js";

export interface NameRequest {
  title: string;
  inputLabel: string;
  placeholder: string;
  maxLength: number;
  initialValue: string;
  allowEmpty?: boolean;
  hint?: () => JSX.Element;
  submitLabel: string;
  errorFallback: string;
  normalize: (value: string) => string | null;
  returnFocus?: () => HTMLElement | null | undefined;
  onSubmit: (value: string) => void | Promise<void>;
}

const [request, setRequest] = createRoot(() => createSignal<NameRequest | null>(null));

export const nameRequest = request;

export const requestName = (next: NameRequest) => setRequest(next);

export const clearNameRequest = () => setRequest(null);
