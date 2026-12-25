import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import type { FilePreviewTarget } from "./filePreview";

export type PreviewNavigation = ReturnType<typeof createPreviewNavigation>;

export function createPreviewNavigation(root: FilePreviewTarget) {
  const [stack, setStack] = createSignal<readonly FilePreviewTarget[]>([root]);
  return {
    root,
    stack,
    current: () => stack().at(-1) ?? root,
    depth: () => stack().length - 1,
    open: (target: FilePreviewTarget) => setStack((prev) => [...prev, target]),
    backTo: (depth: number) => setStack((prev) => prev.slice(0, Math.max(0, depth) + 1)),
    markDirectory: (path: string) =>
      setStack((prev) =>
        prev.some((target) => target.path === path && target.kind !== "directory")
          ? prev.map((target) => (target.path === path ? { ...target, kind: "directory" } : target))
          : prev,
      ),
  };
}

interface ReturnOrigin {
  path: string;
  index: number;
}

function tryFocus(el: HTMLElement | null | undefined, preventScroll = true): boolean {
  if (!el || !el.isConnected || el.matches(":disabled") || el.closest("[inert]")) return false;
  el.focus({ preventScroll });
  return document.activeElement === el;
}

export function createPreviewFocusReturn(options: {
  navigation: Accessor<PreviewNavigation | null>;
  isOpen: Accessor<boolean>;
  panel: Accessor<HTMLDivElement | undefined>;
  body: () => HTMLDivElement | undefined;
}) {
  const returnOrigins = new Map<number, ReturnOrigin>();
  createEffect(on(options.navigation, () => returnOrigins.clear()));

  createEffect(
    on(
      () => options.navigation()?.depth() ?? 0,
      (next, prev) => {
        if (prev === undefined || next >= prev || !options.isOpen()) return;
        for (const key of returnOrigins.keys()) {
          if (key > next) returnOrigins.delete(key);
        }
        const origin = returnOrigins.get(next);
        returnOrigins.delete(next);
        let cancelled = false;
        onCleanup(() => {
          cancelled = true;
        });
        queueMicrotask(() => {
          if (cancelled) return;
          const panelEl = options.panel();
          if (!panelEl?.isConnected) return;
          const bodyEl = options.body();
          const active = document.activeElement;
          if (
            active instanceof HTMLElement &&
            bodyEl?.contains(active) &&
            active.hasAttribute("data-entry")
          ) {
            return;
          }
          if (origin && bodyEl) {
            const links = [
              ...bodyEl.querySelectorAll<HTMLElement>(
                `[data-file-path="${CSS.escape(origin.path)}"]`,
              ),
            ];
            if (tryFocus(links[origin.index] ?? links[0], false)) return;
          }
          if (active instanceof HTMLElement && active !== panelEl && panelEl.contains(active)) {
            return;
          }
          if (tryFocus(bodyEl?.querySelector<HTMLElement>('[role="region"][tabindex="0"]'))) return;
          if (next > 0 && tryFocus(panelEl.querySelector<HTMLElement>("[data-crumb-back]"))) return;
          tryFocus(
            panelEl.querySelector<HTMLElement>(
              'button:not(:disabled):not([aria-disabled="true"]), [tabindex="0"]',
            ),
          );
        });
      },
      { defer: true },
    ),
  );

  const openNested = (nav: PreviewNavigation, target: FilePreviewTarget) => {
    const level = nav.depth();
    const selector = `[data-file-path="${CSS.escape(target.path)}"]`;
    const bodyEl = options.body();
    const links = bodyEl ? [...bodyEl.querySelectorAll<HTMLElement>(selector)] : [];
    const active = document.activeElement;
    const matchedIndex =
      active instanceof HTMLElement
        ? links.findIndex((el) => el === active || el.contains(active))
        : -1;
    if (links.length > 0) {
      returnOrigins.set(level, { path: target.path, index: matchedIndex >= 0 ? matchedIndex : 0 });
    } else {
      returnOrigins.delete(level);
    }
    nav.open(target);
  };

  return { openNested };
}
