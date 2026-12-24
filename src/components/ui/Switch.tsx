import { splitProps } from "solid-js";
import { haptic } from "../../lib/platform/platform";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import styles from "./Switch.module.css";

interface SwitchProps extends Omit<
  BaseButtonProps,
  "type" | "role" | "onChange" | "onClick" | "aria-checked" | "children"
> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  size?: "sm" | "md";
}

export function Switch(props: SwitchProps) {
  const [local, rest] = splitProps(props, ["checked", "onChange", "size", "class"]);
  return (
    <BaseButton
      {...rest}
      role="switch"
      aria-checked={local.checked}
      class={`${styles.switch} ${local.size === "sm" ? styles.sm : ""} ${local.class ?? ""}`}
      onClick={() => {
        haptic("select");
        local.onChange(!local.checked);
      }}
    >
      <span class={styles.thumb} />
    </BaseButton>
  );
}
