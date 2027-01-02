import { createMemo, createSignal, createUniqueId, Show } from "solid-js";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import { asHostId } from "../../lib/daemon/hostRef";
import type { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import {
  formatUsageUnresolvedCountLabel,
  formatUsageUnresolvedSubtitle,
} from "../../lib/usage/usageDetailFormat";
import { isUsageKeyHidden } from "../../lib/usage/usagePrefs";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import {
  resolveUnresolvedUsageIdentity,
  type UnresolvedUsageIdentity,
} from "../../lib/usage/usageView";
import { AccountTag, HostTag } from "../shared/EntityTags";
import { StatusDot } from "../ui/StatusDot";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { SectionHeader } from "../ui/SectionHeader";
import { UsageHideToggle } from "./UsageMenuControls";
import { UsageSourceIcon } from "./UsageSourceIcon";
import styles from "./UsageMenu.module.css";

function UnresolvedDetailBlock(props: {
  entry: UsageReportEntry;
  identity: UnresolvedUsageIdentity;
  showHeader?: boolean | undefined;
  retired?: boolean | undefined;
  recovered?: boolean | undefined;
  refreshingAll: boolean;
  refreshingIds: ReadonlySet<string>;
  onRefreshReport: (reportId: string) => void | Promise<void>;
  onOpenHarness?:
    | ((harnessId: string, opener: HTMLElement | null, hostId?: string | null) => void)
    | undefined;
}) {
  const entryId = createMemo(() => props.entry.id);
  const harnessId = createMemo(() => props.identity.harnessId);
  const hostId = createMemo(() => props.entry.hostId ?? null);
  const onOpenHarness = createMemo(() => props.onOpenHarness);
  const onRefreshReport = createMemo(() => props.onRefreshReport);
  const isEntryRefreshing = createMemo(
    () => props.refreshingAll || props.refreshingIds.has(entryId()),
  );
  const retrySlow = createDelayedPending(() => props.refreshingIds.has(entryId()));
  const unresolved = createMemo(() => props.entry.unresolved);
  const retired = () => Boolean(props.retired);
  const recovered = () => Boolean(props.recovered);

  return (
    <Show when={unresolved()}>
      {(info) => (
        <div class={styles.unresolvedDetailBlock} data-recovered={recovered() ? "true" : undefined}>
          <Show when={props.showHeader}>
            <div class={styles.unresolvedItemHeader}>
              <UsageSourceIcon
                brand={props.identity.brand}
                label={props.identity.accessibleLabel}
                icon={props.entry.icon}
                size={14}
                class={styles.unresolvedIcon}
              />
              <span class={styles.unresolvedName}>{props.identity.harnessLabel}</span>
              <AccountTag class={styles.identityTag} label={props.identity.accountBadge} />
              <HostTag
                hostId={props.entry.hostId ? asHostId(props.entry.hostId) : undefined}
                class={styles.identityTag}
                label={props.identity.hostLabel}
              />
            </div>
          </Show>
          <Show
            when={!retired()}
            fallback={
              <p class={styles.unresolvedDetail}>
                {recovered()
                  ? t("locations.harnesses.status.ready")
                  : t("sidebar.usage.notReporting")}
              </p>
            }
          >
            <div class={styles.unresolvedTitle}>{info().title}</div>
            <p class={styles.unresolvedDetail}>{info().detail}</p>
          </Show>
          <div class={styles.unresolvedActions}>
            <Button
              size="sm"
              variant="secondary"
              onClick={(e) => onOpenHarness()?.(harnessId(), e.currentTarget, hostId())}
            >
              {t("sidebar.usage.openHarness")}
              <ArrowUpRight size={13} strokeWidth={1.85} aria-hidden="true" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={isEntryRefreshing() || retired()}
              pending={!retired() && retrySlow()}
              onClick={() => {
                if (!retired()) void onRefreshReport()(entryId());
              }}
            >
              {t("sidebar.actions.retry")}
            </Button>
          </div>
        </div>
      )}
    </Show>
  );
}

export function UsageUnresolvedFooter(props: {
  items: readonly UsageReportEntry[];
  open: boolean;
  retiredIds?: ReadonlySet<string> | undefined;
  recoveredIds?: ReadonlySet<string> | undefined;
  parentHarnessByAccountId: ReturnType<typeof buildParentHarnessByAccountId>;
  refreshingAll: boolean;
  refreshingIds: ReadonlySet<string>;
  onRefreshReport: (reportId: string) => void | Promise<void>;
  onOpenHarness?:
    | ((harnessId: string, opener: HTMLElement | null, hostId?: string | null) => void)
    | undefined;
}) {
  const canExpand = createMemo(() => props.open && props.items.length > 0);
  const [expanded, setExpanded] = createSignal<boolean>(
    (previous = false) => canExpand() && previous,
  );
  const unresolvedId = createUniqueId();
  const single = createMemo(() => (props.items.length === 1 ? props.items[0] : null));
  const remainingUnresolved = createMemo(
    () => props.items.filter((entry) => !props.recoveredIds?.has(entry.id)).length,
  );
  const allRecovered = createMemo(() => props.items.length > 0 && remainingUnresolved() === 0);
  const allRetired = createMemo(
    () => props.items.length > 0 && props.items.every((entry) => props.retiredIds?.has(entry.id)),
  );

  return (
    <Show
      when={single()}
      fallback={
        <div
          class={styles.unresolvedBox}
          data-unresolved-footer="multi"
          data-recovered={allRecovered() ? "true" : undefined}
        >
          <BaseButton
            class={styles.unresolvedToggle}
            aria-expanded={expanded() ? "true" : "false"}
            aria-controls={expanded() ? unresolvedId : undefined}
            onClick={() => setExpanded((cur) => !cur)}
          >
            <span class={styles.unresolvedLead}>
              <StatusDot tone={allRecovered() ? "success" : allRetired() ? "neutral" : "warn"} />
              <span class={styles.unresolvedName}>
                {allRecovered()
                  ? t("locations.harnesses.status.ready")
                  : formatUsageUnresolvedCountLabel(remainingUnresolved())}
              </span>
            </span>
            <span class={styles.unresolvedMeta}>
              <DisclosureChevron open={expanded()} down />
            </span>
          </BaseButton>
          <Show when={expanded()}>
            <div id={unresolvedId} class={styles.unresolvedMultiList}>
              <Keyed each={props.items} by={(entry) => entry.id}>
                {(entry) => {
                  const identity = createMemo(() =>
                    resolveUnresolvedUsageIdentity(entry(), props.parentHarnessByAccountId),
                  );
                  return (
                    <div class={styles.unresolvedMultiItem} data-host-id={entry().hostId ?? ""}>
                      <UnresolvedDetailBlock
                        entry={entry()}
                        identity={identity()}
                        showHeader
                        retired={props.retiredIds?.has(entry().id) ?? false}
                        recovered={props.recoveredIds?.has(entry().id) ?? false}
                        refreshingAll={props.refreshingAll}
                        refreshingIds={props.refreshingIds}
                        onRefreshReport={props.onRefreshReport}
                        onOpenHarness={props.onOpenHarness}
                      />
                    </div>
                  );
                }}
              </Keyed>
            </div>
          </Show>
        </div>
      }
    >
      {(entry) => {
        const identity = createMemo(() =>
          resolveUnresolvedUsageIdentity(entry(), props.parentHarnessByAccountId),
        );
        const retired = () => props.retiredIds?.has(entry().id) ?? false;
        const recovered = () => props.recoveredIds?.has(entry().id) ?? false;
        return (
          <div
            class={styles.unresolvedBox}
            data-unresolved-footer="single"
            data-host-id={entry().hostId ?? ""}
            data-recovered={recovered() ? "true" : undefined}
          >
            <BaseButton
              class={styles.unresolvedToggle}
              aria-expanded={expanded() ? "true" : "false"}
              aria-controls={expanded() ? unresolvedId : undefined}
              onClick={() => setExpanded((cur) => !cur)}
            >
              <span class={styles.unresolvedLead}>
                <UsageSourceIcon
                  brand={identity().brand}
                  label={identity().accessibleLabel}
                  icon={entry().icon}
                  size={15}
                  class={styles.unresolvedIcon}
                />
                <span class={styles.unresolvedName}>{identity().harnessLabel}</span>
                <AccountTag class={styles.identityTag} label={identity().accountBadge} />
                <HostTag
                  hostId={(() => {
                    const id = entry().hostId;
                    return id ? asHostId(id) : undefined;
                  })()}
                  class={styles.identityTag}
                  label={identity().hostLabel}
                />
              </span>
              <span class={styles.unresolvedMeta}>
                <StatusDot tone={recovered() ? "success" : retired() ? "neutral" : "warn"} />
                <span class={styles.unresolvedStatus}>
                  {recovered() ? t("locations.harnesses.status.ready") : t("sidebar.usage.noUsage")}
                </span>
                <DisclosureChevron open={expanded()} down />
              </span>
            </BaseButton>
            <Show when={expanded()}>
              <div id={unresolvedId} class={styles.unresolvedBody}>
                <UnresolvedDetailBlock
                  entry={entry()}
                  identity={identity()}
                  retired={retired()}
                  recovered={recovered()}
                  refreshingAll={props.refreshingAll}
                  refreshingIds={props.refreshingIds}
                  onRefreshReport={props.onRefreshReport}
                  onOpenHarness={props.onOpenHarness}
                />
              </div>
            </Show>
          </div>
        );
      }}
    </Show>
  );
}

export function UsageNotReportingSection(props: {
  items: readonly UsageReportEntry[];
  hiddenKeys: ReadonlySet<string>;
  retiredIds?: ReadonlySet<string> | undefined;
  recoveredIds?: ReadonlySet<string> | undefined;
  parentHarnessByAccountId: ReturnType<typeof buildParentHarnessByAccountId>;
  onToggleHidden: (key: string) => void;
  onOpenHarness?:
    | ((harnessId: string, opener: HTMLElement | null, hostId?: string | null) => void)
    | undefined;
}) {
  const onToggleHidden = createMemo(() => props.onToggleHidden);
  const onOpenHarness = createMemo(() => props.onOpenHarness);

  return (
    <div class={styles.notReportingSection} data-not-reporting="true">
      <SectionHeader class={styles.notReportingHeader}>
        {t("sidebar.usage.notReporting")}
      </SectionHeader>
      <div class={styles.notReportingList}>
        <Keyed each={props.items} by={(entry) => entry.id}>
          {(entry) => {
            const identity = createMemo(() =>
              resolveUnresolvedUsageIdentity(entry(), props.parentHarnessByAccountId),
            );
            const retired = () => props.retiredIds?.has(entry().id) ?? false;
            const recovered = () => props.recoveredIds?.has(entry().id) ?? false;
            const hideable = createMemo(
              () => !retired() && entry().unresolved?.tier === "attention",
            );
            const rowHidden = createMemo(
              () => hideable() && isUsageKeyHidden(props.hiddenKeys, entry().id),
            );
            const rowMutedTone = createMemo(() => (rowHidden() ? ("muted" as const) : undefined));
            const subtitle = createMemo(() => {
              if (recovered()) return t("locations.harnesses.status.ready");
              if (retired()) return t("sidebar.usage.notReporting");
              const info = entry().unresolved;
              return info ? formatUsageUnresolvedSubtitle(info) : "";
            });
            const entryId = createMemo(() => entry().id);
            const harnessId = createMemo(() => identity().harnessId);
            const hostId = createMemo(() => entry().hostId ?? null);

            return (
              <div
                class={`${styles.notReportingRow} ${rowHidden() ? styles.notReportingRowHidden : ""}`}
                data-host-id={entry().hostId ?? ""}
                data-recovered={recovered() ? "true" : undefined}
              >
                <div class={styles.notReportingInfo}>
                  <div class={styles.notReportingHead}>
                    <UsageSourceIcon
                      brand={identity().brand}
                      label={identity().accessibleLabel}
                      icon={entry().icon}
                      size={15}
                      class={styles.unresolvedIcon}
                    />
                    <span class={styles.unresolvedName}>{identity().harnessLabel}</span>
                    <AccountTag
                      class={styles.identityTag}
                      label={identity().accountBadge}
                      tone={rowMutedTone()}
                    />
                    <HostTag
                      hostId={(() => {
                        const id = hostId();
                        return id ? asHostId(id) : undefined;
                      })()}
                      class={styles.identityTag}
                      label={identity().hostLabel}
                      muted={rowMutedTone() === "muted"}
                    />
                  </div>
                  <span
                    class={styles.notReportingReason}
                    data-tooltip={subtitle()}
                    data-tooltip-overflow="true"
                  >
                    {subtitle()}
                  </span>
                </div>
                <span class={styles.rowActions}>
                  <Show when={hideable()}>
                    <UsageHideToggle
                      hidden={rowHidden()}
                      label={identity().accessibleLabel}
                      onToggle={() => onToggleHidden()(entryId())}
                    />
                  </Show>
                  <Button
                    icon
                    size="xs"
                    variant="ghost"
                    class={styles.notReportingJump}
                    aria-label={t("sidebar.usage.openHarnessAria", {
                      harness: identity().accessibleLabel,
                    })}
                    data-tooltip={t("sidebar.usage.openHarness")}
                    onClick={(e) => onOpenHarness()?.(harnessId(), e.currentTarget, hostId())}
                  >
                    <ArrowUpRight size={14} strokeWidth={1.85} aria-hidden="true" />
                  </Button>
                </span>
              </div>
            );
          }}
        </Keyed>
      </div>
    </div>
  );
}
