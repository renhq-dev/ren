import { createMemo, Show, splitProps, type JSX } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import GripVertical from "lucide-solid/icons/grip-vertical";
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
  const [local, button] = splitProps(props, [
    "id",
    "label",
    "index",
    "count",
    "editing",
    "locked",
    "dragSource",
    "onMove",
  ]);
  const showHandle = createMemo(() => local.editing && local.count > 1);
  const rowData = createMemo<Record<`data-${string}`, string>>(() => ({
    "data-reorder-item": local.id,
    ...(local.dragSource ? { "data-drag-source": local.dragSource } : {}),
  }));
  const contentFlipKey = createMemo(() => (local.dragSource ? undefined : local.id));
  const handleFlipKey = createMemo(() => (local.dragSource ? undefined : `${local.id}:handle`));
  const trailingFlipKey = createMemo(() => (local.dragSource ? undefined : `${local.id}:trailing`));
  return (
    <SplitRow
      {...button}
      rowData={rowData()}
      data-flip-key={contentFlipKey()}
      control={
        <>
          <Show when={local.index > 0}>
            <span
              class={split.divider}
              data-flip-key={`divider:${local.index}`}
              aria-hidden="true"
            />
          </Show>
          <Show when={showHandle()}>
            <span
              class={`${styles.handle} ${split.control} ${local.locked ? styles.handleLocked : ""}`}
              data-reorder-handle={local.locked ? undefined : "true"}
              data-gesture-ignore={local.locked ? undefined : "true"}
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
          class={`${local.count > 1 ? styles.slot : ""} ${local.editing ? split.control : ""}`}
          data-flip-key={trailingFlipKey()}
        >
          <Show
            when={local.editing}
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
