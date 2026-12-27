import { For } from "solid-js";
import type { Translator } from "../../lib/i18n/messages.ts";
import { i18n, t } from "../../lib/i18n/runtime";
import type { SidebarSortMode } from "../../lib/sidebar/sidebar";
import { PickerList, PickerOption, PickerOptionText } from "../ui/PickerList";
import styles from "../ui/PickerList.module.css";

const SORT_MODES: readonly SidebarSortMode[] = ["attention", "recent", "name"];

export function sortModeLabel(mode: SidebarSortMode, translator: Translator = i18n()): string {
  if (mode === "recent") return translator.t("sidebar.sort.recent");
  if (mode === "name") return translator.t("sidebar.sort.name");
  return translator.t("sidebar.sort.attention");
}

function sortModeDescription(mode: SidebarSortMode, translator: Translator): string | undefined {
  return mode === "attention" ? translator.t("sidebar.sort.attentionDescription") : undefined;
}

export interface SortPickerProps {
  value: SidebarSortMode;
  listId?: string;
  onSelect: (mode: SidebarSortMode) => void;
}

export function SortPicker(props: SortPickerProps) {
  return (
    <>
      <div class={styles.heading}>{t("sidebar.sort.heading")}</div>
      <PickerList id={props.listId} label={t("sidebar.sort.listLabel")}>
        <For each={SORT_MODES}>
          {(mode) => {
            const description = () => sortModeDescription(mode, i18n());
            return (
              <PickerOption
                class={description() ? styles.optionTop : ""}
                selected={mode === props.value}
                onPick={() => props.onSelect(mode)}
              >
                <PickerOptionText label={sortModeLabel(mode, i18n())} description={description()} />
              </PickerOption>
            );
          }}
        </For>
      </PickerList>
    </>
  );
}
