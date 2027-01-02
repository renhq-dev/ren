import {
  untrack,
  onSettled,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  lazy,
  Show,
} from "solid-js";
import { FIRST_MENU_ITEM, focusFirstMenuItem } from "../../lib/interaction/menuKeys";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import { createOpenSnapshot } from "../../lib/interaction/stableOrder";
import { bindObserver } from "../../lib/interaction/reactive";
import CircleExclamationPoint from "@lucide/solid/icons/circle-exclamation-point";
import Gauge from "@lucide/solid/icons/gauge";
import type { HarnessKeyView } from "@ren/protocol/ren/credentials";
import { isOnApiKey } from "../../lib/usage/apiKeyFallback";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import { scrollFadeRef, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import {
  formatSidebarApiKeyNote,
  formatSidebarUsageTooltip,
  resolveEffectiveUsagePins,
  selectSidebarApiKeyEntries,
  selectSidebarUsageSources,
} from "../../lib/usage/usageSidebar";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { ApiKeyTag } from "./ApiKeyTag";
import { HarnessIcon } from "../shared/BrandIcons";
import { BaseButton } from "../ui/BaseButton";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { LazyBoundary } from "../shared/LazyBoundary";
import { Popover } from "../ui/Popover";
import { UsageSourceIcon } from "./UsageSourceIcon";
import styles from "./UsageMenu.module.css";

const UsageMenuView = lazy(async () => {
  const [mod] = await Promise.all([import("./UsageMenuView"), ensureI18nNamespaces(["usage"])]);
  return mod;
});
const preloadUsageMenu = () => {
  void UsageMenuView.preload().catch(() => {});
};

export interface UsageMenuProps {
  reports: readonly UsageReportEntry[];
  alternateAccounts?: readonly AlternateAccount[];
  antigravityKeyView: HarnessKeyView | null;
  claudeKeyView?: HarnessKeyView | null | undefined;
  loaded: boolean;
  refreshingAll: boolean;
  refreshingIds: ReadonlySet<string>;
  error: string | null;
  nowMs: number;
  isMobile: boolean;
  leftSidebarVisible: boolean;
  onOpenChange?: (open: boolean) => void;
  onSyncClock?: () => void;
  onEnsureFresh: () => void;
  onRefreshAll: () => void | Promise<void>;
  onRefreshReport: (reportId: string) => void | Promise<void>;
  onOpenHarness?:
    | ((harnessId: string, opener: HTMLElement | null, hostId?: string | null) => void)
    | undefined;
  pins: readonly string[] | undefined;
  unpinned?: readonly string[] | undefined;
  order: readonly string[] | undefined;
  hidden: readonly string[] | undefined;
  onTogglePin: (
    key: string,
    defaults: readonly string[],
    nextPinned?: boolean,
    hideKey?: string,
  ) => void;
  onMoveReport: (
    reportId: string,
    delta: -1 | 1,
    reports: readonly UsageReportEntry[],
    displayedIds?: readonly string[],
  ) => void;
  onReorderReport?: (
    reportId: string,
    toIndex: number,
    reports: readonly UsageReportEntry[],
    displayedIds?: readonly string[],
  ) => void;
  onToggleHidden: (key: string, nextHidden?: boolean) => void;
}

const placeUsage = createAnchoredPlacer({ kind: "above", maxHeight: 560 });

export function UsageMenu(props: UsageMenuProps) {
  const [open, setOpen] = createSignal(false);
  const reportCount = createOpenSnapshot(() => props.reports.length, open);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const overlayMotion = createMemo<"none" | undefined>(() =>
    openedByKeyboard() ? "none" : undefined,
  );
  const popoverId = createUniqueId();
  const sheetId = `${popoverId}-sheet`;
  let sheetEl: HTMLDivElement | undefined;
  const [editing, setEditing] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const [panelMounts, setPanelMounts] = createSignal(0);
  let triggerEl: HTMLButtonElement | undefined;
  let suppressPopoverDismiss = false;
  let clearSuppressFrame = 0;
  let clearSuppressPointer: AbortController | null = null;

  const clearDismissSuppression = () => {
    suppressPopoverDismiss = false;
    if (clearSuppressFrame) {
      cancelAnimationFrame(clearSuppressFrame);
      clearSuppressFrame = 0;
    }
    clearSuppressPointer?.abort();
    clearSuppressPointer = null;
  };

  const handleDragActiveChange = (active: boolean) => {
    if (active) {
      clearDismissSuppression();
      setDragging(true);
      return;
    }
    if (!untrack(dragging)) return;
    setDragging(false);
    suppressPopoverDismiss = true;
    clearSuppressPointer = new AbortController();
    window.addEventListener("pointerdown", clearDismissSuppression, {
      capture: true,
      once: true,
      signal: clearSuppressPointer.signal,
    });
    clearSuppressFrame = requestAnimationFrame(() => {
      clearSuppressFrame = requestAnimationFrame(() => {
        clearSuppressFrame = 0;
        clearDismissSuppression();
      });
    });
  };

  const parentHarnessByAccountId = createMemo(() =>
    buildParentHarnessByAccountId(props.alternateAccounts ?? []),
  );
  const hiddenKeys = createMemo(() => new Set(props.hidden));
  const unpinnedKeys = createMemo(() => new Set(props.unpinned));
  const hasAntigravityKey = createMemo(() => Boolean(props.antigravityKeyView?.hasKey));
  const hasClaudeKey = createMemo(() => Boolean(props.claudeKeyView?.hasKey));
  const pinnedKeys = createMemo(
    () =>
      new Set(
        resolveEffectiveUsagePins(props.reports, props.pins, props.unpinned, {
          hasAntigravityKey: hasAntigravityKey(),
          hasClaudeKey: hasClaudeKey(),
          accounts: props.alternateAccounts,
          parentHarnessByAccountId: parentHarnessByAccountId(),
        }),
      ),
  );

  const sidebarSources = createMemo(() =>
    selectSidebarUsageSources(props.reports, {
      pins: props.pins,
      order: props.order,
      hidden: props.hidden,
      nowMs: props.nowMs,
      parentHarnessByAccountId: parentHarnessByAccountId(),
      accounts: props.alternateAccounts ?? [],
    }),
  );
  const onApiKey = createMemo(() => isOnApiKey(props.antigravityKeyView));
  const onClaudeKey = createMemo(() => isOnApiKey(props.claudeKeyView));
  const sidebarApiKeyEntries = createMemo(() =>
    selectSidebarApiKeyEntries(props.reports, pinnedKeys(), hiddenKeys(), {
      antigravity: onApiKey(),
      claude: onClaudeKey(),
      accounts: props.alternateAccounts,
      parentHarnessByAccountId: parentHarnessByAccountId(),
      unpinned: unpinnedKeys(),
    }),
  );
  const sidebarApiKeyIds = createMemo(
    () => new Set(sidebarApiKeyEntries().map((entry) => entry.reportId)),
  );
  const unlistedApiKeys = createMemo(() => {
    const listed = new Set(sidebarSources().map((source) => source.id));
    return sidebarApiKeyEntries().filter((entry) => !listed.has(entry.reportId));
  });
  const apiKeyNote = createMemo(() => formatSidebarApiKeyNote(sidebarApiKeyEntries()));
  const hasSummary = createMemo(() => sidebarSources().length > 0 || unlistedApiKeys().length > 0);
  const refreshFailed = createMemo(() => sidebarSources().some((source) => source.hasError));
  const triggerTooltip = createMemo(() =>
    formatSidebarUsageTooltip(sidebarSources(), apiKeyNote()),
  );
  const isInitialLoading = () => !props.loaded && props.refreshingAll;

  const refreshSlow = createDelayedPending(() => props.refreshingAll);

  const setOpenWithNotify = (next: boolean) => {
    if (next === open()) return;
    setOpen(next);
    if (!next) {
      setEditing(false);
      setDragging(false);
      clearDismissSuppression();
    }
    if (open() !== next) return;
    props.onOpenChange?.(next);
    if (next) {
      props.onEnsureFresh();
    }
  };

  const close = () => setOpenWithNotify(false);

  const handleOpenHarness = (
    harnessId: string,
    opener: HTMLElement | null,
    hostId?: string | null,
  ) => {
    const returnEl = triggerEl ?? opener;
    close();
    props.onOpenHarness?.(harnessId, returnEl, hostId);
  };

  bindObserver(
    () => (open() && openedByKeyboard() ? { mount: panelMounts(), mobile: props.isMobile } : null),
    ({ mobile }) =>
      focusFirstMenuItem(
        () => (mobile ? sheetEl : document.getElementById(popoverId)),
        mobile ? sheetEl : triggerEl,
      ),
  );

  bindObserver(
    () => !props.leftSidebarVisible && open(),
    () => setOpenWithNotify(false),
  );

  onSettled(() => () => {
    clearDismissSuppression();
    props.onOpenChange?.(false);
  });

  const loadingHeader = (showClose: boolean) => (
    <Show
      when={showClose}
      fallback={
        <div class={styles.header}>
          <span class={styles.title}>{t("sidebar.usage.title")}</span>
        </div>
      }
    >
      <DialogHeader
        title={t("sidebar.usage.title")}
        closeLabel={t("sidebar.usage.close")}
        onClose={close}
      />
    </Show>
  );

  const panel = (showClose: boolean) => (
    <LazyBoundary
      title={t("sidebar.usage.loadError")}
      label={t("sidebar.usage.loading")}
      header={loadingHeader(showClose)}
    >
      <UsageMenuView
        {...props}
        open={open()}
        showClose={showClose}
        editing={editing()}
        refreshSlow={refreshSlow()}
        parentHarnessByAccountId={parentHarnessByAccountId()}
        hiddenKeys={hiddenKeys()}
        pinnedKeys={pinnedKeys()}
        hasAntigravityKey={hasAntigravityKey()}
        hasClaudeKey={hasClaudeKey()}
        onApiKey={onApiKey()}
        onClaudeKey={onClaudeKey()}
        onEditingChange={setEditing}
        onDragActiveChange={handleDragActiveChange}
        onOpenHarness={handleOpenHarness}
        onMounted={() => setPanelMounts((n) => n + 1)}
        onClose={close}
      />
    </LazyBoundary>
  );

  return (
    <div class={styles.wrap}>
      <BaseButton
        ref={(el) => {
          triggerEl = el;
        }}
        class={`${styles.trigger} ${open() ? styles.triggerOpen : ""} ${isInitialLoading() && !open() ? styles.triggerPending : ""}`}
        onClick={(e) => {
          const next = !open();
          if (next) {
            const byKeyboard = e.detail === 0 && !("pointerType" in e && Boolean(e.pointerType));
            setOpenedByKeyboard(byKeyboard);
          }
          setOpenWithNotify(next);
        }}
        onPointerEnter={preloadUsageMenu}
        onFocus={() => {
          props.onSyncClock?.();
          preloadUsageMenu();
        }}
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? (props.isMobile ? sheetId : popoverId) : undefined}
        aria-haspopup="dialog"
        aria-label={triggerTooltip()}
        data-tooltip={hasSummary() ? t("sidebar.usage.detailsTooltip") : undefined}
        data-tooltip-detail={
          refreshFailed() ? t("sidebar.usage.refreshFailed") : (apiKeyNote() ?? undefined)
        }
        data-tooltip-tone={refreshFailed() ? "danger" : undefined}
      >
        <Show
          when={hasSummary()}
          fallback={
            <span class={styles.entryRow}>
              <Gauge size={15} strokeWidth={1.85} class={styles.triggerFallbackIcon ?? ""} />
              <span>{t("sidebar.usage.title")}</span>
            </span>
          }
        >
          <div ref={scrollFadeRef({ axis: "x", size: SCROLL_FADE_SM })} class={styles.summary}>
            <Keyed each={unlistedApiKeys()} by={(item) => item.reportId}>
              {(item) => (
                <span class={styles.summarySource}>
                  <HarnessIcon
                    brand={item().brand}
                    label={item().label}
                    size={14}
                    monochrome
                    class={styles.triggerBrandIcon}
                  />
                  <ApiKeyTag />
                </span>
              )}
            </Keyed>
            <Keyed each={sidebarSources()} by={(s) => s.id}>
              {(source) => (
                <span class={styles.summarySource}>
                  <span class={styles.summaryLead}>
                    <UsageSourceIcon
                      brand={source().brand}
                      label={source().label}
                      icon={source().icon}
                      size={14}
                      monochrome
                      class={styles.triggerBrandIcon}
                    />
                    <Show when={source().hasError}>
                      <CircleExclamationPoint
                        size={12}
                        strokeWidth={2}
                        class={styles.sourceErrorIcon ?? ""}
                        aria-hidden="true"
                      />
                    </Show>
                    <Show when={source().values[0]}>{(val) => <span>{val().valueText}</span>}</Show>
                  </span>
                  <For keyed={false} each={source().values.slice(1)}>
                    {(val) => <span>{val().valueText}</span>}
                  </For>
                  <Show when={source().hostBadge}>
                    {(badge) => (
                      <span class={styles.summaryHost} data-usage-host-suffix="" translate="no">
                        <bdi>{badge()}</bdi>
                      </span>
                    )}
                  </Show>
                  <Show when={sidebarApiKeyIds().has(source().id)}>
                    <ApiKeyTag />
                  </Show>
                </span>
              )}
            </Keyed>
          </div>
        </Show>
      </BaseButton>

      <Popover
        when={open() && !props.isMobile}
        anchor={() => triggerEl}
        place={placeUsage}
        portal
        motion={overlayMotion()}
        byKeyboard={openedByKeyboard()}
        tabindex={-1}
        onClose={(reason) => {
          if (dragging() || (reason === "dismiss" && suppressPopoverDismiss)) return;
          close();
        }}
        id={popoverId}
        data-reports={reportCount()}
        class={styles.popover}
        role="dialog"
        aria-label={t("sidebar.usage.title")}
      >
        {() => panel(false)}
      </Popover>

      <Dialog
        id={sheetId}
        when={open() && props.isMobile}
        sheet
        motion={overlayMotion()}
        byKeyboard={openedByKeyboard()}
        ref={(el) => {
          sheetEl = el;
        }}
        data-reports={reportCount()}
        class={styles.sheet}
        aria-label={t("sidebar.usage.title")}
        returnFocus={() => triggerEl}
        initialFocus={() =>
          openedByKeyboard() ? sheetEl?.querySelector<HTMLElement>(FIRST_MENU_ITEM) : undefined
        }
        canDismiss={() => !dragging()}
        onClose={() => {
          if (dragging()) return;
          close();
        }}
      >
        {() => panel(true)}
      </Dialog>
    </div>
  );
}
