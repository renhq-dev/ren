import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, flush, onCleanup, onSettled, Show, untrack } from "solid-js";
import EyeOff from "@lucide/solid/icons/eye-off";
import Gauge from "@lucide/solid/icons/gauge";
import RefreshCw from "@lucide/solid/icons/refresh-cw";
import type { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { createFlipController, FLIP_KEY, rowLeavesScrollport } from "../../lib/motion/flip";
import { t } from "../../lib/i18n/runtime";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { createOpenSnapshot } from "../../lib/interaction/stableOrder";
import { createReactiveListDrag } from "../../lib/motion/listDrag";
import { Keyed } from "../../lib/keyed";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { countUsageReportsBySource } from "../../lib/usage/usageIdentity";
import {
  defaultUsagePins,
  filterHiddenUsageReports,
  findDefaultClaudeUsageReport,
  isUsageKeyHidden,
  orderUsageReports,
  selectUnresolvedUsageReports,
} from "../../lib/usage/usagePrefs";
import {
  filterVisibleUsageReports,
  getEffectiveAvailableReport,
  type UsageReportEntry,
} from "../../lib/usage/usageReconcile";
import { resolveUsageDragGhost } from "../../lib/usage/usageView";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { EditToggle, focusMoved } from "../ui/ReorderControls";
import { ErrorBanner } from "../ui/Notice";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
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

function reorderIdList(
  ids: readonly string[],
  reportId: string,
  toIndex: number,
): readonly string[] {
  const from = ids.indexOf(reportId);
  if (from === -1 || ids.length < 2) return ids;
  const target = Math.max(0, Math.min(ids.length - 1, Math.trunc(toIndex)));
  if (target === from) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(target, 0, reportId);
  return next;
}

export default function UsageMenuView(props: UsageMenuViewProps) {
  const frames = createAnimationFrames();
  let scrollEl: HTMLDivElement | undefined;
  const [cardsEl, setCardsEl] = createSignal<HTMLDivElement>();
  const flip = createFlipController();

  const isOpen = createMemo(() => props.open);
  const snapshotReady = createMemo(() => props.loaded || props.reports.length > 0);
  const freezeOpen = createMemo<boolean>((prev = false) =>
    isOpen() ? prev || snapshotReady() : false,
  );
  const [manualOrder, setManualOrder] = createKeyedSignal(
    freezeOpen,
    () => null as readonly string[] | null,
  );
  const [manualHidden, setManualHidden] = createKeyedSignal(
    freezeOpen,
    () => null as readonly string[] | null,
  );
  const [manualActiveIds, setManualActiveIds] = createKeyedSignal(
    freezeOpen,
    () => null as ReadonlySet<string> | null,
  );

  const liveVisibleReports = createMemo(() =>
    orderUsageReports(filterVisibleUsageReports(props.reports), props.order),
  );
  const liveUnresolvedGroups = createMemo(() =>
    selectUnresolvedUsageReports(props.reports, props.hiddenKeys),
  );
  const openHidden = createOpenSnapshot(() => props.hidden, freezeOpen);
  const effectiveHidden = createMemo(() =>
    freezeOpen() ? (manualHidden() ?? openHidden()) : props.hidden,
  );
  const effectiveHiddenKeys = createMemo(() => new Set(effectiveHidden()));
  const openSnapshot = createOpenSnapshot(() => {
    const visible = liveVisibleReports();
    const active = filterHiddenUsageReports(visible, props.hidden, {
      hasAntigravityKey: props.hasAntigravityKey,
      hasClaudeKey: props.hasClaudeKey,
      accounts: props.alternateAccounts,
      parentHarnessByAccountId: props.parentHarnessByAccountId,
    });
    return {
      visibleIds: visible.map((entry) => entry.id),
      activeIds: new Set(active.map((entry) => entry.id)),
      notReportingIds: liveUnresolvedGroups().notReporting.map((entry) => entry.id),
      attentionAllIds: liveUnresolvedGroups().attentionAll.map((entry) => entry.id),
    };
  }, freezeOpen);

  const liveReportIds = createMemo(() => new Set(props.reports.map((entry) => entry.id)));
  const liveUnresolvedIds = createMemo(
    () => new Set(props.reports.filter((entry) => entry.unresolved).map((entry) => entry.id)),
  );
  const retiredUnresolvedIds = createMemo(() => {
    if (!freezeOpen()) return new Set<string>();
    const live = liveUnresolvedIds();
    return new Set(openSnapshot().notReportingIds.filter((id) => !live.has(id)));
  });

  const trackedEntries = createMemo<{
    active: boolean;
    byId: ReadonlyMap<string, UsageReportEntry>;
    unresolvedById: ReadonlyMap<string, UsageReportEntry>;
  }>((prev = { active: false, byId: new Map(), unresolvedById: new Map() }) => {
    const active = freezeOpen();
    const byId = new Map<string, UsageReportEntry>(active && prev.active ? prev.byId : []);
    const unresolvedById = new Map<string, UsageReportEntry>(
      active && prev.active ? prev.unresolvedById : [],
    );
    for (const entry of props.reports) {
      byId.set(entry.id, entry);
      if (entry.unresolved) unresolvedById.set(entry.id, entry);
    }
    return { active, byId, unresolvedById };
  });
  const recoveredUnresolvedIds = createMemo(() => {
    if (!freezeOpen()) return new Set<string>();
    const retired = retiredUnresolvedIds();
    if (retired.size === 0) return new Set<string>();
    const unresolvedById = trackedEntries().unresolvedById;
    const result = new Set<string>();
    for (const id of retired) {
      const entry = unresolvedById.get(id);
      if (!entry) continue;
      const recovered = props.reports.some(
        (candidate) =>
          !candidate.unresolved &&
          candidate.sourceId === entry.sourceId &&
          (candidate.hostId ?? null) === (entry.hostId ?? null) &&
          getEffectiveAvailableReport(candidate) !== null,
      );
      if (recovered) result.add(id);
    }
    return result;
  });

  const pinnedVisibleIds = createMemo(() => manualOrder() ?? openSnapshot().visibleIds);
  const visibleReports = createMemo<UsageReportEntry[]>(() => {
    if (!freezeOpen()) return liveVisibleReports();
    const byId = trackedEntries().byId;
    const list: UsageReportEntry[] = [];
    for (const id of pinnedVisibleIds()) {
      const entry = byId.get(id);
      if (entry) list.push(entry);
    }
    return list;
  });
  const visibleReportIds = createMemo(() => visibleReports().map((entry) => entry.id));
  const attentionAllUnresolved = createMemo<UsageReportEntry[]>(() => {
    if (!freezeOpen()) return liveUnresolvedGroups().attentionAll;
    const byId = trackedEntries().unresolvedById;
    const list: UsageReportEntry[] = [];
    for (const id of openSnapshot().attentionAllIds) {
      const entry = byId.get(id);
      if (entry) list.push(entry);
    }
    return list;
  });
  const attentionUnresolved = createMemo(() =>
    attentionAllUnresolved().filter((entry) => !isUsageKeyHidden(effectiveHiddenKeys(), entry.id)),
  );
  const notReportingUnresolved = createMemo<UsageReportEntry[]>(() => {
    if (!freezeOpen()) return liveUnresolvedGroups().notReporting;
    const byId = trackedEntries().unresolvedById;
    const list: UsageReportEntry[] = [];
    for (const id of openSnapshot().notReportingIds) {
      const entry = byId.get(id);
      if (entry) list.push(entry);
    }
    return list;
  });
  const defaultPins = createMemo(() =>
    defaultUsagePins(props.reports, {
      hasAntigravityKey: props.hasAntigravityKey,
      hasClaudeKey: props.hasClaudeKey,
      accounts: props.alternateAccounts,
      parentHarnessByAccountId: props.parentHarnessByAccountId,
    }),
  );
  const pinnedActiveIds = createMemo(() =>
    freezeOpen() ? (manualActiveIds() ?? openSnapshot().activeIds) : undefined,
  );
  const activeReports = createMemo(() => {
    const keepIds = pinnedActiveIds();
    const source = keepIds
      ? visibleReports().filter((entry) => keepIds.has(entry.id))
      : visibleReports();
    return filterHiddenUsageReports(source, effectiveHidden(), {
      hasAntigravityKey: props.hasAntigravityKey,
      hasClaudeKey: props.hasClaudeKey,
      accounts: props.alternateAccounts,
      parentHarnessByAccountId: props.parentHarnessByAccountId,
      keepIds,
    });
  });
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
    const beforeReports = visibleReports();
    const currentIds = pinnedVisibleIds();
    const armed = flip.capture(container);
    const nextIds = reorderIdList(currentIds, reportId, toIndex);
    setManualOrder(nextIds);
    props.onReorderReport?.(reportId, toIndex, beforeReports, currentIds);
    flush();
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

  const commitManualHidden = (nextList: readonly string[], changedKey: string) => {
    setManualHidden(nextList);
    if (!freezeOpen()) return;
    const prevIds = pinnedActiveIds();
    const unaffectedKeepIds = prevIds
      ? new Set([...prevIds].filter((id) => id !== changedKey && !changedKey.startsWith(`${id}/`)))
      : undefined;
    const nextActive = filterHiddenUsageReports(visibleReports(), nextList, {
      hasAntigravityKey: props.hasAntigravityKey,
      hasClaudeKey: props.hasClaudeKey,
      accounts: props.alternateAccounts,
      parentHarnessByAccountId: props.parentHarnessByAccountId,
      keepIds: unaffectedKeepIds,
    });
    setManualActiveIds(new Set(nextActive.map((entry) => entry.id)));
  };

  const togglePin = (key: string, rowHidden: boolean, hideKey = key) => {
    const nextPinned = rowHidden ? true : !props.pinnedKeys.has(key);
    if (nextPinned && hideKey) {
      const cur = effectiveHidden() ?? [];
      if (cur.includes(hideKey)) {
        commitManualHidden(
          cur.filter((item) => item !== hideKey),
          hideKey,
        );
      }
    }
    props.onTogglePin(key, defaultPins(), nextPinned, nextPinned ? hideKey : undefined);
  };

  const toggleHidden = (key: string) => {
    flip.cancel();
    const cur = effectiveHidden() ?? [];
    const nextHidden = !cur.includes(key);
    commitManualHidden(nextHidden ? [...cur, key] : cur.filter((item) => item !== key), key);
    props.onToggleHidden(key, nextHidden);
  };

  const refreshReport = (reportId: string) => {
    if (!liveReportIds().has(reportId)) return;
    return props.onRefreshReport(reportId);
  };

  const moveReport = (reportId: string, delta: -1 | 1) => {
    const container = scrollEl;
    const beforeReports = visibleReports();
    const currentIds = pinnedVisibleIds();
    const from = currentIds.indexOf(reportId);
    const target = from + delta;
    const armed = flip.capture(container);
    if (from !== -1 && target >= 0 && target < currentIds.length) {
      setManualOrder(reorderIdList(currentIds, reportId, target));
    }
    props.onMoveReport(reportId, delta, beforeReports, currentIds);
    flush();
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

  onSettled(() => {
    props.onMounted();
  });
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
      data-tooltip={t("sidebar.usage.refresh")}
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
        ref={[
          ownedRef((el) => {
            scrollEl = el;

            const onScroll = () => flip.cancel();
            el.addEventListener("scroll", onScroll, { passive: true });
            return () => {
              el.removeEventListener("scroll", onScroll);
              if (scrollEl === el) scrollEl = undefined;
              flip.cancel();
            };
          }),
          scrollFadeRef(),
        ]}
        class={styles.scroll}
      >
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
                  >
                    <PaneAction
                      disabled={props.refreshingAll}
                      onClick={() => void props.onRefreshAll()}
                    >
                      {t("sidebar.usage.refresh")}
                    </PaneAction>
                  </MessagePane>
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
                ref={ownedRef((el) => {
                  setCardsEl(el);
                  return () => {
                    if (untrack(cardsEl) === el) setCardsEl(undefined);
                  };
                })}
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
                      hiddenKeys={effectiveHiddenKeys()}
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
                      onRefreshReport={refreshReport}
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
                retiredIds={retiredUnresolvedIds()}
                recoveredIds={recoveredUnresolvedIds()}
                parentHarnessByAccountId={props.parentHarnessByAccountId}
                refreshingAll={props.refreshingAll}
                refreshingIds={props.refreshingIds}
                onRefreshReport={refreshReport}
                onOpenHarness={props.onOpenHarness}
              />
            </Show>
            <Show when={editingMenu() && notReportingUnresolved().length > 0}>
              <UsageNotReportingSection
                items={notReportingUnresolved()}
                hiddenKeys={effectiveHiddenKeys()}
                retiredIds={retiredUnresolvedIds()}
                recoveredIds={recoveredUnresolvedIds()}
                parentHarnessByAccountId={props.parentHarnessByAccountId}
                onToggleHidden={toggleHidden}
                onOpenHarness={props.onOpenHarness}
              />
            </Show>
          </Show>
        </Show>

        <ErrorBanner
          message={props.error}
          action={t("sidebar.actions.retry")}
          disabled={props.refreshingAll}
          dismissible
          onAction={() => void props.onRefreshAll()}
        />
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
