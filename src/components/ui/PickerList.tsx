import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import Check from "@lucide/solid/icons/check";
import {
  attachRovingTabIndex,
  createRovingFocus,
  LISTBOX_OPTIONS,
} from "../../lib/interaction/rovingFocus";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { haptic } from "../../lib/platform/platform";
import rows from "./MenuRows.module.css";
import { attachMenuGlide } from "./menuGlide";
import styles from "./PickerList.module.css";

interface PickerListProps {
  id?: string | undefined;
  label: string;
  class?: string | undefined;
  children: JSX.Element;
}

export function attachPickerList(el: HTMLElement, focus: "roving" | "activedescendant") {
  const fade = attachScrollFade(el);
  const glide = attachMenuGlide(
    el,
    focus === "activedescendant"
      ? {
          rows: `.${rows.row}:not([aria-disabled="true"])`,
          cursor: '[data-active="true"]',
        }
      : undefined,
  );
  const stopRoving =
    focus === "roving" ? attachRovingTabIndex(el, { items: LISTBOX_OPTIONS }) : undefined;
  return {
    refresh: fade.refresh,
    stop: () => {
      stopRoving?.();
      glide.stop();
      fade.stop();
    },
  };
}

export function PickerList(props: PickerListProps) {
  const moveInList = createRovingFocus({ items: LISTBOX_OPTIONS, reveal: true });
  const listRef = ownedRef<HTMLDivElement>((el) => attachPickerList(el, "roving").stop);
  return (
    <div
      ref={listRef}
      class={`${styles.scroll} ${props.class ?? ""}`}
      id={props.id}
      role="listbox"
      aria-label={props.label}
      onKeyDown={moveInList}
    >
      {props.children}
    </div>
  );
}

export function pickerOptionClass(selected: boolean, className?: string) {
  return `${rows.row} ${className ?? ""} ${selected ? rows.rowActive : ""}`;
}

export function PickerCheck(props: { selected: boolean }) {
  return (
    <Show when={props.selected}>
      <Check size={16} strokeWidth={2} class={rows.rowCheck ?? ""} aria-hidden="true" />
    </Show>
  );
}

interface PickerOptionProps {
  selected: boolean;
  disabled?: boolean;
  class?: string | undefined;
  onPick: () => void;
  children: JSX.Element;
}

export function PickerOption(props: PickerOptionProps) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={props.selected ? "true" : "false"}
      disabled={props.disabled}
      aria-disabled={props.disabled ? "true" : undefined}
      class={pickerOptionClass(props.selected, props.class)}
      onClick={() => {
        if (!props.selected) haptic("select");
        props.onPick();
      }}
    >
      {props.children}
      <PickerCheck selected={props.selected} />
    </button>
  );
}

export function PickerOptionText(props: {
  label: string;
  description?: string | null | undefined;
  noTranslateLabel?: boolean | undefined;
}) {
  return (
    <div class={styles.optionText}>
      <div class={styles.optionLabel} translate={props.noTranslateLabel ? "no" : undefined}>
        {props.label}
      </div>
      <Show when={props.description}>
        <div class={styles.optionDesc}>{props.description}</div>
      </Show>
    </div>
  );
}
