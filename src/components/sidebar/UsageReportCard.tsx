import { ownedRef } from "../../lib/ownedRef";
import { createMemo, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import CircleExclamationPoint from "@lucide/solid/icons/circle-exclamation-point";
import GripVertical from "@lucide/solid/icons/grip-vertical";
import TimerReset from "@lucide/solid/icons/timer-reset";
import TriangleExclamationPoint from "@lucide/solid/icons/triangle-exclamation-point";
import { asHostId } from "../../lib/daemon/hostRef";
import { HARNESS_KEY_SPECS } from "../../lib/usage/apiKeyFallback";
import { i18n, t } from "../../lib/i18n/runtime";
import type { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import {
  formatStaleUpdated,
  formatUsageProblem,
  formatUsageReset,
  type UsageResetLabel,
} from "../../lib/usage/usageDetailFormat";
import {
  filterVisibleUsageWindows,
  formatUsagePlanLabel,
  formatUsageWindowLabel,
  resolveWindowPace,
  resolveWindowRemainingPct,
  type UsagePaceTone,
} from "../../lib/usage/usageFormat";
import { resolveUsageSectionIdentity } from "../../lib/usage/usageIdentity";
import {
  isUsageKeyHidden,
  resolveUsageMetaRows,
  usageApiKeyKey,
  usageWindowPinKey,
} from "../../lib/usage/usagePrefs";
import {
  getEffectiveAvailableReport,
  getReportSuccessTimestamp,
  type UsageReportEntry,
  type UsageReportWindow,
} from "../../lib/usage/usageReconcile";
import {
  formatUsageAccessibleLabel,
  resolveUsageApiKeyKind,
  type UsageDragGhostModel,
} from "../../lib/usage/usageView";
import { AccountTag, HostTag } from "../shared/EntityTags";
import { Button } from "../ui/Button";
import { InlineExternalLink } from "../ui/InlineLink";
import { ReorderControls } from "../ui/ReorderControls";
import { ErrorBanner } from "../ui/Notice";
import { ApiKeyTag } from "./ApiKeyTag";
import { UsageHideToggle, UsagePinToggle } from "./UsageMenuControls";
import { UsageSourceIcon } from "./UsageSourceIcon";
import styles from "./UsageMenu.module.css";

const formatPercent = (pct: number) =>
  i18n().format.number(pct / 100, { style: "percent", maximumFractionDigits: 0 });

const TONE_CLASS: Record<UsagePaceTone, string> = {
  default: "",
  warning: styles.warning ?? "",
  danger: styles.danger ?? "",
};

function ResetTime(props: { label: UsageResetLabel }) {
  return (
    <time
      class={styles.windowReset}
      tabindex={0}
      datetime={props.label.datetime}
      aria-label={props.label.label}
      data-tooltip={props.label.tooltip}
      data-tooltip-detail={props.label.detail}
    >
      <TimerReset size={11} strokeWidth={2} class={styles.resetIcon ?? ""} aria-hidden="true" />
      {props.label.compact}
    </time>
  );
}

function WindowTrack(props: { label: string; remainingPct: number; timeLeftPct: number | null }) {
  const paceTick = createMemo(() => {
    const pct = props.timeLeftPct;
    if (pct === null || !Number.isFinite(pct)) return null;
    return { pct: Math.max(0, Math.min(100, pct)) };
  });
  return (
    <div
      class={styles.track}
      role="meter"
      aria-label={props.label}
      aria-valuenow={props.remainingPct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        class={styles.fill}
        style={{ "--fill-scale": String(Math.max(0, Math.min(1, props.remainingPct / 100))) }}
      />
      <Show when={paceTick()}>
        {(tick) => (
          <div
            class={styles.paceTick}
            data-pace-caret="true"
            style={{ "--pace-left": `${tick().pct}%` }}
          />
        )}
      </Show>
    </div>
  );
}

function UsageToneIcon(props: { tone: "default" | "warning" | "danger"; hidden: boolean }) {
  return (
    <>
      <Show when={!props.hidden && props.tone === "warning"}>
        <TriangleExclamationPoint
          size={12}
          strokeWidth={2}
          class={styles.windowToneIcon ?? ""}
          aria-hidden="true"
        />
      </Show>
      <Show when={!props.hidden && props.tone === "danger"}>
        <CircleExclamationPoint
          size={12}
          strokeWidth={2}
          class={styles.windowToneIcon ?? ""}
          aria-hidden="true"
        />
      </Show>
    </>
  );
}

function UsageWindowRow(props: {
  entryId: string;
  sourceLabel: string;
  window: UsageReportWindow;
  nowMs: number;
  editing: boolean;
  hiddenKeys: ReadonlySet<string>;
  pinnedKeys: ReadonlySet<string>;
  onTogglePin: (key: string, rowHidden: boolean, hideKey?: string) => void;
  onToggleHidden: (key: string) => void;
}) {
  const title = createMemo(() => formatUsageWindowLabel(props.window.label));
  const remainingPct = createMemo(() => resolveWindowRemainingPct(props.window) ?? 0);
  const reset = createMemo(() => formatUsageReset(props.window.resetsAt, props.nowMs));
  const pace = createMemo(() => resolveWindowPace(props.window, props.nowMs));
  const pinKey = createMemo(() => usageWindowPinKey(props.entryId, props.window.id));
  const rowHidden = createMemo(() => isUsageKeyHidden(props.hiddenKeys, pinKey()));
  const onTogglePin = createMemo(() => props.onTogglePin);
  const onToggleHidden = createMemo(() => props.onToggleHidden);

  return (
    <div
      class={`${styles.windowRow} ${TONE_CLASS[pace().tone]} ${props.editing && rowHidden() ? styles.rowHidden : ""}`}
    >
      <div class={styles.windowTop}>
        <span class={styles.windowLabel} data-tooltip={title()} data-tooltip-overflow="true">
          {title()}
        </span>
        <Show
          when={props.editing}
          fallback={
            <span class={styles.windowPct}>
              <UsageToneIcon tone={pace().tone} hidden={Boolean(pace().runOutLabel)} />
              {formatPercent(remainingPct())}
            </span>
          }
        >
          <span class={styles.rowActions}>
            <UsagePinToggle
              pinned={props.pinnedKeys.has(pinKey()) && !rowHidden()}
              label={t("sidebar.usage.itemLabel", { source: props.sourceLabel, item: title() })}
              onToggle={() => onTogglePin()(pinKey(), rowHidden(), pinKey())}
            />
            <UsageHideToggle
              hidden={rowHidden()}
              label={t("sidebar.usage.itemLabel", { source: props.sourceLabel, item: title() })}
              onToggle={() => onToggleHidden()(pinKey())}
            />
          </span>
        </Show>
      </div>
      <WindowTrack label={title()} remainingPct={remainingPct()} timeLeftPct={pace().timeLeftPct} />
      <Show when={pace().runOutLabel || reset()}>
        <div class={styles.windowCaption}>
          <Show when={reset()}>{(label) => <ResetTime label={label()} />}</Show>
          <Show when={pace().runOutLabel}>
            {(label) => (
              <span class={styles.windowStatus} data-tooltip={label()} data-tooltip-overflow="true">
                {label()}
              </span>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

function UsageSingleWindowBody(props: { window: UsageReportWindow; nowMs: number }) {
  const title = createMemo(() => formatUsageWindowLabel(props.window.label));
  const remainingPct = createMemo(() => resolveWindowRemainingPct(props.window) ?? 0);
  const reset = createMemo(() => formatUsageReset(props.window.resetsAt, props.nowMs));
  const pace = createMemo(() => resolveWindowPace(props.window, props.nowMs));

  return (
    <div class={`${styles.windowRow} ${styles.singleWindow} ${TONE_CLASS[pace().tone]}`}>
      <WindowTrack label={title()} remainingPct={remainingPct()} timeLeftPct={pace().timeLeftPct} />
      <div class={styles.windowCaption}>
        <Show when={reset()}>{(label) => <ResetTime label={label()} />}</Show>
        <span class={styles.windowCaptionLabel} data-tooltip={title()} data-tooltip-overflow="true">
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
}

export interface UsageReportCardProps {
  entry: UsageReportEntry;
  index: number;
  totalCount: number;
  sourceCounts: ReadonlyMap<string, number>;
  alternateAccounts?: readonly AlternateAccount[] | undefined;
  parentHarnessByAccountId: ReturnType<typeof buildParentHarnessByAccountId>;
  editing: boolean;
  canReorder: boolean;
  nowMs: number;
  refreshingAll: boolean;
  refreshingIds: ReadonlySet<string>;
  hiddenKeys: ReadonlySet<string>;
  pinnedKeys: ReadonlySet<string>;
  hasAntigravityKey: boolean;
  hasClaudeKey: boolean;
  personalClaudeReportId: string | null;
  onApiKey: boolean;
  onClaudeKey: boolean;
  dragSourcePhase: "dragging" | "settling" | undefined;
  onTogglePin: (key: string, rowHidden: boolean, hideKey?: string) => void;
  onToggleHidden: (key: string) => void;
  onMoveReport: (reportId: string, delta: -1 | 1) => void;
  onRefreshReport: (reportId: string) => void | Promise<void>;
}

export function UsageReportCard(props: UsageReportCardProps) {
  const entryId = createMemo(() => props.entry.id);
  const onTogglePin = createMemo(() => props.onTogglePin);
  const onToggleHidden = createMemo(() => props.onToggleHidden);
  const onMoveReport = createMemo(() => props.onMoveReport);
  const onRefreshReport = createMemo(() => props.onRefreshReport);
  const sectionIdentity = createMemo(() =>
    resolveUsageSectionIdentity(
      props.entry,
      props.sourceCounts,
      props.alternateAccounts ?? [],
      props.parentHarnessByAccountId,
    ),
  );
  const sourceLabel = createMemo(() => sectionIdentity().harnessLabel);
  const sourceBrand = createMemo(() => sectionIdentity().brand);
  const accountBadge = createMemo(() => sectionIdentity().accountBadge);
  const accountTooltip = createMemo(() => sectionIdentity().accountTooltip);
  const hostLabel = createMemo(() => props.entry.hostLabel?.trim() || null);
  const accessibleLabel = createMemo(() =>
    formatUsageAccessibleLabel(sourceLabel(), accountBadge(), hostLabel()),
  );
  const available = createMemo(() => getEffectiveAvailableReport(props.entry));
  const isSectionRefreshing = createMemo(
    () => props.refreshingAll || props.refreshingIds.has(entryId()),
  );
  const refreshSlow = createDelayedPending(() => props.refreshingIds.has(entryId()));
  const visibleWindows = createMemo(() => filterVisibleUsageWindows(available()?.windows ?? []));
  const identity = createMemo(() => formatUsagePlanLabel(available()?.planLabel));
  const staleAge = createMemo(() =>
    formatStaleUpdated(getReportSuccessTimestamp(props.entry), props.nowMs),
  );
  const metaRows = createMemo(() => resolveUsageMetaRows(entryId(), available()));
  const apiKeyKey = createMemo(() => usageApiKeyKey(entryId()));
  const apiKeyHidden = createMemo(() => isUsageKeyHidden(props.hiddenKeys, apiKeyKey()));
  const apiKeyKind = createMemo(() =>
    resolveUsageApiKeyKind(props.entry, {
      hasAntigravityKey: props.hasAntigravityKey,
      hasClaudeKey: props.hasClaudeKey,
      personalClaudeReportId: props.personalClaudeReportId,
    }),
  );
  const showApiKeyRow = createMemo(
    () => Boolean(apiKeyKind()) && (props.editing || !apiKeyHidden()),
  );
  const apiKeyActive = createMemo(() =>
    apiKeyKind() === "claude" ? props.onClaudeKey : props.onApiKey,
  );
  const hasEmptyAvailable = createMemo(
    () =>
      Boolean(available()) &&
      visibleWindows().length === 0 &&
      metaRows().length === 0 &&
      !showApiKeyRow(),
  );
  const unavailableText = createMemo(() => {
    const rep = props.entry.report;
    return rep.status === "unavailable" ? formatUsageProblem(rep.problem) : null;
  });
  const errorText = createMemo(() => {
    const rep = props.entry.report;
    return rep.status === "error" ? rep.error : null;
  });
  const sectionHidden = createMemo(() => isUsageKeyHidden(props.hiddenKeys, entryId()));
  const singleWindow = createMemo(() =>
    !props.editing && !sectionHidden() && visibleWindows().length === 1
      ? visibleWindows()[0]
      : null,
  );
  const singleWindowPace = createMemo(() => {
    const win = singleWindow();
    return win ? resolveWindowPace(win, props.nowMs) : null;
  });
  const singleWindowToneClass = createMemo(() => {
    const pace = singleWindowPace();
    return pace ? TONE_CLASS[pace.tone] : "";
  });
  const headerMutedTone = createMemo(() =>
    props.editing && sectionHidden() ? ("muted" as const) : undefined,
  );
  const isDragSource = createMemo(() => props.dragSourcePhase !== undefined);

  return (
    <section
      class={styles.section}
      data-reorder-item={entryId()}
      data-drag-source={props.dragSourcePhase}
      data-flip-key={isDragSource() ? undefined : entryId()}
    >
      <div
        class={`${styles.cardHeader} ${singleWindowToneClass()} ${props.editing && sectionHidden() ? styles.sectionHeaderHidden : ""}`}
        data-reorder-ghost-anchor="true"
      >
        <Show when={props.editing && props.canReorder}>
          <span
            class={styles.dragHandle}
            data-reorder-handle="true"
            data-gesture-ignore="true"
            aria-hidden="true"
          >
            <GripVertical size={14} strokeWidth={1.85} />
          </span>
        </Show>
        <span class={styles.sourceIdentity}>
          <UsageSourceIcon
            brand={sourceBrand()}
            label={accessibleLabel()}
            icon={props.entry.icon}
            size={15}
            class={styles.triggerBrandIcon}
          />
          <span class={styles.sourceName} data-tooltip={sourceLabel()} data-tooltip-overflow="true">
            {sourceLabel()}
          </span>
          <AccountTag
            class={styles.identityTag}
            label={accountBadge()}
            tooltip={accountTooltip() ?? undefined}
            tone={headerMutedTone()}
          />
          <HostTag
            hostId={props.entry.hostId ? asHostId(props.entry.hostId) : undefined}
            class={styles.identityTag}
            label={hostLabel()}
            muted={headerMutedTone() === "muted"}
          />
        </span>

        <Show
          when={props.editing}
          fallback={
            <>
              <Show when={identity()}>
                {(meta) => (
                  <span class={styles.planLabel} data-tooltip={meta()} data-tooltip-overflow="true">
                    {meta()}
                  </span>
                )}
              </Show>
              <Show when={singleWindow()}>
                {(win) => (
                  <span class={styles.windowPct}>
                    <UsageToneIcon
                      tone={singleWindowPace()?.tone ?? "default"}
                      hidden={Boolean(singleWindowPace()?.runOutLabel)}
                    />
                    {formatPercent(resolveWindowRemainingPct(win()) ?? 0)}
                  </span>
                )}
              </Show>
            </>
          }
        >
          <span class={styles.sectionActions}>
            <UsageHideToggle
              hidden={sectionHidden()}
              label={accessibleLabel()}
              onToggle={() => onToggleHidden()(entryId())}
            />
            <Show when={props.canReorder}>
              <ReorderControls
                id={entryId()}
                label={accessibleLabel()}
                index={props.index}
                count={props.totalCount}
                onMove={(delta) => onMoveReport()(entryId(), delta)}
              />
            </Show>
          </span>
        </Show>
      </div>

      <Show when={!sectionHidden()}>
        <Show when={!props.editing && staleAge()}>
          {(age) => (
            <span class={styles.stateRow}>{t("sidebar.usage.updatedAge", { age: age() })}</span>
          )}
        </Show>
        <Show
          when={singleWindow()}
          fallback={
            <Show when={visibleWindows().length > 0}>
              <div class={styles.windows}>
                <Keyed each={visibleWindows()} by={(w) => w.id}>
                  {(window) => (
                    <UsageWindowRow
                      entryId={entryId()}
                      sourceLabel={accessibleLabel()}
                      window={window()}
                      nowMs={props.nowMs}
                      editing={props.editing}
                      hiddenKeys={props.hiddenKeys}
                      pinnedKeys={props.pinnedKeys}
                      onTogglePin={props.onTogglePin}
                      onToggleHidden={props.onToggleHidden}
                    />
                  )}
                </Keyed>
              </div>
            </Show>
          }
        >
          {(win) => <UsageSingleWindowBody window={win()} nowMs={props.nowMs} />}
        </Show>

        <Show when={metaRows().length > 0 || showApiKeyRow()}>
          <div class={styles.metaList}>
            <Keyed each={metaRows()} by={(row) => row.id}>
              {(row) => {
                const hideKey = createMemo(() => row().hideKey);
                const pinKey = createMemo(() => row().pinKey);
                const rowHidden = createMemo(() => {
                  const key = hideKey();
                  return key ? isUsageKeyHidden(props.hiddenKeys, key) : false;
                });
                return (
                  <div
                    class={`${styles.metaRow} ${row().kind === "detail" ? styles.detailRow : ""} ${props.editing && rowHidden() ? styles.rowHidden : ""}`}
                  >
                    <span class={styles.metaKey}>{row().label}</span>
                    <Show
                      when={props.editing && hideKey()}
                      fallback={<span class={styles.metaVal}>{row().value}</span>}
                    >
                      {(key) => (
                        <span class={styles.rowActions}>
                          <Show when={pinKey()}>
                            {(pKey) => (
                              <UsagePinToggle
                                pinned={props.pinnedKeys.has(pKey()) && !rowHidden()}
                                label={t("sidebar.usage.itemLabel", {
                                  source: accessibleLabel(),
                                  item: row().label,
                                })}
                                onToggle={() => onTogglePin()(pKey(), rowHidden(), key())}
                              />
                            )}
                          </Show>
                          <UsageHideToggle
                            hidden={rowHidden()}
                            label={t("sidebar.usage.itemLabel", {
                              source: accessibleLabel(),
                              item: row().label,
                            })}
                            onToggle={() => onToggleHidden()(key())}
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
                class={`${styles.metaRow} ${props.editing && apiKeyHidden() ? styles.rowHidden : ""}`}
                data-usage-api-key={apiKeyActive() ? "on" : "off"}
              >
                <span class={`${styles.apiKey} ${apiKeyActive() ? styles.apiKeyActive : ""}`}>
                  {t("sidebar.usage.apiKey")}
                  <ApiKeyTag active={apiKeyActive()} muted={props.editing && apiKeyHidden()} />
                </span>
                <Show
                  when={props.editing}
                  fallback={
                    <Show when={apiKeyKind()}>
                      {(kind) => (
                        <InlineExternalLink href={HARNESS_KEY_SPECS[kind()].spendUrl} muted>
                          {t("sidebar.usage.spend")}
                        </InlineExternalLink>
                      )}
                    </Show>
                  }
                >
                  <span class={styles.rowActions}>
                    <Show when={apiKeyActive()}>
                      <UsagePinToggle
                        pinned={props.pinnedKeys.has(apiKeyKey()) && !apiKeyHidden()}
                        label={t("sidebar.usage.itemLabel", {
                          source: accessibleLabel(),
                          item: t("sidebar.usage.apiKey"),
                        })}
                        onToggle={() => onTogglePin()(apiKeyKey(), apiKeyHidden(), apiKeyKey())}
                      />
                    </Show>
                    <UsageHideToggle
                      hidden={apiKeyHidden()}
                      label={t("sidebar.usage.itemLabel", {
                        source: accessibleLabel(),
                        item: t("sidebar.usage.apiKey"),
                      })}
                      onToggle={() => onToggleHidden()(apiKeyKey())}
                    />
                  </span>
                </Show>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={hasEmptyAvailable()}>
          <div class={styles.stateRow}>
            <span class={styles.stateNote}>{t("sidebar.usage.noActiveLimits")}</span>
          </div>
        </Show>

        <Show when={props.entry.report.status === "not_fetched"}>
          <div class={styles.stateRow}>
            <span class={styles.stateNote}>{t("sidebar.usage.notFetched")}</span>
            <Button
              size="sm"
              variant="secondary"
              disabled={isSectionRefreshing()}
              pending={refreshSlow()}
              onClick={() => void onRefreshReport()(entryId())}
            >
              {t("sidebar.usage.refresh")}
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
          action={t("sidebar.actions.retry")}
          disabled={isSectionRefreshing()}
          dismissible
          onAction={() => void onRefreshReport()(entryId())}
        />

        <Show when={props.entry.refreshDeferred}>
          {(deferred) => (
            <div class={styles.stateRow}>
              <span class={styles.stateNote}>{deferred().reason}</span>
            </div>
          )}
        </Show>
      </Show>
    </section>
  );
}

export function UsageDragGhost(props: {
  ghost: UsageDragGhostModel | null;
  onGhostEl: (el: HTMLElement | undefined) => void;
}) {
  const onGhostEl = createMemo(() => props.onGhostEl);
  return (
    <Show when={props.ghost}>
      {(ghost) => (
        <Portal>
          <div
            ref={ownedRef((el) => {
              onGhostEl()(el);
              return () => onGhostEl()(undefined);
            })}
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
              <HostTag
                hostId={ghost().hostId ?? undefined}
                class={styles.identityTag}
                label={ghost().hostLabel}
              />
            </span>
          </div>
        </Portal>
      )}
    </Show>
  );
}
