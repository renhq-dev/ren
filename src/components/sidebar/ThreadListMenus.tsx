import { createEffect, createMemo, on, onCleanup, Show } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronUp from "lucide-solid/icons/chevron-up";
import Pencil from "lucide-solid/icons/pencil";
import SquarePen from "lucide-solid/icons/square-pen";
import Trash from "lucide-solid/icons/trash";
import type { SidebarFolder, SidebarSortMode, SidebarState } from "@ren/protocol/ren/sidebar";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { blockRepeatedEnter } from "../../lib/interaction/keyGuards";
import { announcePolite, formatMoveAnnouncement } from "../../lib/interaction/liveAnnouncement";
import { createMenuSelectionBlink } from "../../lib/interaction/menuBlink";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { escapeStepsBack } from "../../lib/interaction/overlay";
import { placeMenu } from "../../lib/interaction/placement";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { haptic } from "../../lib/platform/platform";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import {
  captureFolderRemovalFallback,
  focusMovedFolder,
  isThreadPeekable,
  restoreFocusAfterRemoval,
  type ThreadListMenuTarget,
} from "../../lib/sidebar/threadListHelpers";
import {
  ThreadActions,
  type ThreadActionHandlers,
  type ThreadPendingState,
} from "../thread/ThreadActions";
import { useArmAnnouncement } from "../ui/ArmedButton";
import { attachMenuGlide } from "../ui/menuGlide";
import rows from "../ui/MenuRows.module.css";
import { requestName } from "../../lib/interaction/namePrompt";
import { Popover, type VirtualAnchor } from "../ui/Popover";
import { SortPicker } from "./SortPicker";
import styles from "./ThreadList.module.css";

export type ThreadListOpenMenu = ThreadListMenuTarget & {
  anchor: VirtualAnchor;
  byKeyboard: boolean;
};

export interface ThreadListMenusProps {
  openMenu: ThreadListOpenMenu | null;
  visible: boolean;
  nodeById: ReadonlyMap<string, SidebarNode>;
  sidebarState: SidebarState;
  selectedId: string | null;
  draftActive?: boolean;
  creatingThreadIds?: ReadonlySet<string>;
  pendingThreadIds?: ReadonlySet<string>;
  findInThreadId?: string | null;
  menuActions: ThreadActionHandlers;
  getListEl: () => HTMLDivElement | undefined;
  runExplicitFlip: <T>(mutate: () => T) => T;
  onCloseMenu: () => void;
  onPeek?: (threadId: string, byKeyboard?: boolean) => void;
  onFindInThread?: (byKeyboard?: boolean) => void;
  onNewThreadIn?: (folderId: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onReorderFolder?: (folderId: string, toIndex: number) => void;
  onDeleteFolder: (folderId: string) => void;
  onSortChange: (mode: SidebarSortMode) => void;
}

export function ThreadListMenus(props: ThreadListMenusProps) {
  const folderBlink = createMenuSelectionBlink();
  let folderMenuEl: HTMLDivElement | undefined;
  let threadMenuEscape: (() => boolean) | null = null;
  let peekingThread = false;

  const openMenu = createMemo(() => props.openMenu);
  const sidebarFolders = createMemo(() => props.sidebarState.folders);
  const sortMode = createMemo(() => props.sidebarState.sortMode);
  const moveInFolderMenu = createRovingFocus({ items: MENU_ITEMS });
  const getListEl = createMemo(() => props.getListEl);
  const onCloseMenuProp = createMemo(() => props.onCloseMenu);
  const onPeek = createMemo(() => props.onPeek);
  const onRenameFolder = createMemo(() => props.onRenameFolder);
  const onReorderFolder = createMemo(() => props.onReorderFolder);
  const onDeleteFolder = createMemo(() => props.onDeleteFolder);
  const onSortChange = createMemo(() => props.onSortChange);
  const runExplicitFlip = createMemo(() => props.runExplicitFlip);

  const closeMenu = () => {
    folderBlink.clear();
    onCloseMenuProp()();
  };

  createEffect(
    on(
      openMenu,
      () => {
        folderBlink.clear();
      },
      { defer: true },
    ),
  );

  const menuFocus = createMemo(() => (openMenu()?.byKeyboard ? MENU_ITEM_FIRST : undefined));
  const menuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = openMenu();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });

  const pendingStateFor = (threadId: string): ThreadPendingState | undefined => {
    if (props.creatingThreadIds?.has(threadId)) return "starting";
    if (props.pendingThreadIds?.has(threadId)) return "failed";
    return undefined;
  };

  const threadMenu = createMemo(() => {
    const menu = openMenu();
    const node = menu?.kind === "agent" ? props.nodeById.get(menu.threadId) : undefined;
    return menu && node ? { menu, thread: node.thread } : null;
  });

  const folderMenu = createMemo<SidebarFolder | undefined>((prev) => {
    const menu = openMenu();
    if (menu?.kind !== "folder") return undefined;
    const found = sidebarFolders().find((f) => f.id === menu.folderId);
    if (found) return found;
    return folderBlink.isBlinking() && prev?.id === menu.folderId ? prev : undefined;
  });

  const folderMenuLabel = createMemo(() => {
    const folder = folderMenu();
    return folder ? `Folder actions for ${folder.name}` : undefined;
  });

  const folderPosition = createMemo(() => {
    const current = folderMenu();
    if (!current) return { index: -1, count: 0 };
    const folders = sidebarFolders();
    return { index: folders.findIndex((f) => f.id === current.id), count: folders.length };
  });

  const sortMenu = createMemo(() => {
    const menu = openMenu();
    return menu?.kind === "sort" ? menu : null;
  });

  createEffect(() => {
    if (openMenu() && (!props.visible || !(threadMenu() || folderMenu() || sortMenu()))) {
      onCloseMenuProp()();
    }
  });

  const closeSortMenu = () => {
    const trigger = openMenu()?.anchor.element;
    onCloseMenuProp()();
    trigger?.focus({ preventScroll: true });
  };

  createEffect(() => {
    const trigger = sortMenu()?.anchor.element;
    if (!trigger) return;
    const onScroll = (e: Event) => {
      if (!(e.target as Node).contains(trigger)) return;
      const owned = Boolean(
        document.querySelector("[data-sort-menu]")?.contains(document.activeElement),
      );
      if (owned) closeSortMenu();
      else onCloseMenuProp()();
    };
    document.addEventListener("scroll", onScroll, true);
    onCleanup(() => document.removeEventListener("scroll", onScroll, true));
  });

  const moveFolder = (folder: SidebarFolder, delta: -1 | 1) => {
    const reorder = onReorderFolder();
    if (folderBlink.isBlinking() || !reorder) return;
    const folders = sidebarFolders();
    const fromIndex = folders.findIndex((f) => f.id === folder.id);
    const toIndex = fromIndex + delta;
    if (fromIndex < 0 || toIndex < 0 || toIndex >= folders.length) return;
    haptic("select");
    const blinkKey = delta < 0 ? "move-up" : "move-down";
    folderBlink.trigger(
      blinkKey,
      () => {
        runExplicitFlip()(() => reorder(folder.id, toIndex));
        announcePolite(formatMoveAnnouncement(folder.name, toIndex, folders.length));
      },
      () => {
        closeMenu();
        focusMovedFolder(getListEl()(), folder.id);
      },
      folderMenuEl,
    );
  };

  const deleteConfirm = createArmConfirm({
    targetKey: () => folderMenu()?.id ?? null,
    onConfirm: (folderId) => {
      const listEl = getListEl()();
      const folderGroup =
        listEl?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(folderId)}"]`) ?? null;
      const owned =
        Boolean(folderMenuEl?.contains(document.activeElement)) ||
        Boolean(folderGroup?.contains(document.activeElement));
      const fallback = owned ? captureFolderRemovalFallback(listEl, folderGroup) : [];
      folderBlink.trigger(
        "delete",
        () => onDeleteFolder()(folderId),
        () => {
          closeMenu();
          if (owned) restoreFocusAfterRemoval(listEl, folderGroup, fallback);
        },
        folderMenuEl,
      );
    },
  });
  useArmAnnouncement(deleteConfirm.isArmed, () => "Confirm delete");

  return (
    <>
      <Popover
        when={threadMenu()}
        anchor={() => openMenu()?.anchor}
        place={placeMenu}
        portal
        motion={menuMotion()}
        byKeyboard={Boolean(openMenu()?.byKeyboard)}
        instantOpen
        initialFocus={menuFocus()}
        onClose={(reason) => {
          if (reason === "dismiss" && peekingThread) return;
          if (!escapeStepsBack(reason, threadMenuEscape)) closeMenu();
        }}
        class={styles.menu}
        data-sidebar-menu="true"
        role="dialog"
        aria-label="Thread menu"
      >
        {(m) => (
          <Show when={m().menu} keyed>
            {(menu) => (
              <ThreadActions
                thread={m().thread}
                sidebarState={props.sidebarState}
                pendingState={pendingStateFor(m().thread.id)}
                showArchiveShortcut={
                  props.findInThreadId === m().thread.id && !pendingStateFor(m().thread.id)
                }
                actions={props.menuActions}
                canPeek={
                  Boolean(props.onPeek) &&
                  !pendingStateFor(m().thread.id) &&
                  isThreadPeekable(
                    m().thread.id,
                    props.selectedId,
                    props.draftActive,
                    props.pendingThreadIds,
                  )
                }
                onPeek={(byKeyboard) => {
                  peekingThread = true;
                  try {
                    if (byKeyboard) onPeek()?.(m().thread.id, true);
                    else onPeek()?.(m().thread.id);
                  } finally {
                    peekingThread = false;
                  }
                }}
                onFindInThread={
                  props.findInThreadId === m().thread.id && !pendingStateFor(m().thread.id)
                    ? props.onFindInThread
                    : undefined
                }
                onClose={() => {
                  if (openMenu() === menu) onCloseMenuProp()();
                }}
                onRegisterEscape={(step) => {
                  threadMenuEscape = step;
                }}
              />
            )}
          </Show>
        )}
      </Popover>

      <Popover
        when={folderMenu()}
        anchor={() => openMenu()?.anchor}
        place={placeMenu}
        portal
        motion={menuMotion()}
        byKeyboard={Boolean(openMenu()?.byKeyboard)}
        instantOpen
        initialFocus={menuFocus()}
        onClose={closeMenu}
        class={`${styles.menu} ${styles.menuFolder}`}
        data-sidebar-menu="true"
        data-blinking={folderBlink.isBlinking() ? "true" : undefined}
        role="menu"
        aria-label={folderMenuLabel()}
        onKeyDown={moveInFolderMenu}
      >
        {(folder) => (
          <div
            ref={(el) => {
              folderMenuEl = el;
              attachScrollFade(el);
              attachMenuGlide(el);
              attachRovingTabIndex(el, { items: MENU_ITEMS });
            }}
            class={rows.scroll}
          >
            <Show when={props.onNewThreadIn}>
              {(start) => (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    class={rows.row}
                    onClick={() => {
                      const id = folder().id;
                      onCloseMenuProp()();
                      start()(id);
                    }}
                  >
                    <span class={rows.rowLeft}>
                      <SquarePen size={15} strokeWidth={1.85} class={rows.rowIcon} />
                      <span class={rows.rowLabel}>New thread in {folder().name}</span>
                    </span>
                  </button>
                  <div class={rows.divider} role="separator" />
                </>
              )}
            </Show>
            <Show when={props.onReorderFolder}>
              <button
                type="button"
                role="menuitem"
                class={rows.row}
                disabled={folderPosition().index <= 0}
                data-selected-blink={folderBlink.blinkingKey() === "move-up" ? "true" : undefined}
                onClick={() => moveFolder(folder(), -1)}
              >
                <span class={rows.rowLeft}>
                  <ChevronUp size={15} strokeWidth={1.85} class={rows.rowIcon} />
                  <span>Move up</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                class={rows.row}
                disabled={
                  folderPosition().index < 0 || folderPosition().index >= folderPosition().count - 1
                }
                data-selected-blink={folderBlink.blinkingKey() === "move-down" ? "true" : undefined}
                onClick={() => moveFolder(folder(), 1)}
              >
                <span class={rows.rowLeft}>
                  <ChevronDown size={15} strokeWidth={1.85} class={rows.rowIcon} />
                  <span>Move down</span>
                </span>
              </button>
              <div class={rows.divider} role="separator" />
            </Show>
            <button
              type="button"
              role="menuitem"
              class={rows.row}
              onClick={() => {
                const target = folder();
                requestName({
                  title: "Rename folder",
                  inputLabel: "Folder name",
                  placeholder: "Folder name",
                  maxLength: 48,
                  initialValue: target.name,
                  submitLabel: "Save",
                  errorFallback: "Couldn't rename folder.",
                  normalize: (value) => value.trim() || null,
                  onSubmit: (name) => onRenameFolder()(target.id, name),
                });
                onCloseMenuProp()();
              }}
            >
              <span class={rows.rowLeft}>
                <Pencil size={15} strokeWidth={1.85} class={rows.rowIcon} />
                <span>Rename folder</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-arm={folder().id}
              data-selected-blink={folderBlink.blinkingKey() === "delete" ? "true" : undefined}
              class={`${rows.row} ${deleteConfirm.isArmed() || folderBlink.blinkingKey() === "delete" ? rows.rowDanger : ""}`}
              onKeyDown={(e) => {
                blockRepeatedEnter(e);
              }}
              onClick={() => {
                if (!folderBlink.isBlinking()) deleteConfirm.press();
              }}
              onBlur={deleteConfirm.blur}
            >
              <span class={rows.rowLeft}>
                <Trash
                  size={15}
                  strokeWidth={1.85}
                  class={
                    deleteConfirm.isArmed() || folderBlink.blinkingKey() === "delete"
                      ? undefined
                      : rows.rowIcon
                  }
                />
                <span>
                  {deleteConfirm.isArmed() || folderBlink.blinkingKey() === "delete"
                    ? "Confirm delete"
                    : "Delete folder"}
                </span>
              </span>
            </button>
          </div>
        )}
      </Popover>

      <Popover
        when={sortMenu()}
        anchor={() => openMenu()?.anchor}
        place={placeMenu}
        portal
        motion={menuMotion()}
        byKeyboard={Boolean(openMenu()?.byKeyboard)}
        instantOpen
        onClose={() => onCloseMenuProp()()}
        class={`${styles.menu} ${styles.menuSort}`}
        data-sidebar-menu="true"
        data-sort-menu=""
      >
        {() => (
          <SortPicker
            value={sortMode()}
            byKeyboard={Boolean(openMenu()?.byKeyboard)}
            onSelect={(mode) => {
              closeSortMenu();
              if (mode !== sortMode()) onSortChange()(mode);
            }}
          />
        )}
      </Popover>
    </>
  );
}
