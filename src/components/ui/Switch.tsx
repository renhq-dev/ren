import { splitProps } from "solid-js";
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
  const [local, rest] = splitProps(props, ["checked", "onChange", "class", "onKeyDown"]);
  return (
    <BaseButton
      {...rest}
      role="switch"
      aria-checked={local.checked}
      class={`${styles.switch} ${local.class ?? ""}`}
      onKeyDown={(e) => {
        if (blockRepeatedEnter(e)) return;
        const handler = local.onKeyDown;
        if (typeof handler === "function") handler(e);
        else if (Array.isArray(handler)) handler[0](handler[1], e);
      }}
      onClick={() => {
        haptic("select");
        local.onChange(!local.checked);
      }}
    >
      <span class={styles.thumb} />
    </BaseButton>
  );
}
