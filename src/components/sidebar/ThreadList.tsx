import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  Show,
  type Accessor,
} from "solid-js";
import ArrowUpDown from "lucide-solid/icons/arrow-up-down";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Pencil from "lucide-solid/icons/pencil";
import Plus from "lucide-solid/icons/plus";
import Split from "lucide-solid/icons/split";
import SquarePen from "lucide-solid/icons/square-pen";
import Trash from "lucide-solid/icons/trash";
import X from "lucide-solid/icons/x";
import {
  threadDisplayName,
  THREAD_STATUS_INK,
  THREAD_STATUS_LABELS,
} from "../../lib/threads/threads";
import { createTitleReveal } from "../../lib/motion/titleReveal";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { createFlipController } from "../../lib/motion/flip";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { Keyed } from "../../lib/keyed";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { createRovingFocus, MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { escapeStepsBack } from "../../lib/interaction/overlay";
import { placeMenu } from "../../lib/interaction/placement";
import {
  resolveSidebarVisibility,
  type SidebarSectionKey,
  type SidebarSections,
  type SidebarFolderGroup,
  type SidebarNode,
} from "../../lib/sidebar/sidebar";
import type { SidebarSortMode, SidebarState } from "@ren/protocol/ren/sidebar";
import type { CollapsedSections } from "../../lib/sidebar/sidebarStore";
import { requestNewFolder } from "../ui/FolderMenuRows";
import { requestName } from "../ui/NameDialog";
import { ThreadActions, type ThreadActionHandlers } from "../thread/ThreadActions";
import { AccountTag } from "../ui/AccountTag";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { Popover, type VirtualAnchor } from "../ui/Popover";
import { SectionAction, SectionHeader } from "../ui/SectionHeader";
import { StateGlyph } from "../ui/StateGlyph";
import { ErrorBanner, InlineEmpty } from "../ui/States";
import styles from "./ThreadList.module.css";
import { SortPicker, sortModeLabel } from "./SortPicker";

function snapSelection(el: HTMLElement | undefined): void {
  if (!el) return;
  el.dataset.selectionSnap = "";
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      delete el.dataset.selectionSnap;
    }),
  );
}

interface ThreadListDraftItem {
  active: boolean;
  label: string;
  forked?: boolean;
  hasContent: boolean;
  folderId?: string | null;
}

interface ThreadListProps {
  sections: SidebarSections;
  nodeById: ReadonlyMap<string, SidebarNode>;
  creatingThreadIds?: ReadonlySet<string>;
  pendingThreadIds?: ReadonlySet<string>;
  selectedId: string | null;
  connState: DaemonConnState;
  initialLoaded?: boolean;
  error: string | null;
  onRetry: () => void;
  sidebarState: SidebarState;
  collapsedFolders: Record<string, boolean>;
  collapsedSections: CollapsedSections;
  visible: boolean;
  draft?: ThreadListDraftItem | null;
  draftActive?: boolean;
  onSelectDraft?: () => void;
  onDiscardDraft?: () => void;
  onSortChange: (mode: SidebarSortMode) => void;
  onSelect: (threadId: string) => void;
  onPeek?: (threadId: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onToggleFolderCollapsed: (folderId: string) => void;
  onToggleSectionCollapsed: (section: SidebarSectionKey) => void;
  onNewThreadIn?: (folderId: string) => void;
  threadActions: ThreadActionHandlers;
  findInThreadId?: string | null;
  onFindInThread?: () => void;
  searchActive?: boolean;
  onRegisterFlip?: (run: (<T>(mutate: () => T) => T) | null) => void;
  hostLabelFor?: (threadId: string) => string | null;
}

type MenuTarget =
  | { kind: "agent"; threadId: string }
  | { kind: "folder"; folderId: string }
  | { kind: "sort" };

type OpenMenu = MenuTarget & { anchor: VirtualAnchor; byKeyboard: boolean };

const DRAFT_KEY = "draft";

const nodeKey = (node: SidebarNode) => node.thread.id;

export function ThreadList(props: ThreadListProps) {
  const [openMenu, setOpenMenu] = createSignal<OpenMenu | null>(null);

  let listEl: HTMLDivElement | undefined;
  let glide: HoverGlideHandle | undefined;
  let listeningScroll = false;

  const onAncestorScroll = (e: Event) => {
    if (!listEl) return;
    if (e.target === document || (e.target instanceof Node && e.target.contains(listEl))) {
      cancelFlip();
    }
  };
  const detachScrollCancel = () => {
    if (!listeningScroll) return;
    listeningScroll = false;
    document.removeEventListener("scroll", onAncestorScroll, true);
  };
  const flip = createFlipController({ onRest: detachScrollCancel });
  const cancelFlip = () => {
    detachScrollCancel();
    flip.cancel();
    glide?.reset();
  };
  const runExplicitFlip = <T,>(mutate: () => T): T => {
    if (!props.visible || !props.initialLoaded || props.searchActive) return mutate();
    glide?.reset();
    const result = flip.run(listEl, mutate);
    if (!listeningScroll && flip.isActive()) {
      listeningScroll = true;
      document.addEventListener("scroll", onAncestorScroll, true);
    }
    return result;
  };

  const sortMode = createMemo(() => props.sidebarState.sortMode);
  createEffect(on(sortMode, cancelFlip, { defer: true }));
  createEffect(
    on(
      [() => props.collapsedFolders, () => props.collapsedSections],
      () => {
        if (!flip.isCapturing() && flip.isActive()) cancelFlip();
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    if (!props.visible || props.searchActive) cancelFlip();
  });

  props.onRegisterFlip?.(runExplicitFlip);
  onCleanup(() => {
    props.onRegisterFlip?.(null);
    cancelFlip();
  });

  const menuActions: ThreadActionHandlers = {
    rename: (threadId, name) => props.threadActions.rename(threadId, name),
    togglePin: (threadId) => runExplicitFlip(() => props.threadActions.togglePin(threadId)),
    setUnread: (threadId, unread) => props.threadActions.setUnread(threadId, unread),
    moveToFolder: (threadId, folderId) =>
      runExplicitFlip(() => props.threadActions.moveToFolder(threadId, folderId)),
    createFolder: (name, moveThreadId) =>
      moveThreadId
        ? runExplicitFlip(() => props.threadActions.createFolder(name, moveThreadId))
        : props.threadActions.createFolder(name),
    dismissFailed: (threadId) => props.threadActions.dismissFailed(threadId),
    isConnected: () => props.threadActions.isConnected(),
    powerState: (threadId) => props.threadActions.powerState(threadId),
    runPower: (threadId, action) => props.threadActions.runPower(threadId, action),
    clearPowerError: (threadId, shown) => props.threadActions.clearPowerError(threadId, shown),
    registerPowerMenu: (threadId) => props.threadActions.registerPowerMenu(threadId),
  };

  const sections = () => props.sections;

  const openMenuAt = (
    target: MenuTarget,
    element: HTMLElement,
    rect = element.getBoundingClientRect(),
    byKeyboard = false,
  ) => setOpenMenu({ ...target, anchor: { element, rect: () => rect }, byKeyboard });

  let threadMenuEscape: (() => boolean) | null = null;
  let peekingThread = false;
  const moveInFolderMenu = createRovingFocus({ items: MENU_ITEMS });
  const menuFocus = createMemo(() => (openMenu()?.byKeyboard ? MENU_ITEM_FIRST : undefined));

  const adoptMenuTrigger = (element: HTMLElement) => {
    const menu = openMenu();
    if (menu) menu.anchor.element = element;
  };

  const threadMenu = createMemo(() => {
    const menu = openMenu();
    const node = menu?.kind === "agent" ? props.nodeById.get(menu.threadId) : undefined;
    return menu && node ? { menu, thread: node.thread } : null;
  });

  const folderMenu = createMemo(() => {
    const menu = openMenu();
    return menu?.kind === "folder"
      ? props.sidebarState.folders.find((f) => f.id === menu.folderId)
      : undefined;
  });

  const deleteConfirm = createArmConfirm({
    targetKey: () => folderMenu()?.id ?? null,
    onConfirm: (folderId) => {
      props.onDeleteFolder(folderId);
      setOpenMenu(null);
    },
  });

  const discardConfirm = createArmConfirm({
    targetKey: () => (props.draft?.hasContent ? DRAFT_KEY : null),
    onConfirm: () => props.onDiscardDraft?.(),
  });

  const sortMenu = createMemo(() => {
    const menu = openMenu();
    return menu?.kind === "sort" ? menu : null;
  });

  createEffect(() => {
    if (!props.visible || !(threadMenu() || folderMenu() || sortMenu())) setOpenMenu(null);
  });

  const closeSortMenu = () => {
    const trigger = openMenu()?.anchor.element;
    setOpenMenu(null);
    trigger?.focus({ preventScroll: true });
  };

  createEffect(() => {
    const trigger = sortMenu()?.anchor.element;
    if (!trigger) return;
    const onScroll = (e: Event) => {
      if ((e.target as Node).contains(trigger)) closeSortMenu();
    };
    document.addEventListener("scroll", onScroll, true);
    onCleanup(() => document.removeEventListener("scroll", onScroll, true));
  });

  const peekable = (id: string) =>
    !(props.selectedId === id && !props.draftActive) && !props.pendingThreadIds?.has(id);

  const renderNode = (n: Accessor<SidebarNode>) => {
    const id = n().thread.id;
    const kind = () => n().effectiveStatus;
    const active = () => !props.draftActive && props.selectedId === id;
    const hostLabel = () => props.hostLabelFor?.(id) ?? null;
    const name = () => threadDisplayName(n().thread);
    const titleReveal = createTitleReveal({
      threadId: () => n().thread.id,
      rawTitle: () => n().thread.title,
      displayTitle: name,
    });
    const ink = () => THREAD_STATUS_INK[kind()];
    const menuActive = () => {
      const m = openMenu();
      return m?.kind === "agent" && m.threadId === id;
    };
    let actionEl!: HTMLButtonElement;
    let wrapEl: HTMLDivElement | undefined;
    createEffect(on(active, () => snapSelection(wrapEl), { defer: true }));

    return (
      <div
        ref={(el) => {
          wrapEl = el;
        }}
        data-thread-row="true"
        data-flip-key={`thread:${id}`}
        data-thread-row-active={active() ? "true" : undefined}
        class={`${styles.rowWrap} ${ink() === "muted" ? styles.rowWrapIdle : ""} ${active() ? styles.rowWrapActive : ""} ${menuActive() ? styles.rowWrapMenuOpen : ""}`}
        onContextMenu={(e) => {
          if (props.creatingThreadIds?.has(id)) return;
          e.preventDefault();
          openMenuAt({ kind: "agent", threadId: id }, actionEl, new DOMRect(e.clientX, e.clientY));
        }}
      >
        <button
          type="button"
          class={`${styles.item} ${ink() === "primary" ? styles.itemEmphasized : ""} ${ink() === "danger" ? styles.itemError : ""}`}
          aria-current={active() ? "page" : undefined}
          aria-label={`${name()}${hostLabel() ? `, ${hostLabel()}` : ""} (${THREAD_STATUS_LABELS[kind()]})`}
          onClick={(e) => {
            if (e.altKey && !active() && props.onPeek && !props.creatingThreadIds?.has(id))
              props.onPeek(id);
            else props.onSelect(id);
          }}
        >
          <StateGlyph kind={kind()} model={n().thread.model} harness={n().thread.provider} />
          <span class={styles.titleWrap}>
            <span class={styles.nameSlot}>
              <span
                class={`${styles.name} ${titleReveal.revealing() ? styles.nameIn : ""}`}
                data-tooltip={name()}
                data-tooltip-overflow="true"
              >
                {name()}
              </span>
              <Show when={titleReveal.outgoing()}>
                {(prev) => (
                  <span class={styles.nameOut} aria-hidden="true">
                    {prev()}
                  </span>
                )}
              </Show>
            </span>
          </span>
          <Show when={hostLabel()}>
            {(host) => (
              <>
                {" "}
                <AccountTag class={styles.hostTag} label={host()} />
              </>
            )}
          </Show>
        </button>

        <Show when={!props.creatingThreadIds?.has(id)}>
          <button
            ref={(el) => {
              actionEl = el;
              if (menuActive()) adoptMenuTrigger(el);
            }}
            type="button"
            class={styles.rowAction}
            aria-label={`Actions for ${name()}`}
            data-tooltip="Thread actions"
            aria-haspopup="dialog"
            aria-expanded={menuActive()}
            onClick={(e) => {
              e.stopPropagation();
              if (menuActive()) setOpenMenu(null);
              else
                openMenuAt(
                  { kind: "agent", threadId: id },
                  e.currentTarget,
                  undefined,
                  e.detail === 0,
                );
            }}
          >
            <Ellipsis size={14} strokeWidth={1.85} />
          </button>
        </Show>
      </div>
    );
  };

  const shownDraft = createMemo(() =>
    props.draft && (props.draft.active || props.draft.hasContent) ? props.draft : null,
  );
  const draftFolderId = createMemo(() => {
    const folderId = shownDraft()?.folderId;
    return folderId && sections().folders.some((g) => g.folder.id === folderId) ? folderId : null;
  });
  const inboxDraft = createMemo(() => (draftFolderId() === null ? shownDraft() : null));

  const renderDraft = (d: Accessor<ThreadListDraftItem>) => {
    let draftEl: HTMLDivElement | undefined;
    createEffect(
      on(
        () => d().active,
        () => snapSelection(draftEl),
        { defer: true },
      ),
    );
    return (
      <div
        ref={(el) => {
          draftEl = el;
        }}
        data-thread-row="true"
        data-flip-key="draft"
        data-thread-row-active={d().active ? "true" : undefined}
        class={`${styles.rowWrap} ${d().active ? styles.rowWrapActive : ""}`}
      >
        <button
          type="button"
          class={`${styles.item} ${d().active ? styles.itemEmphasized : ""}`}
          aria-current={d().active ? "page" : undefined}
          onClick={() => props.onSelectDraft?.()}
        >
          <Show
            when={d().forked}
            fallback={<SquarePen size={14} strokeWidth={1.85} class={styles.draftIcon} />}
          >
            <Split size={14} strokeWidth={1.85} class={styles.draftIcon} />
          </Show>
          <span class={styles.titleWrap}>
            <span class={styles.name} data-tooltip={d().label} data-tooltip-overflow="true">
              {d().label}
            </span>
          </span>
        </button>
        <Show when={d().hasContent || props.nodeById.size > 0}>
          <button
            type="button"
            data-arm={DRAFT_KEY}
            class={`${styles.rowAction} ${discardConfirm.isArmed() ? styles.rowActionArmed : ""}`}
            aria-label={discardConfirm.isArmed() ? "Confirm discard" : "Discard draft"}
            data-tooltip={discardConfirm.isArmed() ? undefined : "Discard draft"}
            onClick={() => {
              if (d().hasContent) discardConfirm.press();
              else props.onDiscardDraft?.();
            }}
            onBlur={discardConfirm.blur}
          >
            <Show when={discardConfirm.isArmed()} fallback={<X size={13} strokeWidth={2} />}>
              Discard
            </Show>
          </button>
        </Show>
      </div>
    );
  };

  const renderFolder = (g: Accessor<SidebarFolderGroup>) => {
    const fid = g().folder.id;
    const collapsed = () => !!props.collapsedFolders[fid];
    const folderDraft = createMemo(() => (draftFolderId() === fid ? shownDraft() : null));
    const menuActive = () => {
      const m = openMenu();
      return m?.kind === "folder" && m.folderId === fid;
    };
    let actionEl!: HTMLButtonElement;

    return (
      <div class={styles.folderGroup} data-folder-id={fid}>
        <div
          data-flip-key={`folder:${fid}`}
          data-disclosure=""
          class={`${styles.folderWrap} ${menuActive() ? styles.rowWrapMenuOpen : ""}`}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenuAt(
              { kind: "folder", folderId: fid },
              actionEl,
              new DOMRect(e.clientX, e.clientY),
            );
          }}
        >
          <button
            type="button"
            class={styles.folderBtn}
            aria-expanded={!collapsed()}
            onClick={() => props.onToggleFolderCollapsed(fid)}
          >
            <span class={styles.folderIcon} aria-hidden="true">
              <Show when={collapsed()} fallback={<FolderOpen size={15} strokeWidth={1.85} />}>
                <Folder size={15} strokeWidth={1.85} />
              </Show>
            </span>
            <span class={styles.folderLabel}>
              <span
                class={styles.folderName}
                data-tooltip={g().folder.name}
                data-tooltip-overflow="true"
              >
                {g().folder.name}
              </span>
              <DisclosureChevron open={!collapsed()} rest="hidden" class={styles.folderChevron} />
            </span>
          </button>
          <Show when={props.onNewThreadIn}>
            {(start) => (
              <button
                type="button"
                class={`${styles.rowAction} ${styles.folderAdd}`}
                aria-label={`New thread in ${g().folder.name}`}
                data-tooltip={`New thread in ${g().folder.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  start()(fid);
                }}
              >
                <Plus size={14} strokeWidth={1.85} />
              </button>
            )}
          </Show>
          <button
            ref={(el) => {
              actionEl = el;
              if (menuActive()) adoptMenuTrigger(el);
            }}
            type="button"
            class={styles.rowAction}
            aria-label={`Folder actions for ${g().folder.name}`}
            data-tooltip="Folder actions"
            aria-haspopup="menu"
            aria-expanded={menuActive()}
            onClick={(e) => {
              e.stopPropagation();
              if (menuActive()) setOpenMenu(null);
              else
                openMenuAt(
                  { kind: "folder", folderId: fid },
                  e.currentTarget,
                  undefined,
                  e.detail === 0,
                );
            }}
          >
            <Ellipsis size={14} strokeWidth={1.85} />
          </button>
        </div>

        <Disclosure open={!collapsed()} class={styles.folderItems}>
          <Show when={folderDraft()}>{renderDraft}</Show>
          <Show
            when={g().nodes.length > 0 || folderDraft()}
            fallback={
              <InlineEmpty class={styles.folderEmpty}>
                <span class={styles.folderEmptyText} data-flip-key={`folder-empty:${fid}`}>
                  No threads
                </span>
              </InlineEmpty>
            }
          >
            <Keyed each={g().nodes} by={nodeKey}>
              {renderNode}
            </Keyed>
          </Show>
        </Disclosure>
      </div>
    );
  };

  const visibility = createMemo(() =>
    resolveSidebarVisibility({
      pinned: sections().pinned.length,
      folders: sections().folders.length,
      inbox: sections().inbox.length,
      hasDraftRow: inboxDraft() !== null,
    }),
  );

  const sortOn = createMemo(() => visibility().sortOn);
  const newFolderOn = createMemo(() => visibility().newFolderOn);

  createEffect(
    on(
      sortOn,
      () => {
        if (sortMenu()) setOpenMenu(null);
      },
      { defer: true },
    ),
  );

  const actionsFor = (section: SidebarSectionKey) => (
    <Show when={newFolderOn() === section || sortOn() === section}>
      <Show when={newFolderOn() === section}>
        <SectionAction
          data-focus-key="new-folder"
          aria-label="New folder"
          data-tooltip="New folder"
          onClick={() => requestNewFolder((name) => props.threadActions.createFolder(name))}
        >
          <FolderPlus size={15} strokeWidth={1.85} />
        </SectionAction>
      </Show>
      <Show when={sortOn() === section}>
        <SectionAction
          aria-haspopup="listbox"
          aria-expanded={Boolean(sortMenu())}
          aria-label={`Sort: ${sortModeLabel(props.sidebarState.sortMode)}`}
          data-tooltip="Sort"
          data-tooltip-detail={sortModeLabel(props.sidebarState.sortMode)}
          onClick={(e) => {
            if (sortMenu()) setOpenMenu(null);
            else openMenuAt({ kind: "sort" }, e.currentTarget);
          }}
        >
          <ArrowUpDown size={15} strokeWidth={1.85} />
        </SectionAction>
      </Show>
    </Show>
  );

  const renderSectionHeader = (section: SidebarSectionKey, label: string) => (
    <SectionHeader
      class={styles.sectionHeader}
      action={actionsFor(section)}
      data-flip-key={`section:${section}`}
      open={!props.collapsedSections[section]}
      onToggle={() => props.onToggleSectionCollapsed(section)}
    >
      {label}
    </SectionHeader>
  );

  return (
    <div
      ref={(el) => {
        listEl = el;
        glide = attachHoverGlide(el, {
          rows: `.${styles.rowWrap}, .${styles.folderWrap}`,
          isSelected: (row) =>
            row.classList.contains(styles.rowWrapActive) ||
            row.classList.contains(styles.rowWrapMenuOpen),
          suspended: () => flip.isCapturing() || flip.isActive(),
        });
        onCleanup(() => {
          glide = undefined;
          if (listEl === el) listEl = undefined;
          cancelFlip();
        });
      }}
      class={styles.list}
    >
      <ErrorBanner
        class={styles.error}
        message={props.error}
        action="Retry"
        onAction={() => props.onRetry()}
      />

      <Show when={props.initialLoaded}>
        <Show when={visibility().pinned}>
          {renderSectionHeader("pinned", "Pinned")}
          <Disclosure open={!props.collapsedSections.pinned} class={styles.sectionItems}>
            <Keyed each={sections().pinned} by={nodeKey}>
              {renderNode}
            </Keyed>
          </Disclosure>
        </Show>

        <Show when={visibility().folders}>
          {renderSectionHeader("folders", "Folders")}
          <Disclosure open={!props.collapsedSections.folders} class={styles.sectionItems}>
            <Keyed each={sections().folders} by={(g) => g.folder.id}>
              {renderFolder}
            </Keyed>
          </Disclosure>
        </Show>

        <Show when={visibility().inbox}>
          {renderSectionHeader("inbox", "Inbox")}
          <Disclosure open={!props.collapsedSections.inbox} class={styles.sectionItems}>
            <Show when={inboxDraft()}>{renderDraft}</Show>
            <Keyed each={sections().inbox} by={nodeKey}>
              {renderNode}
            </Keyed>
          </Disclosure>
        </Show>

        <Show when={visibility().empty && props.connState === "connected"}>
          <InlineEmpty class={styles.emptyStage}>No threads yet</InlineEmpty>
        </Show>
      </Show>

      <Popover
        when={threadMenu()}
        anchor={() => openMenu()?.anchor}
        place={placeMenu}
        portal
        initialFocus={menuFocus()}
        onClose={(reason) => {
          if (reason === "dismiss" && peekingThread) return;
          if (!escapeStepsBack(reason, threadMenuEscape)) setOpenMenu(null);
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
                isCreating={props.pendingThreadIds?.has(m().thread.id)}
                actions={menuActions}
                canPeek={Boolean(props.onPeek) && peekable(m().thread.id)}
                onPeek={() => {
                  peekingThread = true;
                  try {
                    props.onPeek?.(m().thread.id);
                  } finally {
                    peekingThread = false;
                  }
                }}
                onFindInThread={
                  props.findInThreadId === m().thread.id &&
                  !props.pendingThreadIds?.has(m().thread.id)
                    ? props.onFindInThread
                    : undefined
                }
                onClose={() => {
                  if (openMenu() === menu) setOpenMenu(null);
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
        initialFocus={menuFocus()}
        onClose={() => setOpenMenu(null)}
        class={`${styles.menu} ${styles.menuFolder}`}
        data-sidebar-menu="true"
        role="menu"
        onKeyDown={moveInFolderMenu}
      >
        {(folder) => (
          <div
            ref={(el) => {
              attachScrollFade(el);
              attachMenuGlide(el);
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
                      setOpenMenu(null);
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
                  onSubmit: (name) => props.onRenameFolder(target.id, name),
                });
                setOpenMenu(null);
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
              class={`${rows.row} ${deleteConfirm.isArmed() ? rows.rowDanger : ""}`}
              onClick={() => deleteConfirm.press()}
              onBlur={deleteConfirm.blur}
            >
              <span class={rows.rowLeft}>
                <Trash
                  size={15}
                  strokeWidth={1.85}
                  class={deleteConfirm.isArmed() ? undefined : rows.rowIcon}
                />
                <span>{deleteConfirm.isArmed() ? "Confirm delete" : "Delete folder"}</span>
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
        onClose={() => setOpenMenu(null)}
        class={`${styles.menu} ${styles.menuSort}`}
        data-sidebar-menu="true"
      >
        {() => (
          <SortPicker
            value={props.sidebarState.sortMode}
            onSelect={(mode) => {
              closeSortMenu();
              if (mode !== props.sidebarState.sortMode) props.onSortChange(mode);
            }}
          />
        )}
      </Popover>
    </div>
  );
}
