import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import EyeOff from "lucide-solid/icons/eye-off";
import Gauge from "lucide-solid/icons/gauge";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import type { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { createFlipController, FLIP_KEY, rowLeavesScrollport } from "../../lib/motion/flip";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import {
  createListDragController,
  type ListDragController,
  type ListDragSnapshot,
} from "../../lib/motion/listDrag";
import { Keyed } from "../../lib/keyed";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { countUsageReportsBySource } from "../../lib/usage/usageIdentity";
import {
  defaultUsagePins,
  filterActiveUsageReports,
  findDefaultClaudeUsageReport,
  orderUsageReports,
  selectUnresolvedUsageReports,
} from "../../lib/usage/usagePrefs";
import { filterVisibleUsageReports } from "../../lib/usage/usageReconcile";
import { resolveUsageDragGhost } from "../../lib/usage/usageView";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { EditToggle, focusMoved } from "../ui/ReorderControls";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import type { UsageMenuProps } from "./UsageMenu";
import { UsageDragGhost, UsageReportCard } from "./UsageReportCard";
import { UsageNotReportingSection, UsageUnresolvedFooter } from "./UsageUnresolvedSection";
import styles from "./UsageMenu.module.css";

interface UsageMenuViewProps extends UsageMenuProps {
  open: boolean;
  showClose: boolean;
  editing: boolean;
  refreshSlow: boolean;
  parentHarnessByAccountId: ReturnType<typeof buildParentHarnessByAccountId>;
  hiddenKeys: ReadonlySet<string>;
  pinnedKeys: ReadonlySet<string>;
  hasAntigravityKey: boolean;
  hasClaudeKey: boolean;
  onApiKey: boolean;
  onClaudeKey: boolean;
  onEditingChange: (editing: boolean) => void;
  onDragActiveChange?: (active: boolean) => void;
  onMounted: () => void;
  onClose: () => void;
}

export default function UsageMenuView(props: UsageMenuViewProps) {
  const frames = createAnimationFrames();
  let scrollEl: HTMLDivElement | undefined;
  const [cardsEl, setCardsEl] = createSignal<HTMLDivElement>();
  let dragController: ListDragController | undefined;
  const flip = createFlipController();
  const [dragState, setDragState] = createSignal<ListDragSnapshot>({ phase: "idle" });

  const visibleReports = createMemo(() =>
    orderUsageReports(filterVisibleUsageReports(props.reports), props.order),
  );
  const visibleReportIds = createMemo(() => visibleReports().map((entry) => entry.id));
  const unresolvedGroups = createMemo(() =>
    selectUnresolvedUsageReports(props.reports, props.hiddenKeys),
  );
  const attentionUnresolved = createMemo(() => unresolvedGroups().attention);
  const attentionAllUnresolved = createMemo(() => unresolvedGroups().attentionAll);
  const notReportingUnresolved = createMemo(() => unresolvedGroups().notReporting);
  const defaultPins = createMemo(() =>
    defaultUsagePins(props.reports, {
      hasAntigravityKey: props.hasAntigravityKey,
      hasClaudeKey: props.hasClaudeKey,
      accounts: props.alternateAccounts,
      parentHarnessByAccountId: props.parentHarnessByAccountId,
    }),
  );
  const activeReports = createMemo(() =>
    filterActiveUsageReports(visibleReports(), props.hidden, {
      hasAntigravityKey: props.hasAntigravityKey,
      hasClaudeKey: props.hasClaudeKey,
      accounts: props.alternateAccounts,
      parentHarnessByAccountId: props.parentHarnessByAccountId,
    }),
  );
  const personalClaudeReportId = createMemo(() =>
    props.hasClaudeKey
      ? (findDefaultClaudeUsageReport(
          visibleReports(),
          props.alternateAccounts,
          props.parentHarnessByAccountId,
        )?.id ?? null)
      : null,
  );
  const sourceCounts = createMemo(() =>
    countUsageReportsBySource(visibleReports(), props.parentHarnessByAccountId),
  );
  const isOpen = createMemo(() => props.open);
  const canReorder = createMemo(() => visibleReports().length > 1);
  const canEdit = createMemo(
    () => visibleReports().length > 0 || notReportingUnresolved().length > 0,
  );
  const editingMenu = createMemo(() => props.editing && canEdit());
  const canDragCards = createMemo(() => isOpen() && editingMenu() && canReorder());
  const displayedReports = createMemo(() => (editingMenu() ? visibleReports() : activeReports()));
  const hasAnySurface = createMemo(
    () =>
      visibleReports().length > 0 ||
      attentionAllUnresolved().length > 0 ||
      (editingMenu() && notReportingUnresolved().length > 0),
  );
  const allUsageHidden = createMemo(
    () =>
      !editingMenu() &&
      displayedReports().length === 0 &&
      attentionUnresolved().length === 0 &&
      (visibleReports().length > 0 || attentionAllUnresolved().length > 0),
  );
  const activeDrag = createMemo(() => {
    const state = dragState();
    return state.phase === "idle" ? null : state;
  });
  const dropLine = createMemo(() => {
    const state = dragState();
    return state.phase === "dragging" ? state.target : null;
  });
  const dragSourcePhase = (id: string): "dragging" | "settling" | undefined => {
    const active = activeDrag();
    return active?.id === id ? active.phase : undefined;
  };
  const dragGhost = createMemo(() =>
    resolveUsageDragGhost(
      activeDrag(),
      visibleReports(),
      sourceCounts(),
      props.alternateAccounts ?? [],
      props.parentHarnessByAccountId,
    ),
  );

  const reorderReport = (reportId: string, toIndex: number) => {
    const container = scrollEl;
    const armed = flip.capture(container);
    props.onReorderReport?.(reportId, toIndex, visibleReports());
    if (armed) flip.commit(container);
  };

  createEffect(() => {
    if (!isOpen()) flip.cancel();
  });
  createEffect(() => {
    const el = cardsEl();
    if (!el || !canDragCards()) return;
    const controller = createListDragController({
      listEl: el,
      getScrollEl: () => scrollEl,
      canStart: canDragCards,
      getItemIds: visibleReportIds,
      measureGhost: (itemEl) => {
        const cardRect = itemEl.getBoundingClientRect();
        const headerEl = itemEl.querySelector<HTMLElement>("[data-reorder-ghost-anchor]");
        const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 24;
        const padTop = Number.parseFloat(getComputedStyle(itemEl).paddingTop) || 10;
        return {
          left: cardRect.left,
          top: cardRect.top,
          width: cardRect.width,
          height: Math.round(headerHeight + padTop * 2),
        };
      },
      onDragStart: () => flip.cancel(),
      onStateChange: setDragState,
      onDrop: reorderReport,
    });
    dragController = controller;
    onCleanup(() => {
      controller.dispose();
      if (dragController === controller) dragController = undefined;
    });
  });
  createEffect(() => {
    const active = activeDrag();
    if (!active) return;
    if (!visibleReportIds().includes(active.id)) {
      dragController?.cancelImmediate();
    }
  });
  createEffect(() => {
    props.onDragActiveChange?.(dragState().phase === "dragging");
  });

  const togglePin = (key: string, rowHidden: boolean, hideKey = key) => {
    const nextPinned = rowHidden ? true : !props.pinnedKeys.has(key);
    props.onTogglePin(key, defaultPins(), nextPinned, nextPinned ? hideKey : undefined);
  };

  const toggleHidden = (key: string) => {
    flip.cancel();
    props.onToggleHidden(key);
  };

  const moveReport = (reportId: string, delta: -1 | 1) => {
    const container = scrollEl;
    const armed = flip.capture(container);
    props.onMoveReport(reportId, delta, visibleReports());
    const moved = container?.querySelector<HTMLElement>(`[${FLIP_KEY}="${CSS.escape(reportId)}"]`);
    if (container && moved && rowLeavesScrollport(container, moved)) {
      flip.cancel();
    } else if (armed) {
      flip.commit(container);
    }
    frames.replace(() => {
      const ids = untrack(visibleReports).map((entry) => entry.id);
      focusMoved(scrollEl, reportId, delta, ids.indexOf(reportId), ids.length);
    });
  };

  onMount(() => props.onMounted());
  onCleanup(() => {
    flip.cancel();
    props.onDragActiveChange?.(false);
  });

  const editButton = () => (
    <EditToggle editing={editingMenu()} onToggle={() => props.onEditingChange(!props.editing)} />
  );

  const refreshIconButton = () => (
    <Button
      icon
      size="xs"
      variant="ghost"
      class={styles.refresh}
      disabled={props.refreshingAll}
      pending={props.refreshSlow}
      onClick={() => void props.onRefreshAll()}
      aria-label="Refresh usage"
      data-tooltip="Refresh usage"
    >
      <RefreshCw size={14} strokeWidth={1.85} />
    </Button>
  );

  return (
    <>
      <Show
        when={props.showClose}
        fallback={
          <div class={styles.header}>
            <span class={styles.title}>Usage</span>
            <div class={styles.headerActions}>
              <Show when={canEdit()}>{editButton()}</Show>
              {refreshIconButton()}
            </div>
          </div>
        }
      >
        <DialogHeader
          title="Usage"
          action={canEdit() ? editButton() : refreshIconButton()}
          closeLabel="Close usage"
          onClose={() => props.onClose()}
        />
      </Show>

      <div
        ref={(el) => {
          scrollEl = el;
          attachScrollFade(el);
          const onScroll = () => flip.cancel();
          el.addEventListener("scroll", onScroll, { passive: true });
          onCleanup(() => {
            el.removeEventListener("scroll", onScroll);
            if (scrollEl === el) scrollEl = undefined;
            flip.cancel();
          });
        }}
        class={styles.scroll}
      >
        <ErrorBanner
          message={props.error}
          action="Retry"
          disabled={props.refreshingAll}
          dismissible
          onAction={() => void props.onRefreshAll()}
        />

        <Show
          when={hasAnySurface()}
          fallback={
            <Show
              when={!props.loaded && props.refreshingAll}
              fallback={
                <Show when={!props.error}>
                  <MessagePane
                    icon={<Gauge size={18} strokeWidth={1.85} aria-hidden="true" />}
                    title="No usage data yet"
                    detail="Usage appears automatically once a connected harness reports quota."
                  />
                </Show>
              }
            >
              <LoadingPane label="Loading usage" />
            </Show>
          }
        >
          <Show
            when={!allUsageHidden()}
            fallback={
              <MessagePane
                icon={<EyeOff size={18} strokeWidth={1.85} aria-hidden="true" />}
                title="All usage hidden"
                detail="Edit usage to show hidden harnesses or metrics again."
              >
                <PaneAction
                  onClick={() => {
                    const container = scrollEl?.parentElement ?? scrollEl;
                    props.onEditingChange(true);
                    queueMicrotask(() => {
                      if (!isFocusLost()) return;
                      focusFirstAvailable(
                        [...focusablesInScope(scrollEl), ...focusablesInScope(container)],
                        { reveal: true },
                      );
                    });
                  }}
                >
                  Edit
                </PaneAction>
              </MessagePane>
            }
          >
            <Show when={displayedReports().length > 0}>
              <div
                ref={(el) => {
                  setCardsEl(el);
                  onCleanup(() => {
                    if (untrack(cardsEl) === el) setCardsEl(undefined);
                  });
                }}
                class={styles.cards}
              >
                <Keyed each={displayedReports()} by={(r) => r.id}>
                  {(entry, index) => (
                    <UsageReportCard
                      entry={entry()}
                      index={index()}
                      totalCount={visibleReports().length}
                      sourceCounts={sourceCounts()}
                      alternateAccounts={props.alternateAccounts}
                      parentHarnessByAccountId={props.parentHarnessByAccountId}
                      editing={editingMenu()}
                      canReorder={canReorder()}
                      nowMs={props.nowMs}
                      refreshingAll={props.refreshingAll}
                      refreshingIds={props.refreshingIds}
                      hiddenKeys={props.hiddenKeys}
                      pinnedKeys={props.pinnedKeys}
                      hasAntigravityKey={props.hasAntigravityKey}
                      hasClaudeKey={props.hasClaudeKey}
                      personalClaudeReportId={personalClaudeReportId()}
                      onApiKey={props.onApiKey}
                      onClaudeKey={props.onClaudeKey}
                      dragSourcePhase={dragSourcePhase(entry().id)}
                      onTogglePin={togglePin}
                      onToggleHidden={toggleHidden}
                      onMoveReport={moveReport}
                      onRefreshReport={props.onRefreshReport}
                    />
                  )}
                </Keyed>
                <Show when={dropLine()}>
                  {(line) => (
                    <div
                      class={styles.dropLine}
                      data-reorder-drop-line="true"
                      aria-hidden="true"
                      style={{ transform: `translate3d(0, ${line().indicatorY}px, 0)` }}
                    />
                  )}
                </Show>
              </div>
            </Show>
            <Show when={!editingMenu() && attentionUnresolved().length > 0}>
              <UsageUnresolvedFooter
                items={attentionUnresolved()}
                open={isOpen()}
                parentHarnessByAccountId={props.parentHarnessByAccountId}
                refreshingAll={props.refreshingAll}
                refreshingIds={props.refreshingIds}
                onRefreshReport={props.onRefreshReport}
                onOpenHarness={props.onOpenHarness}
              />
            </Show>
            <Show when={editingMenu() && notReportingUnresolved().length > 0}>
              <UsageNotReportingSection
                items={notReportingUnresolved()}
                hiddenKeys={props.hiddenKeys}
                parentHarnessByAccountId={props.parentHarnessByAccountId}
                onToggleHidden={toggleHidden}
                onOpenHarness={props.onOpenHarness}
              />
            </Show>
          </Show>
        </Show>
      </div>
      <UsageDragGhost
        ghost={dragGhost()}
        onGhostEl={(el) => {
          dragController?.setGhostEl(el);
        }}
      />
      <Show when={props.showClose && canEdit()}>
        <DialogFooter>
          <Button
            size="sm"
            variant="secondary"
            disabled={props.refreshingAll}
            pending={props.refreshSlow}
            onClick={() => void props.onRefreshAll()}
            aria-label="Refresh usage"
          >
            <RefreshCw size={14} strokeWidth={1.85} aria-hidden="true" />
            Refresh
          </Button>
        </DialogFooter>
      </Show>
    </>
  );
}
