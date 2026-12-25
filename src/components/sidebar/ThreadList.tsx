import {
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  type Accessor,
} from "solid-js";
import { Portal } from "solid-js/web";
import ArrowUpDown from "lucide-solid/icons/arrow-up-down";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronUp from "lucide-solid/icons/chevron-up";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Inbox from "lucide-solid/icons/inbox";
import Pencil from "lucide-solid/icons/pencil";
import Pin from "lucide-solid/icons/pin";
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
import {
  focusFirstAvailable,
  isFocusableTarget,
  isFocusLost,
  pickNeighbor,
} from "../../lib/interaction/focusHandoff";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/keyGuards";
import {
  announcePolite,
  formatMoveAnnouncement,
  primePoliteAnnouncement,
} from "../../lib/interaction/liveAnnouncement";
import { createMenuSelectionBlink } from "../../lib/interaction/menuBlink";
import { createFlipController } from "../../lib/motion/flip";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { Keyed } from "../../lib/keyed";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { escapeStepsBack } from "../../lib/interaction/overlay";
import { placeMenu } from "../../lib/interaction/placement";
import { haptic } from "../../lib/platform/platform";
import {
  resolveSidebarVisibility,
  type SidebarSectionKey,
  type SidebarSections,
  type SidebarFolderGroup,
  type SidebarNode,
} from "../../lib/sidebar/sidebar";
import {
  createSidebarDragController,
  type SidebarDragController,
  type SidebarDragSnapshot,
} from "../../lib/sidebar/threadDrag";
import type { SidebarFolder, SidebarSortMode, SidebarState } from "@ren/protocol/ren/sidebar";
import type { CollapsedSections } from "../../lib/sidebar/sidebarStore";
import { AccountTag } from "../ui/AccountTag";
import { ArmedButton, useArmAnnouncement } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { requestNewFolder } from "../ui/FolderMenuRows";
import { requestName } from "../ui/NameDialog";
import { ThreadActions, type ThreadActionHandlers } from "../thread/ThreadActions";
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
  onMoveDraftToFolder?: (folderId: string | null) => void;
  onSortChange: (mode: SidebarSortMode) => void;
  onSelect: (threadId: string) => void;
  onPeek?: (threadId: string, byKeyboard?: boolean) => void;
  onPinThread?: (threadId: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onReorderFolder?: (folderId: string, toIndex: number) => void;
  onDeleteFolder: (folderId: string) => void;
  onToggleFolderCollapsed: (folderId: string) => void;
  onToggleSectionCollapsed: (section: SidebarSectionKey) => void;
  onExpandFolder?: (folderId: string) => void;
  onExpandSection?: (section: SidebarSectionKey) => void;
  onNewThreadIn?: (folderId: string) => void;
  threadActions: ThreadActionHandlers;
  findInThreadId?: string | null;
  onFindInThread?: (byKeyboard?: boolean) => void;
  searchActive?: boolean;
  onRegisterFlip?: (run: (<T>(mutate: () => T) => T) | null) => void;
  hostLabelFor?: (threadId: string) => string | null;
  scrollContainer?: () => HTMLElement | undefined;
}

type MenuTarget =
  | { kind: "agent"; threadId: string }
  | { kind: "folder"; folderId: string }
  | { kind: "sort" };

type OpenMenu = MenuTarget & { anchor: VirtualAnchor; byKeyboard: boolean };

const DRAFT_KEY = "draft";

const nodeKey = (node: SidebarNode) => node.thread.id;

export function ThreadList(props: ThreadListProps) {
  onMount(primePoliteAnnouncement);
  const sectionListId = createUniqueId();
  const [openMenu, setOpenMenu] = createSignal<OpenMenu | null>(null);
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

  untrack(() => props.onRegisterFlip?.(runExplicitFlip));
  onCleanup(() => {
    props.onRegisterFlip?.(null);
    cancelFlip();
  });

  const visibleRowTargets = () =>
    Array.from(
      listEl?.querySelectorAll<HTMLElement>(
        '[data-thread-row="true"] > button:first-of-type, [data-folder-id] > [data-disclosure] > button:first-of-type',
      ) ?? [],
    ).filter((el) => isFocusableTarget(el));

  const sectionToggleTargets = () =>
    Array.from(listEl?.querySelectorAll<HTMLElement>("[data-section] button") ?? []).filter((el) =>
      isFocusableTarget(el),
    );

  const captureRowRemovalFallback = (rowEl: HTMLElement | null): HTMLElement[] => {
    const candidates: HTMLElement[] = [];
    if (rowEl) {
      const ownBtn = rowEl.querySelector<HTMLElement>("button:first-of-type");
      const rowsList = visibleRowTargets();
      if (ownBtn) {
        const neighbor = pickNeighbor(rowsList, rowsList.indexOf(ownBtn));
        if (neighbor) candidates.push(neighbor);
      }
      const folderToggle = rowEl
        .closest("[data-folder-id]")
        ?.querySelector<HTMLElement>("[data-disclosure] > button:first-of-type");
      if (folderToggle && folderToggle !== ownBtn) candidates.push(folderToggle);
      const sectionToggle = rowEl.closest("[data-section]")?.querySelector<HTMLElement>("button");
      if (sectionToggle && sectionToggle !== ownBtn) candidates.push(sectionToggle);
    }
    return candidates;
  };

  const restoreAfterRemoval = (
    removedEl: HTMLElement | null,
    candidates: readonly (HTMLElement | null | undefined)[],
  ) => {
    requestAnimationFrame(() => {
      if (!isFocusLost(removedEl)) return;
      focusFirstAvailable([...candidates, ...visibleRowTargets(), ...sectionToggleTargets()], {
        reveal: true,
      });
    });
  };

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
    dismissFailed: (threadId) => {
      const rowEl =
        listEl?.querySelector<HTMLElement>(`[data-drag-key="thread:${CSS.escape(threadId)}"]`) ??
        null;
      const owned =
        Boolean(rowEl?.contains(document.activeElement)) ||
        Boolean(document.querySelector("[data-sidebar-menu]")?.contains(document.activeElement));
      const fallback = owned ? captureRowRemovalFallback(rowEl) : [];
      props.threadActions.dismissFailed(threadId);
      if (owned) restoreAfterRemoval(rowEl, fallback);
    },
    isConnected: () => props.threadActions.isConnected(),
    powerState: (threadId) => props.threadActions.powerState(threadId),
    runPower: async (threadId, action) => {
      if (action !== "archive") return props.threadActions.runPower(threadId, action);
      const rowEl =
        listEl?.querySelector<HTMLElement>(`[data-drag-key="thread:${CSS.escape(threadId)}"]`) ??
        null;
      const owned =
        Boolean(rowEl?.contains(document.activeElement)) ||
        Boolean(document.querySelector("[data-sidebar-menu]")?.contains(document.activeElement));
      const fallback = owned ? captureRowRemovalFallback(rowEl) : [];
      const done = await props.threadActions.runPower(threadId, action);
      if (done && owned) restoreAfterRemoval(rowEl, fallback);
      return done;
    },
    clearPowerError: (threadId, shown) => props.threadActions.clearPowerError(threadId, shown),
    registerPowerMenu: (threadId) => props.threadActions.registerPowerMenu(threadId),
  };

  const sections = () => props.sections;

  const folderBlink = createMenuSelectionBlink();
  let folderMenuEl: HTMLDivElement | undefined;

  const closeMenu = () => {
    folderBlink.clear();
    setOpenMenu(null);
  };

  const openMenuAt = (
    target: MenuTarget,
    element: HTMLElement,
    rect = element.getBoundingClientRect(),
    byKeyboard = false,
  ) => {
    folderBlink.clear();
    setOpenMenu({ ...target, anchor: { element, rect: () => rect }, byKeyboard });
  };

  let threadMenuEscape: (() => boolean) | null = null;
  let peekingThread = false;
  const moveInFolderMenu = createRovingFocus({ items: MENU_ITEMS });
  const menuFocus = createMemo(() => (openMenu()?.byKeyboard ? MENU_ITEM_FIRST : undefined));
  const menuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = openMenu();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });

  const adoptMenuTrigger = (element: HTMLElement) => {
    const menu = openMenu();
    if (menu) menu.anchor.element = element;
  };

  const threadMenu = createMemo(() => {
    const menu = openMenu();
    const node = menu?.kind === "agent" ? props.nodeById.get(menu.threadId) : undefined;
    return menu && node ? { menu, thread: node.thread } : null;
  });

  const folderMenu = createMemo<SidebarFolder | undefined>((prev) => {
    const menu = openMenu();
    if (menu?.kind !== "folder") return undefined;
    const found = props.sidebarState.folders.find((f) => f.id === menu.folderId);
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
    const folders = props.sidebarState.folders;
    return { index: folders.findIndex((f) => f.id === current.id), count: folders.length };
  });

  const moveFolder = (folder: SidebarFolder, delta: -1 | 1) => {
    const onReorderFolder = props.onReorderFolder;
    if (folderBlink.isBlinking() || !onReorderFolder) return;
    const folders = props.sidebarState.folders;
    const fromIndex = folders.findIndex((f) => f.id === folder.id);
    const toIndex = fromIndex + delta;
    if (fromIndex < 0 || toIndex < 0 || toIndex >= folders.length) return;
    haptic("select");
    const blinkKey = delta < 0 ? "move-up" : "move-down";
    folderBlink.trigger(
      blinkKey,
      () => {
        runExplicitFlip(() => onReorderFolder(folder.id, toIndex));
        announcePolite(formatMoveAnnouncement(folder.name, toIndex, folders.length));
      },
      () => {
        closeMenu();
        requestAnimationFrame(() => {
          const group = listEl?.querySelector<HTMLElement>(
            `[data-folder-id="${CSS.escape(folder.id)}"]`,
          );
          group?.scrollIntoView?.({ block: "nearest" });
          if (!isFocusLost()) return;
          const menuTrigger = group?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
          const toggleBtn = group?.querySelector<HTMLElement>(
            "[data-disclosure] > button:first-of-type",
          );
          focusFirstAvailable([menuTrigger, toggleBtn], { reveal: true });
        });
      },
      folderMenuEl,
    );
  };

  const deleteConfirm = createArmConfirm({
    targetKey: () => folderMenu()?.id ?? null,
    onConfirm: (folderId) => {
      const folderGroup =
        listEl?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(folderId)}"]`) ?? null;
      const owned =
        Boolean(folderMenuEl?.contains(document.activeElement)) ||
        Boolean(folderGroup?.contains(document.activeElement));
      const folderToggles = Array.from(
        listEl?.querySelectorAll<HTMLElement>(
          "[data-folder-id] > [data-disclosure] > button:first-of-type",
        ) ?? [],
      ).filter((el) => isFocusableTarget(el));
      const ownToggle = folderGroup?.querySelector<HTMLElement>(
        "[data-disclosure] > button:first-of-type",
      );
      const neighborFolder = ownToggle
        ? pickNeighbor(folderToggles, folderToggles.indexOf(ownToggle))
        : null;
      const fallback = owned
        ? [
            neighborFolder,
            ...captureRowRemovalFallback(
              folderGroup?.querySelector<HTMLElement>("[data-disclosure]") ?? folderGroup,
            ),
          ]
        : [];
      folderBlink.trigger(
        "delete",
        () => props.onDeleteFolder(folderId),
        () => {
          closeMenu();
          if (owned) restoreAfterRemoval(folderGroup, fallback);
        },
        folderMenuEl,
      );
    },
  });
  useArmAnnouncement(deleteConfirm.isArmed, () => "Confirm delete");

  const discardDraftWithFocus = () => {
    const draftRow = listEl?.querySelector<HTMLElement>(`[data-drag-key="${DRAFT_KEY}"]`) ?? null;
    const owned = Boolean(draftRow?.contains(document.activeElement));
    const fallback = owned ? captureRowRemovalFallback(draftRow) : [];
    props.onDiscardDraft?.();
    if (owned) restoreAfterRemoval(draftRow, fallback);
  };

  const discardConfirm = createArmConfirm({
    targetKey: () => (props.draft?.hasContent ? DRAFT_KEY : null),
    onConfirm: discardDraftWithFocus,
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
      if (!(e.target as Node).contains(trigger)) return;
      const owned = Boolean(
        document.querySelector("[data-sort-menu]")?.contains(document.activeElement),
      );
      if (owned) closeSortMenu();
      else setOpenMenu(null);
    };
    document.addEventListener("scroll", onScroll, true);
    onCleanup(() => document.removeEventListener("scroll", onScroll, true));
  });

  const shownDraft = createMemo(() =>
    props.draft && (props.draft.active || props.draft.hasContent) ? props.draft : null,
  );
  const draftFolderId = createMemo(() => {
    const folderId = shownDraft()?.folderId;
    return folderId && sections().folders.some((g) => g.folder.id === folderId) ? folderId : null;
  });
  const inboxDraft = createMemo(() => (draftFolderId() === null ? shownDraft() : null));

  const visibility = createMemo(() =>
    resolveSidebarVisibility({
      pinned: sections().pinned.length,
      folders: sections().folders.length,
      inbox: sections().inbox.length,
      hasDraftRow: inboxDraft() !== null,
    }),
  );

  const activeDrag = createMemo(() => {
    const state = dragState();
    return state.phase === "idle" ? null : state;
  });
  const dragBusy = createMemo(() => activeDrag() !== null);
  const dragging = createMemo(() => dragState().phase === "dragging");
  const dragSourceKey = createMemo(() => activeDrag()?.item.sourceKey ?? null);
  const dragPhase = createMemo<"dragging" | "settling" | null>(() => activeDrag()?.phase ?? null);
  const isDragSource = createSelector<string | null, string>(dragSourceKey);
  const dragSourcePhase = (key: string): "dragging" | "settling" | undefined =>
    isDragSource(key) ? (dragPhase() ?? undefined) : undefined;
  const activeDropSection = createMemo<"pinned" | "inbox" | null>(() => {
    const state = dragState();
    if (state.phase !== "dragging") return null;
    return state.target?.kind === "pinned" || state.target?.kind === "inbox"
      ? state.target.kind
      : null;
  });
  const isSectionDropActive = createSelector<"pinned" | "inbox" | null, "pinned" | "inbox">(
    activeDropSection,
  );
  const activeDropFolderId = createMemo(() => {
    const state = dragState();
    return state.phase === "dragging" && state.target?.kind === "folder"
      ? state.target.folderId
      : null;
  });
  const isFolderDropActive = createSelector<string | null, string>(activeDropFolderId);
  const folderDropLine = createMemo(() => {
    const state = dragState();
    return state.phase === "dragging" && state.target?.kind === "folder-slot" ? state.target : null;
  });
  const floatingPinTarget = createMemo(() => {
    const state = dragState();
    if (state.phase !== "dragging" || !state.floatingPinRect) return null;
    return {
      rect: state.floatingPinRect,
      active: state.target?.kind === "pinned",
    };
  });
  const showEmptyInboxDrop = createMemo(() => {
    const state = dragState();
    if (state.phase !== "dragging" || visibility().inbox) return false;
    if (state.item.kind === "thread") return state.item.sourceBucket.kind !== "inbox";
    if (state.item.kind === "draft") return state.item.sourceBucket.kind !== "inbox";
    return false;
  });

  createEffect(() => {
    const active = activeDrag();
    if (!active) return;
    if (!props.visible || props.searchActive || openMenu() !== null) {
      dragController?.cancelImmediate();
      return;
    }
    const { item } = active;
    if (item.kind === "thread" && !props.nodeById.has(item.threadId)) {
      dragController?.cancelImmediate();
    } else if (item.kind === "draft" && !shownDraft()) {
      dragController?.cancelImmediate();
    } else if (
      item.kind === "folder" &&
      !props.sidebarState.folders.some((f) => f.id === item.folderId)
    ) {
      dragController?.cancelImmediate();
    }
  });

  const dragGhostContent = createMemo(() => {
    const active = activeDrag();
    if (!active) return null;
    const { item } = active;
    if (item.kind === "thread") {
      const node = props.nodeById.get(item.threadId);
      if (!node) return null;
      return {
        kind: "thread" as const,
        node,
        name: threadDisplayName(node.thread),
        hostLabel: props.hostLabelFor?.(node.thread.id) ?? null,
      };
    }
    if (item.kind === "draft") {
      const d = shownDraft();
      if (!d) return null;
      return { kind: "draft" as const, draft: d };
    }
    const group = sections().folders.find((g) => g.folder.id === item.folderId);
    if (!group) return null;
    return {
      kind: "folder" as const,
      name: group.folder.name,
      collapsed: props.collapsedFolders[group.folder.id] ?? false,
    };
  });

  const isSelectedThread = createSelector<string | null, string>(() =>
    props.draftActive ? null : props.selectedId,
  );

  const peekable = (id: string) =>
    !(props.selectedId === id && !props.draftActive) && !props.pendingThreadIds?.has(id);

  const renderNode = (n: Accessor<SidebarNode>) => {
    const id = n().thread.id;
    const key = `thread:${id}`;
    const kind = () => n().effectiveStatus;
    const active = () => isSelectedThread(id);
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
    const rowDragPhase = createMemo(() => dragSourcePhase(key));
    let actionEl!: HTMLButtonElement;
    let wrapEl: HTMLDivElement | undefined;
    createEffect(on(active, () => snapSelection(wrapEl), { defer: true }));

    return (
      <div
        ref={(el) => {
          wrapEl = el;
        }}
        data-thread-row="true"
        data-drag-kind="thread"
        data-drag-id={id}
        data-drag-key={key}
        data-drag-source={rowDragPhase()}
        data-flip-key={rowDragPhase() ? undefined : key}
        data-thread-row-active={active() ? "true" : undefined}
        class={`${styles.rowWrap} ${ink() === "muted" ? styles.rowWrapIdle : ""} ${active() ? styles.rowWrapActive : ""} ${menuActive() ? styles.rowWrapMenuOpen : ""}`}
        onContextMenu={(e) => {
          if (props.creatingThreadIds?.has(id) || dragBusy()) return;
          e.preventDefault();
          const byKeyboard = e.clientX === 0 && e.clientY === 0;
          const anchorEl =
            byKeyboard && e.target instanceof HTMLElement && e.currentTarget.contains(e.target)
              ? e.target
              : actionEl;
          const rect = byKeyboard
            ? anchorEl.getBoundingClientRect()
            : new DOMRect(e.clientX, e.clientY);
          openMenuAt({ kind: "agent", threadId: id }, anchorEl, rect, byKeyboard);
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
                <AccountTag label={host()} class={styles.hostTag} />
              </>
            )}
          </Show>
        </button>

        <Show when={!props.creatingThreadIds?.has(id)}>
          <Button
            ref={(el) => {
              actionEl = el;
              if (menuActive()) adoptMenuTrigger(el);
            }}
            icon
            size="xs"
            variant="ghost"
            class={styles.rowAction}
            data-drag-ignore="true"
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
                  isKeyboardActivation(e),
                );
            }}
          >
            <Ellipsis size={14} strokeWidth={1.85} />
          </Button>
        </Show>
      </div>
    );
  };

  const renderDraft = (d: Accessor<ThreadListDraftItem>) => {
    const active = createMemo(() => d().active);
    const draftDragPhase = createMemo(() => dragSourcePhase(DRAFT_KEY));
    let draftEl: HTMLDivElement | undefined;
    createEffect(on(active, () => snapSelection(draftEl), { defer: true }));
    return (
      <div
        ref={(el) => {
          draftEl = el;
        }}
        data-thread-row="true"
        data-drag-kind="draft"
        data-drag-key={DRAFT_KEY}
        data-drag-source={draftDragPhase()}
        data-flip-key={draftDragPhase() ? undefined : DRAFT_KEY}
        data-thread-row-active={active() ? "true" : undefined}
        class={`${styles.rowWrap} ${active() ? styles.rowWrapActive : ""}`}
      >
        <button
          type="button"
          class={`${styles.item} ${active() ? styles.itemEmphasized : ""}`}
          aria-current={active() ? "page" : undefined}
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
          <ArmedButton
            confirm={discardConfirm}
            armKey={DRAFT_KEY}
            icon={<X size={13} strokeWidth={1.85} />}
            label="Discard draft"
            confirmLabel="Confirm discard"
            onImmediate={d().hasContent ? undefined : discardDraftWithFocus}
            data-drag-ignore="true"
            class={`${styles.rowAction} ${discardConfirm.isArmed() ? styles.rowActionArmed : ""}`}
          />
        </Show>
      </div>
    );
  };

  const renderFolder = (g: Accessor<SidebarFolderGroup>) => {
    const fid = g().folder.id;
    const itemsId = createUniqueId();
    const key = `folder:${fid}`;
    const collapsed = () => props.collapsedFolders[fid] ?? false;
    const folderDraft = createMemo(() => (draftFolderId() === fid ? shownDraft() : null));
    const menuActive = () => {
      const m = openMenu();
      return m?.kind === "folder" && m.folderId === fid;
    };
    const folderDragPhase = createMemo(() => dragSourcePhase(key));
    let actionEl!: HTMLButtonElement;

    return (
      <div
        class={styles.folderGroup}
        data-folder-id={fid}
        data-drop-zone="folder"
        data-collapsed={collapsed() ? "true" : undefined}
        data-drop-active={isFolderDropActive(fid) ? "true" : undefined}
        data-drag-source={folderDragPhase() === "dragging" ? "dragging" : undefined}
      >
        <div
          data-drag-kind="folder"
          data-drag-id={fid}
          data-drag-key={key}
          data-drag-source={folderDragPhase() === "settling" ? "settling" : undefined}
          data-flip-key={folderDragPhase() ? undefined : key}
          data-disclosure=""
          class={`${styles.folderWrap} ${menuActive() ? styles.rowWrapMenuOpen : ""}`}
          onContextMenu={(e) => {
            if (dragBusy()) return;
            e.preventDefault();
            const byKeyboard = e.clientX === 0 && e.clientY === 0;
            const anchorEl =
              byKeyboard && e.target instanceof HTMLElement && e.currentTarget.contains(e.target)
                ? e.target
                : actionEl;
            const rect = byKeyboard
              ? anchorEl.getBoundingClientRect()
              : new DOMRect(e.clientX, e.clientY);
            openMenuAt({ kind: "folder", folderId: fid }, anchorEl, rect, byKeyboard);
          }}
        >
          <button
            type="button"
            class={styles.folderBtn}
            aria-expanded={collapsed() ? "false" : "true"}
            aria-controls={!collapsed() ? itemsId : undefined}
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
              <Button
                icon
                size="xs"
                variant="ghost"
                data-drag-ignore="true"
                class={`${styles.rowAction} ${styles.folderAdd}`}
                aria-label={`New thread in ${g().folder.name}`}
                data-tooltip="New thread"
                onClick={(e) => {
                  e.stopPropagation();
                  start()(fid);
                }}
              >
                <Plus size={14} strokeWidth={1.85} />
              </Button>
            )}
          </Show>
          <Button
            ref={(el) => {
              actionEl = el;
              if (menuActive()) adoptMenuTrigger(el);
            }}
            icon
            size="xs"
            variant="ghost"
            data-drag-ignore="true"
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
                  isKeyboardActivation(e),
                );
            }}
          >
            <Ellipsis size={14} strokeWidth={1.85} />
          </Button>
        </div>

        <Disclosure id={itemsId} open={!collapsed()} class={styles.folderItems}>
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
      class={styles.sectionHeader}
      action={actionsFor(section)}
      data-flip-key={`section:${section}`}
      open={!props.collapsedSections[section]}
      controlsId={`${sectionListId}-${section}`}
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
          suspended: () => flip.isCapturing() || flip.isActive() || dragBusy(),
        });
        dragController = createSidebarDragController({
          listEl: el,
          getScrollEl: props.scrollContainer,
          canStart: () =>
            openMenu() === null &&
            !props.searchActive &&
            props.visible &&
            Boolean(props.initialLoaded),
          isCreatingThread: (threadId) => Boolean(props.creatingThreadIds?.has(threadId)),
          resolveThreadBucket: (threadId) => {
            if (props.sidebarState.pinnedIds.includes(threadId)) return { kind: "pinned" };
            const folderId = props.sidebarState.agentFolders[threadId];
            if (folderId && props.sidebarState.folders.some((f) => f.id === folderId)) {
              return { kind: "folder", folderId };
            }
            return { kind: "inbox" };
          },
          resolveDraftBucket: () => {
            const folderId = draftFolderId();
            return folderId ? { kind: "folder", folderId } : { kind: "inbox" };
          },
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
              else if (!props.sidebarState.pinnedIds.includes(threadId)) {
                runExplicitFlip(() => props.threadActions.togglePin(threadId));
              }
            } else {
              const folderId = target.kind === "folder" ? target.folderId : null;
              runExplicitFlip(() => props.threadActions.moveToFolder(threadId, folderId));
            }
          },
          onDropDraft: (target) => {
            const folderId = target.kind === "folder" ? target.folderId : null;
            runExplicitFlip(() => props.onMoveDraftToFolder?.(folderId));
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
        onCleanup(() => {
          dragController?.dispose();
          dragController = undefined;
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
          <div
            class={styles.sectionGroup}
            data-section="pinned"
            data-drop-zone="pinned"
            data-collapsed={props.collapsedSections.pinned ? "true" : undefined}
            data-drop-active={isSectionDropActive("pinned") ? "true" : undefined}
          >
            {renderSectionHeader("pinned", "Pinned")}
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
            {renderSectionHeader("folders", "Folders")}
            <Disclosure
              id={`${sectionListId}-folders`}
              open={!props.collapsedSections.folders}
              class={styles.sectionItems}
            >
              <Keyed each={sections().folders} by={(g) => g.folder.id}>
                {renderFolder}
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
            {renderSectionHeader("inbox", "Inbox")}
            <Disclosure
              id={`${sectionListId}-inbox`}
              open={!props.collapsedSections.inbox}
              class={styles.sectionItems}
            >
              <Show when={inboxDraft()}>{renderDraft}</Show>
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
            <Inbox size={14} strokeWidth={1.85} class={styles.emptyDropIcon} />
            <span>Drop in Inbox</span>
          </div>
        </Show>

        <Show when={visibility().empty && props.connState === "connected" && !dragging()}>
          <InlineEmpty class={styles.emptyStage}>No threads yet</InlineEmpty>
        </Show>
      </Show>

      <Show when={folderDropLine()}>
        {(line) => (
          <div
            class={styles.folderDropLine}
            data-folder-drop-line="true"
            aria-hidden="true"
            style={{ transform: `translate3d(0, ${line().indicatorY}px, 0)` }}
          />
        )}
      </Show>

      <Show when={floatingPinTarget()}>
        {(pin) => (
          <Portal>
            <div
              ref={(el) => {
                dragController?.setFloatingPinEl(el);
                onCleanup(() => dragController?.setFloatingPinEl(undefined));
              }}
              class={styles.floatingPinSlot}
              data-drop-zone="pinned"
              data-floating-pin="true"
              data-drop-active={pin().active ? "true" : undefined}
              aria-hidden="true"
              style={{
                left: `${pin().rect.left}px`,
                top: `${pin().rect.top}px`,
                width: `${pin().rect.width}px`,
              }}
            >
              <Pin size={14} strokeWidth={1.85} class={styles.floatingPinIcon} />
              <span>Drop to pin</span>
            </div>
          </Portal>
        )}
      </Show>

      <Show when={activeDrag()}>
        {(drag) => (
          <Portal>
            <div
              ref={(el) => {
                dragController?.setGhostEl(el);
                onCleanup(() => dragController?.setGhostEl(undefined));
              }}
              class={styles.dragGhost}
              data-drag-ghost="true"
              aria-hidden="true"
              style={{
                width: `${drag().rect.width}px`,
                height: `${drag().rect.height}px`,
              }}
            >
              <Show when={dragGhostContent()}>
                {(content) => {
                  const c = content();
                  if (c.kind === "thread") {
                    return (
                      <>
                        <StateGlyph
                          kind={c.node.effectiveStatus}
                          model={c.node.thread.model}
                          harness={c.node.thread.provider}
                        />
                        <span class={styles.titleWrap}>
                          <span class={styles.dragGhostName}>{c.name}</span>
                        </span>
                        <Show when={c.hostLabel}>
                          {(host) => <AccountTag label={host()} class={styles.hostTag} />}
                        </Show>
                      </>
                    );
                  }
                  if (c.kind === "draft") {
                    return (
                      <>
                        <Show
                          when={c.draft.forked}
                          fallback={
                            <SquarePen size={14} strokeWidth={1.85} class={styles.draftIcon} />
                          }
                        >
                          <Split size={14} strokeWidth={1.85} class={styles.draftIcon} />
                        </Show>
                        <span class={styles.titleWrap}>
                          <span class={styles.dragGhostName}>{c.draft.label}</span>
                        </span>
                      </>
                    );
                  }
                  return (
                    <>
                      <span class={styles.folderIcon} aria-hidden="true">
                        <Show
                          when={c.collapsed}
                          fallback={<FolderOpen size={15} strokeWidth={1.85} />}
                        >
                          <Folder size={15} strokeWidth={1.85} />
                        </Show>
                      </span>
                      <span class={styles.folderLabel}>
                        <span class={styles.folderName}>{c.name}</span>
                      </span>
                    </>
                  );
                }}
              </Show>
            </div>
          </Portal>
        )}
      </Show>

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
                isCreating={props.pendingThreadIds?.has(m().thread.id)}
                actions={menuActions}
                canPeek={Boolean(props.onPeek) && peekable(m().thread.id)}
                onPeek={(byKeyboard) => {
                  peekingThread = true;
                  try {
                    if (byKeyboard) props.onPeek?.(m().thread.id, true);
                    else props.onPeek?.(m().thread.id);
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
        onClose={() => setOpenMenu(null)}
        class={`${styles.menu} ${styles.menuSort}`}
        data-sidebar-menu="true"
        data-sort-menu=""
      >
        {() => (
          <SortPicker
            value={props.sidebarState.sortMode}
            byKeyboard={Boolean(openMenu()?.byKeyboard)}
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
