import { createMemo, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import ChevronRight from "lucide-solid/icons/chevron-right";
import FileText from "lucide-solid/icons/file-text";
import Film from "lucide-solid/icons/film";
import Folder from "lucide-solid/icons/folder";
import ImageIcon from "lucide-solid/icons/image";
import { formatBytes } from "../../lib/composer/queue";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { fileBaseName, isVideoPath } from "../../lib/links";
import { isImageEntry, type DirectoryEntry } from "../../lib/media/directoryPreview";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { BaseButton } from "../ui/BaseButton";
import { FileName } from "../ui/FileName";
import split from "../ui/SplitDialog.module.css";
import { MessagePane } from "../ui/States";
import styles from "./DirectoryView.module.css";

interface DirectoryViewProps {
  path: string;
  entries: readonly DirectoryEntry[];
  scrollTop: number;
  focusName: string | null;
  onScroll: (scrollTop: number) => void;
  onSelect: (entry: DirectoryEntry) => void;
}

function entryIcon(entry: DirectoryEntry) {
  if (entry.kind === "directory") return Folder;
  if (isImageEntry(entry)) return ImageIcon;
  return isVideoPath(entry.name) ? Film : FileText;
}

function EntryRow(props: { entry: DirectoryEntry; onSelect: () => void }) {
  const directory = createMemo(() => props.entry.kind === "directory");
  return (
    <BaseButton
      class={`${split.railRow} ${styles.row} ${directory() ? styles.directory : ""}`}
      data-entry={props.entry.name}
      data-tooltip={props.entry.name}
      data-tooltip-overflow="true"
      onClick={() => props.onSelect()}
    >
      <Dynamic
        component={entryIcon(props.entry)}
        size={14}
        strokeWidth={1.85}
        class={styles.icon ?? ""}
        role={directory() ? "img" : undefined}
        aria-label={directory() ? t("timeline.directory.label") : undefined}
        aria-hidden={directory() ? undefined : "true"}
      />
      <Show
        when={!directory()}
        fallback={
          <span class={styles.name} translate="no">
            {props.entry.name}
          </span>
        }
      >
        <FileName class={styles.name} name={props.entry.name} />
        <span class={styles.size}>{formatBytes(props.entry.size) || "—"}</span>
      </Show>
      <Dynamic
        component={isImageEntry(props.entry) ? ArrowUpRight : ChevronRight}
        size={14}
        strokeWidth={1.85}
        class={styles.arrow ?? ""}
        aria-hidden="true"
      />
    </BaseButton>
  );
}

function EntryList(props: DirectoryViewProps) {
  let scroller: HTMLDivElement | undefined;

  onMount(() => {
    if (!scroller) return;
    scroller.scrollTop = props.scrollTop;
    const fade = attachScrollFade(scroller);
    onCleanup(() => fade.stop());
    if (props.focusName === null) return;
    scroller
      .querySelector<HTMLElement>(`[data-entry="${CSS.escape(props.focusName)}"]`)
      ?.focus({ preventScroll: true });
  });

  return (
    <div
      ref={(el) => {
        scroller = el;
        attachHoverGlide(el, { rows: `.${styles.row}` });
      }}
      class={styles.scroller}
      role="group"
      aria-label={t("timeline.directory.contents", { name: fileBaseName(props.path) })}
      onScroll={(e) => props.onScroll(e.currentTarget.scrollTop)}
    >
      <Keyed each={props.entries} by={(entry) => entry.name}>
        {(entry) => <EntryRow entry={entry()} onSelect={() => props.onSelect(entry())} />}
      </Keyed>
    </div>
  );
}

export function DirectoryView(props: DirectoryViewProps) {
  return (
    <Show
      when={props.entries.length > 0}
      fallback={
        <MessagePane
          icon={<Folder size={18} strokeWidth={1.85} aria-hidden="true" />}
          title={t("timeline.directory.empty")}
        />
      }
    >
      <EntryList {...props} />
    </Show>
  );
}
