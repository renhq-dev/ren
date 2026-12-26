import { createMemo, createSignal, onCleanup, onMount, Show, untrack } from "solid-js";
import EyeOff from "lucide-solid/icons/eye-off";
import Gauge from "lucide-solid/icons/gauge";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import type { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { createFlipController, FLIP_KEY, rowLeavesScrollport } from "../../lib/motion/flip";
import { t } from "../../lib/i18n/runtime";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { bindObserver } from "../../lib/interaction/reactive";
import { createReactiveListDrag } from "../../lib/motion/listDrag";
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
  const flip = createFlipController();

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
  const reorderReport = (reportId: string, toIndex: number) => {
    const container = scrollEl;
    const armed = flip.capture(container);
    props.onReorderReport?.(reportId, toIndex, visibleReports());
    if (armed) flip.commit(container);
  };

  bindObserver(
    () => !isOpen(),
    () => flip.cancel(),
  );
  const drag = createReactiveListDrag({
    listEl: cardsEl,
    enabled: canDragCards,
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
    onDrop: reorderReport,
    onDragActiveChange: (active) => props.onDragActiveChange?.(active),
  });
  const dropLine = drag.dropLine;
  const dragSourcePhase = drag.dragSourcePhase;
  const dragGhost = createMemo(() =>
    resolveUsageDragGhost(
      drag.activeDrag(),
      visibleReports(),
      sourceCounts(),
      props.alternateAccounts ?? [],
      props.parentHarnessByAccountId,
    ),
  );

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
      aria-label={t("sidebar.usage.refreshAria")}
      data-tooltip={t("sidebar.usage.refreshAria")}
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
            <span class={styles.title}>{t("sidebar.usage.title")}</span>
            <div class={styles.headerActions}>
              <Show when={canEdit()}>{editButton()}</Show>
              {refreshIconButton()}
            </div>
          </div>
        }
      >
        <DialogHeader
          title={t("sidebar.usage.title")}
          action={canEdit() ? editButton() : refreshIconButton()}
          closeLabel={t("sidebar.usage.close")}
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
          action={t("sidebar.actions.retry")}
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
                    title={t("sidebar.usage.emptyTitle")}
                    detail={t("sidebar.usage.emptyDetail")}
                  />
                </Show>
              }
            >
              <LoadingPane label={t("sidebar.usage.loading")} />
            </Show>
          }
        >
          <Show
            when={!allUsageHidden()}
            fallback={
              <MessagePane
                icon={<EyeOff size={18} strokeWidth={1.85} aria-hidden="true" />}
                title={t("sidebar.usage.allHiddenTitle")}
                detail={t("sidebar.usage.allHiddenDetail")}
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
                  {t("sidebar.usage.edit")}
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
          drag.setGhostEl(el);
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
            aria-label={t("sidebar.usage.refreshAria")}
          >
            <RefreshCw size={14} strokeWidth={1.85} aria-hidden="true" />
            {t("sidebar.usage.refresh")}
          </Button>
        </DialogFooter>
      </Show>
    </>
  );
}
