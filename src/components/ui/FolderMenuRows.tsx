import { Show, type JSX } from "solid-js";
import Check from "lucide-solid/icons/check";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Inbox from "lucide-solid/icons/inbox";
import { Keyed } from "../../lib/keyed";
import { haptic } from "../../lib/platform/platform";
import type { SidebarFolder } from "@ren/protocol/ren/sidebar";
import rows from "./MenuRows.module.css";
import styles from "./FolderMenuRows.module.css";
import { requestName } from "../../lib/interaction/namePrompt";
import { StatusDot } from "./StatusDot";

interface FolderMenuRowsProps {
  folders: readonly SidebarFolder[];
  currentId: string | null | undefined;
  blinkingKey?: string | null;
  onPick: (folderId: string | null) => void;
  onNewFolder: () => void;
}

export function FolderMenuRows(props: FolderMenuRowsProps) {
  const pickRow = (id: string | null, label: () => string, icon: () => JSX.Element) => {
    const chosen = () => props.currentId === id;
    const blinkKey = `folder:${id ?? "inbox"}`;
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={chosen()}
        data-selected-blink={props.blinkingKey === blinkKey ? "true" : undefined}
        class={`${rows.row} ${chosen() ? rows.rowActive : ""}`}
        onClick={() => {
          if (!chosen()) haptic("select");
          props.onPick(id);
        }}
      >
        <span class={rows.rowLeft}>
          {icon()}
          <span class={rows.rowLabel}>{label()}</span>
        </span>
        <Show when={chosen()}>
          <Check size={16} strokeWidth={2} class={rows.rowCheck ?? ""} />
        </Show>
      </button>
    );
  };

  return (
    <>
      {pickRow(
        null,
        () => "Inbox",
        () => (
          <Inbox size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
        ),
      )}
      <Keyed each={props.folders} by={(f) => f.id}>
        {(folder) =>
          pickRow(
            folder().id,
            () => folder().name,
            () => <StatusDot tone="neutral" class={styles.dot} />,
          )
        }
      </Keyed>
      <div class={rows.divider} role="separator" />
      <button type="button" role="menuitem" class={rows.row} onClick={() => props.onNewFolder()}>
        <span class={rows.rowLeft}>
          <FolderPlus size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
          <span class={rows.rowLabel}>New folder…</span>
        </span>
      </button>
    </>
  );
}

export const requestNewFolder = (onSubmit: (name: string) => void) =>
  requestName({
    title: "New folder",
    inputLabel: "New folder name",
    placeholder: "Folder name…",
    maxLength: 48,
    initialValue: "",
    submitLabel: "Create",
    errorFallback: "Couldn't create folder.",
    normalize: (value) => value.trim(),
    onSubmit,
  });
