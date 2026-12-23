import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Index,
  lazy,
  onCleanup,
  Show,
} from "solid-js";
import { FIRST_MENU_ITEM, focusFirstMenuItem } from "../../lib/interaction/menuKeys";
import CircleExclamationPoint from "lucide-solid/icons/circle-exclamation-point";
import X from "lucide-solid/icons/x";
import Gauge from "lucide-solid/icons/gauge";
import type { HarnessKeyView } from "@ren/protocol/ren/credentials";
import { isOnApiKey } from "../../lib/usage/apiKeyFallback";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { preloadSoon } from "../../lib/idle";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import { placeAbove } from "../../lib/interaction/placement";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import {
  formatSidebarApiKeyNote,
  formatSidebarUsageTooltip,
  resolveEffectiveUsagePins,
  selectSidebarApiKeyEntries,
  selectSidebarUsageSources,
} from "../../lib/usage/usagePrefs";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { ApiKeyTag } from "./ApiKeyTag";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { HarnessIcon } from "../ui/HarnessIcon";
import { LazyBoundary } from "../ui/LazyBoundary";
import { Popover } from "../ui/Popover";
import { UsageSourceIcon } from "./UsageSourceIcon";
import styles from "./UsageMenu.module.css";

const loadPanel = () => import("./UsageMenuView");
const UsageMenuView = lazy(loadPanel);

export interface UsageMenuProps {
  reports: readonly UsageReportEntry[];
  alternateAccounts?: readonly AlternateAccount[];
  antigravityKeyView: HarnessKeyView | null;
  claudeKeyView?: HarnessKeyView | null;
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
  onMoveReport: (reportId: string, delta: -1 | 1, reports: readonly UsageReportEntry[]) => void;
  onToggleHidden: (key: string) => void;
}

const placeUsage = placeAbove(560);

export function UsageMenu(props: UsageMenuProps) {
  preloadSoon(loadPanel);
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const popoverId = createUniqueId();
  let sheetEl: HTMLDivElement | undefined;
  const [editing, setEditing] = createSignal(false);
  const [panelMounts, setPanelMounts] = createSignal(0);
  let triggerEl: HTMLButtonElement | undefined;

  const parentHarnessByAccountId = createMemo(() =>
    buildParentHarnessByAccountId(props.alternateAccounts ?? []),
  );
  const hiddenKeys = createMemo(() => new Set(props.hidden ?? []));
  const unpinnedKeys = createMemo(() => new Set(props.unpinned ?? []));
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
    }
    if (open() !== next) return;
    props.onOpenChange?.(next);
    if (next) {
      props.onEnsureFresh();
    }
  };

  const close = () => setOpenWithNotify(false);

  createEffect(() => {
    panelMounts();
    if (!open() || !openedByKeyboard()) return;
    const mobile = props.isMobile;
    onCleanup(
      focusFirstMenuItem(
        () => (mobile ? sheetEl : document.getElementById(popoverId)),
        mobile ? sheetEl : triggerEl,
      ),
    );
  });

  createEffect(() => {
    if (!props.leftSidebarVisible && open()) {
      setOpenWithNotify(false);
    }
  });

  onCleanup(() => {
    props.onOpenChange?.(false);
  });

  const loadingHeader = (showClose: boolean) => (
    <div class={styles.header}>
      <span class={styles.title}>Usage</span>
      <Show when={showClose}>
        <div class={styles.headerActions}>
          <Button
            icon
            size="xs"
            variant="ghost"
            onClick={close}
            aria-label="Close usage"
            data-tooltip="Close"
          >
            <X size={16} strokeWidth={1.85} />
          </Button>
        </div>
      </Show>
    </div>
  );

  const panel = (showClose: boolean) => (
    <LazyBoundary
      title="Couldn't load usage"
      label="Loading usage"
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
        onMounted={() => setPanelMounts((n) => n + 1)}
        onClose={close}
      />
    </LazyBoundary>
  );

  return (
    <div class={styles.wrap}>
      <button
        ref={(el) => {
          triggerEl = el;
        }}
        type="button"
        class={`${styles.trigger} ${open() ? styles.triggerOpen : ""} ${isInitialLoading() && !open() ? styles.triggerPending : ""}`}
        onClick={(e) => {
          setOpenedByKeyboard(!open() && e.detail === 0);
          setOpenWithNotify(!open());
        }}
        onFocus={() => props.onSyncClock?.()}
        aria-expanded={open()}
        aria-haspopup="dialog"
        aria-label={triggerTooltip()}
        data-tooltip="Usage details"
        data-tooltip-detail={apiKeyNote() ?? undefined}
      >
        <Show
          when={sidebarSources().length > 0 || unlistedApiKeys().length > 0}
          fallback={
            <span class={styles.entryRow}>
              <Gauge size={15} strokeWidth={1.85} class={styles.triggerFallbackIcon} />
              <span>Usage</span>
            </span>
          }
        >
          <div
            ref={(el) => attachScrollFade(el, { axis: "x", size: SCROLL_FADE_SM })}
            class={styles.summary}
          >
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
                        class={styles.sourceErrorIcon}
                        aria-hidden="true"
                      />
                    </Show>
                    <Show when={source().values[0]}>{(val) => <span>{val().valueText}</span>}</Show>
                  </span>
                  <Index each={source().values.slice(1)}>
                    {(val) => <span>{val().valueText}</span>}
                  </Index>
                  <Show when={sidebarApiKeyIds().has(source().id)}>
                    <ApiKeyTag />
                  </Show>
                </span>
              )}
            </Keyed>
          </div>
        </Show>
      </button>

      <Popover
        when={open() && !props.isMobile}
        anchor={() => triggerEl}
        place={placeUsage}
        portal
        onClose={close}
        id={popoverId}
        class={styles.popover}
        role="dialog"
        aria-label="Usage"
      >
        {() => panel(false)}
      </Popover>

      <Dialog
        when={open() && props.isMobile}
        sheet
        ref={(el) => {
          sheetEl = el;
        }}
        class={styles.sheet}
        aria-label="Usage"
        returnFocus={() => triggerEl}
        initialFocus={() =>
          openedByKeyboard() ? sheetEl?.querySelector<HTMLElement>(FIRST_MENU_ITEM) : undefined
        }
        onClose={close}
      >
        {() => panel(true)}
      </Dialog>
    </div>
  );
}
