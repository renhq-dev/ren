import { createSignal, getOwner, onCleanup } from "solid-js";
import { copyText } from "./platform/clipboard";

export const COPY_FEEDBACK_MS = 1500;

export type CopyFeedback = ReturnType<typeof createCopyFeedback>;

export function createCopyFeedback(write: (text: string) => Promise<boolean> = copyText) {
  const [copiedKey, setCopiedKey] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let token = 0;
  let disposed = false;

  const stop = () => {
    token++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const reset = () => {
    stop();
    setCopiedKey(null);
  };

  const copy = async (text: string, key = ""): Promise<boolean> => {
    if (!text || disposed) return false;
    reset();
    const current = token;
    const ok = await write(text);
    if (!ok || disposed || current !== token) return ok;
    setCopiedKey(key);
    timer = setTimeout(() => {
      if (current !== token) return;
      timer = undefined;
      setCopiedKey(null);
    }, COPY_FEEDBACK_MS);
    return true;
  };

  if (getOwner()) {
    onCleanup(() => {
      disposed = true;
      stop();
    });
  }

  return {
    isCopied: (key = "") => copiedKey() === key,
    copy,
    reset,
  };
}
