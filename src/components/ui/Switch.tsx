import { omit } from "solid-js";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { haptic } from "../../lib/platform/platform";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import styles from "./Switch.module.css";

interface SwitchProps extends Omit<
  BaseButtonProps,
  "type" | "role" | "onChange" | "onClick" | "aria-checked" | "children"
> {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function Switch(props: SwitchProps) {
  const rest = omit(props, "checked", "onChange", "class", "onKeyDown");
  return (
    <BaseButton
      {...rest}
      role="switch"
      aria-checked={props.checked ? "true" : "false"}
      class={[styles.switch, props.class]}
      onKeyDown={(e) => {
        if (blockRepeatedEnter(e)) return;
        const handler = props.onKeyDown;
        if (typeof handler === "function") handler(e);
        else if (Array.isArray(handler)) handler[0](handler[1], e);
      }}
      onClick={() => {
        haptic("select");
        props.onChange(!props.checked);
      }}
    >
      <span class={styles.thumb} />
    </BaseButton>
  );
}
