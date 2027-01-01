import { createEffect, onSettled, untrack } from "solid-js";
import { prefersReducedMotion } from "../platform/media";
import { isRowVisibleInList, scrollRowIntoView } from "./gitHistory";

export function createListFocusPreserve(
  list: () => HTMLElement | undefined,
  trigger: () => unknown,
) {
  const rowSelector = '[role="option"][data-key], [role="treeitem"][data-key]';
  const tabbableSelector = '[role="option"][tabindex="0"], [role="treeitem"][tabindex="0"]';

  createEffect(
    () => {
      trigger();
      const container = untrack(list);
      const active = document.activeElement;
      const row =
        container && active instanceof HTMLElement && container.contains(active)
          ? active.closest<HTMLElement>(rowSelector)
          : null;
      return row?.dataset.key
        ? { key: row.dataset.key, kind: row.dataset.rowKind === "folder" ? "folder" : "file" }
        : null;
    },
    (saved) => {
      if (!saved) return;
      onSettled(() => {
        const container = list();
        if (!container) return;
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const escaped = CSS.escape(saved.key);
        const matchSelector =
          saved.kind === "folder"
            ? `[role="treeitem"][data-row-kind="folder"][data-key="${escaped}"]`
            : `[role="option"][data-key="${escaped}"], [role="treeitem"][data-row-kind="file"][data-key="${escaped}"]`;
        const target =
          container.querySelector<HTMLElement>(matchSelector) ??
          container.querySelector<HTMLElement>(tabbableSelector);
        target?.focus({ preventScroll: true });
      });
    },
    { defer: true },
  );
}

export function revealSelected(
  list: () => HTMLElement | undefined,
  key: () => string | null,
  retrigger?: () => unknown,
) {
  createEffect(
    () => [key(), retrigger?.()] as const,
    ([next], prev) => {
      if (next === null) return undefined;
      const prevKey = prev?.[0];
      const frame = requestAnimationFrame(() => {
        const container = list();
        const row = container?.querySelector<HTMLElement>('[aria-selected="true"]');
        if (!container || !row) return;
        if (
          (prevKey === null || prevKey === undefined) &&
          container.scrollTop === 0 &&
          isRowVisibleInList(container, row)
        ) {
          return;
        }
        scrollRowIntoView(container, row, prefersReducedMotion() ? "auto" : "smooth");
      });
      return () => cancelAnimationFrame(frame);
    },
  );
}

export function createRailReturn(depth: () => number, level = 0) {
  let list: HTMLElement | undefined;
  let key: string | null = null;
  let top = 0;

  createEffect(depth, (next, prev) => {
    if (next !== level || prev === undefined || prev <= level || !list) return;
    list.scrollTop = top;
    if (key === null) return;
    const escaped = CSS.escape(key);
    const row =
      list.querySelector<HTMLElement>(`[data-row-kind="file"][data-key="${escaped}"]`) ??
      list.querySelector<HTMLElement>(`[role="option"][data-key="${escaped}"]`) ??
      list.querySelector<HTMLElement>(`[data-key="${escaped}"]`) ??
      list.querySelector<HTMLElement>(
        '[role="option"][tabindex="0"], [role="treeitem"][tabindex="0"]',
      );
    if (!row) return;
    row.focus({ preventScroll: true });
    if (!isRowVisibleInList(list, row)) scrollRowIntoView(list, row, "auto");
  });

  return {
    ref: (el: HTMLElement) => {
      list = el;
    },
    remember: (next: string, keepTop = false) => {
      key = next;
      if (!keepTop) top = list?.scrollTop ?? 0;
    },
    forget: () => {
      key = null;
      top = 0;
    },
  };
}
