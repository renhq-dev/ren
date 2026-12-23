import { Show, type JSX } from "solid-js";
import { haptic } from "../../lib/platform/platform";
import styles from "./ChoiceRow.module.css";

interface ChoiceRowProps {
  type: "radio" | "checkbox";
  variant?: "plain" | "card";
  name?: string;
  checked: boolean;
  disabled?: boolean;
  label: JSX.Element;
  description?: JSX.Element;
  class?: string;
  onChange: () => void;
}

export function ChoiceRow(props: ChoiceRowProps) {
  return (
    <label
      class={`${styles.row} ${props.variant === "card" ? styles.card : ""} ${props.class ?? ""}`}
    >
      <input
        type={props.type}
        class={styles.indicator}
        name={props.name}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => {
          const input = e.currentTarget;
          haptic("select");
          props.onChange();
          input.checked = props.checked;
        }}
      />
      <span class={styles.body}>
        <span class={styles.label}>{props.label}</span>
        <Show when={props.description}>
          <span class={styles.description}>{props.description}</span>
        </Show>
      </span>
    </label>
  );
}

type ChoiceCardProps = Omit<ChoiceRowProps, "type" | "variant" | "class"> & {
  children?: JSX.Element;
};

export function ChoiceCard(props: ChoiceCardProps) {
  return (
    <div class={styles.choiceCard} data-selected={props.checked ? "" : undefined}>
      <ChoiceRow
        type="radio"
        class={styles.choiceCardHead}
        name={props.name}
        checked={props.checked}
        disabled={props.disabled}
        label={props.label}
        description={props.description}
        onChange={props.onChange}
      />
      <Show when={props.checked}>
        <div class={styles.choiceCardBody}>{props.children}</div>
      </Show>
    </div>
  );
}
