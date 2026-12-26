import { createMemo, createUniqueId, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down";
import PanelLeft from "lucide-solid/icons/panel-left";
import Pencil from "lucide-solid/icons/pencil";
import Square from "lucide-solid/icons/square";
import TerminalIcon from "lucide-solid/icons/terminal";
import { hostValue } from "../../lib/daemon/hostOptions";
import { rawIdFromKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import {
  dismissFloatingNotice,
  dismissSwipedFloatingNotice,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import {
  blockRepeatedEnter,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import {
  createAnchoredPlacer,
  MENU_GAP,
  MENU_ORIGIN_INSET,
  placeClippedMenu,
} from "../../lib/interaction/placement";
import { Keyed } from "../../lib/keyed";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { isCoarsePointer } from "../../lib/platform/media";
import type { TerminalInfo } from "../../lib/terminals/terminalProtocol";
import {
  terminalAlias,
  terminalShortLabel,
  terminalSpokenName,
  terminalTooltipParts,
} from "../../lib/terminals/terminalsStore";
import { createTerminalViewController } from "../../lib/terminals/terminalViewController";
import { AccountTag } from "../ui/AccountTag";
import { useArmAnnouncement } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DiagnosticBlock, NoticeDismiss } from "../ui/Callout";
import { DialogHeader } from "../ui/DialogHeader";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { ShortcutHint } from "../ui/Kbd";
import { LazyBoundary } from "../ui/LazyBoundary";
import { MenuPopover } from "../ui/MenuPopover";
import rows from "../ui/MenuRows.module.css";
import { Pill } from "../ui/Pill";
import { Popover } from "../ui/Popover";
import split from "../ui/SplitDialog.module.css";
import { BusyLabel, FloatingNotice, InlineEmpty, LoadingPane, NoticeAction } from "../ui/States";
import { StatusDot } from "../ui/StatusDot";
import { StopButton } from "../ui/StopButton";
import type { TerminalDialogProps } from "./TerminalDialog";
import styles from "./TerminalDialog.module.css";
import { terminalLocationMenuTitle, TerminalLocationMenu } from "./TerminalLocationMenu";
import { TerminalCanvas } from "./terminalPaneLoader";
import { TerminalCreateButton, TerminalEmptyState } from "./TerminalViewEmpty";

const placeLocationMenu = createAnchoredPlacer({
  side: "below-or-above",
  align: "end",
  bounds: "clipped",
  gap: MENU_GAP,
  maxHeight: 440,
  minRoom: 320,
  verticalAnchor: "top",
  origin: "menu",
  originInset: MENU_ORIGIN_INSET,
});

interface TerminalViewProps extends TerminalDialogProps {
  railCollapsed: boolean;
  railGliding: boolean;
  onToggleRail: () => void;
  chromeRef: (el: HTMLDivElement) => void;
  railRef?: (el: HTMLDivElement | undefined) => void;
  stageRef?: (el: HTMLDivElement | undefined) => void;
  stageToggleRef?: (el: HTMLButtonElement | undefined) => void;
  stageCloseRef?: (el: HTMLButtonElement | undefined) => void;
}

interface TerminalListItemProps {
  variant: "rail" | "switcher";
  terminal: TerminalInfo;
  hostLabel?: string | null;
  selected: boolean;
  tabbable: boolean;
  armed: boolean;
  stopping: boolean;
  connected: boolean;
  onSelect: (byKeyboard: boolean) => void;
  onClosePress: (byKeyboard: boolean) => void;
  onCloseBlur: () => void;
  onContextMenu?: ((e: MouseEvent) => void) | undefined;
  onStartRename: () => void;
}

function TerminalListItem(props: TerminalListItemProps) {
  let tappedSelected = false;
  const inMenu = () => props.variant === "switcher";
  const label = () => terminalShortLabel(props.terminal);
  const spoken = () => terminalSpokenName(props.terminal);
  const alias = () => {
    const name = props.hostLabel ? "" : terminalAlias(props.terminal);
    return name === label() ? "" : name;
  };
  const tip = () => terminalTooltipParts(props.terminal);
  const hasHiddenMeta = () =>
    tip().title !== label() || Boolean(props.hostLabel && terminalAlias(props.terminal));
  const showClose = () => !inMenu() || props.selected;
  const stopAriaLabel = () =>
    props.stopping
      ? t("terminals.item.stoppingAria", { name: spoken() })
      : props.armed
        ? t("terminals.item.confirmStopAria", { name: spoken() })
        : t("terminals.item.stopAria", { name: spoken() });

  const rowClass = () =>
    inMenu()
      ? `${rows.row} ${props.selected ? rows.rowActive : ""} ${styles.railRowWrap} ${props.selected ? styles.railRowActive : ""} ${styles.switcherRow}`
      : `${split.railRowWrap} ${props.selected ? split.railRowActive : ""} ${styles.railRowWrap} ${props.selected ? styles.railRowActive : ""}`;

  return (
    <div
      class={rowClass()}
      role={inMenu() ? "none" : undefined}
      data-active={props.selected ? "true" : undefined}
      data-terminal-row={props.terminal.id}
      onContextMenu={(e) => props.onContextMenu?.(e)}
    >
      <BaseButton
        role={inMenu() ? "menuitemradio" : undefined}
        aria-checked={inMenu() ? props.selected : undefined}
        data-focus-key={`terminal:${props.terminal.id}`}
        aria-current={props.selected ? "true" : undefined}
        aria-keyshortcuts="F2"
        tabIndex={inMenu() || !props.tabbable ? -1 : 0}
        class={styles.railRowMain}
        data-tooltip={inMenu() ? undefined : tip().title}
        data-tooltip-detail={inMenu() ? undefined : tip().detail}
        data-tooltip-overflow={inMenu() || hasHiddenMeta() ? undefined : "true"}
        onPointerDown={(e) => {
          tappedSelected = inMenu() && e.pointerType === "touch" && props.selected;
        }}
        onClick={(e) => {
          const rename = tappedSelected;
          tappedSelected = false;
          if (rename) props.onStartRename();
          else props.onSelect(e.detail === 0);
        }}
        onDblClick={() => props.onStartRename()}
        onKeyDown={(e) => {
          if (blockRepeatedEnter(e)) return;
          if (
            e.defaultPrevented ||
            isImeKeyEvent(e) ||
            e.repeat ||
            e.metaKey ||
            e.ctrlKey ||
            e.altKey ||
            e.shiftKey ||
            e.key !== "F2"
          ) {
            return;
          }
          e.preventDefault();
          props.onStartRename();
        }}
      >
        <StatusDot tone="neutral" />
        <span class={styles.railRowText}>
          <span class={styles.railRowName}>{label()}</span>
          <Show when={alias()}>{(name) => <span class={styles.railRowAlias}>{name()}</span>}</Show>
        </span>
        <AccountTag class={styles.hostTag} label={props.hostLabel} />
      </BaseButton>
      <Show when={showClose()}>
        <StopButton
          role={inMenu() ? "menuitem" : undefined}
          tabIndex={-1}
          class={`${styles.railClose} ${props.armed || props.stopping ? styles.railCloseArmed : ""}`}
          data-arm={props.terminal.id}
          disabled={props.stopping || !props.connected}
          aria-label={stopAriaLabel()}
          data-tooltip={props.stopping || props.armed ? undefined : t("terminals.actions.stop")}
          onClick={(e) => props.onClosePress(isKeyboardActivation(e))}
          onBlur={() => props.onCloseBlur()}
          armed={props.armed}
          stopping={props.stopping}
          confirmLabel={t("terminals.actions.confirmStop")}
        />
      </Show>
    </div>
  );
}

export function SignInTerminalFailureCard(props: {
  label?: string | undefined;
  error: string | null;
  as?: "h2" | "h3" | undefined;
  retrying?: boolean | undefined;
  onClose: () => void;
  onRetry?: (() => void) | undefined;
}) {
  const onClose = createMemo(() => props.onClose);
  const onRetry = createMemo(() => props.onRetry);
  const detail = createMemo(() =>
    props.label
      ? t("terminals.signIn.failedDetailNamed", { label: props.label })
      : t("terminals.signIn.failedDetail"),
  );
  const actions = createMemo(() => (
    <>
      <Button variant="ghost" size="sm" onClick={() => onClose()()}>
        {t("common.actions.close")}
      </Button>
      <Show when={onRetry()}>
        {(retry) => (
          <Button
            variant="primary"
            size="sm"
            disabled={props.retrying}
            pending={props.retrying}
            onClick={() => retry()()}
          >
            {t("terminals.actions.tryAgain")}
          </Button>
        )}
      </Show>
    </>
  ));

  return (
    <EditorialCompactCard
      as={props.as ?? "h3"}
      tone="danger"
      icon={<TerminalIcon size={15} strokeWidth={1.85} aria-hidden="true" />}
      title={t("terminals.signIn.failedTitle")}
      detail={detail()}
      actions={actions()}
    >
      <Show when={props.error}>{(message) => <DiagnosticBlock>{message()}</DiagnosticBlock>}</Show>
    </EditorialCompactCard>
  );
}

interface TerminalNoticeAction {
  id: string;
  label: string;
  danger?: boolean | undefined;
  run: () => void;
}

interface TerminalNoticeDescriptor {
  message: string;
  danger?: boolean | undefined;
  busy?: boolean | undefined;
  actions?: readonly TerminalNoticeAction[] | undefined;
  dismiss?: { label: string; run: () => void } | undefined;
}

function TerminalNoticeItem(props: {
  presence: ReturnType<typeof createPresenceValue<TerminalNoticeDescriptor>>;
  onRestoreFocus: () => void;
}) {
  const onRestoreFocus = createMemo(() => props.onRestoreFocus);
  const handleSwipeDismiss = (el?: HTMLElement) => {
    const dismiss = props.presence.value()?.dismiss?.run;
    if (dismiss) dismissSwipedFloatingNotice(el, dismiss, onRestoreFocus());
  };

  return (
    <Show when={props.presence.value()}>
      {(item) => (
        <FloatingNotice
          danger={item().danger}
          busy={item().busy}
          state={props.presence.visible() ? "open" : "closed"}
          animated={props.presence.animated()}
          inert={props.presence.exiting()}
          onDismiss={item().dismiss ? handleSwipeDismiss : undefined}
          action={
            <>
              <Keyed each={item().actions ?? []} by={(action) => action.id}>
                {(action) => (
                  <NoticeAction danger={action().danger} onClick={() => action().run()}>
                    {action().label}
                  </NoticeAction>
                )}
              </Keyed>
              <Show when={item().dismiss}>
                {(dismiss) => (
                  <NoticeDismiss
                    aria-label={dismiss().label}
                    onClick={(e) => dismissFloatingNotice(e, dismiss().run, onRestoreFocus())}
                  />
                )}
              </Show>
            </>
          }
        >
          {item().message}
        </FloatingNotice>
      )}
    </Show>
  );
}

export default function TerminalView(props: TerminalViewProps) {
  const railId = createUniqueId();
  const store = untrack(() => props.store);
  const ctrl = createTerminalViewController({
    store,
    isMobile: () => props.isMobile,
    signInSession: () => props.signInSession,
    railCollapsed: () => props.railCollapsed,
    onStageCloseRef: (el) => props.stageCloseRef?.(el),
  });
  useArmAnnouncement(ctrl.actions.menuStopConfirm.isArmed, () =>
    t("terminals.actions.confirmStop"),
  );

  const wantedConnection = createMemo<TerminalNoticeDescriptor | null>(() => {
    const conn = props.connection;
    if (!conn) return null;
    const state = conn.connState();
    if (state === "error") {
      return {
        danger: true,
        message: conn.error() || t("chrome.notice.disconnected"),
        actions: [
          {
            id: "retry-connection",
            label: t("chrome.notice.retry"),
            danger: true,
            run: conn.onRetryConnection,
          },
        ],
      };
    }
    if (state === "reconnecting" && conn.reconnecting()) {
      const reconnectAction = conn.reconnectAction();
      const actions: TerminalNoticeAction[] = [];
      if (reconnectAction === "retry" || reconnectAction === "reload") {
        actions.push({
          id: "retry-connection",
          label: t("chrome.notice.retry"),
          run: conn.onRetryConnection,
        });
      }
      if (reconnectAction === "reload" && conn.onReload) {
        actions.push({
          id: "reload",
          label: t("chrome.notice.reload"),
          run: conn.onReload,
        });
      }
      return {
        busy: true,
        message: t("chrome.notice.reconnecting"),
        actions: actions.length > 0 ? actions : undefined,
      };
    }
    return null;
  });
  const connectionPresence = createPresenceValue(wantedConnection, PRESENCE_EXIT_MS);
  const connectionHolds = () => wantedConnection() !== null || connectionPresence.value() !== null;

  const wantedOffline = createMemo<TerminalNoticeDescriptor | null>(() => {
    if (connectionHolds()) return null;
    const offline = props.connection?.offlineHost?.() ?? null;
    if (!offline) return null;
    const onOpenHosts = props.connection?.onOpenHosts;
    return {
      busy: offline.busy,
      message: offline.message,
      actions:
        !offline.connecting && onOpenHosts
          ? [{ id: "open-hosts", label: t("chrome.notice.openHosts"), run: onOpenHosts }]
          : undefined,
    };
  });
  const offlinePresence = createPresenceValue(wantedOffline, PRESENCE_EXIT_MS);
  const statusHolds = () =>
    connectionHolds() || wantedOffline() !== null || offlinePresence.value() !== null;

  const wantedViewNotice = createMemo<TerminalNoticeDescriptor | null>(() => {
    if (statusHolds()) return null;
    const notice = ctrl.viewNotice();
    if (!notice) return null;
    if (notice.kind === "action-error") {
      return {
        danger: true,
        message: notice.message,
        dismiss: { label: t("terminals.actions.dismissError"), run: store.clearError },
      };
    }
    return {
      danger: true,
      message: notice.message,
      actions: [
        {
          id: "retry-list",
          label: t("terminals.actions.retry"),
          danger: true,
          run: store.retryList,
        },
      ],
    };
  });
  const viewNoticePresence = createPresenceValue(wantedViewNotice, PRESENCE_EXIT_MS);

  const wantedPaneNotice = createMemo<TerminalNoticeDescriptor | null>(() => {
    if (statusHolds()) return null;
    const notice = ctrl.paneNotice();
    if (!notice) return null;
    return {
      danger: notice.kind === "error",
      message: notice.message,
      actions: notice.retry
        ? [
            {
              id: "retry-pane",
              label: t("terminals.actions.retry"),
              danger: notice.kind === "error",
              run: notice.retry,
            },
          ]
        : undefined,
      dismiss: notice.dismiss
        ? { label: t("terminals.actions.dismissNotice"), run: notice.dismiss }
        : undefined,
    };
  });
  const paneNoticePresence = createPresenceValue(wantedPaneNotice, PRESENCE_EXIT_MS, () =>
    store.activeId(),
  );

  const restoreDismissFocus = () => {
    if (focusFirstAvailable([findNextNoticeAction(ctrl.refs.body)])) return;
    ctrl.actions.exitTerminalFocus();
  };

  const exitHint = () => (
    <Show when={ctrl.shouldMountExitHint()}>
      <ShortcutHint
        variant="plain"
        class={styles.exitHint}
        data-terminal-exit-hint=""
        data-always-visible="true"
        data-visible={ctrl.showExitHint() ? "true" : undefined}
        aria-hidden="true"
      >
        {ctrl.exitHintLabel()}
      </ShortcutHint>
    </Show>
  );

  const createButton = (variant?: "ghost") => (
    <TerminalCreateButton
      variant={variant}
      disabled={ctrl.pickDisabled()}
      creatingSlow={ctrl.creatingSlow()}
      opensPicker={ctrl.opensPicker()}
      pickerTrigger={ctrl.actions.picker()}
      triggerRef={(el) => {
        ctrl.bindRef("createBtn", el, true);
        ctrl.actions.pickerTriggerRef(el);
      }}
      onPress={ctrl.pressCreate}
    />
  );

  const renderItem = (variant: "rail" | "switcher", t: () => TerminalInfo) => {
    const inMenu = variant === "switcher";
    return (
      <TerminalListItem
        variant={variant}
        terminal={t()}
        hostLabel={store.hostLabelFor(t().id)}
        selected={t().id === store.activeId()}
        tabbable={t().id === ctrl.tabbableTerminalId()}
        armed={ctrl.actions.rowStopConfirm.isArmed(t().id)}
        stopping={store.isStopping(t().id)}
        connected={store.isTerminalOnline(t().id)}
        onSelect={(byKeyboard) => ctrl.selectItem(t(), inMenu, byKeyboard)}
        onClosePress={(byKeyboard) => ctrl.pressItemClose(t(), inMenu, byKeyboard)}
        onCloseBlur={() => ctrl.actions.rowStopConfirm.blur()}
        onContextMenu={inMenu ? undefined : (e) => ctrl.actions.openContextMenu(t(), e)}
        onStartRename={() => ctrl.startItemRename(t(), inMenu)}
      />
    );
  };

  const stageBody = (
    <div ref={(el) => ctrl.bindRef("body", el)} class={styles.body}>
      <Switch
        fallback={
          <Show
            when={ctrl.signInSession()}
            fallback={
              <TerminalEmptyState
                store={store}
                hasTabs={ctrl.tabs().length > 0}
                location={ctrl.currentLocation()}
                opensPicker={ctrl.opensPicker()}
                pickerTrigger={ctrl.actions.picker()}
                triggerRef={(el) => {
                  ctrl.bindRef("create", el);
                  ctrl.actions.pickerTriggerRef(el);
                }}
                onPress={ctrl.pressEmptyCreate}
              />
            }
          >
            {(session) => (
              <div class={styles.signInFailure} data-sign-in-failure="">
                <SignInTerminalFailureCard
                  label={session().label}
                  error={store.actionError()}
                  retrying={store.creating()}
                  onClose={props.onClose}
                  onRetry={props.onRetrySignIn}
                />
              </div>
            )}
          </Show>
        }
      >
        <Match when={store.creating() && !store.activeId()}>
          <LoadingPane label={t("terminals.loading.starting")} />
        </Match>
        <Match when={store.activeId()} keyed>
          {(id) => {
            const client = createMemo(() => store.clientForTerminal(id));
            return (
              <LazyBoundary
                title={t("terminals.error.loadSingleTitle")}
                label={t("terminals.loading.single")}
              >
                <TerminalCanvas
                  open={store.isOpen()}
                  client={client()}
                  terminalId={rawIdFromKey(id)}
                  label={ctrl.label()}
                  keybar={ctrl.keybar()}
                  autofocus={ctrl.actions.paneAutofocus(id)}
                  autofocusOrigin={ctrl.actions.autofocusOrigin()}
                  escapeCloses={Boolean(ctrl.signInSession())}
                  railGliding={props.railGliding}
                  onExitFocus={ctrl.actions.exitTerminalFocus}
                  onFocusChange={ctrl.handleTerminalFocusChange}
                  onPaneNotice={ctrl.setPaneNotice}
                />
              </LazyBoundary>
            );
          }}
        </Match>
      </Switch>
      <Show when={!ctrl.signInSession() || store.activeId()}>
        <div class={styles.notices}>
          <TerminalNoticeItem presence={connectionPresence} onRestoreFocus={restoreDismissFocus} />
          <TerminalNoticeItem presence={offlinePresence} onRestoreFocus={restoreDismissFocus} />
          <TerminalNoticeItem presence={viewNoticePresence} onRestoreFocus={restoreDismissFocus} />
          <TerminalNoticeItem presence={paneNoticePresence} onRestoreFocus={restoreDismissFocus} />
        </div>
      </Show>
    </div>
  );

  const signInLabel = () => {
    const session = ctrl.signInSession();
    return session ? t("terminals.signIn.title", { label: session.label }) : null;
  };

  return (
    <>
      <Show
        when={ctrl.isSplitMode()}
        fallback={
          <>
            <DialogHeader
              ref={(el) => {
                props.chromeRef(el);
                ctrl.bindRef("header", el, true);
              }}
              class={styles.bar}
              title={
                signInLabel() ??
                (ctrl.tabs().length > 0 ? ctrl.activeTitle() : t("terminals.title"))
              }
              titleContent={
                signInLabel() ? (
                  <span class={styles.signInBar}>
                    <TerminalIcon
                      size={15}
                      strokeWidth={1.85}
                      class={styles.signInIcon ?? ""}
                      aria-hidden="true"
                    />
                    <span class={styles.signInTitle}>{signInLabel()}</span>
                  </span>
                ) : ctrl.tabs().length > 0 ? (
                  <span class={styles.strip}>
                    <BaseButton
                      ref={(el) => ctrl.bindRef("switcherBtn", el, true)}
                      class={styles.switcher}
                      aria-haspopup="menu"
                      aria-expanded={ctrl.switcher() !== null ? "true" : "false"}
                      aria-keyshortcuts="F2"
                      onPointerDown={ctrl.switcherPress.press}
                      onClick={ctrl.onSwitcherClick}
                      onKeyDown={ctrl.onSwitcherKeyDown}
                    >
                      <Show when={store.active()}>
                        <StatusDot tone="neutral" />
                      </Show>
                      <span class={styles.switcherText}>
                        <span class={styles.switcherTitle}>{ctrl.activeTitle()}</span>
                        <Show when={ctrl.activeHostLabel()}>
                          {(host) => <span class={styles.switcherHost}>{host()}</span>}
                        </Show>
                      </span>
                      <Show when={ctrl.tabs().length > 1}>
                        <Pill size="sm" tone="neutral">
                          {ctrl.tabs().length}
                        </Pill>
                      </Show>
                      <span class={styles.srOnly}>
                        {ctrl.tabs().length > 1
                          ? t("terminals.switcher.multipleSuffix")
                          : t("terminals.switcher.singleSuffix")}
                      </span>
                      <ChevronsUpDown
                        size={14}
                        strokeWidth={1.85}
                        class={styles.switcherChevron ?? ""}
                        aria-hidden="true"
                      />
                    </BaseButton>
                  </span>
                ) : undefined
              }
              action={
                <>
                  {exitHint()}
                  <Show when={!ctrl.signInSession()}>{createButton("ghost")}</Show>
                </>
              }
              closeLabel={ctrl.closeLabel()}
              onClose={() => props.onClose()}
            />
            {stageBody}
          </>
        }
      >
        <div
          class={`${split.split} ${props.railCollapsed && !props.railGliding ? styles.splitCollapsed : ""}`}
        >
          <Show when={!props.railCollapsed || props.railGliding}>
            <div
              id={railId}
              ref={(el) => {
                props.railRef?.(el);
                onCleanup(() => props.railRef?.(undefined));
              }}
              class={split.rail}
              inert={props.railCollapsed}
            >
              <div class={split.railHeader}>
                <h2 class={`${split.railTitle} ${styles.railTitle}`}>{t("terminals.title")}</h2>
                {createButton("ghost")}
              </div>
              <div
                ref={(el) => {
                  ctrl.bindRef("list", el);
                  attachScrollFade(el);
                  attachHoverGlide(el, {
                    rows: `.${styles.railRowWrap}`,
                    isSelected: (row) => row.dataset.active === "true",
                  });
                }}
                class={`${split.railNav} ${styles.railNav}`}
                role="group"
                aria-label={t("terminals.title")}
                onKeyDown={ctrl.actions.onRailKeyDown}
              >
                <Show
                  when={ctrl.tabs().length > 0}
                  fallback={
                    <Show when={store.listState() === "ready" && !store.creating()}>
                      <InlineEmpty>{t("terminals.empty.list")}</InlineEmpty>
                    </Show>
                  }
                >
                  <Keyed each={ctrl.tabs()} by={(t) => t.id}>
                    {(t) => renderItem("rail", t)}
                  </Keyed>
                </Show>
              </div>
            </div>
          </Show>
          <div
            ref={(el) => {
              props.stageRef?.(el);
              onCleanup(() => props.stageRef?.(undefined));
            }}
            class={`${split.pane} ${styles.pane}`}
          >
            <DialogHeader
              ref={(el) => {
                props.chromeRef(el);
                ctrl.setSplitHeaderEl(el);
                onCleanup(() => {
                  ctrl.setSplitHeaderEl((prev) => (prev === el ? undefined : prev));
                });
              }}
              class={`${split.paneHeader} ${styles.paneHeader}`}
              leading={
                <>
                  <Button
                    icon
                    size="xs"
                    variant="ghost"
                    ref={(el) => {
                      ctrl.bindRef("toggleBtn", el, true);
                      props.stageToggleRef?.(el);
                      onCleanup(() => props.stageToggleRef?.(undefined));
                    }}
                    aria-label={
                      props.railCollapsed
                        ? t("terminals.actions.showList")
                        : t("terminals.actions.hideList")
                    }
                    aria-expanded={!props.railCollapsed}
                    aria-controls={!props.railCollapsed ? railId : undefined}
                    data-tooltip={t("terminals.actions.toggleList")}
                    onClick={() => props.onToggleRail()}
                  >
                    <PanelLeft size={15} strokeWidth={1.85} />
                  </Button>
                  <Show when={props.railCollapsed}>{createButton("ghost")}</Show>
                </>
              }
              title={ctrl.paneTitle()}
              titleContent={
                !store.active() && !props.railCollapsed ? (
                  <span class={styles.srOnly}>{t("terminals.singleTitle")}</span>
                ) : (
                  <span
                    class={styles.paneTitle}
                    data-tooltip={ctrl.paneTitle()}
                    data-tooltip-overflow="true"
                  >
                    {ctrl.paneTitle()}
                  </span>
                )
              }
              meta={
                <Show when={store.active()}>
                  {(active) => (
                    <AccountTag
                      class={styles.paneHostTag}
                      label={store.hostLabelFor(active().id)}
                    />
                  )}
                </Show>
              }
              action={exitHint()}
              closeLabel={t("terminals.close")}
              onClose={() => props.onClose()}
            />
            {stageBody}
          </div>
        </div>
      </Show>

      <MenuPopover
        when={ctrl.actions.menuTerminal()}
        anchor={() => ctrl.actions.contextMenu()?.anchor}
        place={placeClippedMenu}
        portal="dialog"
        motion={ctrl.contextMenuMotion()}
        byKeyboard={Boolean(ctrl.actions.contextMenu()?.byKeyboard)}
        onClose={() => ctrl.actions.closeContextMenu()}
        class={styles.tabActions}
        data-blinking={ctrl.actions.menuBlink.isBlinking() ? "true" : undefined}
        aria-label={t("terminals.actions.menuAria")}
        reveal
        listRef={(el) => {
          ctrl.actions.setContextMenuEl(el);
          const frame = requestAnimationFrame(() => {
            const target = el.querySelector<HTMLElement>(FIRST_MENU_ITEM);
            target?.focus({ preventScroll: true });
            if (target && typeof target.scrollIntoView === "function") {
              target.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
          });
          onCleanup(() => cancelAnimationFrame(frame));
        }}
      >
        {(terminal) => {
          const online = () => store.isTerminalOnline(terminal().id);
          const stopping = () => store.isStopping(terminal().id);
          const confirming = () =>
            ctrl.actions.menuStopConfirm.isArmed() ||
            ctrl.actions.menuBlink.blinkingKey() === "stop" ||
            stopping();
          return (
            <>
              <BaseButton
                role="menuitem"
                class={rows.row}
                disabled={!online()}
                onClick={() => ctrl.actions.startRename(terminal())}
              >
                <span class={rows.rowLeft}>
                  <Pencil
                    size={15}
                    strokeWidth={1.85}
                    class={rows.rowIcon ?? ""}
                    aria-hidden="true"
                  />
                  <span class={rows.rowLabel}>{t("terminals.actions.rename")}</span>
                </span>
                <ShortcutHint variant="caps" keys={["F2"]} aria-hidden="true" />
              </BaseButton>
              <BaseButton
                role="menuitem"
                data-arm={terminal().id}
                data-selected-blink={
                  ctrl.actions.menuBlink.blinkingKey() === "stop" ? "true" : undefined
                }
                class={`${rows.row} ${confirming() ? rows.rowDanger : ""}`}
                disabled={!online() || stopping()}
                onKeyDown={(e) => {
                  blockRepeatedEnter(e);
                }}
                onClick={ctrl.pressMenuStop}
                onBlur={ctrl.actions.menuStopConfirm.blur}
              >
                <span class={rows.rowLeft}>
                  <Square
                    size={12}
                    fill="currentColor"
                    strokeWidth={0}
                    class={(confirming() ? "" : rows.rowIcon) ?? ""}
                    aria-hidden="true"
                  />
                  <span class={rows.rowLabel}>
                    <BusyLabel
                      busy={stopping()}
                      label={t("terminals.actions.stopping")}
                      size={13}
                      inheritColor
                    >
                      {confirming()
                        ? t("terminals.actions.confirmStop")
                        : t("terminals.actions.stop")}
                    </BusyLabel>
                  </span>
                </span>
              </BaseButton>
            </>
          );
        }}
      </MenuPopover>

      <MenuPopover
        when={ctrl.switcher()}
        anchor={() => ctrl.switcher()?.trigger}
        place={placeLocationMenu}
        portal="dialog"
        motion={ctrl.switcherMotion()}
        onClose={ctrl.closeSwitcher}
        initialFocus={ctrl.switcherFocus()}
        class={styles.switcherMenu}
        aria-label={t("terminals.title")}
        reveal
        scrollFade
        glide={{
          rows: `.${styles.railRowWrap}`,
          isSelected: (row) => row.dataset.active === "true",
        }}
        listRole="presentation"
        listRef={(el) => ctrl.bindRef("switcherList", el)}
      >
        {() => (
          <Keyed each={ctrl.tabs()} by={(t) => t.id}>
            {(t) => renderItem("switcher", t)}
          </Keyed>
        )}
      </MenuPopover>

      <Popover
        when={ctrl.actions.picker()}
        anchor={() => ctrl.actions.picker() ?? undefined}
        place={placeLocationMenu}
        portal="dialog"
        motion={ctrl.pickerMotion()}
        byKeyboard={ctrl.pickerByKeyboard()}
        instantOpen
        onClose={() => ctrl.actions.setPicker(null)}
        class={styles.locationMenu}
        role="dialog"
        aria-label={terminalLocationMenuTitle()}
      >
        {() => (
          <TerminalLocationMenu
            sections={ctrl.pickerSections()}
            hosts={ctrl.pickerHosts()}
            selectedHost={hostValue(ctrl.pickerHostId())}
            onHostChange={ctrl.actions.setPickerHost}
            disabled={ctrl.pickDisabled()}
            autofocus={ctrl.pickerByKeyboard() || !isCoarsePointer()}
            onPick={ctrl.pickLocation}
          />
        )}
      </Popover>
    </>
  );
}
