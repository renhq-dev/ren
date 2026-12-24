import { createMemo, createSignal, Show } from "solid-js";
import Folder from "lucide-solid/icons/folder";
import Inbox from "lucide-solid/icons/inbox";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { placeMenu } from "../../lib/interaction/placement";
import { createRovingFocus, MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { SidebarFolder } from "@ren/protocol/ren/sidebar";
import { Button } from "../ui/Button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { FolderMenuRows, requestNewFolder } from "../ui/FolderMenuRows";
import { attachMenuGlide } from "../ui/menuGlide";
import rows from "../ui/MenuRows.module.css";
import { Popover } from "../ui/Popover";
import pill from "./NewThreadLocationBar.module.css";
import styles from "./NewThreadFolderPill.module.css";

interface NewThreadFolderPillProps {
  folders: readonly SidebarFolder[];
  folderId: string | null;
  onPick: (folderId: string | null) => void;
  onCreateFolder: (name: string) => void;
  onDone?: () => void;
}

export function NewThreadFolderPill(props: NewThreadFolderPillProps) {
  const [open, setOpen] = createSignal<{ byKeyboard: boolean } | null>(null);
  const moveInMenu = createRovingFocus({ items: MENU_ITEMS, reveal: true });
  let triggerEl: HTMLButtonElement | undefined;
  const folder = createMemo(() => props.folders.find((f) => f.id === props.folderId) ?? null);
  const label = () => folder()?.name ?? "Inbox";

  const menuFocus = createMemo(() => (open()?.byKeyboard ? MENU_ITEM_FIRST : undefined));
  const menuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = open();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });

  const pick = (folderId: string | null) => {
    setOpen(null);
    props.onPick(folderId);
    props.onDone?.();
  };

  const newFolder = () => {
    setOpen(null);
    requestNewFolder((name) => props.onCreateFolder(name));
  };

  return (
    <>
      <Button
        ref={(el) => {
          triggerEl = el;
        }}
        size="md"
        variant="secondary"
        icon={!folder()}
        class={`${pill.selector} ${folder() ? styles.trigger : ""} ${open() ? pill.selectorOpen : ""}`}
        aria-haspopup="menu"
        aria-expanded={Boolean(open())}
        aria-label={`Folder: ${label()}`}
        data-tooltip={folder()?.name ?? "Folder"}
        data-tooltip-detail={folder() ? undefined : label()}
        data-tooltip-overflow={folder() ? "true" : undefined}
        onClick={(e) =>
          setOpen((cur) =>
            cur
              ? null
              : { byKeyboard: e.detail === 0 && !("pointerType" in e && Boolean(e.pointerType)) },
          )
        }
      >
        <Show
          when={folder()}
          fallback={<Inbox size={15} strokeWidth={1.85} class={styles.icon} aria-hidden="true" />}
        >
          {(named) => (
            <>
              <Folder size={13} strokeWidth={1.85} class={styles.icon} aria-hidden="true" />
              <span class={pill.selectorLabel}>{named().name}</span>
              <DisclosureChevron down size={12} open={Boolean(open())} class={pill.chev} />
            </>
          )}
        </Show>
      </Button>
      <Popover
        when={open()}
        anchor={() => triggerEl}
        place={placeMenu}
        portal
        motion={menuMotion()}
        instantOpen
        initialFocus={menuFocus()}
        onClose={() => setOpen(null)}
        class={styles.popover}
        role="menu"
        aria-label="Choose folder"
        onKeyDown={moveInMenu}
      >
        {() => (
          <div
            ref={(el) => {
              attachScrollFade(el);
              attachMenuGlide(el);
            }}
            class={rows.scroll}
          >
            <FolderMenuRows
              folders={props.folders}
              currentId={folder()?.id ?? null}
              onPick={pick}
              onNewFolder={newFolder}
            />
          </div>
        )}
      </Popover>
    </>
  );
}
