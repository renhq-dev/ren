import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import list from "./SettingsList.module.css";
import styles from "./SplitRow.module.css";

export interface SplitRowProps extends Omit<BaseButtonProps, "type"> {
  off?: boolean | undefined;
  rowData?: Record<`data-${string}`, string>;
  control?: JSX.Element;
  trailing?: JSX.Element;
}

export function SplitRow(props: SplitRowProps) {
  const button = omit(props, "off", "rowData", "control", "trailing");
  return (
    <div {...props.rowData} class={`${list.row} ${styles.row} ${props.off ? list.off : ""}`}>
      <BaseButton {...button} class={styles.open} />
      {props.control}
      {props.trailing ?? (
        <ChevronRight size={15} strokeWidth={1.85} class={list.chevron ?? ""} aria-hidden="true" />
      )}
    </div>
  );
}
