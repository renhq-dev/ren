import { splitProps, type JSX } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import list from "../ui/SettingsList.module.css";
import styles from "./SplitRow.module.css";

interface SplitRowProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  off?: boolean;
  rowData?: Record<`data-${string}`, string>;
  control?: JSX.Element;
  trailing?: JSX.Element;
}

export function SplitRow(props: SplitRowProps) {
  const [local, button] = splitProps(props, ["off", "rowData", "control", "trailing"]);
  return (
    <div {...local.rowData} class={`${list.row} ${styles.row} ${local.off ? list.off : ""}`}>
      <button {...button} type="button" class={styles.open} />
      {local.control}
      {local.trailing ?? (
        <ChevronRight size={15} strokeWidth={1.85} class={list.chevron} aria-hidden="true" />
      )}
    </div>
  );
}
