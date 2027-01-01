import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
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
  const reducedMotion = options.reducedMotion ?? prefersReducedMotion;
  const [state, setState] = createSignal<{
    id: string;
    title: string | null;
    display: string;
    outgoing: string | null;
  }>((prev) => {
    const id = options.threadId();
    const title = normalizeRawTitle(options.rawTitle());
    const display = options.displayTitle?.() ?? title ?? DEFAULT_UNTITLED_FALLBACK;
    const sameThread = prev?.id === id;
    if (sameThread && title === prev.title && title !== null) return prev;
    const outgoing =
      sameThread && prev.title === null && title !== null && !reducedMotion()
        ? prev.display || DEFAULT_UNTITLED_FALLBACK
        : null;
    return { id, title, display, outgoing };
  });
  const outgoing = createMemo(() => state().outgoing);
  const revealing = createMemo(() => outgoing() !== null);
  createEffect(revealing, (active) => {
    if (!active) return undefined;
    const timer = setTimeout(
      () => setState((prev) => ({ ...prev, outgoing: null })),
      TITLE_REVEAL_IN_MS,
    );
    return () => clearTimeout(timer);
  });
  return { outgoing, revealing };
}
