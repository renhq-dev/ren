import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { haptic } from "../../lib/platform/platform";
import styles from "./ChoiceRow.module.css";

interface ChoiceRowProps {
  type: "radio" | "checkbox";
  card?: boolean;
  keepOpen?: boolean | undefined;
  name?: string;
  checked: boolean;
  disabled?: boolean;
  "aria-disabled"?: "true" | boolean | undefined;
  "data-a11y-state"?: string | undefined;
  label: JSX.Element;
  description?: JSX.Element;
  class?: string;
  children?: JSX.Element;
  onChange: () => void;
}

export function ChoiceRow(props: ChoiceRowProps) {
  const control = (rowClass: string) => (
    <label class={rowClass} data-a11y-state={props["data-a11y-state"]}>
      <span class={styles.indicatorSlot}>
        <input
          type={props.type}
          class={styles.indicator}
          name={props.name}
          checked={props.checked}
          disabled={props.disabled}
          aria-disabled={props["aria-disabled"] ? "true" : undefined}
          onClick={(e) => {
            if (props["aria-disabled"]) e.preventDefault();
          }}
          onChange={(e) => {
            const input = e.currentTarget;
            if (props["aria-disabled"]) {
              input.checked = props.checked;
              return;
            }
            haptic("select");
            props.onChange();
            input.checked = props.checked;
          }}
        />
      </span>
      <span class={styles.body}>
        <span class={styles.label}>{props.label}</span>
        <Show when={props.description}>
          <span class={styles.description}>{props.description}</span>
        </Show>
      </span>
    </label>
  );

  return (
    <Show
      when={props.card && "children" in props}
      fallback={control(`${styles.row} ${props.card ? styles.card : ""} ${props.class ?? ""}`)}
    >
      <div
        class={`${styles.card} ${styles.cardGroup} ${props.class ?? ""}`}
        data-selected={props.checked ? "" : undefined}
      >
        {control(`${styles.row} ${styles.cardHead}`)}
        <Show when={props.checked || props.keepOpen}>
          <div class={styles.cardBody}>{props.children}</div>
        </Show>
      </div>
    </Show>
  );
}
