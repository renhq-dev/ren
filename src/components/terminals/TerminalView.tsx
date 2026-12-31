import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createUniqueId, Match, Show, Switch, untrack } from "solid-js";
import ChevronsUpDown from "@lucide/solid/icons/chevrons-up-down";
import PanelLeft from "@lucide/solid/icons/panel-left";
import Pencil from "@lucide/solid/icons/pencil";
import Square from "@lucide/solid/icons/square";
import TerminalIcon from "@lucide/solid/icons/terminal";
import { hostValue } from "../../lib/daemon/hostOptions";
import { hostIdFromKey, rawIdFromKey } from "../../lib/daemon/hostRef";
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
import { selectionSnapRef } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import { hoverGlideRef } from "../../lib/motion/hoverGlide";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { isCoarsePointer } from "../../lib/platform/media";
import type { TerminalInfo } from "../../lib/terminals/terminalProtocol";
import {
  terminalAlias,
  terminalShortLabel,
  terminalSpokenName,
  terminalTooltipParts,
} from "../../lib/terminals/terminalsStore";
import { createTerminalViewController } from "../../lib/terminals/terminalViewController";
import { HostTag } from "../ui/HostTag";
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
import {
  BusyLabel,
  FloatingNotice,
  InlineEmpty,
  LoadingPane,
  MessagePane,
  NoticeAction,
  PaneAction,
} from "../ui/States";
import { StatusDot } from "../ui/StatusDot";
import { StopButton } from "../ui/StopButton";
import type { TerminalDialogProps, TerminalNoticeDescriptor } from "./TerminalDialog";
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
  const inMenu = createMemo(() => props.variant === "switcher");
  const selected = createMemo(() => props.selected);
  const onSelect = createMemo(() => props.onSelect);
  const onStartRename = createMemo(() => props.onStartRename);
  const onClosePress = createMemo(() => props.onClosePress);
  const onCloseBlur = createMemo(() => props.onCloseBlur);
  const onContextMenu = createMemo(() => props.onContextMenu);
  const label = () => terminalShortLabel(props.terminal);
  const spoken = () => terminalSpokenName(props.terminal);
  const alias = () => {
    const name = terminalAlias(props.terminal);
    return name === label() ? "" : name;
  };
  const tip = () => terminalTooltipParts(props.terminal);
  const showClose = () => !inMenu() || selected();
  const isFailedStart = () => props.terminal.startup?.kind === "failed";
  const stopAriaLabel = () =>
    props.stopping
      ? t("terminals.item.stoppingAria", { name: spoken() })
      : isFailedStart()
        ? t("terminals.item.dismissAria", { name: spoken() })
        : props.armed
          ? t("terminals.item.confirmStopAria", { name: spoken() })
          : t("terminals.item.stopAria", { name: spoken() });

  const rowClass = () =>
    inMenu()
      ? `${rows.row} ${selected() ? rows.rowActive : ""} ${styles.railRowWrap} ${styles.switcherRow}`
      : `${split.railRowWrap} ${selected() ? split.railRowActive : ""} ${styles.railRowWrap}`;

  return (
    <div
      ref={selectionSnapRef(selected)}
      class={rowClass()}
      role={inMenu() ? "none" : undefined}
      data-active={selected() ? "true" : undefined}
      data-terminal-row={props.terminal.id}
      data-host-id={hostIdFromKey(props.terminal.id) ?? ""}
      onContextMenu={(e) => onContextMenu()?.(e)}
    >
      <BaseButton
        role={inMenu() ? "menuitemradio" : undefined}
        aria-checked={inMenu() ? (selected() ? "true" : "false") : undefined}
        data-focus-key={`terminal:${props.terminal.id}`}
        aria-current={selected() ? "true" : undefined}
        aria-keyshortcuts="F2"
        tabindex={inMenu() || !props.tabbable ? -1 : 0}
        class={styles.railRowMain}
        data-tooltip={inMenu() ? undefined : tip().title}
        data-tooltip-detail={inMenu() ? undefined : tip().detail}
        data-tooltip-overflow={inMenu() || tip().title !== label() ? undefined : "true"}
        onPointerDown={(e) => {
          tappedSelected = inMenu() && e.pointerType === "touch" && selected();
        }}
        onClick={(e) => {
          const rename = tappedSelected;
          tappedSelected = false;
          if (rename) onStartRename()();
          else onSelect()(e.detail === 0);
        }}
        onDblClick={() => onStartRename()()}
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
          onStartRename()();
        }}
      >
        <Show
          when={props.terminal.startup}
          fallback={<TerminalIcon size={14} strokeWidth={1.85} aria-hidden="true" />}
        >
          {(start) => (
            <StatusDot
              class={styles.startDot}
              tone={start().kind === "failed" ? "danger" : "accent"}
            />
          )}
        </Show>
        <span class={styles.railRowName} translate="no">
          {label()}
        </span>
        <HostTag compact class={styles.hostTag} label={props.hostLabel} />
        <Show when={alias()}>
          {(name) => (
            <span class={styles.railRowAlias} translate="no">
              {name()}
            </span>
          )}
        </Show>
      </BaseButton>
      <Show when={showClose()}>
        <StopButton
          role={inMenu() ? "menuitem" : undefined}
          tabindex={-1}
          class={`${styles.railClose} ${props.armed || props.stopping ? styles.railCloseArmed : ""}`}
          data-arm={props.terminal.id}
          disabled={props.stopping || (!props.connected && !props.terminal.startup)}
          aria-label={stopAriaLabel()}
          data-tooltip={
            props.stopping || props.armed
              ? undefined
              : isFailedStart()
                ? t("terminals.actions.dismiss")
                : t("terminals.actions.stop")
          }
          data-tooltip-detail={
            props.stopping || props.armed || isFailedStart()
              ? undefined
              : t("terminals.actions.stopDetail")
          }
          onClick={(e) => onClosePress()(isKeyboardActivation(e))}
          onBlur={() => onCloseBlur()()}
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
  const title = createMemo(() =>
    props.label
      ? t("terminals.signIn.failedTitleNamed", { label: props.label })
      : t("terminals.signIn.failedTitle"),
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
            {t("terminals.actions.retry")}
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
      title={title()}
      actions={actions()}
    >
      <Show when={props.error}>{(message) => <DiagnosticBlock>{message()}</DiagnosticBlock>}</Show>
    </EditorialCompactCard>
  );
}

function TerminalNoticeItem(props: {
  presence: ReturnType<typeof createPresenceValue<TerminalNoticeDescriptor>>;
  onRestoreFocus: () => void;
}) {
  const onRestoreFocus = createMemo(() => props.onRestoreFocus);
  const presence = createMemo(() => props.presence);
  const handleSwipeDismiss = (el?: HTMLElement) => {
    const dismiss = presence().value()?.dismiss?.run;
    if (dismiss) dismissSwipedFloatingNotice(el, dismiss, onRestoreFocus());
  };

  return (
    <Show when={presence().value()}>
      {(item) => (
        <FloatingNotice
          danger={item().danger}
          busy={item().busy}
          state={presence().visible() ? "open" : "closed"}
          animated={presence().animated()}
          inert={presence().exiting()}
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
  const onClose = createMemo(() => props.onClose);
  const onToggleRail = createMemo(() => props.onToggleRail);
  const stageCloseRef = untrack(() => props.stageCloseRef);
  const ctrl = createTerminalViewController({
    store,
    isMobile: () => props.isMobile,
    signInSession: () => props.signInSession,
    railCollapsed: () => props.railCollapsed,
    onStageCloseRef: (el) => stageCloseRef?.(el),
  });
  useArmAnnouncement(ctrl.actions.menuStopConfirm.isArmed, () =>
    t("terminals.actions.confirmStop"),
  );

  const wantedConnection = createMemo(() => props.connection?.notice() ?? null);
  const connectionPresence = createPresenceValue(wantedConnection, PRESENCE_EXIT_MS);
  const connectionHolds = () => wantedConnection() !== null || connectionPresence.value() !== null;

  const wantedOffline = createMemo<TerminalNoticeDescriptor | null>(() => {
    if (connectionHolds()) return null;
    const offline = props.connection?.offlineHost?.() ?? null;
    if (!offline) return null;
    const onOpenHosts = props.connection?.onOpenHosts;
    return {
      busy: offline.kind !== "offline",
      message: offline.message,
      actions:
        offline.kind !== "connecting" && onOpenHosts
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

  const starting = () => (
    <Pill tone="accent" role="status">
      {t("terminals.loading.startingLabel")}
    </Pill>
  );

  const bindTrigger = (key: "createBtn" | "create") => (el: HTMLButtonElement) => {
    const clear = ctrl.bindRef(key, el);
    const detach = ctrl.actions.pickerTriggerRef(el);
    return () => {
      clear();
      detach();
    };
  };
  const createButton = (variant?: "ghost") => (
    <TerminalCreateButton
      variant={variant}
      disabled={ctrl.pickDisabled()}
      creatingSlow={ctrl.creatingSlow()}
      opensPicker={ctrl.opensPicker()}
      pickerTrigger={ctrl.actions.picker()}
      triggerRef={bindTrigger("createBtn")}
      onPress={ctrl.pressCreate}
    />
  );

  const switcherAriaLabel = createMemo(() => {
    const host = ctrl.activeHostLabel();
    const title = host
      ? t("terminals.switcher.titleWithHost", { title: ctrl.activeTitle(), host })
      : ctrl.activeTitle();
    return ctrl.tabs().length > 1
      ? t("terminals.switcher.multipleAria", { title, count: ctrl.tabs().length })
      : t("terminals.switcher.singleAria", { title });
  });

  const renderItem = (variant: "rail" | "switcher", t: () => TerminalInfo) => {
    const inMenu = variant === "switcher";
    return (
      <TerminalListItem
        variant={variant}
        terminal={t()}
        hostLabel={store.keyHostLabelFor(t().id)}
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
                triggerRef={bindTrigger("create")}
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
                  onClose={onClose()}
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
        <Match when={ctrl.failure()}>
          {(failure) => (
            <MessagePane error title={t("terminals.error.startTitle")} detail={failure().message}>
              <div class={styles.failureActions}>
                <PaneAction
                  onClick={(e) =>
                    ctrl.pressItemClose(failure().terminal, false, isKeyboardActivation(e))
                  }
                >
                  {t("terminals.actions.dismiss")}
                </PaneAction>
                <PaneAction
                  primary
                  disabled={ctrl.pickDisabled() || !store.isTerminalOnline(failure().terminal.id)}
                  onClick={(e) =>
                    ctrl.actions.retryCreate(failure().terminal, isKeyboardActivation(e))
                  }
                >
                  {t("terminals.actions.retry")}
                </PaneAction>
              </div>
            </MessagePane>
          )}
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
                  startup={ctrl.startup()}
                  onStartupStatus={(status) => store.finishStartup(id, status)}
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
              ref={ownedRef((el) => {
                props.chromeRef(el);
                return ctrl.bindRef("header", el);
              })}
              class={styles.bar}
              title={
                signInLabel() ??
                (ctrl.tabs().length > 0 ? ctrl.activeTitle() : t("terminals.title"))
              }
              leading={
                signInLabel() ? (
                  <TerminalIcon
                    size={15}
                    strokeWidth={1.85}
                    class={styles.signInIcon ?? ""}
                    aria-hidden="true"
                  />
                ) : undefined
              }
              titleContent={
                !signInLabel() && ctrl.tabs().length > 0 ? (
                  <span class={styles.strip}>
                    <BaseButton
                      ref={ownedRef((el) => ctrl.bindRef("switcherBtn", el))}
                      class={styles.switcher}
                      aria-haspopup="menu"
                      aria-expanded={ctrl.switcher() !== null ? "true" : "false"}
                      aria-keyshortcuts="F2"
                      aria-label={switcherAriaLabel()}
                      onPointerDown={ctrl.switcherPress.press}
                      onClick={ctrl.onSwitcherClick}
                      onKeyDown={ctrl.onSwitcherKeyDown}
                    >
                      <Show when={store.active()}>
                        <StatusDot
                          tone={ctrl.failure() ? "danger" : ctrl.startup() ? "accent" : "neutral"}
                        />
                      </Show>
                      <span class={styles.switcherTitle} aria-hidden="true">
                        {ctrl.activeTitle()}
                      </span>
                      <HostTag compact label={ctrl.activeHostLabel()} />
                      <Show when={ctrl.tabs().length > 1}>
                        <Pill size="sm" tone="neutral" aria-hidden="true">
                          {ctrl.tabs().length}
                        </Pill>
                      </Show>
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
                  <Show when={ctrl.starting()} fallback={exitHint()}>
                    {starting()}
                  </Show>
                  <Show when={!ctrl.signInSession()}>{createButton("ghost")}</Show>
                </>
              }
              closeLabel={ctrl.closeLabel()}
              onClose={() => onClose()()}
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
              ref={ownedRef((el) => {
                const railRef = props.railRef;
                railRef?.(el);
                return () => railRef?.(undefined);
              })}
              class={split.rail}
              inert={props.railCollapsed}
            >
              <div class={split.railHeader}>
                <h2 class={`${split.railTitle} ${styles.railTitle}`}>{t("terminals.title")}</h2>
                {createButton("ghost")}
              </div>
              <div
                ref={[
                  (el) => {
                    ctrl.bindRef("list", el);
                  },
                  scrollFadeRef(),
                  hoverGlideRef({
                    rows: `.${styles.railRowWrap}`,
                    isSelected: (row) => row.dataset.active === "true",
                  }),
                ]}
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
            ref={ownedRef((el) => {
              const stageRef = props.stageRef;
              stageRef?.(el);
              return () => stageRef?.(undefined);
            })}
            class={`${split.pane} ${styles.pane}`}
          >
            <DialogHeader
              ref={ownedRef((el) => {
                props.chromeRef(el);
                ctrl.setSplitHeaderEl(el);
                return () => {
                  ctrl.setSplitHeaderEl((prev) => (prev === el ? undefined : prev));
                };
              })}
              class={`${split.paneHeader} ${styles.paneHeader}`}
              leading={
                <>
                  <Button
                    icon
                    size="xs"
                    variant="ghost"
                    ref={ownedRef((el) => {
                      const clear = ctrl.bindRef("toggleBtn", el);
                      const stageToggleRef = props.stageToggleRef;
                      stageToggleRef?.(el);
                      return () => {
                        clear();
                        stageToggleRef?.(undefined);
                      };
                    })}
                    aria-label={
                      props.railCollapsed
                        ? t("terminals.actions.showList")
                        : t("terminals.actions.hideList")
                    }
                    aria-expanded={!props.railCollapsed ? "true" : "false"}
                    aria-controls={!props.railCollapsed ? railId : undefined}
                    data-tooltip={t("terminals.actions.toggleList")}
                    onClick={() => onToggleRail()()}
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
              meta={<HostTag class={styles.paneHostTag} label={ctrl.activeHostLabel()} />}
              action={
                <>
                  <Show when={ctrl.starting()}>{starting()}</Show>
                  {exitHint()}
                </>
              }
              closeLabel={t("terminals.close")}
              onClose={() => onClose()()}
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
        aria-label={t("terminals.actions.menuAria")}
        reveal
        listRef={(el) => {
          const frame = requestAnimationFrame(() => {
            const target = el.querySelector<HTMLElement>(FIRST_MENU_ITEM);
            target?.focus({ preventScroll: true });
            if (target && typeof target.scrollIntoView === "function") {
              target.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
          });
          return () => cancelAnimationFrame(frame);
        }}
      >
        {(terminal) => {
          const online = () => store.isTerminalOnline(terminal().id);
          const stopping = () => store.isStopping(terminal().id);
          const confirming = () => ctrl.actions.menuStopConfirm.isArmed() || stopping();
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
