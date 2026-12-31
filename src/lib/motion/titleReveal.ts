import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import { prefersReducedMotion } from "../platform/media";

export const TITLE_REVEAL_IN_MS = 220;
export const DEFAULT_UNTITLED_FALLBACK = "New thread";

interface TitleRevealOptions {
  threadId: () => string;
  rawTitle: () => string | null | undefined;
  displayTitle?: (() => string) | undefined;
  reducedMotion?: (() => boolean) | undefined;
}

interface TitleRevealState {
  outgoing: Accessor<string | null>;
  revealing: Accessor<boolean>;
}

function normalizeRawTitle(rawTitle: string | null | undefined): string | null {
  const trimmed = rawTitle?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

export function createTitleReveal(options: TitleRevealOptions): TitleRevealState {
  const [outgoing, setOutgoing] = createSignal<string | null>(null);
  const [revealing, setRevealing] = createSignal(false);
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion;

  let isRevealing = false;
  let currentOutgoing: string | null = null;
  let mounted = false;
  let prevThreadId = "";
  let prevTitle: string | null = null;
  let prevDisplay = DEFAULT_UNTITLED_FALLBACK;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const cancel = () => {
    clearTimer();
    if (isRevealing || currentOutgoing !== null) {
      currentOutgoing = null;
      isRevealing = false;
      setOutgoing(null);
      setRevealing(false);
    }
  };

  onCleanup(clearTimer);

  createEffect(
    () => {
      const nextThreadId = options.threadId();
      const nextTitle = normalizeRawTitle(options.rawTitle());
      const nextDisplay = options.displayTitle
        ? options.displayTitle()
        : (nextTitle ?? DEFAULT_UNTITLED_FALLBACK);
      return { nextThreadId, nextTitle, nextDisplay };
    },
    ({ nextThreadId, nextTitle, nextDisplay }) => {
      if (!mounted) {
        mounted = true;
        prevThreadId = nextThreadId;
        prevTitle = nextTitle;
        prevDisplay = nextDisplay;
        return;
      }

      if (nextThreadId !== prevThreadId) {
        prevThreadId = nextThreadId;
        prevTitle = nextTitle;
        prevDisplay = nextDisplay;
        cancel();
        return;
      }

      if (nextTitle === prevTitle) {
        if (nextTitle === null) prevDisplay = nextDisplay;
        return;
      }

      const wasUntitled = prevTitle === null;
      const outgoingLabel = prevDisplay || DEFAULT_UNTITLED_FALLBACK;
      prevTitle = nextTitle;
      prevDisplay = nextDisplay;

      if (!wasUntitled || nextTitle === null || untrack(reducedMotion)) {
        cancel();
        return;
      }

      clearTimer();
      currentOutgoing = outgoingLabel;
      isRevealing = true;
      setOutgoing(outgoingLabel);
      setRevealing(true);
      timer = setTimeout(() => {
        timer = undefined;
        currentOutgoing = null;
        isRevealing = false;
        setOutgoing(null);
        setRevealing(false);
      }, TITLE_REVEAL_IN_MS);
    },
  );

  return { outgoing, revealing };
}
