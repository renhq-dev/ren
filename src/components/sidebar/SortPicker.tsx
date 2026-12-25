import { For, onCleanup, onMount } from "solid-js";
import type { SidebarSortMode } from "../../lib/sidebar/sidebar";
import { PickerList, PickerOption, PickerOptionText } from "../ui/PickerList";
import styles from "../ui/PickerList.module.css";

const SORT_OPTIONS: readonly { id: SidebarSortMode; label: string; description?: string }[] = [
  { id: "attention", label: "Attention", description: "Needs input, finished, in progress" },
  { id: "recent", label: "Recent" },
  { id: "name", label: "Name (A–Z)" },
];

export function sortModeLabel(mode: SidebarSortMode): string {
  return SORT_OPTIONS.find((opt) => opt.id === mode)?.label ?? "Attention";
}

export interface SortPickerProps {
  value: SidebarSortMode;
  byKeyboard?: boolean;
  onSelect: (mode: SidebarSortMode) => void;
}

export function SortPicker(props: SortPickerProps) {
  let listEl: HTMLDivElement | undefined;

  onMount(() => {
    if (!props.byKeyboard) return;
    const raf = requestAnimationFrame(() =>
      listEl?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true }),
    );
    onCleanup(() => cancelAnimationFrame(raf));
  });

  return (
    <>
      <div class={styles.heading}>Sort by</div>
      <PickerList
        ref={(el) => {
          listEl = el;
        }}
        label="Sort threads"
      >
        <For each={SORT_OPTIONS}>
          {(opt) => (
            <PickerOption
              class={opt.description ? styles.optionTop : ""}
              selected={opt.id === props.value}
              onPick={() => props.onSelect(opt.id)}
            >
              <PickerOptionText label={opt.label} description={opt.description} />
            </PickerOption>
          )}
        </For>
      </PickerList>
    </>
  );
}
