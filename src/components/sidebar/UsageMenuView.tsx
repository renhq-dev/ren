import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { Portal } from "solid-js/web";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import Gauge from "lucide-solid/icons/gauge";
import GripVertical from "lucide-solid/icons/grip-vertical";
import Pin from "lucide-solid/icons/pin";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import TimerReset from "lucide-solid/icons/timer-reset";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { HARNESS_KEY_SPECS } from "../../lib/usage/apiKeyFallback";
import type { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { createFlipController, FLIP_KEY, rowLeavesScrollport } from "../../lib/motion/flip";
import {
  createListDragController,
  type ListDragController,
  type ListDragSnapshot,
} from "../../lib/motion/listDrag";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { haptic } from "../../lib/platform/platform";
import {
  countUsageReportsBySource,
  resolveUsageSectionIdentity,
} from "../../lib/usage/usageIdentity";
import {
  defaultUsagePins,
  filterActiveUsageReports,
  findDefaultClaudeUsageReport,
  isAntigravitySource,
  isUsageKeyHidden,
  orderUsageReports,
  resolveUsageMetaRows,
  usageApiKeyKey,
  usageWindowPinKey,
} from "../../lib/usage/usagePrefs";
import {
  filterVisibleUsageWindows,
  formatStaleUpdated,
  formatUsagePlanLabel,
  formatUsageProblem,
  formatUsageReset,
  formatUsageWindowLabel,
  resolveWindowPace,
  resolveWindowRemainingPct,
  type UsagePaceTone,
  type UsageResetLabel,
} from "../../lib/usage/usageFormat";
import {
  filterVisibleUsageReports,
  getEffectiveAvailableReport,
  getReportSuccessTimestamp,
  type UsageReportEntry,
  type UsageReportWindow,
} from "../../lib/usage/usageReconcile";
import { AccountTag } from "../ui/AccountTag";
import { InlineExternalLink } from "../ui/InlineLink";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { focusMoved, ReorderControls } from "../ui/ReorderControls";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import { ApiKeyTag } from "./ApiKeyTag";
import type { UsageMenuProps } from "./UsageMenu";
import { UsageSourceIcon } from "./UsageSourceIcon";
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

const TONE_CLASS: Record<UsagePaceTone, string> = {
  default: "",
  warning: styles.warning,
  danger: styles.danger,
};

function ResetTime(props: { label: UsageResetLabel }) {
  return (
    <span
      class={styles.windowReset}
      role="img"
      aria-label={props.label.label}
      data-tooltip={props.label.tooltip}
    >
      <TimerReset size={11} strokeWidth={2} class={styles.resetIcon} aria-hidden="true" />
      {props.label.compact}
    </span>
  );
}

function WindowTrack(props: { remainingPct: number; timeLeftPct: number | null }) {
  const paceTick = createMemo(() => {
    const pct = props.timeLeftPct;
    return pct !== null && pct > 2 && pct < 98 ? pct : null;
  });
  return (
    <div class={styles.track} aria-hidden="true">
      <div class={styles.fill} style={{ "--fill-inset": `${100 - props.remainingPct}%` }} />
      <Show when={paceTick()}>
        {(pct) => <div class={styles.paceTick} style={{ left: `${pct()}%` }} />}
      </Show>
    </div>
  );
}

function PinToggle(props: { pinned: boolean; label: string; onToggle: () => void }) {
  return (
    <Button
      icon
      size="xs"
      variant="ghost"
      tone={props.pinned ? "accent" : undefined}
      class={styles.pin}
      aria-pressed={props.pinned}
      aria-label={`Pin ${props.label}`}
      data-tooltip={props.pinned ? "Unpin from sidebar" : "Pin to sidebar"}
      onClick={() => {
        haptic("select");
        props.onToggle();
      }}
    >
      <Pin size={13} strokeWidth={1.85} />
    </Button>
  );
}

function HideToggle(props: { hidden: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      class={`${styles.hide} ${props.hidden ? styles.hideActive : ""}`}
      aria-pressed={props.hidden}
      aria-label={props.hidden ? `Show ${props.label}` : `Hide ${props.label}`}
      data-tooltip={props.hidden ? "Show in usage" : "Hide from usage"}
      onClick={() => {
        haptic("select");
        props.onToggle();
      }}
    >
      <Show when={props.hidden} fallback={<Eye size={13} strokeWidth={1.85} />}>
        <EyeOff size={13} strokeWidth={1.85} />
      </Show>
    </button>
  );
}

export default function UsageMenuView(props: UsageMenuViewProps) {
  let scrollEl: HTMLDivElement | undefined;
  const [cardsEl, setCardsEl] = createSignal<HTMLDivElement>();
  let dragController: ListDragController | undefined;
  const flip = createFlipController();
  const [dragState, setDragState] = createSignal<ListDragSnapshot>({ phase: "idle" });
  const visibleReports = createMemo(() =>
    orderUsageReports(filterVisibleUsageReports(props.reports), props.order),
  );
  const visibleReportIds = createMemo(() => visibleReports().map((entry) => entry.id));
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
  const canEdit = createMemo(() => visibleReports().length > 0);
  const editingMenu = createMemo(() => props.editing && canEdit());
  const canDragCards = createMemo(() => isOpen() && editingMenu() && canReorder());
  const displayedReports = createMemo(() => (editingMenu() ? visibleReports() : activeReports()));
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
    return active && active.id === id ? active.phase : undefined;
  };
  const isDragSource = (id: string) => dragSourcePhase(id) !== undefined;
  const dragGhost = createMemo(() => {
    const active = activeDrag();
    if (!active) return null;
    const entry = visibleReports().find((item) => item.id === active.id);
    if (!entry) return null;
    const sectionIdentity = resolveUsageSectionIdentity(
      entry,
      sourceCounts(),
      props.alternateAccounts ?? [],
      props.parentHarnessByAccountId,
    );
    const hostLabel = entry.hostLabel?.trim() || null;
    return {
      rect: active.rect,
      brand: sectionIdentity.brand,
      sourceLabel: sectionIdentity.harnessLabel,
      accountBadge: sectionIdentity.accountBadge,
      hostLabel,
      icon: entry.icon,
      accessibleLabel: [sectionIdentity.harnessLabel, sectionIdentity.accountBadge, hostLabel]
        .filter(Boolean)
        .join(" "),
    };
  });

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
    requestAnimationFrame(() => {
      const ids = visibleReports().map((entry) => entry.id);
      focusMoved(scrollEl, reportId, delta, ids.indexOf(reportId), ids.length);
    });
  };

  const reorderReport = (reportId: string, toIndex: number) => {
    const container = scrollEl;
    const armed = flip.capture(container);
    props.onReorderReport?.(reportId, toIndex, visibleReports());
    if (armed) flip.commit(container);
  };

  onMount(() => props.onMounted());
  onCleanup(() => {
    flip.cancel();
    props.onDragActiveChange?.(false);
  });

  const windowState = (window: () => UsageReportWindow) => {
    const title = createMemo(() => formatUsageWindowLabel(window().label));
    const rawPct = createMemo(() => resolveWindowRemainingPct(window()));
    const reset = createMemo(() => formatUsageReset(window().resetsAt, props.nowMs));
    const pace = createMemo(() => resolveWindowPace(window(), props.nowMs));
    return { title, remainingPct: () => rawPct() ?? 0, reset, pace };
  };

  const renderWindowRow = (
    entry: () => UsageReportEntry,
    sourceLabel: () => string,
    window: () => UsageReportWindow,
  ) => {
    const { title, remainingPct, reset, pace } = windowState(window);
    const pinKey = () => usageWindowPinKey(entry().id, window().id);
    const rowHidden = () => isUsageKeyHidden(props.hiddenKeys, pinKey());

    return (
      <div
        class={`${styles.windowRow} ${TONE_CLASS[pace().tone]} ${editingMenu() && rowHidden() ? styles.rowHidden : ""}`}
      >
        <div class={styles.windowTop}>
          <span class={styles.windowLabel} data-tooltip={title()} data-tooltip-overflow="true">
            {title()}
          </span>
          <Show
            when={editingMenu()}
            fallback={<span class={styles.windowPct}>{`${remainingPct()}%`}</span>}
          >
            <span class={styles.rowActions}>
              <PinToggle
                pinned={props.pinnedKeys.has(pinKey()) && !rowHidden()}
                label={`${sourceLabel()} ${title()}`}
                onToggle={() => togglePin(pinKey(), rowHidden(), pinKey())}
              />
              <HideToggle
                hidden={rowHidden()}
                label={`${sourceLabel()} ${title()}`}
                onToggle={() => toggleHidden(pinKey())}
              />
            </span>
          </Show>
        </div>
        <WindowTrack remainingPct={remainingPct()} timeLeftPct={pace().timeLeftPct} />
        <Show when={pace().runOutLabel || reset()}>
          <div class={styles.windowCaption}>
            <Show when={reset()}>{(label) => <ResetTime label={label()} />}</Show>
            <Show when={pace().runOutLabel}>
              {(label) => (
                <span
                  class={styles.windowStatus}
                  data-tooltip={label()}
                  data-tooltip-overflow="true"
                >
                  {label()}
                </span>
              )}
            </Show>
          </div>
        </Show>
      </div>
    );
  };

  const renderSingleWindowBody = (window: () => UsageReportWindow) => {
    const { title, remainingPct, reset, pace } = windowState(window);

    return (
      <div class={`${styles.windowRow} ${styles.singleWindow} ${TONE_CLASS[pace().tone]}`}>
        <WindowTrack remainingPct={remainingPct()} timeLeftPct={pace().timeLeftPct} />
        <div class={styles.windowCaption}>
          <Show when={reset()}>{(label) => <ResetTime label={label()} />}</Show>
          <span
            class={styles.windowCaptionLabel}
            data-tooltip={title()}
            data-tooltip-overflow="true"
          >
            {title()}
          </span>
          <Show when={pace().runOutLabel}>
            {(label) => (
              <span class={styles.windowStatus} data-tooltip={label()} data-tooltip-overflow="true">
                {label()}
              </span>
            )}
          </Show>
        </div>
      </div>
    );
  };

  const renderSection = (entry: () => UsageReportEntry, index: () => number) => {
    const sectionIdentity = createMemo(() =>
      resolveUsageSectionIdentity(
        entry(),
        sourceCounts(),
        props.alternateAccounts ?? [],
        props.parentHarnessByAccountId,
      ),
    );
    const sourceLabel = () => sectionIdentity().harnessLabel;
    const sourceBrand = () => sectionIdentity().brand;
    const accountBadge = () => sectionIdentity().accountBadge;
    const accountTooltip = () => sectionIdentity().accountTooltip;
    const hostLabel = () => entry().hostLabel?.trim() || null;
    const accessibleLabel = () =>
      [sourceLabel(), accountBadge(), hostLabel()].filter(Boolean).join(" ");
    const available = createMemo(() => getEffectiveAvailableReport(entry()));
    const isSectionRefreshing = () => props.refreshingAll || props.refreshingIds.has(entry().id);
    const refreshSlow = createDelayedPending(() => props.refreshingIds.has(entry().id));
    const visibleWindows = createMemo(() => filterVisibleUsageWindows(available()?.windows ?? []));
    const identity = createMemo(() => formatUsagePlanLabel(available()?.planLabel));
    const staleAge = createMemo(() =>
      formatStaleUpdated(getReportSuccessTimestamp(entry()), props.nowMs),
    );
    const metaRows = createMemo(() => resolveUsageMetaRows(entry().id, available()));
    const apiKeyKey = () => usageApiKeyKey(entry().id);
    const apiKeyHidden = () => isUsageKeyHidden(props.hiddenKeys, apiKeyKey());
    const apiKeyKind = createMemo<ApiKeyHarness | null>(() => {
      if (props.hasAntigravityKey && !entry().hostId && isAntigravitySource(entry()))
        return "antigravity";
      if (props.hasClaudeKey && entry().id === personalClaudeReportId()) return "claude";
      return null;
    });
    const showApiKeyRow = createMemo(
      () => Boolean(apiKeyKind()) && (editingMenu() || !apiKeyHidden()),
    );
    const apiKeyActive = () => (apiKeyKind() === "claude" ? props.onClaudeKey : props.onApiKey);
    const hasEmptyAvailable = () =>
      Boolean(available()) &&
      visibleWindows().length === 0 &&
      metaRows().length === 0 &&
      !showApiKeyRow();
    const unavailableText = createMemo(() => {
      const rep = entry().report;
      return rep.status === "unavailable" ? formatUsageProblem(rep.problem) : null;
    });
    const errorText = createMemo(() => {
      const rep = entry().report;
      return rep.status === "error" ? rep.error : null;
    });
    const sectionHidden = () => isUsageKeyHidden(props.hiddenKeys, entry().id);
    const singleWindow = createMemo(() =>
      !editingMenu() && !sectionHidden() && visibleWindows().length === 1
        ? visibleWindows()[0]
        : null,
    );
    const singleWindowPace = createMemo(() => {
      const win = singleWindow();
      return win ? resolveWindowPace(win, props.nowMs) : null;
    });
    const singleWindowToneClass = () => {
      const pace = singleWindowPace();
      return pace ? TONE_CLASS[pace.tone] : "";
    };
    const headerTooltip = createMemo(() => {
      if (editingMenu()) return undefined;
      const plan = identity();
      const stale = staleAge();
      if (singleWindow()) {
        return plan ?? (stale ? `Updated ${stale}` : undefined);
      }
      return plan && stale ? `Updated ${stale}` : undefined;
    });
    const headerTooltipDetail = createMemo(() => {
      if (editingMenu() || !singleWindow()) return undefined;
      const plan = identity();
      const stale = staleAge();
      return plan && stale ? `Updated ${stale}` : undefined;
    });

    return (
      <section
        class={styles.section}
        data-reorder-item={entry().id}
        data-drag-source={dragSourcePhase(entry().id)}
        data-flip-key={isDragSource(entry().id) ? undefined : entry().id}
      >
        <div
          class={`${styles.cardHeader} ${singleWindowToneClass()} ${editingMenu() && sectionHidden() ? styles.sectionHeaderHidden : ""}`}
          data-reorder-ghost-anchor="true"
          data-tooltip={headerTooltip()}
          data-tooltip-detail={headerTooltipDetail()}
        >
          <Show when={editingMenu() && canReorder()}>
            <span class={styles.dragHandle} data-reorder-handle="true" aria-hidden="true">
              <GripVertical size={14} strokeWidth={1.85} />
            </span>
          </Show>
          <span class={styles.sourceIdentity}>
            <UsageSourceIcon
              brand={sourceBrand()}
              label={accessibleLabel()}
              icon={entry().icon}
              size={15}
              class={styles.triggerBrandIcon}
            />
            <span
              class={styles.sourceName}
              data-tooltip={sourceLabel()}
              data-tooltip-overflow="true"
            >
              {sourceLabel()}
            </span>
            <AccountTag
              class={styles.identityTag}
              label={accountBadge()}
              tooltip={accountTooltip() ?? undefined}
              tone={editingMenu() && sectionHidden() ? "muted" : undefined}
            />
            <AccountTag
              class={`${styles.identityTag} ${styles.hostTag}`}
              label={hostLabel()}
              tone={editingMenu() && sectionHidden() ? "muted" : undefined}
            />
          </span>

          <Show
            when={editingMenu()}
            fallback={
              <Show
                when={singleWindow()}
                fallback={
                  <Show when={identity() || (staleAge() && `Updated ${staleAge()}`)}>
                    {(meta) => <span class={styles.planLabel}>{meta()}</span>}
                  </Show>
                }
              >
                {(win) => (
                  <span
                    class={styles.windowPct}
                  >{`${resolveWindowRemainingPct(win()) ?? 0}%`}</span>
                )}
              </Show>
            }
          >
            <span class={styles.sectionActions}>
              <HideToggle
                hidden={sectionHidden()}
                label={accessibleLabel()}
                onToggle={() => toggleHidden(entry().id)}
              />
              <Show when={canReorder()}>
                <ReorderControls
                  id={entry().id}
                  label={accessibleLabel()}
                  index={index()}
                  count={visibleReports().length}
                  onMove={(delta) => moveReport(entry().id, delta)}
                />
              </Show>
            </span>
          </Show>
        </div>

        <Show when={!sectionHidden()}>
          <Show
            when={singleWindow()}
            fallback={
              <Show when={visibleWindows().length > 0}>
                <div class={styles.windows}>
                  <Keyed each={visibleWindows()} by={(w) => w.id}>
                    {(window) => renderWindowRow(entry, accessibleLabel, window)}
                  </Keyed>
                </div>
              </Show>
            }
          >
            {(win) => renderSingleWindowBody(win)}
          </Show>

          <Show when={metaRows().length > 0 || showApiKeyRow()}>
            <div class={styles.metaList}>
              <Keyed each={metaRows()} by={(row) => row.id}>
                {(row) => {
                  const hideKey = () => row().hideKey;
                  const pinKey = () => row().pinKey;
                  const rowHidden = () => {
                    const key = hideKey();
                    return key ? isUsageKeyHidden(props.hiddenKeys, key) : false;
                  };
                  return (
                    <div
                      class={`${styles.metaRow} ${row().kind === "detail" ? styles.detailRow : ""} ${editingMenu() && rowHidden() ? styles.rowHidden : ""}`}
                    >
                      <span class={styles.metaKey}>{row().label}</span>
                      <Show
                        when={editingMenu() && hideKey()}
                        fallback={<span class={styles.metaVal}>{row().value}</span>}
                      >
                        {(key) => (
                          <span class={styles.rowActions}>
                            <Show when={pinKey()}>
                              {(pKey) => (
                                <PinToggle
                                  pinned={props.pinnedKeys.has(pKey()) && !rowHidden()}
                                  label={`${accessibleLabel()} ${row().label}`}
                                  onToggle={() => togglePin(pKey(), rowHidden(), key())}
                                />
                              )}
                            </Show>
                            <HideToggle
                              hidden={rowHidden()}
                              label={`${accessibleLabel()} ${row().label}`}
                              onToggle={() => toggleHidden(key())}
                            />
                          </span>
                        )}
                      </Show>
                    </div>
                  );
                }}
              </Keyed>
              <Show when={showApiKeyRow()}>
                <div
                  class={`${styles.metaRow} ${editingMenu() && apiKeyHidden() ? styles.rowHidden : ""}`}
                  data-usage-api-key={apiKeyActive() ? "on" : "off"}
                >
                  <span class={`${styles.apiKey} ${apiKeyActive() ? styles.apiKeyActive : ""}`}>
                    API key
                    <ApiKeyTag active={apiKeyActive()} muted={editingMenu() && apiKeyHidden()} />
                  </span>
                  <Show
                    when={editingMenu()}
                    fallback={
                      <InlineExternalLink
                        href={HARNESS_KEY_SPECS[apiKeyKind()!].spendUrl}
                        tone="muted"
                      >
                        Spend
                      </InlineExternalLink>
                    }
                  >
                    <span class={styles.rowActions}>
                      <Show when={apiKeyActive()}>
                        <PinToggle
                          pinned={props.pinnedKeys.has(apiKeyKey()) && !apiKeyHidden()}
                          label={`${accessibleLabel()} API key`}
                          onToggle={() => togglePin(apiKeyKey(), apiKeyHidden(), apiKeyKey())}
                        />
                      </Show>
                      <HideToggle
                        hidden={apiKeyHidden()}
                        label={`${accessibleLabel()} API key`}
                        onToggle={() => toggleHidden(apiKeyKey())}
                      />
                    </span>
                  </Show>
                </div>
              </Show>
            </div>
          </Show>

          <Show when={hasEmptyAvailable()}>
            <div class={styles.stateRow}>
              <span class={styles.stateNote}>No active limits</span>
            </div>
          </Show>

          <Show when={entry().report.status === "not_fetched"}>
            <div class={styles.stateRow}>
              <span class={styles.stateNote}>Not fetched yet</span>
              <Button
                size="xs"
                variant="secondary"
                disabled={isSectionRefreshing()}
                pending={refreshSlow()}
                onClick={() => void props.onRefreshReport(entry().id)}
              >
                Refresh
              </Button>
            </div>
          </Show>

          <Show when={unavailableText()}>
            {(text) => (
              <div class={styles.stateRow}>
                <span class={styles.stateNote}>{text()}</span>
              </div>
            )}
          </Show>

          <ErrorBanner
            message={errorText()}
            action="Retry"
            disabled={isSectionRefreshing()}
            dismissible
            onAction={() => void props.onRefreshReport(entry().id)}
          />

          <Show when={entry().refreshDeferred}>
            {(deferred) => (
              <div class={styles.stateRow}>
                <span class={styles.stateNote}>{deferred().reason}</span>
              </div>
            )}
          </Show>
        </Show>
      </section>
    );
  };

  const editButton = () => (
    <Button
      size="xs"
      variant="ghost"
      tone={editingMenu() ? "accent" : undefined}
      class={styles.editBtn}
      onClick={() => props.onEditingChange(!props.editing)}
    >
      {editingMenu() ? "Done" : "Edit"}
    </Button>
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
          when={visibleReports().length > 0}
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
            when={displayedReports().length > 0}
            fallback={
              <MessagePane
                icon={<EyeOff size={18} strokeWidth={1.85} aria-hidden="true" />}
                title="All usage hidden"
                detail="Edit usage to show hidden harnesses or metrics again."
              >
                <PaneAction onClick={() => props.onEditingChange(true)}>Edit</PaneAction>
              </MessagePane>
            }
          >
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
                {renderSection}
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
        </Show>
      </div>
      <Show when={dragGhost()}>
        {(ghost) => (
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
                width: `${ghost().rect.width}px`,
                height: `${ghost().rect.height}px`,
              }}
            >
              <span class={styles.ghostGrip} aria-hidden="true">
                <GripVertical size={14} strokeWidth={1.85} />
              </span>
              <span class={styles.sourceIdentity}>
                <UsageSourceIcon
                  brand={ghost().brand}
                  label={ghost().accessibleLabel}
                  icon={ghost().icon}
                  size={15}
                  class={styles.triggerBrandIcon}
                />
                <span class={styles.sourceName}>{ghost().sourceLabel}</span>
                <AccountTag class={styles.identityTag} label={ghost().accountBadge} />
                <AccountTag
                  class={`${styles.identityTag} ${styles.hostTag}`}
                  label={ghost().hostLabel}
                />
              </span>
            </div>
          </Portal>
        )}
      </Show>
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
