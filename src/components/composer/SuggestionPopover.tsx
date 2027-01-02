import { createSuggestionNavigation } from "../../lib/composer/suggestionList";
import type { JSX } from "@solidjs/web";
import { observeSize } from "../../lib/motion/observeSize";
import { createMemo, createUniqueId, Show, untrack, type Accessor } from "solid-js";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { createAnchoredPlacer, type Place } from "../../lib/interaction/placement";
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
const STACK_GAP = 8;
const MIN_STACK_ROOM = 96;
const basePlaceMentions = createAnchoredPlacer({
  kind: "above",
  maxHeight: 280,
  sizing: "height-only",
});

export const placeMentions: Place = (metrics) => {
  if (metrics.anchor.top >= -2) return basePlaceMentions(metrics);
  const aboveStack = basePlaceMentions(metrics);
  if ((aboveStack.maxHeight ?? 0) >= MIN_STACK_ROOM) {
    return {
      bottom: Math.round(metrics.bounds.height - metrics.anchor.top + STACK_GAP),
      ...(aboveStack.maxHeight !== undefined ? { maxHeight: aboveStack.maxHeight } : {}),
    };
  }
  return basePlaceMentions({
    ...metrics,
    anchor: { ...metrics.anchor, top: -1, height: metrics.bounds.height + 2 },
  });
};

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
  const navigation = createSuggestionNavigation(props);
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

  return (
    <Popover
      when={props.open}
      anchor={props.anchor}
      place={placeMentions}
      backdrop="none"
      onClose={props.onClose}
      motion="none"
      class={styles.popover}
      data-suggestion-popover="true"
    >
      {() => {
        const isSelected = createKeyMatcher(() => String(props.selectedIndex));
        return (
          <>
            <div class={list.headingRow}>
              <span class={list.heading}>{props.heading}</span>
              <Show when={props.items.length > 0}>
                <ShortcutHint variant="plain" aria-hidden="true">
                  ↑↓ ↵
                </ShortcutHint>
              </Show>
            </div>
            <div
              ref={[
                ownedRef(navigation.bindList),
                ownedRef<HTMLDivElement>((el) => {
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
                  };
                }),
              ]}
              class={`${list.scroll} ${styles.scroll}`}
            >
              <div id={listId()} role="listbox" aria-label={props.label} class={styles.list}>
                <Keyed each={props.items} by={props.by}>
                  {(item, index) => {
                    const selected = () => isSelected(String(index()));
                    return (
                      <BaseButton
                        tabindex={-1}
                        role="option"
                        aria-selected={selected() ? "true" : "false"}
                        data-index={index()}
                        class={`${rows.row} ${selected() ? styles.rowCursor : ""}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onPointerMove={(e) => navigation.onPointerMove(e, index())}
                        onClick={() => props.onSelect(item())}
                      >
                        {props.children(item)}
                      </BaseButton>
                    );
                  }}
                </Keyed>
              </div>
              <Show when={props.items.length === 0}>
                <InlineEmpty class={styles.empty}>{props.empty}</InlineEmpty>
              </Show>
            </div>
          </>
        );
      }}
    </Popover>
  );
}
