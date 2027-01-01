import { ownedRef } from "../../lib/ownedRef";
import type { HostKeyInput } from "../../lib/daemon/hostRef";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import ArrowUpDown from "@lucide/solid/icons/arrow-up-down";
import FolderPlus from "@lucide/solid/icons/folder-plus";
import Inbox from "@lucide/solid/icons/inbox";
import type { SidebarSortMode, SidebarState } from "@ren/protocol/ren/sidebar";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import type { ThreadPeek } from "../../lib/threads/threadPeek";
import { i18n, t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { primePoliteAnnouncement } from "../../lib/interaction/liveAnnouncement";
import { bindObserver } from "../../lib/interaction/reactive";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import { createFlipController } from "../../lib/motion/flip";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import {
  resolveSidebarVisibility,
  type SidebarNode,
  type SidebarSectionKey,
  type SidebarSections,
} from "../../lib/sidebar/sidebar";
import type { CollapsedSections } from "../../lib/sidebar/sidebarStore";
import { resolveRootThreadId } from "../../lib/threads/subagentTree";
import {
  createSidebarDragController,
  type SidebarDragController,
  type SidebarDragSnapshot,
} from "../../lib/sidebar/threadDrag";
import {
  captureRowRemovalFallback,
  nodeKey,
  resolveThreadBucket,
  resolveThreadListDragGhost,
  restoreFocusAfterRemoval,
  shouldShowEmptyInboxDrop,
  type ThreadListMenuTarget,
} from "../../lib/sidebar/threadListHelpers";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { Disclosure } from "../ui/Disclosure";
import { requestNewFolder } from "../shared/FolderMenuRows";
import { SectionAction, SectionHeader } from "../ui/SectionHeader";
import { ErrorBanner } from "../ui/Notice";
import { InlineEmpty } from "../ui/EmptyPane";
import { sortModeLabel } from "./SortPicker";
import styles from "./ThreadList.module.css";
import { ThreadListDragOverlay } from "./ThreadListDragOverlay";
import { ThreadListFolder } from "./ThreadListFolder";
import { ThreadListMenus, type ThreadListOpenMenu } from "./ThreadListMenus";
import { ThreadListRow } from "./ThreadListRow";

interface ThreadListProps {
  sections: SidebarSections;
  nodeById: ReadonlyMap<string, SidebarNode>;
  creatingThreadIds?: ReadonlySet<string> | undefined;
  pendingThreadIds?: ReadonlySet<string> | undefined;
  selectedId: string | null;
  connState: DaemonConnState;
  initialLoaded?: boolean;
  error: string | null;
  onRetry: () => void;
  sidebarState: SidebarState;
  collapsedFolders: Record<string, boolean>;
  collapsedSections: CollapsedSections;
  visible: boolean;
  draftActive?: boolean;
  onSortChange: (mode: SidebarSortMode) => void;
  onSelect: (threadId: string, byKeyboard: boolean) => void;
  onPeek?: ThreadPeek["peek"] | undefined;
  onPinThread?: ((threadId: string) => void) | undefined;
  onRenameFolder: (folderId: string, name: string) => void;
  onReorderFolder?: ((folderId: string, toIndex: number) => void) | undefined;
  onDeleteFolder: (folderId: string) => void;
  onToggleFolderCollapsed: (folderId: string) => void;
  onToggleSectionCollapsed: (section: SidebarSectionKey) => void;
  onExpandFolder?: (folderId: string) => void;
  onExpandSection?: (section: SidebarSectionKey) => void;
  onNewThreadIn?: ((folderId: string) => void) | undefined;
  threadActions: ThreadActionHandlers;
  findInThreadId?: string | null | undefined;
  onFindInThread?: ((byKeyboard?: boolean) => void) | undefined;
  searchActive?: boolean;
  onRegisterFlip?: ((run: (<T>(mutate: () => T) => T) | null) => void) | undefined;
  keyHostLabelFor?: ((threadId: HostKeyInput) => string | null) | undefined;
  scrollContainer?: () => HTMLElement | undefined;
}

export function ThreadList(props: ThreadListProps) {
  onSettled(primePoliteAnnouncement);
  const sectionListId = createUniqueId();
  const menuIds = { agent: createUniqueId(), folder: createUniqueId(), sort: createUniqueId() };
  const [openMenu, setOpenMenu] = createSignal<ThreadListOpenMenu | null>(null);
  const [dragState, setDragState] = createSignal<SidebarDragSnapshot>({ phase: "idle" });

  let listEl: HTMLDivElement | undefined;
  let glide: HoverGlideHandle | undefined;
  let dragController: SidebarDragController | undefined;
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
  const listInteractive = createMemo(
    () => props.visible && props.initialLoaded && !props.searchActive,
  );
  const actions = createMemo(() => props.threadActions);
  const sidebarState = createMemo(() => props.sidebarState);
  const runExplicitFlip = <T,>(mutate: () => T): T => {
    if (!listInteractive()) return mutate();
    glide?.reset();
    const result = flip.run(listEl, mutate);
    if (!listeningScroll && flip.isActive()) {
      listeningScroll = true;
      document.addEventListener("scroll", onAncestorScroll, true);
    }
    return result;
  };

  const sortMode = createMemo(() => sidebarState().sortMode);
  bindObserver(sortMode, cancelFlip, { defer: true });
  bindObserver(
    () => [props.collapsedFolders, props.collapsedSections] as const,
    () => {
      if (!flip.isCapturing() && flip.isActive()) cancelFlip();
    },
    { defer: true },
  );
  bindObserver(() => !props.visible || Boolean(props.searchActive), cancelFlip);

  untrack(() => props.onRegisterFlip?.(runExplicitFlip));
  onCleanup(() => {
    props.onRegisterFlip?.(null);
    cancelFlip();
  });

  createEffect(
    () => {
      const nodes = props.nodeById;
      const active = document.activeElement;
      const origin = active?.closest("[data-sidebar-menu]")
        ? untrack(openMenu)?.anchor.element
        : active;
      const row = origin?.closest<HTMLElement>("[data-thread-row]");
      const id = row?.dataset.dragId;
      if (!row || !id || !listEl?.contains(row) || nodes.has(id)) return undefined;
      return { listEl, row, fallback: captureRowRemovalFallback(listEl, row) };
    },
    (target) => {
      if (target) restoreFocusAfterRemoval(target.listEl, target.row, target.fallback);
    },
    { defer: true },
  );

  const menuActions: ThreadActionHandlers = {
    rename: (threadId, name) => actions().rename(threadId, name),
    togglePin: (threadId) => runExplicitFlip(() => actions().togglePin(threadId)),
    setUnread: (threadId, unread) => actions().setUnread(threadId, unread),
    moveToFolder: (threadId, folderId) =>
      runExplicitFlip(() => actions().moveToFolder(threadId, folderId)),
    createFolder: (name, moveThreadId) =>
      moveThreadId
        ? runExplicitFlip(() => actions().createFolder(name, moveThreadId))
        : actions().createFolder(name),
    dismissFailed: (threadId) => actions().dismissFailed(threadId),
    isConnected: () => actions().isConnected(),
    powerState: (threadId) => actions().powerState(threadId),
    runPower: (threadId, action) => actions().runPower(threadId, action),
    clearPowerError: (threadId, shown) => untrack(actions).clearPowerError(threadId, shown),
    registerPowerMenu: (threadId) => untrack(actions).registerPowerMenu(threadId),
  };

  const sections = createMemo(() => props.sections);

  const closeMenu = () => {
    setOpenMenu(null);
  };

  const openMenuAt = (
    target: ThreadListMenuTarget,
    element: HTMLElement,
    rect = element.getBoundingClientRect(),
    byKeyboard = false,
  ) => {
    setOpenMenu({ ...target, anchor: { element, rect: () => rect }, byKeyboard });
  };

  const adoptMenuTrigger = (element: HTMLElement) => {
    const menu = openMenu();
    if (menu) menu.anchor.element = element;
  };

  const openThreadMenuId = createMemo(() => {
    const m = openMenu();
    return m?.kind === "agent" ? m.threadId : null;
  });
  const isThreadMenuOpen = createKeyMatcher(openThreadMenuId);

  const threadMenuIdFor = (id: string) => (isThreadMenuOpen(id) ? menuIds.agent : undefined);

  const openFolderMenuId = createMemo(() => {
    const m = openMenu();
    return m?.kind === "folder" ? m.folderId : null;
  });
  const isFolderMenuOpen = createKeyMatcher(openFolderMenuId);

  const isSortMenuOpen = createMemo(() => openMenu()?.kind === "sort");

  const visibility = createMemo(
    () =>
      resolveSidebarVisibility({
        pinned: sections().pinned.length,
        folders: sections().folders.length,
        inbox: sections().inbox.length,
      }),
    { equals: (a, b) => a.pinned === b.pinned && a.folders === b.folders && a.inbox === b.inbox },
  );

  const activeDrag = createMemo(() => {
    const state = dragState();
    return state.phase === "idle" ? null : state;
  });
  const dragBusy = createMemo(() => activeDrag() !== null);
  const dragging = createMemo(() => dragState().phase === "dragging");
  const dragSourceKey = createMemo(() => activeDrag()?.item.sourceKey ?? null);
  const dragPhase = createMemo<"dragging" | "settling" | null>(() => activeDrag()?.phase ?? null);
  const isDragSource = createKeyMatcher(dragSourceKey);
  const dragSourcePhase = (key: string): "dragging" | "settling" | undefined =>
    isDragSource(key) ? (dragPhase() ?? undefined) : undefined;
  const activeDropSection = createMemo<"pinned" | "inbox" | null>(() => {
    const state = dragState();
    if (state.phase !== "dragging") return null;
    return state.target?.kind === "pinned" || state.target?.kind === "inbox"
      ? state.target.kind
      : null;
  });
  const isSectionDropActive = createKeyMatcher(activeDropSection);
  const activeDropFolderId = createMemo(() => {
    const state = dragState();
    return state.phase === "dragging" && state.target?.kind === "folder"
      ? state.target.folderId
      : null;
  });
  const isFolderDropActive = createKeyMatcher(activeDropFolderId);
  const showEmptyInboxDrop = createMemo(() =>
    shouldShowEmptyInboxDrop(dragState(), visibility().inbox),
  );

  bindObserver(
    () => {
      const active = activeDrag();
      if (!active) return false;
      if (!listInteractive() || openMenu() !== null) return true;
      const { item } = active;
      if (item.kind === "thread") return !props.nodeById.has(item.threadId);
      return !sidebarState().folders.some((f) => f.id === item.folderId);
    },
    () => dragController?.cancelImmediate(),
  );

  const ghostSource = createMemo(dragState, {
    equals: (prev, next) =>
      prev.phase !== "idle" && next.phase !== "idle" && prev.item === next.item,
  });
  const dragGhostContent = createMemo(() =>
    resolveThreadListDragGhost(
      ghostSource(),
      props.nodeById,
      sections().folders,
      props.collapsedFolders,
      props.keyHostLabelFor,
    ),
  );

  const currentThreadId = createMemo(() => (props.draftActive ? null : props.selectedId));
  const selectedRootId = createMemo(() => resolveRootThreadId(props.nodeById, currentThreadId()));
  const isSelectedThread = createKeyMatcher(selectedRootId);
  const isCurrentThread = createKeyMatcher(currentThreadId);
  const isPeekableThread = (id: string) =>
    !isCurrentThread(id) && !props.pendingThreadIds?.has(id) && !props.creatingThreadIds?.has(id);

  const sortOn = createMemo(() => visibility().sortOn);
  const newFolderOn = createMemo(() => visibility().newFolderOn);

  bindObserver(
    () => [sortOn()],
    () => {
      setOpenMenu((menu) => (menu?.kind === "sort" ? null : menu));
    },
    { defer: true },
  );

  const actionsFor = (section: SidebarSectionKey) => (
    <Show when={newFolderOn() === section || sortOn() === section}>
      <Show when={newFolderOn() === section}>
        <SectionAction
          data-focus-key="new-folder"
          aria-label={t("sidebar.threadList.newFolder")}
          data-tooltip={t("sidebar.threadList.newFolder")}
          onClick={() => requestNewFolder((name) => actions().createFolder(name))}
        >
          <FolderPlus size={15} strokeWidth={1.85} />
        </SectionAction>
      </Show>
      <Show when={sortOn() === section}>
        <SectionAction
          aria-haspopup="listbox"
          aria-expanded={isSortMenuOpen() ? "true" : "false"}
          aria-controls={isSortMenuOpen() ? menuIds.sort : undefined}
          aria-label={t("sidebar.threadList.sortButtonAria", {
            order: sortModeLabel(sidebarState().sortMode, i18n()),
          })}
          data-tooltip={t("sidebar.threadList.sortTooltip")}
          data-tooltip-detail={sortModeLabel(sidebarState().sortMode, i18n())}
          onClick={(e) => {
            if (isSortMenuOpen()) setOpenMenu(null);
            else openMenuAt({ kind: "sort" }, e.currentTarget, undefined, isKeyboardActivation(e));
          }}
        >
          <ArrowUpDown size={15} strokeWidth={1.85} />
        </SectionAction>
      </Show>
    </Show>
  );

  const renderSectionHeader = (section: SidebarSectionKey, label: string) => (
    <SectionHeader
      action={actionsFor(section)}
      data-flip-key={`section:${section}`}
      open={!props.collapsedSections[section]}
      controlsId={`${sectionListId}-${section}`}
      onToggle={() => props.onToggleSectionCollapsed(section)}
    >
      {label}
    </SectionHeader>
  );

  const renderNode = (node: () => SidebarNode) => {
    const id = createMemo(() => node().thread.id);
    return (
      <ThreadListRow
        node={node()}
        active={isSelectedThread(id())}
        peekable={isPeekableThread(id())}
        hostLabel={props.keyHostLabelFor?.(id()) ?? null}
        menuId={threadMenuIdFor(id())}
        dragBusy={dragBusy()}
        dragPhase={dragSourcePhase(`thread:${id()}`)}
        onSelect={props.onSelect}
        onPeek={props.onPeek}
        onOpenMenu={openMenuAt}
        onCloseMenu={closeMenu}
        onAdoptMenuTrigger={adoptMenuTrigger}
      />
    );
  };

  return (
    <div
      ref={ownedRef((el) => {
        listEl = el;
        glide = attachHoverGlide(el, {
          rows: `.${styles.rowWrap}, .${styles.folderWrap}`,
          isSelected: (row) =>
            Boolean(
              (styles.rowWrapActive && row.classList.contains(styles.rowWrapActive)) ||
              (styles.rowWrapMenuOpen && row.classList.contains(styles.rowWrapMenuOpen)),
            ),
          suspended: () => flip.isCapturing() || flip.isActive() || dragBusy(),
        });
        dragController = createSidebarDragController({
          listEl: el,
          getScrollEl: props.scrollContainer,
          canStart: () => openMenu() === null && Boolean(listInteractive()),
          resolveThreadBucket: (threadId) => resolveThreadBucket(sidebarState(), threadId),
          resolveFolderIndex: (folderId) =>
            sections().folders.findIndex((g) => g.folder.id === folderId),
          getFolderCount: () => sections().folders.length,
          isPinnedSectionVisible: () => visibility().pinned,
          onDragStart: () => {
            cancelFlip();
            glide?.reset();
          },
          onStateChange: (snapshot) => setDragState(snapshot),
          onDropThread: (threadId, target) => {
            if (target.kind === "pinned") {
              const onPinThread = props.onPinThread;
              if (onPinThread) runExplicitFlip(() => onPinThread(threadId));
              else if (!sidebarState().pinnedIds.includes(threadId)) {
                runExplicitFlip(() => actions().togglePin(threadId));
              }
            } else {
              const folderId = target.kind === "folder" ? target.folderId : null;
              runExplicitFlip(() => actions().moveToFolder(threadId, folderId));
            }
          },
          onReorderFolder: (folderId, targetIndex) => {
            runExplicitFlip(() => props.onReorderFolder?.(folderId, targetIndex));
          },
          onExpandFolder: (folderId) => {
            if (props.onExpandFolder) props.onExpandFolder(folderId);
            else if (props.collapsedFolders[folderId]) props.onToggleFolderCollapsed(folderId);
          },
          onExpandSection: (section) => {
            if (props.onExpandSection) props.onExpandSection(section);
            else if (props.collapsedSections[section]) props.onToggleSectionCollapsed(section);
          },
        });
        return () => {
          dragController?.dispose();
          dragController = undefined;
          glide?.stop();
          glide = undefined;
          if (listEl === el) listEl = undefined;
          cancelFlip();
        };
      })}
      class={styles.list}
    >
      <ErrorBanner
        class={styles.error}
        message={props.error}
        action={t("sidebar.actions.retry")}
        onAction={() => props.onRetry()}
      />

      <Show when={props.initialLoaded}>
        <Show when={visibility().pinned}>
          <div
            class={styles.sectionGroup}
            data-section="pinned"
            data-drop-zone="pinned"
            data-collapsed={props.collapsedSections.pinned ? "true" : undefined}
            data-drop-active={isSectionDropActive("pinned") ? "true" : undefined}
          >
            {renderSectionHeader("pinned", t("sidebar.section.pinned"))}
            <Disclosure
              id={`${sectionListId}-pinned`}
              open={!props.collapsedSections.pinned}
              class={styles.sectionItems}
            >
              <Keyed each={sections().pinned} by={nodeKey}>
                {renderNode}
              </Keyed>
            </Disclosure>
          </div>
        </Show>

        <Show when={visibility().folders}>
          <div
            class={styles.sectionGroup}
            data-section="folders"
            data-expand-section="folders"
            data-collapsed={props.collapsedSections.folders ? "true" : undefined}
          >
            {renderSectionHeader("folders", t("sidebar.section.folders"))}
            <Disclosure
              id={`${sectionListId}-folders`}
              open={!props.collapsedSections.folders}
              class={styles.sectionItems}
            >
              <Keyed each={sections().folders} by={(g) => g.folder.id}>
                {(g) => {
                  const fid = createMemo(() => g().folder.id);
                  return (
                    <ThreadListFolder
                      group={g()}
                      collapsed={props.collapsedFolders[fid()] ?? false}
                      dropActive={isFolderDropActive(fid())}
                      menuId={isFolderMenuOpen(fid()) ? menuIds.folder : undefined}
                      dragBusy={dragBusy()}
                      dragPhase={dragSourcePhase(`folder:${fid()}`)}
                      isSelectedThread={isSelectedThread}
                      isPeekableThread={isPeekableThread}
                      threadMenuIdFor={threadMenuIdFor}
                      dragSourcePhase={dragSourcePhase}
                      keyHostLabelFor={props.keyHostLabelFor}
                      onToggleCollapsed={props.onToggleFolderCollapsed}
                      onNewThreadIn={props.onNewThreadIn}
                      onSelectThread={props.onSelect}
                      onPeekThread={props.onPeek}
                      onOpenMenu={openMenuAt}
                      onCloseMenu={closeMenu}
                      onAdoptMenuTrigger={adoptMenuTrigger}
                    />
                  );
                }}
              </Keyed>
            </Disclosure>
          </div>
        </Show>

        <Show when={visibility().inbox}>
          <div
            class={styles.sectionGroup}
            data-section="inbox"
            data-drop-zone="inbox"
            data-collapsed={props.collapsedSections.inbox ? "true" : undefined}
            data-drop-active={isSectionDropActive("inbox") ? "true" : undefined}
          >
            {renderSectionHeader("inbox", t("sidebar.section.inbox"))}
            <Disclosure
              id={`${sectionListId}-inbox`}
              open={!props.collapsedSections.inbox}
              class={styles.sectionItems}
            >
              <Keyed each={sections().inbox} by={nodeKey}>
                {renderNode}
              </Keyed>
            </Disclosure>
          </div>
        </Show>

        <Show when={showEmptyInboxDrop()}>
          <div
            class={styles.emptyDropSlot}
            data-drop-zone="inbox"
            data-drop-active={isSectionDropActive("inbox") ? "true" : undefined}
            aria-hidden="true"
          >
            <div class={styles.emptyDropLabel}>
              <span class={styles.emptyDropIcon}>
                <Inbox size={14} strokeWidth={1.85} />
              </span>
              <span class={styles.emptyDropText}>{t("sidebar.threadList.dropInInbox")}</span>
            </div>
          </div>
        </Show>

        <Show when={visibility().empty && props.connState === "connected" && !dragging()}>
          <InlineEmpty class={styles.emptyStage}>{t("sidebar.threadList.empty")}</InlineEmpty>
        </Show>
      </Show>

      <ThreadListDragOverlay
        dragState={dragState()}
        ghostContent={dragGhostContent()}
        onFloatingPinEl={(el) => dragController?.setFloatingPinEl(el)}
        onGhostEl={(el) => dragController?.setGhostEl(el)}
      />

      <ThreadListMenus
        menuIds={menuIds}
        openMenu={openMenu()}
        visible={props.visible}
        nodeById={props.nodeById}
        sidebarState={props.sidebarState}
        selectedId={props.selectedId}
        draftActive={props.draftActive}
        creatingThreadIds={props.creatingThreadIds}
        pendingThreadIds={props.pendingThreadIds}
        findInThreadId={props.findInThreadId}
        menuActions={menuActions}
        getListEl={() => listEl}
        runExplicitFlip={runExplicitFlip}
        onCloseMenu={closeMenu}
        onPeek={props.onPeek}
        onFindInThread={props.onFindInThread}
        onNewThreadIn={props.onNewThreadIn}
        onRenameFolder={props.onRenameFolder}
        onReorderFolder={props.onReorderFolder}
        onDeleteFolder={props.onDeleteFolder}
        onSortChange={props.onSortChange}
      />
    </div>
  );
}
