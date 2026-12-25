import { createMemo, createUniqueId, Show } from "solid-js";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import Plus from "lucide-solid/icons/plus";
import type { createArmConfirm } from "../../lib/interaction/confirm";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { Keyed } from "../../lib/keyed";
import type { SidebarFolderGroup } from "../../lib/sidebar/sidebar";
import {
  nodeKey,
  resolveContextMenuAnchor,
  type ThreadListDraftItem,
  type ThreadListMenuTarget,
} from "../../lib/sidebar/threadListHelpers";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { InlineEmpty } from "../ui/States";
import styles from "./ThreadList.module.css";
import { ThreadListDraftRow, ThreadListRow } from "./ThreadListRow";

export interface ThreadListFolderProps {
  group: SidebarFolderGroup;
  collapsed: boolean;
  dropActive: boolean;
  menuActive: boolean;
  dragBusy: boolean;
  dragPhase: "dragging" | "settling" | undefined;
  folderDraft: ThreadListDraftItem | null;
  draftDragPhase: "dragging" | "settling" | undefined;
  canDiscardDraft: boolean;
  discardConfirm: ReturnType<typeof createArmConfirm>;
  creatingThreadIds?: ReadonlySet<string>;
  isSelectedThread: (id: string) => boolean;
  isPeekableThread?: (id: string) => boolean;
  isThreadMenuOpen: (id: string) => boolean;
  dragSourcePhase: (key: string) => "dragging" | "settling" | undefined;
  hostLabelFor?: (threadId: string) => string | null;
  onToggleCollapsed: (folderId: string) => void;
  onNewThreadIn?: (folderId: string) => void;
  onSelectThread: (threadId: string) => void;
  onPeekThread?: (threadId: string, byKeyboard?: boolean) => void;
  onSelectDraft?: () => void;
  onDiscardDraftImmediate: () => void;
  onOpenMenu: (
    target: ThreadListMenuTarget,
    element: HTMLElement,
    rect?: DOMRect,
    byKeyboard?: boolean,
  ) => void;
  onCloseMenu: () => void;
  onAdoptMenuTrigger: (element: HTMLElement) => void;
}

export function ThreadListFolder(props: ThreadListFolderProps) {
  const fid = createMemo(() => props.group.folder.id);
  const folderName = createMemo(() => props.group.folder.name);
  const itemsId = createUniqueId();
  const key = createMemo(() => `folder:${fid()}`);
  const collapsed = createMemo(() => props.collapsed);
  const menuActive = createMemo(() => props.menuActive);
  const dragBusy = createMemo(() => props.dragBusy);
  const onToggleCollapsed = createMemo(() => props.onToggleCollapsed);
  const onOpenMenu = createMemo(() => props.onOpenMenu);
  const onCloseMenu = createMemo(() => props.onCloseMenu);
  const onAdoptMenuTrigger = createMemo(() => props.onAdoptMenuTrigger);
  let actionEl: HTMLButtonElement | undefined;

  return (
    <div
      class={styles.folderGroup}
      data-folder-id={fid()}
      data-drop-zone="folder"
      data-collapsed={collapsed() ? "true" : undefined}
      data-drop-active={props.dropActive ? "true" : undefined}
      data-drag-source={props.dragPhase === "dragging" ? "dragging" : undefined}
    >
      <div
        data-drag-kind="folder"
        data-drag-id={fid()}
        data-drag-key={key()}
        data-drag-source={props.dragPhase === "settling" ? "settling" : undefined}
        data-flip-key={props.dragPhase ? undefined : key()}
        data-disclosure=""
        class={`${styles.folderWrap} ${menuActive() ? styles.rowWrapMenuOpen : ""}`}
        onContextMenu={(e) => {
          if (dragBusy()) return;
          e.preventDefault();
          const { anchorEl, rect, byKeyboard } = resolveContextMenuAnchor(
            e,
            actionEl ?? e.currentTarget,
          );
          onOpenMenu()({ kind: "folder", folderId: fid() }, anchorEl, rect, byKeyboard);
        }}
      >
        <button
          type="button"
          class={styles.folderBtn}
          aria-expanded={collapsed() ? "false" : "true"}
          aria-controls={!collapsed() ? itemsId : undefined}
          onClick={() => onToggleCollapsed()(fid())}
        >
          <span class={styles.folderIcon} aria-hidden="true">
            <Show when={collapsed()} fallback={<FolderOpen size={15} strokeWidth={1.85} />}>
              <Folder size={15} strokeWidth={1.85} />
            </Show>
          </span>
          <span class={styles.folderLabel}>
            <span
              class={styles.folderName}
              data-tooltip={folderName()}
              data-tooltip-overflow="true"
            >
              {folderName()}
            </span>
            <DisclosureChevron open={!collapsed()} rest="hidden" class={styles.folderChevron} />
          </span>
        </button>
        <Show when={props.onNewThreadIn}>
          {(start) => (
            <Button
              icon
              size="xs"
              variant="ghost"
              data-drag-ignore="true"
              class={`${styles.rowAction} ${styles.folderAdd}`}
              aria-label={`New thread in ${folderName()}`}
              data-tooltip="New thread"
              onClick={(e) => {
                e.stopPropagation();
                start()(fid());
              }}
            >
              <Plus size={14} strokeWidth={1.85} />
            </Button>
          )}
        </Show>
        <Button
          ref={(el) => {
            actionEl = el;
            if (menuActive()) onAdoptMenuTrigger()(el);
          }}
          icon
          size="xs"
          variant="ghost"
          data-drag-ignore="true"
          class={styles.rowAction}
          aria-label={`Folder actions for ${folderName()}`}
          data-tooltip="Folder actions"
          aria-haspopup="menu"
          aria-expanded={menuActive()}
          onClick={(e) => {
            e.stopPropagation();
            if (menuActive()) onCloseMenu()();
            else
              onOpenMenu()(
                { kind: "folder", folderId: fid() },
                e.currentTarget,
                undefined,
                isKeyboardActivation(e),
              );
          }}
        >
          <Ellipsis size={14} strokeWidth={1.85} />
        </Button>
      </div>

      <Disclosure id={itemsId} open={!collapsed()} class={styles.folderItems}>
        <Show when={props.folderDraft}>
          {(draft) => (
            <ThreadListDraftRow
              draft={draft()}
              dragPhase={props.draftDragPhase}
              canDiscard={props.canDiscardDraft}
              discardConfirm={props.discardConfirm}
              onSelect={props.onSelectDraft}
              onDiscardImmediate={props.onDiscardDraftImmediate}
            />
          )}
        </Show>
        <Show
          when={props.group.nodes.length > 0 || props.folderDraft}
          fallback={
            <InlineEmpty class={styles.folderEmpty}>
              <span class={styles.folderEmptyText} data-flip-key={`folder-empty:${fid()}`}>
                No threads
              </span>
            </InlineEmpty>
          }
        >
          <Keyed each={props.group.nodes} by={nodeKey}>
            {(node) => {
              const id = createMemo(() => node().thread.id);
              return (
                <ThreadListRow
                  node={node()}
                  active={props.isSelectedThread(id())}
                  peekable={props.isPeekableThread ? props.isPeekableThread(id()) : undefined}
                  creating={Boolean(props.creatingThreadIds?.has(id()))}
                  hostLabel={props.hostLabelFor?.(id()) ?? null}
                  menuActive={props.isThreadMenuOpen(id())}
                  dragBusy={props.dragBusy}
                  dragPhase={props.dragSourcePhase(`thread:${id()}`)}
                  onSelect={props.onSelectThread}
                  onPeek={props.onPeekThread}
                  onOpenMenu={props.onOpenMenu}
                  onCloseMenu={props.onCloseMenu}
                  onAdoptMenuTrigger={props.onAdoptMenuTrigger}
                />
              );
            }}
          </Keyed>
        </Show>
      </Disclosure>
    </div>
  );
}
