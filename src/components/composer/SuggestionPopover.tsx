import type { JSX } from "@solidjs/web";
import { observeSize } from "../../lib/motion/observeSize";
import { createEffect, createMemo, createUniqueId, Show, untrack, type Accessor } from "solid-js";
import { Keyed } from "../../lib/keyed";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { BaseButton } from "../ui/BaseButton";
import { ShortcutHint } from "../ui/Kbd";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import list from "../ui/PickerList.module.css";
import { Popover, type VirtualAnchor } from "../ui/Popover";
import { InlineEmpty } from "../ui/EmptyPane";
import styles from "./SuggestionPopover.module.css";

const MIN_LIST_HEIGHT = 32;
const placeMentions = createAnchoredPlacer({
  kind: "above",
  maxHeight: 280,
  sizing: "height-only",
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
    () => ({
      query: props.query,
      open: props.open,
      source: props.selectionSource,
      selectedIndex: props.selectedIndex,
    }),
    ({ open, source, selectedIndex }) => {
      if (!open) {
        lastPointerPos = null;
        return;
      }
      if (source !== "keyboard") return;
      listEl
        ?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`)
        ?.scrollIntoView({ block: "nearest" });
    },
  );

  const dismiss = createMemo(() => (props.open ? props.onClose : undefined));
  const dismissWhenHidden = (el: HTMLElement) =>
    observeSize(
      [el],
      () => {
        const close = untrack(dismiss);
        if (close && el.clientHeight < MIN_LIST_HEIGHT) close("dismiss");
      },
      { immediate: false },
    );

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
            ref={ownedRef((el) => {
              listEl = el;
              const fade = attachScrollFade(el);
              const glide = attachMenuGlide(el, {
                cursor: '[aria-selected="true"]',
                isSelected: () => false,
              });
              const stopDismiss = dismissWhenHidden(el);
              return () => {
                stopDismiss();
                glide.stop();
                fade.stop();
                if (listEl === el) listEl = undefined;
              };
            })}
            class={`${list.scroll} ${styles.scroll}`}
          >
            <div id={listId()} role="listbox" aria-label={props.label} class={styles.list}>
              <Keyed each={shown().items} by={props.by}>
                {(item, index) => {
                  const selected = () => index() === shown().selectedIndex;
                  return (
                    <BaseButton
                      tabindex={-1}
                      role="option"
                      aria-selected={selected() ? "true" : "false"}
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
