import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import {
  createPointerDragEngine,
  escapeAttrValue,
  type ActivePointerDrag,
  type DragRect,
  type PointerDragOptions,
  type PointerDragEngine,
} from "./pointerDrag";

const DEFAULT_X_TOLERANCE_PX = 36;
const DEFAULT_Y_TOLERANCE_PX = 16;

interface VerticalSlotTarget {
  insertIndex: number;
  targetIndex: number;
  indicatorY: number;
}

interface VerticalSlotOptions {
  xTolerance?: number;
  yTolerance?: number;
  indicatorOriginY?: number;
}

export type ListDragSnapshot =
  | { phase: "idle" }
  | (ActivePointerDrag<VerticalSlotTarget> & { id: string; sourceIndex: number });

interface ListDragOptions extends Pick<
  PointerDragOptions<ListDragItem, VerticalSlotTarget>,
  "listEl" | "getScrollEl" | "canStart"
> {
  getIndicatorOriginEl?: (() => HTMLElement | undefined) | undefined;
  getItemIds: () => readonly string[];
  itemSelector?: string | undefined;
  handleSelector?: string | undefined;
  measureGhost?: ((itemEl: HTMLElement) => DragRect) | undefined;
  xTolerance?: number | undefined;
  yTolerance?: number | undefined;
  onDragStart?: ((id: string) => void) | undefined;
  onStateChange: (snapshot: ListDragSnapshot) => void;
  onDrop: (id: string, toIndex: number) => void;
}

export type ListDragController = Omit<PointerDragEngine, "reevaluateHover">;

interface ListDragItem {
  id: string;
  initialSourceIndex: number;
}

export function computeVerticalSlotTarget(
  clientX: number,
  clientY: number,
  containerRect: Pick<DOMRectReadOnly, "left" | "right" | "top">,
  itemRects: readonly Pick<DOMRectReadOnly, "top" | "bottom" | "height">[],
  sourceIndex: number,
  options: VerticalSlotOptions = {},
): VerticalSlotTarget | null {
  if (itemRects.length < 2) return null;
  const xTolerance = options.xTolerance ?? DEFAULT_X_TOLERANCE_PX;
  const yTolerance = options.yTolerance ?? DEFAULT_Y_TOLERANCE_PX;
  if (clientX < containerRect.left - xTolerance || clientX > containerRect.right + xTolerance) {
    return null;
  }
  const first = itemRects[0];
  const last = itemRects[itemRects.length - 1];
  if (!first || !last) return null;
  if (clientY < first.top - yTolerance || clientY > last.bottom + yTolerance) {
    return null;
  }
  let insertIndex = itemRects.length;
  for (let i = 0; i < itemRects.length; i++) {
    const rect = itemRects[i];
    if (!rect) continue;
    const mid = rect.top + rect.height / 2;
    if (clientY < mid) {
      insertIndex = i;
      break;
    }
  }
  const targetIndex = insertIndex > sourceIndex ? insertIndex - 1 : insertIndex;
  if (targetIndex === sourceIndex) return null;
  const prevRect = itemRects[insertIndex - 1];
  const nextRect = itemRects[insertIndex];
  const viewportY =
    insertIndex === 0
      ? first.top - 1
      : insertIndex === itemRects.length || !prevRect || !nextRect
        ? last.bottom + 1
        : (prevRect.bottom + nextRect.top) / 2;
  const originY = options.indicatorOriginY ?? containerRect.top;
  return {
    insertIndex,
    targetIndex,
    indicatorY: Math.round((viewportY - originY) * 100) / 100,
  };
}

function sameSlotTarget(a: VerticalSlotTarget | null, b: VerticalSlotTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.insertIndex === b.insertIndex &&
    a.targetIndex === b.targetIndex &&
    a.indicatorY === b.indicatorY
  );
}

export function createListDragController(options: ListDragOptions): ListDragController {
  const { listEl } = options;
  const itemSelector = options.itemSelector ?? "[data-reorder-item]";
  const handleSelector = options.handleSelector ?? "[data-reorder-handle]";
  const xTolerance = options.xTolerance ?? DEFAULT_X_TOLERANCE_PX;
  const yTolerance = options.yTolerance ?? DEFAULT_Y_TOLERANCE_PX;

  const measureGhostRect = (itemEl: HTMLElement): DragRect => {
    if (options.measureGhost) return options.measureGhost(itemEl);
    const rect = itemEl.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };

  const engine = createPointerDragEngine<ListDragItem, VerticalSlotTarget>({
    listEl,
    getScrollEl: options.getScrollEl,
    getGestureLockEl: () => listEl.closest<HTMLElement>('[role="dialog"]'),
    canStart: options.canStart,
    preventMouseDown: true,
    measureSourceRect: measureGhostRect,
    resolveDraggable: (target) => {
      if (!(target instanceof Element)) return null;
      const handleEl = target.closest<HTMLElement>(handleSelector);
      if (!handleEl || !listEl.contains(handleEl)) return null;
      const itemEl = handleEl.closest<HTMLElement>(itemSelector);
      if (!itemEl || !listEl.contains(itemEl)) return null;
      const id = itemEl.dataset.reorderItem;
      if (!id) return null;
      const ids = options.getItemIds();
      if (ids.length < 2) return null;
      const sourceIndex = ids.indexOf(id);
      if (sourceIndex < 0) return null;
      return { item: { id, initialSourceIndex: sourceIndex }, sourceEl: itemEl };
    },
    resolveSettleRect: (item) => {
      const destItem = listEl.querySelector<HTMLElement>(
        `[data-reorder-item="${escapeAttrValue(item.id)}"]`,
      );
      return destItem ? measureGhostRect(destItem) : null;
    },
    hitTest: (item, pointer) => {
      const scrollEl = options.getScrollEl?.();
      if (scrollEl) {
        const scrollRect = scrollEl.getBoundingClientRect();
        if (
          scrollRect.height > 0 &&
          (pointer.x < scrollRect.left - xTolerance ||
            pointer.x > scrollRect.right + xTolerance ||
            pointer.y < scrollRect.top - yTolerance ||
            pointer.y > scrollRect.bottom + yTolerance)
        ) {
          return null;
        }
      }
      const itemNodes = [...listEl.querySelectorAll<HTMLElement>(itemSelector)];
      const rects = itemNodes
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const liveIndex = options.getItemIds().indexOf(item.id);
      const sourceIndex = liveIndex >= 0 ? liveIndex : item.initialSourceIndex;
      const originEl = options.getIndicatorOriginEl?.() ?? listEl;
      return computeVerticalSlotTarget(
        pointer.x,
        pointer.y,
        listEl.getBoundingClientRect(),
        rects,
        sourceIndex,
        {
          xTolerance,
          yTolerance,
          indicatorOriginY: originEl.getBoundingClientRect().top,
        },
      );
    },
    sameTarget: sameSlotTarget,
    targetHapticKey: (target) => (target ? String(target.targetIndex) : null),
    onDragStart: (item) => options.onDragStart?.(item.id),
    onStateChange: (state) => {
      if (state.phase === "idle") {
        options.onStateChange({ phase: "idle" });
        return;
      }
      const liveIndex = options.getItemIds().indexOf(state.item.id);
      options.onStateChange({
        phase: state.phase,
        id: state.item.id,
        sourceIndex: liveIndex >= 0 ? liveIndex : state.item.initialSourceIndex,
        target: state.target,
        rect: state.rect,
      });
    },
    onDrop: (item, target) => {
      if (target) options.onDrop(item.id, target.targetIndex);
    },
  });

  return {
    dispose: engine.dispose,
    cancelImmediate: engine.cancelImmediate,
    setGhostEl: engine.setGhostEl,
  };
}

interface ReactiveListDragOptions extends Omit<ListDragOptions, "listEl" | "onStateChange"> {
  listEl: Accessor<HTMLElement | undefined>;
  enabled: Accessor<boolean>;
  cancelWhen?: Accessor<boolean> | undefined;
  onDragActiveChange?: ((active: boolean) => void) | undefined;
}

export function createReactiveListDrag(options: ReactiveListDragOptions) {
  const [dragState, setDragState] = createSignal<ListDragSnapshot>({ phase: "idle" });
  let controller: ListDragController | undefined;

  const activeDrag = createMemo(() => {
    const state = dragState();
    return state.phase === "idle" ? null : state;
  });
  const dragBusy = createMemo(() => activeDrag() !== null);
  const dropLine = createMemo(() => {
    const state = dragState();
    return state.phase === "dragging" ? state.target : null;
  });
  const dragSourcePhase = (id: string): "dragging" | "settling" | undefined => {
    const active = activeDrag();
    return active?.id === id ? active.phase : undefined;
  };

  createEffect(
    () => (options.enabled() ? options.listEl() : null),
    (el) => {
      if (!el) return undefined;
      const next = createListDragController({
        listEl: el,
        getScrollEl: options.getScrollEl,
        getIndicatorOriginEl: options.getIndicatorOriginEl,
        canStart: options.canStart,
        getItemIds: options.getItemIds,
        itemSelector: options.itemSelector,
        handleSelector: options.handleSelector,
        measureGhost: options.measureGhost,
        xTolerance: options.xTolerance,
        yTolerance: options.yTolerance,
        onDragStart: options.onDragStart,
        onStateChange: setDragState,
        onDrop: options.onDrop,
      });
      controller = next;
      return () => {
        next.dispose();
        if (controller === next) controller = undefined;
      };
    },
  );

  createEffect(
    () => {
      const active = activeDrag();
      if (!active) return false;
      return Boolean(options.cancelWhen?.()) || !options.getItemIds().includes(active.id);
    },
    (shouldCancel) => {
      if (shouldCancel) controller?.cancelImmediate();
    },
  );

  if (options.onDragActiveChange) {
    const dragging = createMemo(() => dragState().phase === "dragging");
    createEffect(dragging, (isDragging) => {
      options.onDragActiveChange?.(isDragging);
    });
    onCleanup(() => options.onDragActiveChange?.(false));
  }

  return {
    dragState,
    activeDrag,
    dragBusy,
    dropLine,
    dragSourcePhase,
    cancelImmediate: () => controller?.cancelImmediate(),
    setGhostEl: (el: HTMLElement | undefined) => controller?.setGhostEl(el),
  };
}
