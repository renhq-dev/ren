import { createEffect, onCleanup, untrack } from "solid-js";
import { t } from "../i18n/runtime";
import { attachScrollFade, SCROLL_FADE_SM, type ScrollFadeHandle } from "../motion/scrollFade";

const FADE_ATTRS = new Set(["style", "data-scroll-fade", "tabindex", "role", "aria-label"]);

export function* descendants<T extends HTMLElement>(blocks: Element[], selector: string) {
  for (const block of blocks) yield* block.querySelectorAll<T>(selector);
}

export function createTableFades(getRoot: () => HTMLElement | undefined) {
  const fades = new Map<HTMLElement, ScrollFadeHandle>();
  onCleanup(() => {
    for (const fade of fades.values()) fade.stop();
  });

  const ignoredAttrsFor = (el: HTMLElement) => (fades.has(el) ? FADE_ATTRS : undefined);

  const attachWrap = (wrap: HTMLElement, focusLabel: string) =>
    attachScrollFade(wrap, {
      axis: "x",
      size: SCROLL_FADE_SM,
      contentEl: wrap.querySelector("table"),
      observeMutations: false,
      focusLabel,
    });

  createEffect(
    () => t("ui.markdown.scrollableTable"),
    (focusLabel) => {
      const root = untrack(getRoot);
      for (const [wrap, fade] of Array.from(fades)) {
        fade.stop();
        fades.delete(wrap);
        if (!root?.contains(wrap)) continue;
        fades.set(wrap, attachWrap(wrap, focusLabel));
      }
    },
    { defer: true },
  );

  const sync = (root: HTMLElement, changed: Element[]) => {
    for (const [wrap, fade] of fades) {
      if (!root.contains(wrap)) {
        fade.stop();
        fades.delete(wrap);
      }
    }
    if (changed.length === 0) return;
    let focusLabel: string | undefined;
    for (const wrap of descendants(changed, ".ren-table-wrap")) {
      const existing = fades.get(wrap);
      if (existing) {
        existing.update();
        continue;
      }
      focusLabel ??= untrack(() => t("ui.markdown.scrollableTable"));
      fades.set(wrap, attachWrap(wrap, focusLabel));
    }
  };

  return { sync, ignoredAttrsFor, hasActive: () => fades.size > 0 };
}
