import type { JSX } from "@solidjs/web";
import { createMemo, omit, Show } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import GripVertical from "@lucide/solid/icons/grip-vertical";
import { ReorderControls } from "../ui/ReorderControls";
import list from "../ui/SettingsList.module.css";
import styles from "./ReorderRow.module.css";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";

interface ReorderRowProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  id: string;
  label: string;
  index: number;
  count: number;
  editing: boolean;
  locked?: boolean;
  dragSource?: "dragging" | "settling" | undefined;
  onMove: (delta: -1 | 1) => void;
}

export function ReorderRow(props: ReorderRowProps) {
  const button = omit(
    props,
    "id",
    "label",
    "index",
    "count",
    "editing",
    "locked",
    "dragSource",
    "onMove",
  );
  const showHandle = createMemo(() => props.editing && props.count > 1);
  const rowData = createMemo<Record<`data-${string}`, string>>(() => ({
    "data-reorder-item": props.id,
    ...(props.dragSource ? { "data-drag-source": props.dragSource } : {}),
  }));
  const contentFlipKey = createMemo(() => (props.dragSource ? undefined : props.id));
  const handleFlipKey = createMemo(() => (props.dragSource ? undefined : `${props.id}:handle`));
  const trailingFlipKey = createMemo(() => (props.dragSource ? undefined : `${props.id}:trailing`));
  return (
    <SplitRow
      {...button}
      rowData={rowData()}
      data-flip-key={contentFlipKey()}
      control={
        <>
          <Show when={props.index > 0}>
            <span
              class={split.divider}
              data-flip-key={`divider:${props.index}`}
              aria-hidden="true"
            />
          </Show>
          <Show when={showHandle()}>
            <span
              class={`${styles.handle} ${split.control} ${props.locked ? styles.handleLocked : ""}`}
              data-reorder-handle={props.locked ? undefined : "true"}
              data-gesture-ignore={props.locked ? undefined : "true"}
              data-flip-key={handleFlipKey()}
              aria-hidden="true"
            >
              <GripVertical size={14} strokeWidth={1.85} />
            </span>
          </Show>
        </>
      }
      trailing={
        <span
          class={`${props.count > 1 ? styles.slot : ""} ${props.editing ? split.control : ""}`}
          data-flip-key={trailingFlipKey()}
        >
          <Show
            when={props.editing}
            fallback={
              <ChevronRight
                size={15}
                strokeWidth={1.85}
                class={list.chevron ?? ""}
                aria-hidden="true"
              />
            }
          >
            <ReorderControls
              id={props.id}
              label={props.label}
              index={props.index}
              count={props.count}
              disabled={props.locked}
              onMove={props.onMove}
            />
          </Show>
        </span>
      }
    />
  );
}
