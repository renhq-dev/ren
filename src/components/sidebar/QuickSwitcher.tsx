import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  createUniqueId,
  lazy,
  on,
  onCleanup,
  Show,
  type Accessor,
  type JSX,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import BellDot from "lucide-solid/icons/bell-dot";
import CalendarClock from "lucide-solid/icons/calendar-clock";
import Folder from "lucide-solid/icons/folder";
import GitCompareArrows from "lucide-solid/icons/git-compare-arrows";
import Info from "lucide-solid/icons/info";
import Keyboard from "lucide-solid/icons/keyboard";
import MessageSquare from "lucide-solid/icons/message-square";
import PanelLeft from "lucide-solid/icons/panel-left";
import PanelRight from "lucide-solid/icons/panel-right";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import type Search from "lucide-solid/icons/search";
import Settings from "lucide-solid/icons/settings";
import SquarePen from "lucide-solid/icons/square-pen";
import Terminal from "lucide-solid/icons/terminal";
import X from "lucide-solid/icons/x";
import type {
  ArchivedThread,
  ArchivedWorktree,
  HistoryClient,
  RecentSession,
} from "../../lib/threads/archiveHistory";
import { isCoarsePointer } from "../../lib/platform/media";
import { i18n, t } from "../../lib/i18n/runtime";
import { activateOnEnter, isImeComposing } from "../../lib/interaction/inputGuards";
import { createDeferredClose } from "../../lib/interaction/dialog";
import { allEnabled, moveListIndex } from "../../lib/interaction/listNav";
import { popoverOpener } from "../../lib/interaction/overlay";
import { bindObserver } from "../../lib/interaction/reactive";
import { createOpenSnapshot } from "../../lib/interaction/stableOrder";
import { preloadSoon } from "../../lib/idle";
import { Keyed } from "../../lib/keyed";
import { messageSearchHint } from "../../lib/interaction/keyboardShortcuts";
import {
  claimsQuickSwitcherFocus,
  defersQuickSwitcherClose,
  disambiguateVisibleForPhone,
  searchQuickSwitcher,
  type QuickSwitcherAction,
  type QuickSwitcherGroup,
  type QuickSwitcherItem,
} from "../../lib/shell/quickSwitcher";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { HistoryTab } from "../../lib/sidebar/switcherHistory";
import { formatThreadStatusLabel } from "../../lib/daemon/threads";
import { AccountTag } from "../ui/AccountTag";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { ShortcutHint } from "../ui/Kbd";
import { LazyBoundary } from "../ui/LazyBoundary";
import { SearchField } from "../ui/SearchField";
import { StateGlyph } from "../ui/StateGlyph";
import { SubagentStatusIcon } from "../ui/SubagentStatusIcon";
import { InlineEmpty } from "../ui/States";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import { TerminalGlyph } from "../ui/TerminalGlyph";
import { SectionHeader } from "../ui/SectionHeader";
import { Tabs } from "../ui/Tabs";
import styles from "./QuickSwitcher.module.css";

const SwitcherHistory = lazy(() => import("./SwitcherHistory"));

type SwitcherTab = "active" | HistoryTab;

const placeholderFor = (tab: SwitcherTab): string => {
  if (tab === "archived") return t("switcher.search.placeholder.archived");
  if (tab === "sessions") return t("switcher.search.placeholder.sessions");
  return t("switcher.search.placeholder.active");
};

const searchLabelFor = (tab: SwitcherTab): string => {
  if (tab === "archived") return t("switcher.search.ariaLabel.archived");
  if (tab === "sessions") return t("switcher.search.ariaLabel.sessions");
  return t("switcher.search.ariaLabel.active");
};

interface SwitcherHistoryActions {
  client: HistoryClient | null;
  onResume: (thread: ArchivedThread) => Promise<string>;
  onRestore: (worktree: ArchivedWorktree) => Promise<string | null>;
  onImport: (session: RecentSession) => Promise<string>;
  onOpenThread: (threadId: string) => void;
  onOpenWorktree: (worktree: ArchivedWorktree) => void;
  hostLabel?: string | null;
}

export interface SwitcherHistoryNav {
  activeOptionId: () => string | undefined;
  listId: () => string | undefined;
  hasOptions: () => boolean;
  move: (delta: number, wrap?: boolean) => void;
  activate: () => boolean;
}

export interface SwitcherHistoryProps extends SwitcherHistoryActions {
  tab: HistoryTab | null;
  query: string;
  open: boolean;
  listId: string;
  optionId: (key: string) => string;
  register: (nav: SwitcherHistoryNav | null) => void;
  onBusy: (busy: boolean, shown: boolean) => void;
  onActionPending: (pending: boolean) => void;
  scrollToTop: () => void;
  onPromote: (commit: () => void) => boolean;
}

interface QuickSwitcherProps {
  open: boolean;
  isMobile: boolean;
  items: readonly QuickSwitcherItem[];
  currentThreadId: string | null;
  history: SwitcherHistoryActions;
  onClose: (promoted?: boolean) => void;
  onSelect: (item: QuickSwitcherItem, byKeyboard?: boolean) => void;
  onPeekThread?: (
    threadId: string,
    byKeyboard?: boolean,
    returnFocusEl?: HTMLElement | null,
  ) => void;
}

const PAGE_STEP = 8;

const ACTION_ICONS: Record<QuickSwitcherAction, typeof Search> = {
  newThread: SquarePen,
  nextAttention: BellDot,
  focusThreads: PanelLeft,
  focusTimeline: MessageSquare,
  focusComposer: SquarePen,
  focusDetails: PanelRight,
  toggleLeftSidebar: PanelLeft,
  toggleRightSidebar: PanelRight,
  openGitChanges: GitCompareArrows,
  openTerminals: Terminal,
  openSchedules: CalendarClock,
  openShortcuts: Keyboard,
  openWhatsNew: Info,
  checkForUpdates: RefreshCw,
  openSettings: Settings,
};

const itemKey = (item: QuickSwitcherItem) => item.key;

function resolveGroupLabel(
  group: QuickSwitcherGroup,
  byKey: ReadonlyMap<string, QuickSwitcherItem>,
): string {
  const translator = i18n();
  if (group.id === "threads") return translator.t("switcher.group.threads");
  if (group.id === "terminals") return translator.t("switcher.group.terminals");
  if (group.id === "actions") return translator.t("switcher.group.actions");
  if (group.id === "results") return translator.t("switcher.group.results");
  if (group.id.startsWith("thread-tree:")) {
    const rootId = group.id.slice("thread-tree:".length);
    const root = byKey.get(`thread:${rootId}`);
    if (root) return translator.t("switcher.group.inThread", { title: root.title });
  }
  return group.label;
}

function iconFor(
  item: Extract<QuickSwitcherItem, { kind: "action" } | { kind: "folder" }>,
): typeof Search {
  return item.kind === "action" ? ACTION_ICONS[item.action] : Folder;
}

export function QuickSwitcher(props: QuickSwitcherProps) {
  preloadSoon(() => SwitcherHistory.preload());
  const [query, setQuery] = createSignal("");
  const [activeKey, setActiveKey] = createSignal<string | null>(null);
  const [tab, setTab] = createSignal<SwitcherTab>("active");
  const [historyVisited, setHistoryVisited] = createSignal(false);
  const [historyNav, setHistoryNav] = createSignal<SwitcherHistoryNav | null>(null);
  const [historyBusy, setHistoryBusy] = createSignal({ busy: false, shown: false });
  const [historyActionPending, setHistoryActionPending] = createSignal(false);
  const [restoreFocus, setRestoreFocus] = createSignal(true);
  const deferredClose = createDeferredClose();
  const isActionLocked = () => deferredClose.pending() || historyActionPending();
  const listId = createUniqueId();
  const historyListId = `${listId}-history`;
  const optionId = (key: string) => `${listId}-${key}`;
  const tabId = (id: SwitcherTab) => `${listId}-tab-${id}`;
  const panelId = (id: SwitcherTab) => `${listId}-panel-${id}`;
  const historyTab = () => {
    const current = tab();
    return current === "active" ? null : current;
  };
  const historyPanelId = () => {
    const current = historyTab();
    return current ? panelId(current) : undefined;
  };
  const historyLabelledBy = () => {
    const current = historyTab();
    return current ? tabId(current) : undefined;
  };
  const emptyHint = createMemo(() => (props.isMobile ? null : messageSearchHint() || null));
  let dialogEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let clearEl: HTMLButtonElement | undefined;
  let closeEl: HTMLButtonElement | undefined;
  let tabsEl: HTMLDivElement | undefined;
  let scrollEl: HTMLDivElement | undefined;
  let hoverGlide: HoverGlideHandle | undefined;
  let lastPointerPos: { x: number; y: number } | null = null;
  let openedFromEl: HTMLElement | null = null;
  let lockedFocusTarget: "input" | "dialog" | null = null;

  const resetScrollTop = () => {
    if (scrollEl) scrollEl.scrollTop = 0;
  };

  createComputed(
    on(
      isActionLocked,
      (locked) => {
        if (!locked) return;
        const active = document.activeElement;
        if (dialogEl && active instanceof HTMLElement && dialogEl.contains(active)) {
          lockedFocusTarget = active === inputEl ? "input" : "dialog";
          if (active !== dialogEl) dialogEl.focus({ preventScroll: true });
        }
      },
      { defer: true },
    ),
  );

  bindObserver(isActionLocked, () => hoverGlide?.reset());
  bindObserver(
    () => !isActionLocked() && props.open,
    () => {
      const target = lockedFocusTarget;
      if (!target) return;
      lockedFocusTarget = null;
      const active = document.activeElement;
      if (
        (!active || active === document.body || active === dialogEl) &&
        (target === "input" || !(props.isMobile && isCoarsePointer()))
      ) {
        inputEl?.focus({ preventScroll: true });
      }
    },
    { defer: true },
  );

  const liveItems = createMemo<readonly QuickSwitcherItem[]>(
    (prev) => (props.open && !deferredClose.pending() ? props.items : prev),
    [],
  );
  const liveItemsByKey = createMemo(() => {
    const map = new Map<string, QuickSwitcherItem>();
    for (const item of liveItems()) map.set(item.key, item);
    return map;
  });
  const tabs = createMemo<ReadonlyArray<{ id: SwitcherTab; label: string }>>(() => [
    { id: "active", label: t("switcher.tabs.active") },
    { id: "archived", label: t("switcher.tabs.archived") },
    { id: "sessions", label: t("switcher.tabs.sessions") },
  ]);
  const pinnedGroups = createOpenSnapshot<ReturnType<typeof searchQuickSwitcher>>(
    () => searchQuickSwitcher(liveItems(), query(), props.currentThreadId, i18n()),
    () => props.open,
    () => [tab(), query()].join("\0"),
  );
  const groups = createMemo<ReturnType<typeof searchQuickSwitcher>>((prev) => {
    if (!props.open || deferredClose.pending()) return prev;
    const byKey = liveItemsByKey();
    const refreshed = pinnedGroups().map((group) => ({
      id: group.id,
      label: resolveGroupLabel(group, byKey),
      items: group.items.map((pinned) => {
        const fresh = byKey.get(pinned.key);
        if (fresh) return fresh;
        return pinned.compactDetail == null ? pinned : { ...pinned, compactDetail: null };
      }),
    }));
    return disambiguateVisibleForPhone(refreshed);
  }, []);
  const results = createMemo(() => groups().flatMap((group) => group.items));
  const activeItem = createMemo<QuickSwitcherItem | undefined>(
    () => results().find((item) => item.key === activeKey()) ?? results()[0],
  );
  const isActive = createSelector<string | undefined, string>(() => activeItem()?.key);

  const resetActive = () => {
    setActiveKey(results()[0]?.key ?? null);
    if (tab() === "active") resetScrollTop();
  };

  const search = (next: string) => {
    if (tab() === "active" || next.trim() !== query().trim()) resetScrollTop();
    batch(() => {
      setQuery(next);
      setActiveKey(results()[0]?.key ?? null);
    });
  };

  bindObserver(() => props.open && activeItem()?.key !== (activeKey() ?? undefined), resetActive);

  const moveActive = (delta: number, wrap = true) => {
    const list = results();
    if (list.length === 0) return;
    const current = activeItem();
    const currentIndex = current ? list.indexOf(current) : -1;
    let next: number;
    if (Math.abs(delta) === 1 && wrap) {
      next = moveListIndex(
        allEnabled(list.length),
        currentIndex,
        delta > 0 ? "next" : "previous",
        true,
      );
    } else {
      const base = currentIndex === -1 ? (delta > 0 ? 0 : list.length - 1) : currentIndex + delta;
      next = Math.max(0, Math.min(list.length - 1, base));
    }
    const nextItem = list[next];
    if (!nextItem) return;
    setActiveKey(nextItem.key);
    if (next === 0) resetScrollTop();
    else document.getElementById(optionId(nextItem.key))?.scrollIntoView({ block: "nearest" });
  };

  const closeManual = () => {
    deferredClose.cancel();
    batch(() => {
      setRestoreFocus(true);
      props.onClose();
    });
  };

  const closePromoted = () =>
    batch(() => {
      setRestoreFocus(false);
      props.onClose(true);
    });

  const promote = (commit: () => void): boolean => deferredClose.handoff(commit, closePromoted);

  const select = (item: QuickSwitcherItem, byKeyboard = false) => {
    if (isActionLocked()) return;
    if (defersQuickSwitcherClose(item)) {
      deferredClose.handoff(() => props.onSelect(item, byKeyboard), closePromoted);
      return;
    }
    if (claimsQuickSwitcherFocus(item)) {
      batch(() => {
        setRestoreFocus(false);
        props.onClose();
      });
      props.onSelect(item, byKeyboard);
      return;
    }
    props.onClose();
    props.onSelect(item, byKeyboard);
  };

  const peekActiveThread = () => {
    if (isActionLocked() || tab() !== "active" || !props.onPeekThread) return false;
    const item = activeItem();
    if (item?.kind !== "thread" || item.threadId === props.currentThreadId) return false;
    const opener = openedFromEl;
    batch(() => {
      setRestoreFocus(false);
      props.onClose();
    });
    props.onPeekThread(item.threadId, true, opener);
    return true;
  };

  const activate = () => {
    if (isActionLocked()) return false;
    if (tab() !== "active") return historyNav()?.activate() ?? false;
    const item = activeItem();
    if (!item) return false;
    select(item, true);
    return true;
  };

  createComputed(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        const active = document.activeElement;
        const focusTarget =
          active instanceof HTMLElement && active !== document.body ? active : null;
        openedFromEl = (focusTarget ? popoverOpener(focusTarget) : undefined) ?? focusTarget;
      },
    ),
  );

  createEffect(
    on(
      () => props.open,
      (open) => {
        deferredClose.cancel();
        lockedFocusTarget = null;
        if (!open) return;
        resetScrollTop();
        batch(() => {
          setHistoryActionPending(false);
          setRestoreFocus(true);
          lastPointerPos = null;
          setTab("active");
          setHistoryVisited(false);
          setQuery("");
          setActiveKey(results()[0]?.key ?? null);
        });
      },
    ),
  );

  const changeTab = (next: SwitcherTab) => {
    if (isActionLocked() || next === tab()) return;
    resetScrollTop();
    batch(() => {
      setTab(next);
      if (next !== "active") setHistoryVisited(true);
      setQuery("");
      setActiveKey(results()[0]?.key ?? null);
    });
    if (!tabsEl?.contains(document.activeElement) && !(props.isMobile && isCoarsePointer())) {
      inputEl?.focus({ preventScroll: true });
    }
  };

  const tabStops = (): HTMLElement[] => {
    const selectedTab = tabsEl?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const resultButtons = scrollEl
      ? [
          ...scrollEl.querySelectorAll<HTMLElement>(
            'button:not([tabindex="-1"]):not(:disabled):not([aria-disabled="true"])',
          ),
        ].filter((el) => !el.closest("[hidden]"))
      : [];
    return [inputEl, clearEl, selectedTab, ...resultButtons, closeEl].filter(
      (el): el is HTMLElement =>
        Boolean(
          el?.isConnected &&
          !el.matches(":disabled") &&
          el.getAttribute("aria-disabled") !== "true",
        ),
    );
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    const plain = !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey;
    const ctrlOnly = e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey;
    const lower = e.key.toLowerCase();
    if (e.key === "Tab") {
      e.preventDefault();
      const stops = tabStops();
      const index = stops.findIndex((el) => el === document.activeElement);
      const next =
        index === -1 ? (e.shiftKey ? -1 : 0) : (index + (e.shiftKey ? -1 : 1)) % stops.length;
      stops.at(next)?.focus();
    } else if (
      (plain && (e.key === "ArrowDown" || e.key === "ArrowUp")) ||
      (ctrlOnly && (lower === "n" || lower === "p"))
    ) {
      const hasOptions =
        tab() === "active" ? results().length > 0 : Boolean(historyNav()?.hasOptions());
      if (!hasOptions) return;
      e.preventDefault();
      if (isActionLocked()) return;
      if (e.target !== inputEl) inputEl?.focus({ preventScroll: true });
      const delta = e.key === "ArrowDown" || lower === "n" ? 1 : -1;
      if (tab() === "active") moveActive(delta);
      else historyNav()?.move(delta);
    } else if (plain && (e.key === "PageDown" || e.key === "PageUp")) {
      const hasOptions =
        tab() === "active" ? results().length > 0 : Boolean(historyNav()?.hasOptions());
      if (!hasOptions) return;
      e.preventDefault();
      if (isActionLocked()) return;
      if (e.target !== inputEl) inputEl?.focus({ preventScroll: true });
      const delta = e.key === "PageDown" ? PAGE_STEP : -PAGE_STEP;
      if (tab() === "active") moveActive(delta, false);
      else historyNav()?.move(delta, false);
    } else if (
      e.altKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      e.key === "Enter" &&
      !(e.target instanceof HTMLButtonElement) &&
      tab() === "active"
    ) {
      const item = activeItem();
      if (item?.kind !== "thread" || item.threadId === props.currentThreadId || !props.onPeekThread)
        return;
      e.preventDefault();
      if (!isActionLocked()) activateOnEnter(e, peekActiveThread);
    } else if (plain && e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      if (!isActionLocked()) activateOnEnter(e, activate);
    }
  };

  const controlledListId = () =>
    tab() === "active" ? (results().length > 0 ? listId : undefined) : historyNav()?.listId();

  const activeDescendant = () => {
    if (!controlledListId()) return undefined;
    if (tab() !== "active") return historyNav()?.activeOptionId();
    const item = activeItem();
    return item ? optionId(item.key) : undefined;
  };

  const renderLeading = (item: Accessor<QuickSwitcherItem>): JSX.Element => {
    const current = item();
    if (current.kind === "terminal") {
      return <TerminalGlyph badge size={16} class={styles.icon} />;
    }
    if (current.kind === "project") {
      const project = () => item() as typeof current;
      return <LocationKindIcon kind={project().locationKind} size={16} class={styles.icon} />;
    }
    if (current.kind === "harnessSubagent") {
      const subagent = () => item() as typeof current;
      return <SubagentStatusIcon status={subagent().status} />;
    }
    if (current.kind !== "thread") {
      return (
        <Dynamic
          component={iconFor(current)}
          size={16}
          strokeWidth={1.85}
          class={styles.icon ?? ""}
        />
      );
    }
    const thread = () => item() as typeof current;
    return <StateGlyph kind={thread().status} model={thread().model} harness={thread().harness} />;
  };

  const renderItem = (item: Accessor<QuickSwitcherItem>) => {
    const { key, kind } = item();
    const active = () => isActive(key);
    const status = () => {
      const current = item();
      return current.kind === "thread" ? formatThreadStatusLabel(current.status, i18n()) : null;
    };
    const idle = () => {
      const current = item();
      return current.kind === "thread" && current.status === "idle";
    };
    const shortcut = () => {
      const current = item();
      return current.kind === "action" ? current.shortcut : null;
    };
    const locationKind = () => {
      const current = item();
      return current.kind === "terminal" ? current.locationKind : null;
    };
    const hostLabel = () => {
      const current = item();
      return current.kind === "thread" ||
        current.kind === "harnessSubagent" ||
        current.kind === "project" ||
        current.kind === "terminal"
        ? (current.hostLabel ?? null)
        : null;
    };
    const shortId = () => {
      const current = item();
      return current.kind === "thread" || current.kind === "harnessSubagent"
        ? current.shortId
        : null;
    };
    const compactDetail = () => item().compactDetail ?? null;
    return (
      <BaseButton
        id={optionId(key)}
        role="option"
        tabIndex={-1}
        aria-selected={active()}
        data-thread-row={kind === "thread" ? "true" : undefined}
        data-thread-row-active={kind === "thread" && active() ? "true" : undefined}
        class={`${styles.row} ${active() ? styles.rowActive : ""} ${idle() ? styles.rowIdle : ""}`}
        onMouseDown={(e) => e.preventDefault()}
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse") return;
          const moved =
            lastPointerPos && (lastPointerPos.x !== e.clientX || lastPointerPos.y !== e.clientY);
          lastPointerPos = { x: e.clientX, y: e.clientY };
          if (moved && !isActionLocked()) setActiveKey(key);
        }}
        onClick={() => select(item(), false)}
      >
        {renderLeading(item)}
        <span class={styles.title}>{item().title}</span>
        <Show when={status()}>
          {(label) => (
            <span class={styles.srOnly}>{t("switcher.sr.status", { status: label() })}</span>
          )}
        </Show>
        <Show when={item().detail}>
          {(detail) => (
            <>
              <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
              <Show when={locationKind()} fallback={<span class={styles.detail}>{detail()}</span>}>
                {(kind) => (
                  <span class={`${styles.detail} ${styles.location}`}>
                    <LocationKindIcon kind={kind()} size={13} class={styles.locationIcon} />
                    <span class={styles.locationText}>{detail()}</span>
                  </span>
                )}
              </Show>
            </>
          )}
        </Show>
        <Show when={compactDetail()}>
          {(tiebreaker) => (
            <>
              <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
              <span class={styles.phoneDetail}>{tiebreaker()}</span>
            </>
          )}
        </Show>
        <Show when={shortId()}>
          {(id) => (
            <>
              <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
              <span class={styles.shortId}>{id()}</span>
            </>
          )}
        </Show>
        <Show when={hostLabel()}>
          <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
        </Show>
        <AccountTag
          class={`${styles.hostTag} ${item().detail || compactDetail() || shortId() ? "" : styles.hostTagEnd}`}
          label={hostLabel()}
        />
        <Show when={shortcut()}>
          {(keys) => (
            <ShortcutHint variant="caps" keys={keys()} class={styles.shortcut} aria-hidden="true" />
          )}
        </Show>
      </BaseButton>
    );
  };

  const renderContent = () => (
    <>
      <SearchField
        variant="strip"
        inputRef={(el) => {
          inputEl = el;
        }}
        clearRef={(el) => {
          clearEl = el;
        }}
        query={query()}
        onQuery={(next) => {
          if (!isActionLocked()) search(next);
        }}
        disabled={isActionLocked()}
        clear={props.isMobile ? "text" : "icon"}
        busy={tab() !== "active" && historyBusy().busy}
        busyShown={historyBusy().shown}
        busyLabel={t("switcher.search.searching")}
        role="combobox"
        placeholder={placeholderFor(tab())}
        aria-label={searchLabelFor(tab())}
        aria-expanded={controlledListId() ? "true" : "false"}
        aria-controls={controlledListId()}
        aria-autocomplete="list"
        aria-activedescendant={activeDescendant()}
        enterkeyhint="go"
      >
        <Show when={props.isMobile}>
          <Button
            ref={(el) => {
              closeEl = el;
            }}
            icon
            size="xs"
            class={styles.close}
            onClick={closeManual}
            aria-label={t("switcher.actions.closeLabel")}
            data-tooltip={t("common.actions.close")}
          >
            <X size={16} strokeWidth={1.85} />
          </Button>
        </Show>
      </SearchField>
      <div
        ref={(el) => {
          tabsEl = el;
        }}
        class={styles.tabsRow}
        onMouseDown={(e) => e.preventDefault()}
      >
        <Tabs
          variant="underline"
          items={tabs()}
          value={tab()}
          disabled={isActionLocked()}
          tabId={tabId}
          panelId={(id) => (id === tab() ? panelId(id) : undefined)}
          aria-label={t("switcher.tabs.ariaLabel")}
          onChange={changeTab}
        />
      </div>
      <div
        ref={(el) => {
          scrollEl = el;
          onCleanup(() => {
            if (scrollEl === el) scrollEl = undefined;
          });
          attachScrollFade(el);
          hoverGlide = attachHoverGlide(el, {
            rows: `.${styles.row}:not(:disabled):not([aria-disabled="true"])`,
            cursor: '[aria-selected="true"]',
            isSelected: () => false,
            suspended: isActionLocked,
          });
        }}
        class={styles.results}
      >
        <div
          id={panelId("active")}
          role="tabpanel"
          aria-labelledby={tabId("active")}
          hidden={tab() !== "active"}
        >
          <Show
            when={results().length > 0}
            fallback={
              <InlineEmpty detail={emptyHint()}>
                {t("switcher.empty.noMatches", { query: query().trim() })}
              </InlineEmpty>
            }
          >
            <div id={listId} role="listbox" aria-label={t("switcher.results.ariaLabel")}>
              <Keyed each={groups()} by={(group) => group.id}>
                {(group) => (
                  <div role="group" aria-label={group().label} class={styles.group}>
                    <Show when={!query().trim()}>
                      <SectionHeader class={styles.groupLabel} aria-hidden="true">
                        {group().label}
                      </SectionHeader>
                    </Show>
                    <Keyed each={group().items} by={itemKey}>
                      {renderItem}
                    </Keyed>
                  </div>
                )}
              </Keyed>
            </div>
          </Show>
        </div>
        <Show when={historyVisited()}>
          <div
            id={historyPanelId()}
            role={historyTab() ? "tabpanel" : undefined}
            aria-labelledby={historyLabelledBy()}
            class={styles.historyPane}
            hidden={tab() === "active"}
          >
            <LazyBoundary
              title={t("switcher.history.loadError")}
              label={t("switcher.history.loading")}
            >
              <SwitcherHistory
                {...props.history}
                tab={historyTab()}
                query={query()}
                open={props.open}
                listId={historyListId}
                optionId={optionId}
                register={(nav) => setHistoryNav(() => nav)}
                onBusy={(busy, shown) => setHistoryBusy({ busy, shown })}
                onActionPending={setHistoryActionPending}
                scrollToTop={resetScrollTop}
                onPromote={promote}
              />
            </LazyBoundary>
          </div>
        </Show>
      </div>
    </>
  );

  return (
    <Dialog
      ref={(el) => {
        dialogEl = el;
      }}
      when={props.open}
      sheet={props.isMobile}
      surface={props.isMobile ? "opaque" : "glass"}
      motion="none"
      restoreFocus={restoreFocus()}
      initialFocus={() => (props.isMobile && isCoarsePointer() ? undefined : inputEl)}
      expandForKeyboard
      class={props.isMobile ? styles.sheet : styles.modal}
      aria-label={t("switcher.dialog.ariaLabel")}
      onClose={closeManual}
      onKeyDown={onKeyDown}
    >
      {renderContent}
    </Dialog>
  );
}
