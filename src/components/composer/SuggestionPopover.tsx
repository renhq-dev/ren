import {
  createEffect,
  createUniqueId,
  on,
  onCleanup,
  Show,
  type Accessor,
  type JSX,
} from "solid-js";
import { Keyed } from "../../lib/keyed";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { BaseButton } from "../ui/BaseButton";
import { ShortcutHint } from "../ui/Kbd";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import list from "../ui/PickerList.module.css";
import { Popover, type VirtualAnchor } from "../ui/Popover";
import { InlineEmpty } from "../ui/States";
import styles from "./SuggestionPopover.module.css";

const MIN_LIST_HEIGHT = 32;
const placeMentions = createAnchoredPlacer({
  side: "above",
  maxHeight: 280,
  respectClipTop: true,
  heightOnly: true,
});

export interface SuggestionListProps<T> {
  listId?: string;
  open: boolean;
  anchor: () => VirtualAnchor | undefined;
  onClose: (reason: OverlayCloseReason) => void;
  items: readonly T[];
  query: string;
  selectedIndex: number;
  selectionSource: "keyboard" | "pointer";
  onHoverIndex: (index: number) => void;
  onSelect: (item: T) => void;
}

interface SuggestionPopoverProps<T> extends SuggestionListProps<T> {
  label: string;
  heading: string;
  empty?: JSX.Element;
  by: (item: T) => string;
  children: (item: Accessor<T>) => JSX.Element;
}

export function SuggestionPopover<T>(props: SuggestionPopoverProps<T>) {
  const fallbackListId = createUniqueId();
  const listId = () => props.listId ?? fallbackListId;
  let listEl: HTMLDivElement | undefined;
  let lastPointerPos: { x: number; y: number } | null = null;

  createEffect(
    on(
      [() => props.query, () => props.open, () => props.selectionSource, () => props.selectedIndex],
      ([, open, source, selectedIndex]) => {
        if (!open || source !== "keyboard") return;
        listEl
          ?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`)
          ?.scrollIntoView({ block: "nearest" });
      },
    ),
  );

  createEffect(() => {
    if (!props.open) lastPointerPos = null;
  });

  const dismissWhenHidden = (el: HTMLElement) => {
    const sizes = new ResizeObserver(() => {
      if (props.open && el.clientHeight < MIN_LIST_HEIGHT) props.onClose("dismiss");
    });
    sizes.observe(el);
    onCleanup(() => sizes.disconnect());
  };

  const onPointerMove = (e: PointerEvent, index: number) => {
    if (e.pointerType !== "mouse") return;
    if (lastPointerPos?.x === e.clientX && lastPointerPos.y === e.clientY) return;
    lastPointerPos = { x: e.clientX, y: e.clientY };
    props.onHoverIndex(index);
  };

  return (
    <Popover
      when={props.open && { items: props.items, selectedIndex: props.selectedIndex }}
      anchor={props.anchor}
      place={placeMentions}
      onClose={props.onClose}
      motion="none"
      class={styles.popover}
      data-suggestion-popover="true"
    >
      {(shown) => (
        <>
          <div class={list.headingRow}>
            <span class={list.heading}>{props.heading}</span>
            <Show when={shown().items.length > 0}>
              <ShortcutHint variant="plain" aria-hidden="true">
                ↑↓ ↵
              </ShortcutHint>
            </Show>
          </div>
          <div
            ref={(el) => {
              listEl = el;
              attachScrollFade(el);
              attachMenuGlide(el, { cursor: '[aria-selected="true"]', isSelected: () => false });
              dismissWhenHidden(el);
            }}
            class={`${list.scroll} ${styles.scroll}`}
          >
            <div id={listId()} role="listbox" aria-label={props.label} class={styles.list}>
              <Keyed each={shown().items} by={props.by}>
                {(item, index) => {
                  const selected = () => index() === shown().selectedIndex;
                  return (
                    <BaseButton
                      tabIndex={-1}
                      role="option"
                      aria-selected={selected()}
                      data-index={index()}
                      class={`${rows.row} ${selected() ? styles.rowCursor : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerMove={(e) => onPointerMove(e, index())}
                      onClick={() => props.onSelect(item())}
                    >
                      {props.children(item)}
                    </BaseButton>
                  );
                }}
              </Keyed>
            </div>
            <Show when={shown().items.length === 0}>
              <InlineEmpty class={styles.empty}>{props.empty}</InlineEmpty>
            </Show>
          </div>
        </>
      )}
    </Popover>
  );
}
