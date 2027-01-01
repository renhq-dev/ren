import { createRoot, createSignal, getOwner, onCleanup } from "solid-js";
import { i18n } from "./i18n/runtime";
import {
  announcePolite,
  clearPoliteAnnouncement,
  politeAnnouncementSeq,
  primePoliteAnnouncement,
} from "./interaction/liveAnnouncement";
import { copyText } from "./platform/clipboard";

export const COPY_FEEDBACK_MS = 1500;
export const COPY_REANNOUNCE_DELAY_MS = 50;

export type CopyFeedback = ReturnType<typeof createCopyFeedback>;

const COPY_ANNOUNCEMENT_OWNER = Symbol("copy-announcement");

const [copyAnnouncement, setCopyAnnouncementSignal] = createRoot(() =>
  createSignal<{
    id: number;
    message: string;
  } | null>(null),
);
let latestAnnouncement: { id: number; message: string } | null = null;
const setCopyAnnouncement = (next: { id: number; message: string } | null) => {
  latestAnnouncement = next;
  setCopyAnnouncementSignal(next);
};
let announcementSeq = 0;
let announcementClearTimer: ReturnType<typeof setTimeout> | undefined;
let announcementDelayTimer: ReturnType<typeof setTimeout> | undefined;

export { copyAnnouncement };

function stopAnnouncementTimers(): void {
  if (announcementDelayTimer !== undefined) {
    clearTimeout(announcementDelayTimer);
    announcementDelayTimer = undefined;
  }
  if (announcementClearTimer !== undefined) {
    clearTimeout(announcementClearTimer);
    announcementClearTimer = undefined;
  }
}

function announceCopy(message?: string): void {
  const text = message?.trim() || i18n().t("common.actions.copied");
  const current = latestAnnouncement;
  const needsClearCycle = current?.message === text || announcementDelayTimer !== undefined;
  stopAnnouncementTimers();
  const id = ++announcementSeq;
  const commit = () => {
    setCopyAnnouncement({ id, message: text });
    announcePolite(text, COPY_ANNOUNCEMENT_OWNER);
    announcementClearTimer = setTimeout(() => {
      announcementClearTimer = undefined;
      if (latestAnnouncement?.id === id) {
        setCopyAnnouncement(null);
        clearPoliteAnnouncement(COPY_ANNOUNCEMENT_OWNER);
      }
    }, COPY_FEEDBACK_MS);
  };
  if (needsClearCycle) {
    setCopyAnnouncement(null);
    clearPoliteAnnouncement(COPY_ANNOUNCEMENT_OWNER);
    const seqAtClear = politeAnnouncementSeq();
    announcementDelayTimer = setTimeout(() => {
      announcementDelayTimer = undefined;
      if (politeAnnouncementSeq() !== seqAtClear) return;
      commit();
    }, COPY_REANNOUNCE_DELAY_MS);
    return;
  }
  commit();
}

export function clearCopyAnnouncement(): void {
  stopAnnouncementTimers();
  setCopyAnnouncement(null);
  clearPoliteAnnouncement(COPY_ANNOUNCEMENT_OWNER);
}

export function createCopyFeedback(write: (text: string) => Promise<boolean> = copyText) {
  primePoliteAnnouncement();
  const [copiedKey, setCopiedKey] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let token = 0;
  let disposed = false;
  const isDisposed = () => disposed;

  const stop = () => {
    token++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const reset = () => {
    stop();
    setCopiedKey(null);
  };

  const copy = async (text: string, key = "", announcement?: string): Promise<boolean> => {
    if (!text || isDisposed()) return false;
    reset();
    const current = token;
    const ok = await write(text);
    if (!ok || isDisposed() || current !== token) return ok;
    setCopiedKey(key);
    announceCopy(announcement);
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
