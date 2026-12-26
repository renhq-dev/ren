import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import type { ScrollFadeHandle } from "../../lib/motion/scrollFade";

interface ComposerScrollTarget {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly selectionStart: number;
  readonly value: string;
}

interface ComposerHeightBox {
  readonly offsetHeight: number;
}

interface ComposerSizingOptions {
  text: Accessor<string>;
  previewActive: Accessor<boolean>;
  wrap: () => ComposerHeightBox | undefined;
  textarea: () => ComposerScrollTarget | undefined;
  mentionLayer: () => { scrollTop: number } | undefined;
  inputFade: () => ScrollFadeHandle | undefined;
  mentionFade: () => ScrollFadeHandle | undefined;
}

export function formatInputSizerText(text: string, composing: string | null): string {
  return `${composing ?? text}\u200b`;
}

export function measureDockHeight(
  el: HTMLElement,
  borderBoxBlockSize?: number,
  paddingTop?: number,
): number {
  const total = borderBoxBlockSize ?? el.offsetHeight;
  const padTop = paddingTop ?? (Number.parseFloat(getComputedStyle(el).paddingTop) || 0);
  return Math.max(0, Math.ceil(total - padTop));
}

export function createComposerSizing(options: ComposerSizingOptions) {
  const [composingValue, setComposingValue] = createSignal<string | null>(null);
  let fadeFrame = 0;
  let followPending = false;

  const sizerText = createMemo(() => formatInputSizerText(options.text(), composingValue()));

  const dictationMinHeight = createMemo<string | undefined>((prev) => {
    if (!options.previewActive()) return undefined;
    if (prev !== undefined) return prev;
    const height = options.wrap()?.offsetHeight ?? 0;
    return height > 0 ? `${height}px` : undefined;
  });

  const syncMentionLayerScroll = () => {
    const layer = options.mentionLayer();
    const el = options.textarea();
    if (layer && el) layer.scrollTop = el.scrollTop;
  };

  const settleInputFade = () => {
    const el = options.textarea();
    if (followPending && el && el.selectionStart === el.value.length) {
      el.scrollTop = el.scrollHeight;
    }
    followPending = false;
    options.inputFade()?.refresh();
    syncMentionLayerScroll();
    options.mentionFade()?.refresh();
  };

  const scheduleSettle = () => {
    if (fadeFrame) return;
    fadeFrame = requestAnimationFrame(() => {
      fadeFrame = 0;
      settleInputFade();
    });
  };

  const followCaret = () => {
    followPending = true;
    scheduleSettle();
  };

  const sync = () => {
    if (fadeFrame) {
      cancelAnimationFrame(fadeFrame);
      fadeFrame = 0;
    }
    settleInputFade();
  };

  const collapse = () => {
    setComposingValue(null);
    sync();
  };

  const syncInput = (value: string, composing: boolean) => {
    if (composing) setComposingValue(value);
    else if (composingValue() !== null) setComposingValue(null);
  };

  onCleanup(() => {
    cancelAnimationFrame(fadeFrame);
    fadeFrame = 0;
  });

  return {
    sizerText,
    dictationMinHeight,
    setComposingValue,
    clearComposing: () => setComposingValue(null),
    syncInput,
    syncMentionLayerScroll,
    scheduleSettle,
    followCaret,
    sync,
    collapse,
  };
}
