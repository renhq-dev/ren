import { Show, splitProps, type JSX } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { ReorderControls } from "../ui/ReorderControls";
import list from "../ui/SettingsList.module.css";
import styles from "./ReorderRow.module.css";
import { SplitRow } from "./SplitRow";
import split from "./SplitRow.module.css";

interface ReorderRowProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  id: string;
  label: string;
  index: number;
  count: number;
  editing: boolean;
  locked?: boolean;
  onMove: (delta: -1 | 1) => void;
}

export function ReorderRow(props: ReorderRowProps) {
  const [local, button] = splitProps(props, [
    "id",
    "label",
    "index",
    "count",
    "editing",
    "locked",
    "onMove",
  ]);
  return (
    <SplitRow
      {...button}
      data-flip-key={local.id}
      control={
        <Show when={local.index > 0}>
          <span class={split.divider} data-flip-key={`divider:${local.index}`} aria-hidden="true" />
        </Show>
      }
      trailing={
        <span
          class={`${local.count > 1 ? styles.slot : ""} ${local.editing ? split.control : ""}`}
          data-flip-key={`${local.id}:trailing`}
        >
          <Show
            when={local.editing}
            fallback={
              <ChevronRight size={15} strokeWidth={1.85} class={list.chevron} aria-hidden="true" />
            }
          >
            <ReorderControls
              id={local.id}
              label={local.label}
              index={local.index}
              count={local.count}
              disabled={local.locked}
              onMove={local.onMove}
            />
          </Show>
        </span>
      }
    />
  );
}
