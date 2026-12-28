import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  lazy,
  on,
  onCleanup,
  Show,
  type Accessor,
} from "solid-js";
import X from "lucide-solid/icons/x";
import type {
  ArchiveHost,
  ArchivedThread,
  ArchivedWorktree,
  HistoryClient,
  RecentSession,
} from "../../lib/threads/archiveHistory";
import { focusOpenedThread } from "../../lib/threads/mainFocus";
import { isCoarsePointer } from "../../lib/platform/media";
import { t } from "../../lib/i18n/runtime";
import { activateOnEnter, isImeComposing } from "../../lib/interaction/inputGuards";
import { createDeferredClose } from "../../lib/interaction/dialog";
import { popoverOpener } from "../../lib/interaction/overlay";
import { bindObserver } from "../../lib/interaction/reactive";
import { preloadSoon } from "../../lib/idle";
import { claimsQuickSwitcherFocus, defersQuickSwitcherClose } from "../../lib/shell/appOverlays";
import type { QuickSwitcherItem, QuickSwitcherInput } from "../../lib/shell/quickSwitcher";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  moveActiveOption,
  switcherKeyAction,
  type HistoryTab,
} from "../../lib/sidebar/switcherHistory";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { LazyBoundary } from "../ui/LazyBoundary";
import { SearchField } from "../ui/SearchField";
import { Tabs } from "../ui/Tabs";
import styles from "./QuickSwitcher.module.css";

const SwitcherResults = lazy(() => import("./SwitcherResults"));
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
  peers?: readonly ArchiveHost[];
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
  move: (delta: number) => void;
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
  scrollIntoView: (key: string) => void;
  onPromote: (commit: () => void) => boolean;
}

export interface QuickSwitcherProps {
  open: boolean;
  byKeyboard?: boolean;
  isMobile: boolean;
  items: readonly QuickSwitcherItem[] | QuickSwitcherInput;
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

export function QuickSwitcher(props: QuickSwitcherProps) {
  preloadSoon(() => SwitcherResults.preload());
  preloadSoon(() => SwitcherHistory.preload());
  const mobile = createMemo(() => props.isMobile);
  const openedByKeyboard = createMemo(() => props.byKeyboard);
  const onSelect = createMemo(() => props.onSelect);
  const onClose = createMemo(() => props.onClose);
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
  const historySession = createMemo(
    () => {
      if (!historyVisited()) return null;
      const { client, hostLabel, peers = [] } = props.history;
      return { client, hostLabel: hostLabel ?? null, peers };
    },
    null,
    {
      equals: (prev, next) =>
        prev === next ||
        (!!prev &&
          !!next &&
          prev.client === next.client &&
          prev.hostLabel === next.hostLabel &&
          prev.peers.length === next.peers.length &&
          prev.peers.every((peer, index) => {
            const other = next.peers[index];
            return (
              other?.client === peer.client &&
              other.hostId === peer.hostId &&
              other.label === peer.label
            );
          })),
    },
  );
  const historyPanelId = () => {
    const current = historyTab();
    return current ? panelId(current) : undefined;
  };
  const historyLabelledBy = () => {
    const current = historyTab();
    return current ? tabId(current) : undefined;
  };
  let dialogEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let clearEl: HTMLButtonElement | undefined;
  let closeEl: HTMLButtonElement | undefined;
  let tabsEl: HTMLDivElement | undefined;
  let scrollEl: HTMLDivElement | undefined;
  let scrollDirty = false;
  let hoverGlide: HoverGlideHandle | undefined;
  let openedFromEl: HTMLElement | null = null;
  let lockedFocusTarget: "input" | "dialog" | null = null;

  const resetScrollTop = () => {
    if (!scrollEl || !scrollDirty) return;
    scrollEl.scrollTop = 0;
    scrollDirty = false;
  };

  const scrollIntoView = (key: string) => {
    const option = document.getElementById(optionId(key));
    if (!option) return;
    scrollDirty = true;
    option.scrollIntoView({ block: "nearest" });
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
        (target === "input" || !(mobile() && isCoarsePointer()))
      ) {
        inputEl?.focus({ preventScroll: true });
      }
    },
    { defer: true },
  );

  const tabs = createMemo<ReadonlyArray<{ id: SwitcherTab; label: string }>>(() => [
    { id: "active", label: t("switcher.tabs.active") },
    { id: "archived", label: t("switcher.tabs.archived") },
    { id: "sessions", label: t("switcher.tabs.sessions") },
  ]);
  const [readResults, setReadResults] = createSignal<Accessor<QuickSwitcherItem[]> | null>(null);
  const results = createMemo(() => readResults()?.() ?? []);
  const activeItem = createMemo<QuickSwitcherItem | undefined>(
    () => results().find((item) => item.key === activeKey()) ?? results()[0],
  );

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

  const moveActive = (delta: number) => {
    const list = results();
    const next = moveActiveOption(list, activeItem(), delta);
    if (!next) return;
    setActiveKey(next.key);
    if (next === list[0]) resetScrollTop();
    else scrollIntoView(next.key);
  };

  const closeManual = () => {
    deferredClose.cancel();
    batch(() => {
      setRestoreFocus(true);
      onClose()();
    });
  };

  const closeForHandoff = (promoted = false) =>
    batch(() => {
      setRestoreFocus(false);
      if (promoted) onClose()(true);
      else onClose()();
    });

  const promote = (commit: () => void): boolean =>
    deferredClose.handoff(commit, () => {
      closeForHandoff(true);
      focusOpenedThread();
    });

  const select = (item: QuickSwitcherItem, byKeyboard = false) => {
    if (isActionLocked()) return;
    const run = () => onSelect()(item, byKeyboard);
    if (defersQuickSwitcherClose(item)) {
      promote(run);
      return;
    }
    if (claimsQuickSwitcherFocus(item)) closeForHandoff();
    else onClose()();
    run();
  };

  const peekTarget = createMemo(() => {
    const item = activeItem();
    const peek = props.onPeekThread;
    if (
      tab() !== "active" ||
      item?.kind !== "thread" ||
      item.threadId === props.currentThreadId ||
      !peek
    )
      return null;
    return { id: item.threadId, peek };
  });
  const peekActiveThread = () => {
    const target = peekTarget();
    if (!target) return false;
    const opener = openedFromEl;
    closeForHandoff();
    target.peek(target.id, true, opener);
    return true;
  };

  const activate = () => {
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
        batch(() => {
          setHistoryActionPending(false);
          setRestoreFocus(true);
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
    if (!tabsEl?.contains(document.activeElement) && !(mobile() && isCoarsePointer())) {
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
    if (e.key === "Tab") {
      e.preventDefault();
      const stops = tabStops();
      const index = stops.findIndex((el) => el === document.activeElement);
      const next =
        index === -1 ? (e.shiftKey ? -1 : 0) : (index + (e.shiftKey ? -1 : 1)) % stops.length;
      stops.at(next)?.focus();
      return;
    }
    const action = switcherKeyAction(e);
    if (action === null) return;
    if (typeof action === "number") {
      const active = tab() === "active";
      if (active ? !results().length : !historyNav()?.hasOptions()) return;
      e.preventDefault();
      if (isActionLocked()) return;
      if (e.target !== inputEl) inputEl?.focus({ preventScroll: true });
      if (active) moveActive(action);
      else historyNav()?.move(action);
      return;
    }
    if (e.target instanceof HTMLButtonElement) return;
    if (action === "peek" && !peekTarget()) return;
    e.preventDefault();
    if (!isActionLocked()) activateOnEnter(e, action === "activate" ? activate : peekActiveThread);
  };

  const controlledListId = () =>
    tab() === "active" ? (results().length > 0 ? listId : undefined) : historyNav()?.listId();

  const activeDescendant = () => {
    if (!controlledListId()) return undefined;
    if (tab() !== "active") return historyNav()?.activeOptionId();
    const item = activeItem();
    return item ? optionId(item.key) : undefined;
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
          scrollDirty = false;
          const onScroll = () => {
            scrollDirty = true;
          };
          el.addEventListener("scroll", onScroll, { passive: true });
          onCleanup(() => {
            el.removeEventListener("scroll", onScroll);
            if (scrollEl === el) {
              scrollEl = undefined;
              scrollDirty = false;
            }
          });
          attachScrollFade(el, {
            readMetrics: () => {
              const scrollPos = scrollDirty ? el.scrollTop : 0;
              scrollDirty = scrollPos !== 0;
              return { scrollPos, scrollSize: el.scrollHeight, clientSize: el.clientHeight };
            },
          });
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
          <LazyBoundary title={t("errors.common.generic")} label={t("switcher.search.searching")}>
            <SwitcherResults
              items={props.items}
              currentThreadId={props.currentThreadId}
              isMobile={props.isMobile}
              open={props.open}
              pending={deferredClose.pending()}
              tab={tab()}
              query={query()}
              listId={listId}
              optionId={optionId}
              activeKey={activeItem()?.key}
              locked={isActionLocked()}
              onActive={setActiveKey}
              onSelect={select}
              register={(read) => setReadResults(() => read)}
            />
          </LazyBoundary>
        </div>
        <Show when={historySession()} keyed>
          {(session) => (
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
                  client={session.client}
                  peers={session.peers}
                  hostLabel={session.hostLabel}
                  tab={historyTab()}
                  query={query()}
                  open={props.open}
                  listId={historyListId}
                  optionId={optionId}
                  register={(nav) => setHistoryNav(() => nav)}
                  onBusy={(busy, shown) => setHistoryBusy({ busy, shown })}
                  onActionPending={setHistoryActionPending}
                  scrollToTop={resetScrollTop}
                  scrollIntoView={scrollIntoView}
                  onPromote={promote}
                />
              </LazyBoundary>
            </div>
          )}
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
      byKeyboard={openedByKeyboard()}
      initialFocus={() =>
        mobile() && isCoarsePointer() && !openedByKeyboard() ? undefined : inputEl
      }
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
