import { createRenderEffect, onCleanup, untrack, type Accessor } from "solid-js";
import { takeSettledUpload } from "./fileAttachments";
import type { QueueAttachment } from "./queue";

export function createAttachmentArrival(sessionKey: Accessor<string | null | undefined>) {
  let lastSession = untrack(sessionKey);
  let suppressed = false;
  let disposed = false;

  const suppress = () => {
    if (suppressed) return;
    suppressed = true;
    queueMicrotask(() => {
      if (!disposed) suppressed = false;
    });
  };

  const syncSession = () => {
    const current = untrack(sessionKey);
    if (current === lastSession) return;
    lastSession = current;
    suppress();
  };

  suppress();
  createRenderEffect(() => {
    sessionKey();
    syncSession();
  });
  onCleanup(() => {
    disposed = true;
  });

  const shouldAnimate = (attachment?: QueueAttachment): boolean => {
    const wasPending = attachment !== undefined && takeSettledUpload(attachment);
    syncSession();
    return !suppressed && !wasPending;
  };

  return { shouldAnimate };
}
