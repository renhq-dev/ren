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
  findNextNoticeAction,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import {
  blockRepeatedEnter,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/keyGuards";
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
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { isCoarsePointer } from "../../lib/platform/media";
import type { ReconnectAction } from "../../lib/shell/appNotices";
import type { TerminalInfo, TerminalPaneNotice } from "../../lib/terminals/terminalProtocol";
import {
  terminalAlias,
  terminalShortLabel,
  terminalSpokenName,
  terminalTooltipParts,
} from "../../lib/terminals/terminalsStore";
import {
  createTerminalViewController,
  type TerminalViewNotice,
} from "../../lib/terminals/terminalViewController";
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

interface TerminalConnectionNotice {
  kind: "error" | "reconnecting";
  message: string;
  reconnectAction: ReconnectAction;
  retry?: (() => void) | undefined;
  reload?: (() => void) | undefined;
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

  const fallbackReconnecting = createDelayedPending(
    () => !props.connection && store.connState() === "reconnecting",
    RECONNECT_NOTICE_DELAY_MS,
  );
  const wantedConnection = createMemo<TerminalConnectionNotice | null>(() => {
    const conn = props.connection;
    if (conn) {
      const state = conn.connState();
      if (state === "error") {
        return {
          kind: "error",
          message: conn.error() || t("chrome.notice.disconnected"),
          reconnectAction: "none",
          retry: conn.onRetryConnection,
        };
      }
      if (state === "reconnecting" && conn.reconnecting()) {
        return {
          kind: "reconnecting",
          message: t("chrome.notice.reconnecting"),
          reconnectAction: conn.reconnectAction(),
          retry: conn.onRetryConnection,
          reload: conn.onReload,
        };
      }
      return null;
    }
    const state = store.connState();
    if (state === "error") {
      return {
        kind: "error",
        message: t("chrome.notice.disconnected"),
        reconnectAction: "none",
      };
    }
    if (state === "reconnecting" && fallbackReconnecting()) {
      return {
        kind: "reconnecting",
        message: t("chrome.notice.reconnecting"),
        reconnectAction: "none",
      };
    }
    return null;
  });
  const connectionPresence = createPresenceValue(wantedConnection, PRESENCE_EXIT_MS);
  const connectionHolds = () => wantedConnection() !== null || connectionPresence.value() !== null;

  const wantedOffline = createMemo(() => {
    if (connectionHolds()) return null;
    return props.connection?.offlineHost?.() ?? null;
  });
  const offlinePresence = createPresenceValue(wantedOffline, PRESENCE_EXIT_MS);
  const statusHolds = () =>
    connectionHolds() || wantedOffline() !== null || offlinePresence.value() !== null;

  const wantedViewNotice = createMemo<TerminalViewNotice | null>(() =>
    statusHolds() ? null : ctrl.viewNotice(),
  );
  const viewNoticePresence = createPresenceValue(wantedViewNotice, PRESENCE_EXIT_MS);

  const wantedPaneNotice = createMemo<TerminalPaneNotice | null>(() =>
    statusHolds() ? null : ctrl.paneNotice(),
  );
  const paneNoticePresence = createPresenceValue(wantedPaneNotice, PRESENCE_EXIT_MS, () =>
    store.activeId(),
  );

  const restoreDismissFocus = () => {
    if (focusFirstAvailable([findNextNoticeAction(ctrl.getBodyEl())])) return;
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
        ctrl.setCreateBtnEl(el);
        ctrl.actions.pickerTriggerRef(el);
        onCleanup(() => ctrl.clearCreateBtnEl(el));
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
        connected={store.connected()}
        onSelect={(byKeyboard) => ctrl.selectItem(t(), inMenu, byKeyboard)}
        onClosePress={(byKeyboard) => ctrl.pressItemClose(t(), inMenu, byKeyboard)}
        onCloseBlur={() => ctrl.actions.rowStopConfirm.blur()}
        onContextMenu={inMenu ? undefined : (e) => ctrl.actions.openContextMenu(t(), e)}
        onStartRename={() => ctrl.startItemRename(t(), inMenu)}
      />
    );
  };

  const stageBody = (
    <div ref={ctrl.setBodyEl} class={styles.body}>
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
                  ctrl.setCreateEl(el);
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
          <Show when={connectionPresence.value()}>
            {(item) => (
              <FloatingNotice
                danger={item().kind === "error"}
                busy={item().kind === "reconnecting"}
                state={connectionPresence.visible() ? "open" : "closed"}
                animated={connectionPresence.animated()}
                inert={connectionPresence.exiting()}
                action={
                  <Switch>
                    <Match when={item().kind === "error" && item().retry}>
                      {(retry) => (
                        <NoticeAction danger onClick={() => retry()()}>
                          {t("chrome.notice.retry")}
                        </NoticeAction>
                      )}
                    </Match>
                    <Match when={item().reconnectAction === "retry" && item().retry}>
                      {(retry) => (
                        <NoticeAction onClick={() => retry()()}>
                          {t("chrome.notice.retry")}
                        </NoticeAction>
                      )}
                    </Match>
                    <Match when={item().reconnectAction === "reload"}>
                      <>
                        <Show when={item().retry}>
                          {(retry) => (
                            <NoticeAction onClick={() => retry()()}>
                              {t("chrome.notice.retry")}
                            </NoticeAction>
                          )}
                        </Show>
                        <Show when={item().reload}>
                          {(reload) => (
                            <NoticeAction onClick={() => reload()()}>
                              {t("chrome.notice.reload")}
                            </NoticeAction>
                          )}
                        </Show>
                      </>
                    </Match>
                  </Switch>
                }
              >
                {item().message}
              </FloatingNotice>
            )}
          </Show>
          <Show when={offlinePresence.value()}>
            {(item) => (
              <FloatingNotice
                busy={item().busy}
                state={offlinePresence.visible() ? "open" : "closed"}
                animated={offlinePresence.animated()}
                inert={offlinePresence.exiting()}
                action={
                  <Show when={!item().connecting && props.connection?.onOpenHosts}>
                    {(openHosts) => (
                      <NoticeAction onClick={() => openHosts()()}>
                        {t("chrome.notice.openHosts")}
                      </NoticeAction>
                    )}
                  </Show>
                }
              >
                {item().message}
              </FloatingNotice>
            )}
          </Show>
          <Show when={viewNoticePresence.value()}>
            {(item) => (
              <FloatingNotice
                danger
                state={viewNoticePresence.visible() ? "open" : "closed"}
                animated={viewNoticePresence.animated()}
                inert={viewNoticePresence.exiting()}
                onDismiss={item().kind === "action-error" ? store.clearError : undefined}
                action={
                  <Show
                    when={item().kind === "action-error"}
                    fallback={
                      <NoticeAction danger onClick={store.retryList}>
                        {t("terminals.actions.retry")}
                      </NoticeAction>
                    }
                  >
                    <NoticeDismiss
                      aria-label={t("terminals.actions.dismissError")}
                      onClick={(e) =>
                        dismissFloatingNotice(e, store.clearError, restoreDismissFocus)
                      }
                    />
                  </Show>
                }
              >
                {item().message}
              </FloatingNotice>
            )}
          </Show>
          <Show when={paneNoticePresence.value()}>
            {(item) => (
              <FloatingNotice
                danger={item().kind === "error"}
                state={paneNoticePresence.visible() ? "open" : "closed"}
                animated={paneNoticePresence.animated()}
                inert={paneNoticePresence.exiting()}
                onDismiss={item().dismiss}
                action={
                  <>
                    <Show when={item().retry}>
                      {(retry) => (
                        <NoticeAction danger={item().kind === "error"} onClick={() => retry()()}>
                          {t("terminals.actions.retry")}
                        </NoticeAction>
                      )}
                    </Show>
                    <Show when={item().dismiss}>
                      {(dismiss) => (
                        <NoticeDismiss
                          aria-label={t("terminals.actions.dismissNotice")}
                          onClick={(e) => dismissFloatingNotice(e, dismiss(), restoreDismissFocus)}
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
                ctrl.setHeaderEl(el);
                onCleanup(() => ctrl.clearHeaderEl(el));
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
                      ref={(el) => {
                        ctrl.setSwitcherBtnEl(el);
                        onCleanup(() => ctrl.clearSwitcherBtnEl(el));
                      }}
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
                  ctrl.setListEl(el);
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
                      ctrl.setToggleBtnEl(el);
                      props.stageToggleRef?.(el);
                      onCleanup(() => {
                        ctrl.clearToggleBtnEl(el);
                        props.stageToggleRef?.(undefined);
                      });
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
                disabled={!store.connected()}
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
                disabled={!store.connected() || stopping()}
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
        listRef={ctrl.setSwitcherListEl}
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
