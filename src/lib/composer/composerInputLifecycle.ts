import { createEffect, onFlush, untrack, type Accessor } from "solid-js";
import { focusFirstAvailable, isFocusableTarget, isFocusLost } from "../interaction/focusHandoff";
import { announcePolite } from "../interaction/liveAnnouncement";
import { t } from "../i18n/runtime";
import { SCROLL_FADE_SM } from "../motion/scrollFade";
import { createAnimationFrames } from "../platform/clock";
import { isCoarsePointer } from "../platform/media";
import type { OptimisticStore } from "./optimistic";

interface ComposerInputLifecycleOptions {
  text: Accessor<string>;
  layered: Accessor<boolean>;
  sessionKey: Accessor<string | null>;
  threadId: Accessor<string | null>;
  draftMode: Accessor<boolean>;
  focusKey: Accessor<number>;
  creating: Accessor<boolean>;
  preview: Accessor<unknown>;
  textarea: () => HTMLTextAreaElement | undefined;
  dictationLayer: () => HTMLDivElement | undefined;
  dictationCaret: () => HTMLSpanElement | undefined;
  syncMentionLayerScroll: () => void;
  scheduleSettle: () => void;
  clearComposing: () => void;
  closeSuggestions: () => void;
  clearSelection: () => void;
  clearMentionHistory: () => void;
  resetRecall: () => void;
  noteRecallEdit: () => void;
}

export function bindComposerInputLifecycle(options: ComposerInputLifecycleOptions): void {
  let refocusThreadId: string | null = null;

  createEffect(options.layered, (layered) => {
    if (layered) options.syncMentionLayerScroll();
  });
  createEffect(
    options.text,
    () => {
      options.scheduleSettle();
    },
    { defer: true },
  );
  createEffect(
    options.sessionKey,
    () => {
      options.resetRecall();
    },
    { defer: true },
  );
  createEffect(
    options.text,
    () => {
      options.noteRecallEdit();
    },
    { defer: true },
  );

  createEffect(
    () => [options.threadId(), options.draftMode(), options.focusKey()] as const,
    ([, inDraft, key], prev) => {
      options.closeSuggestions();
      options.clearSelection();
      options.scheduleSettle();
      if (!inDraft) return undefined;
      const textarea = options.textarea();
      if (key < 0 && (!prev?.[1] || key !== prev[2])) {
        if (textarea && document.activeElement === textarea) textarea.blur();
        return undefined;
      }
      if (isCoarsePointer() || key <= 0 || key === prev?.[2]) return undefined;
      const frame = requestAnimationFrame(() => {
        options.textarea()?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    },
  );

  createEffect(
    () => [options.threadId(), options.creating()] as const,
    ([id, isCreating]) => {
      const textarea = options.textarea();
      if (isCreating) {
        if (!textarea || document.activeElement !== textarea) return;
        refocusThreadId = id;
        textarea.blur();
        return;
      }
      const shouldRefocus = id !== null && id === refocusThreadId;
      refocusThreadId = null;
      if (shouldRefocus && !isCoarsePointer() && document.activeElement === document.body) {
        textarea?.focus({ preventScroll: true });
      }
    },
  );

  createEffect(options.sessionKey, () => {
    options.clearMentionHistory();
    options.clearComposing();
  });

  createEffect(options.preview, (preview) => {
    const anchor = options.dictationCaret();
    const layer = options.dictationLayer();
    if (!preview || !layer || !anchor) return;
    layer.scrollTop =
      anchor.offsetTop + anchor.offsetHeight + SCROLL_FADE_SM + 8 - layer.clientHeight;
  });
}

interface ConfirmedSendReconciliationOptions {
  threadId: Accessor<string | null>;
  optimistic: () => OptimisticStore;
  snapshot: (id: string) => {
    rejectedSend?: { restoredIntoDraft: boolean; messageId: string } | null | undefined;
    failedSend?: { messageId?: string | null | undefined } | null | undefined;
  };
  reconcileConfirmed: (id: string, confirmed: ReadonlySet<string>) => boolean;
  bannerMessage: () => string | null | undefined;
  errorBanner: () => HTMLDivElement | undefined;
  card: () => HTMLFormElement | undefined;
  textarea: () => HTMLTextAreaElement | undefined;
  focusInput: () => void;
  resizeInput: () => void;
}

export function bindConfirmedSendReconciliation(options: ConfirmedSendReconciliationOptions): void {
  const frames = createAnimationFrames();
  createEffect(
    () => {
      const id = options.threadId();
      if (!id) return null;
      const cur = options.snapshot(id);
      if (!cur.rejectedSend && !cur.failedSend?.messageId) return null;
      const confirmed = options.optimistic().confirmedIdsFor(id);
      if (confirmed.size === 0) return null;
      const clearedDraft = Boolean(
        cur.rejectedSend?.restoredIntoDraft && confirmed.has(cur.rejectedSend.messageId),
      );
      return { id, confirmed, clearedDraft };
    },
    (match) => {
      if (!match) return;
      const { id, confirmed, clearedDraft } = match;
      const banner = options.errorBanner();
      const hadBanner = Boolean(untrack(options.bannerMessage));
      const bannerOwned = Boolean(banner?.contains(document.activeElement));
      if (options.reconcileConfirmed(id, confirmed)) {
        if (clearedDraft) frames.schedule(options.resizeInput);
        if (hadBanner) {
          onFlush(() => {
            if (untrack(options.bannerMessage)) return;
            announcePolite(t("composer.announcement.messageSent"));
            if (bannerOwned) {
              queueMicrotask(() => {
                if (!isFocusLost(banner)) return;
                const textarea = options.textarea();
                if (textarea && isFocusableTarget(textarea)) {
                  options.focusInput();
                  return;
                }
                const scrollRegion =
                  options
                    .card()
                    ?.closest("main")
                    ?.querySelector<HTMLElement>("[data-timeline-scroll]") ?? null;
                focusFirstAvailable([scrollRegion]);
              });
            }
          });
        }
      }
    },
  );
}
