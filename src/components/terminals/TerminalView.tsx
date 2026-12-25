import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js";
import ChevronsUpDown from "lucide-solid/icons/chevrons-up-down";
import PanelLeft from "lucide-solid/icons/panel-left";
import Pencil from "lucide-solid/icons/pencil";
import Plus from "lucide-solid/icons/plus";
import Square from "lucide-solid/icons/square";
import TerminalIcon from "lucide-solid/icons/terminal";
import { isCoarsePointer } from "../../lib/platform/media";
import { hostIdFromValue, hostValue } from "../../lib/daemon/hostOptions";
import { rawIdFromKey } from "../../lib/daemon/hostRef";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { Keyed } from "../../lib/keyed";
import {
  dismissFloatingNotice,
  findNextNoticeAction,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import {
  blockRepeatedEnter,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/keyGuards";
import { isMac } from "../../lib/interaction/keyboardShortcuts";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import { createDelayedPending } from "../../lib/pending";
import {
  createAnchoredPlacer,
  MENU_GAP,
  MENU_ORIGIN_INSET,
  placeClippedMenu,
} from "../../lib/interaction/placement";
import { createPressToggle } from "../../lib/interaction/pressToggle";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { TerminalLocation } from "../../lib/terminals/terminalLocations";
import type { TerminalInfo } from "../../lib/terminals/terminalProtocol";
import {
  terminalAlias,
  terminalLabel,
  terminalShortLabel,
  terminalSpokenName,
  terminalTooltipParts,
  type TerminalsStore,
} from "../../lib/terminals/terminalsStore";
import { createTerminalViewActions } from "../../lib/terminals/terminalViewActions";
import { touchKeyboardOpen } from "../../lib/platform/viewport";
import { AccountTag } from "../ui/AccountTag";
import { useArmAnnouncement } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { DialogHeader } from "../ui/DialogHeader";
import { DiagnosticBlock, NoticeDismiss } from "../ui/Callout";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { ShortcutHint } from "../ui/Kbd";
import { LazyBoundary } from "../ui/LazyBoundary";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { Pill } from "../ui/Pill";
import { Popover } from "../ui/Popover";
import { StopButton } from "../ui/StopButton";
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
import type { TerminalDialogProps, TerminalSignInSession } from "./TerminalDialog";
import styles from "./TerminalDialog.module.css";
import { TERMINAL_LOCATION_MENU_TITLE, TerminalLocationMenu } from "./TerminalLocationMenu";
import { TerminalCanvas } from "./terminalPaneLoader";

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

type CreatePress = MouseEvent & { currentTarget: HTMLButtonElement };

interface PickerTriggerProps {
  opensPicker: boolean;
  pickerTrigger: HTMLElement | null;
  triggerRef: (el: HTMLButtonElement) => void;
  onPress: (e: CreatePress) => void;
}

interface EmptyStateProps extends PickerTriggerProps {
  store: TerminalsStore;
  hasTabs: boolean;
  location: TerminalLocation | null;
}

function EmptyState(props: EmptyStateProps) {
  return (
    <Switch fallback={<LoadingPane label="Loading terminals" />}>
      <Match when={props.store.listState() === "ready"}>
        <ConfirmedEmpty {...props} />
      </Match>
      <Match when={props.store.listState() === "failed"}>
        <MessagePane
          error
          title="Couldn't load terminals"
          detail={props.store.listError() ?? "The host's terminal list didn't load."}
        >
          <PaneAction onClick={props.store.retryList}>Retry</PaneAction>
        </MessagePane>
      </Match>
      <Match when={props.store.listState() === "offline"}>
        <MessagePane
          icon={<TerminalIcon size={18} strokeWidth={1.85} aria-hidden="true" />}
          title="Not connected"
          detail="Terminals show here once the host reconnects."
        />
      </Match>
    </Switch>
  );
}

function ConfirmedEmpty(props: EmptyStateProps) {
  let buttonEl: HTMLButtonElement | undefined;
  const opensPicker = createMemo(() => !props.location && props.opensPicker);
  onMount(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const resting = active === document.body || active === buttonEl?.closest('[role="dialog"]');
      if (resting && !isCoarsePointer()) buttonEl?.focus({ preventScroll: true });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  return (
    <MessagePane
      icon={
        props.hasTabs ? undefined : <TerminalIcon size={18} strokeWidth={1.85} aria-hidden="true" />
      }
      title={props.hasTabs ? "Choose a terminal" : "No terminals running"}
      detail={props.hasTabs ? null : "Terminals keep running after you close this window."}
    >
      <PaneAction
        ref={(el) => {
          buttonEl = el;
          props.triggerRef(el);
        }}
        class={styles.emptyCreate}
        data-terminal-create=""
        disabled={!props.store.connected()}
        aria-haspopup={opensPicker() ? "dialog" : undefined}
        aria-expanded={opensPicker() ? props.pickerTrigger === buttonEl : undefined}
        onKeyDown={(e) => {
          blockRepeatedEnter(e);
        }}
        onClick={(e) => props.onPress(e)}
      >
        <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
        <Show when={props.location} fallback="New terminal">
          {(location) => (
            <span
              class={styles.emptyCreateLabel}
              data-tooltip={location().label}
              data-tooltip-overflow="true"
            >
              {`New terminal in ${location().label}`}
            </span>
          )}
        </Show>
      </PaneAction>
    </MessagePane>
  );
}

interface TerminalCreateButtonProps extends PickerTriggerProps {
  variant?: "ghost";
  disabled: boolean;
  creatingSlow: boolean;
}

function TerminalCreateButton(props: TerminalCreateButtonProps) {
  let buttonEl: HTMLButtonElement | undefined;
  return (
    <Button
      icon
      size="xs"
      ref={(el) => {
        buttonEl = el;
        props.triggerRef(el);
      }}
      class={styles.create}
      variant={props.variant}
      disabled={props.disabled}
      pending={props.creatingSlow}
      onKeyDown={(e) => {
        blockRepeatedEnter(e);
      }}
      onClick={(e) => props.onPress(e)}
      aria-haspopup={props.opensPicker ? "dialog" : undefined}
      aria-expanded={props.opensPicker ? props.pickerTrigger === buttonEl : undefined}
      aria-label="New terminal"
      data-tooltip="New terminal"
    >
      <Plus size={15} strokeWidth={1.85} />
    </Button>
  );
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
  onContextMenu?: (e: MouseEvent) => void;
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
      ? `Stopping ${spoken()}`
      : props.armed
        ? `Confirm stop ${spoken()}`
        : `Stop ${spoken()}`;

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
      <button
        type="button"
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
      </button>
      <Show when={showClose()}>
        <StopButton
          role={inMenu() ? "menuitem" : undefined}
          tabIndex={-1}
          class={`${styles.railClose} ${props.armed || props.stopping ? styles.railCloseArmed : ""}`}
          data-arm={props.terminal.id}
          disabled={props.stopping || !props.connected}
          aria-label={stopAriaLabel()}
          data-tooltip={props.stopping || props.armed ? undefined : "Stop terminal"}
          onClick={(e) => props.onClosePress(isKeyboardActivation(e))}
          onBlur={() => props.onCloseBlur()}
          armed={props.armed}
          stopping={props.stopping}
          confirmLabel="Confirm stop"
        />
      </Show>
    </div>
  );
}

export function SignInTerminalFailureCard(props: {
  label?: string;
  error: string | null;
  as?: "h2" | "h3";
  retrying?: boolean;
  onClose: () => void;
  onRetry?: () => void;
}) {
  const onClose = createMemo(() => props.onClose);
  const onRetry = createMemo(() => props.onRetry);
  const detail = createMemo(() =>
    props.label
      ? `The sign-in terminal for ${props.label} didn't start. Try again or close this window.`
      : "The sign-in terminal didn't start. Try again or close this window.",
  );
  const actions = createMemo(() => (
    <>
      <Button variant="ghost" size="sm" onClick={() => onClose()()}>
        Close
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
            Try again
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
      title="Couldn't start sign-in terminal"
      detail={detail()}
      actions={actions()}
    >
      <Show when={props.error}>{(message) => <DiagnosticBlock>{message()}</DiagnosticBlock>}</Show>
    </EditorialCompactCard>
  );
}

const SWITCHER_FIRST: readonly string[] = [
  '[role="menuitemradio"][aria-checked="true"]',
  MENU_ITEMS,
];

export default function TerminalView(props: TerminalViewProps) {
  const railId = createUniqueId();
  const store = untrack(() => props.store);
  const moveInMenu = createRovingFocus({ items: MENU_ITEMS, reveal: true });
  const signInSession = createMemo<TerminalSignInSession | null>(
    (shown) => (store.isOpen() ? (props.signInSession ?? null) : shown),
    null,
  );
  const isSplitMode = createMemo(() => !props.isMobile && !signInSession());
  const closeLabel = createMemo(() => (signInSession() ? "Close sign-in" : "Close terminals"));
  const creatingSlow = createDelayedPending(() => store.creating());
  const keybar = () => props.isMobile || touchKeyboardOpen();
  const tabs = createMemo(() => [...store.groups().local, ...store.groups().other]);
  const pickDisabled = createMemo(() => !store.connected() || store.creating());
  const label = () => {
    const active = store.active();
    return active ? terminalSpokenName(active) : "Terminal";
  };
  const notice = () =>
    store.actionError() ??
    (store.activeId() && store.listState() === "failed"
      ? (store.listError() ?? "Couldn't load terminals.")
      : null);

  let listEl: HTMLDivElement | undefined;
  let headerEl: HTMLDivElement | undefined;
  let switcherListEl: HTMLDivElement | undefined;
  let switcherBtnEl: HTMLButtonElement | undefined;
  let toggleBtnEl: HTMLButtonElement | undefined;
  let createBtnEl: HTMLButtonElement | undefined;
  let createEl: HTMLButtonElement | undefined;
  let closeEl: HTMLButtonElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  const [splitHeaderEl, setSplitHeaderEl] = createSignal<HTMLDivElement | undefined>();

  createEffect(() => {
    const el = splitHeaderEl();
    const btn = el?.querySelector<HTMLButtonElement>('[data-tooltip="Close"]') ?? undefined;
    closeEl = btn;
    props.stageCloseRef?.(btn);
    onCleanup(() => {
      if (closeEl === btn) closeEl = undefined;
      props.stageCloseRef?.(undefined);
    });
  });

  const actions = createTerminalViewActions({
    store,
    tabs,
    railCollapsed: () => props.railCollapsed,
    getListEl: () => (switcher() ? switcherListEl : isSplitMode() ? listEl : headerEl),
    getBodyEl: () => bodyEl,
    getSwitcherEl: () => switcherBtnEl,
    getToggleEl: () => toggleBtnEl,
    getCreateEl: () => createBtnEl ?? createEl,
    getCloseEl: () =>
      closeEl ?? headerEl?.querySelector<HTMLButtonElement>('[data-tooltip="Close"]') ?? undefined,
  });
  useArmAnnouncement(actions.menuStopConfirm.isArmed, () => "Confirm stop");

  const switcherPress = createPressToggle(() => switcher() !== null);
  const [switcher, setSwitcher] = createSignal<{
    trigger: HTMLElement;
    byKeyboard: boolean;
  } | null>(null);
  createEffect(() => {
    if (!store.isOpen() || isSplitMode() || tabs().length === 0) setSwitcher(null);
  });
  const switcherFocus = createMemo(() => (switcher()?.byKeyboard ? SWITCHER_FIRST : undefined));
  const switcherMotion = createMemo<"none" | undefined>((prev) => {
    const cur = switcher();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });
  const contextMenuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = actions.contextMenu();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });
  const activeTitle = createMemo(() => {
    const active = store.active();
    return active ? terminalShortLabel(active) : "Terminals";
  });
  const paneTitle = createMemo(() => {
    const active = store.active();
    if (active) return terminalLabel(active);
    return props.railCollapsed ? "Terminals" : "Terminal";
  });
  const activeHostLabel = createMemo(() => {
    const id = store.activeId();
    return id ? store.hostLabelFor(id) : null;
  });
  const pickerHosts = createMemo(() => store.onlineHosts());
  const pickerHostId = createMemo(() => {
    const value = actions.pickerHost();
    return pickerHosts().some((h) => h.value === value) ? hostIdFromValue(value) : null;
  });
  const pickerSections = createMemo(() => store.locations(pickerHostId()));
  const currentLocation = createMemo(() => {
    const hostId = store.quickCreateScope()?.hostId ?? null;
    if (hostId && !store.onlineHosts().some((h) => h.value === hostId)) return null;
    return store.locations(hostId).current;
  });
  const opensPicker = createMemo(
    () => actions.picker() !== null || actions.soleLocation() === null,
  );
  const [terminalFocused, setTerminalFocused] = createSignal(false);
  const [keyboardExitCue, setKeyboardExitCue] = createSignal(false);
  const [pickerByKeyboard, setPickerByKeyboard] = createSignal(false);
  let lastInputWasKeyboard = false;
  createEffect(() => {
    if (!store.isOpen()) {
      setKeyboardExitCue(false);
      lastInputWasKeyboard = false;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKeyEvent(e)) return;
      lastInputWasKeyboard = true;
      if (terminalFocused()) setKeyboardExitCue(true);
    };
    const onPointerDown = () => {
      lastInputWasKeyboard = false;
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    onCleanup(() => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    });
  });
  createEffect(() => {
    if (!store.active()) setKeyboardExitCue(false);
  });
  const handleTerminalFocusChange = (focused: boolean) => {
    setTerminalFocused(focused);
    if (focused) {
      if (lastInputWasKeyboard) setKeyboardExitCue(true);
    } else {
      setKeyboardExitCue(false);
    }
  };
  const pickerMotion = createMemo<"none" | undefined>((prev) => {
    const cur = actions.picker();
    return cur ? (pickerByKeyboard() ? "none" : undefined) : prev;
  });
  const exitHintLabel = () => (isMac() ? "⌃⇧Esc or F6 to leave" : "Ctrl+Shift+Esc or F6 to leave");
  const showExitHint = () => terminalFocused() && (!isCoarsePointer() || keyboardExitCue());
  const exitHint = () => (
    <Show when={store.active() && (!isCoarsePointer() || keyboardExitCue())}>
      <ShortcutHint
        variant="plain"
        class={styles.exitHint}
        data-terminal-exit-hint=""
        data-always-visible="true"
        data-visible={showExitHint() ? "true" : undefined}
        aria-hidden="true"
      >
        {exitHintLabel()}
      </ShortcutHint>
    </Show>
  );
  const pressCreate = (e: CreatePress) => {
    const byKbd = isKeyboardActivation(e);
    if (byKbd) lastInputWasKeyboard = true;
    setPickerByKeyboard(byKbd);
    actions.pressCreate(e.currentTarget, byKbd);
  };
  const pressEmptyCreate = (e: CreatePress) => {
    const byKbd = isKeyboardActivation(e);
    if (byKbd) lastInputWasKeyboard = true;
    const location = currentLocation();
    if (location) actions.pickLocation(location, byKbd);
    else pressCreate(e);
  };
  const createButton = (variant?: "ghost") => (
    <TerminalCreateButton
      variant={variant}
      disabled={pickDisabled()}
      creatingSlow={creatingSlow()}
      opensPicker={opensPicker()}
      pickerTrigger={actions.picker()}
      triggerRef={(el) => {
        createBtnEl = el;
        actions.pickerTriggerRef(el);
        onCleanup(() => {
          if (createBtnEl === el) createBtnEl = undefined;
        });
      }}
      onPress={pressCreate}
    />
  );

  const tabbableTerminalId = createMemo(() => {
    const list = tabs();
    const active = store.activeId();
    if (active && list.some((t) => t.id === active)) return active;
    return list[0]?.id ?? null;
  });

  const renderItem = (variant: "rail" | "switcher", t: () => TerminalInfo) => {
    const inMenu = variant === "switcher";
    return (
      <TerminalListItem
        variant={variant}
        terminal={t()}
        hostLabel={store.hostLabelFor(t().id)}
        selected={t().id === store.activeId()}
        tabbable={t().id === tabbableTerminalId()}
        armed={actions.rowStopConfirm.isArmed(t().id)}
        stopping={store.isStopping(t().id)}
        connected={store.connected()}
        onSelect={(byKeyboard) => {
          if (byKeyboard) lastInputWasKeyboard = true;
          const origin = inMenu ? (switcherBtnEl ?? null) : document.activeElement;
          if (inMenu) setSwitcher(null);
          actions.selectAndFocusPane(t().id, byKeyboard, origin);
        }}
        onClosePress={(byKeyboard) => {
          const confirming = actions.rowStopConfirm.isArmed(t().id);
          if (confirming && byKeyboard) ignoreHeldKey("Enter");
          actions.rowStopConfirm.press(t().id);
          if (inMenu && confirming) setSwitcher(null);
        }}
        onCloseBlur={() => actions.rowStopConfirm.blur()}
        onContextMenu={inMenu ? undefined : (e) => actions.openContextMenu(t(), e)}
        onStartRename={() => {
          actions.startRename(t());
          if (inMenu) setSwitcher(null);
        }}
      />
    );
  };

  const stageBody = (
    <div
      ref={(el) => {
        bodyEl = el;
      }}
      class={styles.body}
    >
      <Switch
        fallback={
          <Show
            when={signInSession()}
            fallback={
              <EmptyState
                store={store}
                hasTabs={tabs().length > 0}
                location={currentLocation()}
                opensPicker={opensPicker()}
                pickerTrigger={actions.picker()}
                triggerRef={(el) => {
                  createEl = el;
                  actions.pickerTriggerRef(el);
                }}
                onPress={pressEmptyCreate}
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
          <LoadingPane label="Starting terminal" />
        </Match>
        <Match when={store.activeId()} keyed>
          {(id) => {
            const client = createMemo(() => store.clientForTerminal(id));
            return (
              <LazyBoundary title="Couldn't load the terminal" label="Loading terminal">
                <TerminalCanvas
                  open={store.isOpen()}
                  client={client()}
                  terminalId={rawIdFromKey(id)}
                  label={label()}
                  keybar={keybar()}
                  autofocus={actions.paneAutofocus(id)}
                  autofocusOrigin={actions.autofocusOrigin()}
                  escapeCloses={Boolean(signInSession())}
                  railGliding={props.railGliding}
                  onExitFocus={actions.exitTerminalFocus}
                  onFocusChange={handleTerminalFocusChange}
                />
              </LazyBoundary>
            );
          }}
        </Match>
      </Switch>
      <Show when={!signInSession() || store.activeId()}>
        <div class={styles.notices}>
          <Show when={notice()}>
            {(message) => (
              <FloatingNotice
                danger
                onDismiss={store.actionError() ? store.clearError : undefined}
                action={
                  <Show
                    when={store.actionError()}
                    fallback={
                      <NoticeAction danger onClick={store.retryList}>
                        Retry
                      </NoticeAction>
                    }
                  >
                    <NoticeDismiss
                      aria-label="Dismiss error"
                      onClick={(e) =>
                        dismissFloatingNotice(e, store.clearError, () => {
                          if (focusFirstAvailable([findNextNoticeAction(bodyEl)])) return;
                          actions.exitTerminalFocus();
                        })
                      }
                    />
                  </Show>
                }
              >
                {message()}
              </FloatingNotice>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );

  const signInLabel = () => {
    const session = signInSession();
    return session ? `Sign in to ${session.label}` : null;
  };

  return (
    <>
      <Show
        when={isSplitMode()}
        fallback={
          <>
            <DialogHeader
              ref={(el) => {
                props.chromeRef(el);
                headerEl = el;
                onCleanup(() => {
                  if (headerEl === el) headerEl = undefined;
                });
              }}
              class={styles.bar}
              title={signInLabel() ?? (tabs().length > 0 ? activeTitle() : "Terminals")}
              titleContent={
                signInLabel() ? (
                  <span class={styles.signInBar}>
                    <TerminalIcon
                      size={15}
                      strokeWidth={1.85}
                      class={styles.signInIcon}
                      aria-hidden="true"
                    />
                    <span class={styles.signInTitle}>{signInLabel()}</span>
                  </span>
                ) : tabs().length > 0 ? (
                  <span class={styles.strip}>
                    <button
                      ref={(el) => {
                        switcherBtnEl = el;
                        onCleanup(() => {
                          if (switcherBtnEl === el) switcherBtnEl = undefined;
                        });
                      }}
                      type="button"
                      class={styles.switcher}
                      aria-haspopup="menu"
                      aria-expanded={switcher() !== null ? "true" : "false"}
                      aria-keyshortcuts="F2"
                      onPointerDown={switcherPress.press}
                      onClick={(e) => {
                        const trigger = e.currentTarget;
                        const byKeyboard =
                          e.detail === 0 && !("pointerType" in e && Boolean(e.pointerType));
                        const wasOpen = switcherPress.closes(e) || switcher() !== null;
                        actions.rowStopConfirm.disarm();
                        setSwitcher(wasOpen ? null : { trigger, byKeyboard });
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.defaultPrevented ||
                          isImeKeyEvent(e) ||
                          e.metaKey ||
                          e.ctrlKey ||
                          e.altKey ||
                          e.shiftKey
                        ) {
                          return;
                        }
                        const active = store.active();
                        if (e.key === "F2" && active && !e.repeat) {
                          e.preventDefault();
                          actions.startRename(active);
                        } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && switcher()) {
                          e.preventDefault();
                          const target = switcherListEl?.querySelector<HTMLElement>(
                            '[role="menuitemradio"][aria-checked="true"]',
                          );
                          target?.focus({ preventScroll: true });
                          if (target && typeof target.scrollIntoView === "function") {
                            target.scrollIntoView({ block: "nearest", inline: "nearest" });
                          }
                        }
                      }}
                    >
                      <Show when={store.active()}>
                        <StatusDot tone="neutral" />
                      </Show>
                      <span class={styles.switcherText}>
                        <span class={styles.switcherTitle}>{activeTitle()}</span>
                        <Show when={activeHostLabel()}>
                          {(host) => <span class={styles.switcherHost}>{host()}</span>}
                        </Show>
                      </span>
                      <Show when={tabs().length > 1}>
                        <Pill size="sm" tone="neutral">
                          {tabs().length}
                        </Pill>
                      </Show>
                      <span class={styles.srOnly}>
                        {tabs().length > 1 ? " terminals, switch terminal" : ", switch terminal"}
                      </span>
                      <ChevronsUpDown
                        size={14}
                        strokeWidth={1.85}
                        class={styles.switcherChevron}
                        aria-hidden="true"
                      />
                    </button>
                  </span>
                ) : undefined
              }
              action={
                <>
                  {exitHint()}
                  <Show when={!signInSession()}>{createButton("ghost")}</Show>
                </>
              }
              closeLabel={closeLabel()}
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
                <h2 class={`${split.railTitle} ${styles.railTitle}`}>Terminals</h2>
                {createButton("ghost")}
              </div>
              <div
                ref={(el) => {
                  listEl = el;
                  attachScrollFade(el);
                  attachHoverGlide(el, {
                    rows: `.${styles.railRowWrap}`,
                    isSelected: (row) => row.dataset.active === "true",
                  });
                }}
                class={`${split.railNav} ${styles.railNav}`}
                role="group"
                aria-label="Terminals"
                onKeyDown={actions.onRailKeyDown}
              >
                <Show
                  when={tabs().length > 0}
                  fallback={
                    <Show when={store.listState() === "ready" && !store.creating()}>
                      <InlineEmpty>No terminals</InlineEmpty>
                    </Show>
                  }
                >
                  <Keyed each={tabs()} by={(t) => t.id}>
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
                setSplitHeaderEl(el);
                onCleanup(() => {
                  setSplitHeaderEl((prev) => (prev === el ? undefined : prev));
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
                      toggleBtnEl = el;
                      props.stageToggleRef?.(el);
                      onCleanup(() => {
                        if (toggleBtnEl === el) toggleBtnEl = undefined;
                        props.stageToggleRef?.(undefined);
                      });
                    }}
                    aria-label={props.railCollapsed ? "Show terminal list" : "Hide terminal list"}
                    aria-expanded={!props.railCollapsed}
                    aria-controls={!props.railCollapsed ? railId : undefined}
                    data-tooltip="Toggle terminal list"
                    onClick={() => props.onToggleRail()}
                  >
                    <PanelLeft size={15} strokeWidth={1.85} />
                  </Button>
                  <Show when={props.railCollapsed}>{createButton("ghost")}</Show>
                </>
              }
              title={paneTitle()}
              titleContent={
                !store.active() && !props.railCollapsed ? (
                  <span class={styles.srOnly}>Terminal</span>
                ) : (
                  <span
                    class={styles.paneTitle}
                    data-tooltip={paneTitle()}
                    data-tooltip-overflow="true"
                  >
                    {paneTitle()}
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
              closeLabel="Close terminals"
              onClose={() => props.onClose()}
            />
            {stageBody}
          </div>
        </div>
      </Show>

      <Popover
        when={actions.menuTerminal()}
        anchor={() => actions.contextMenu()?.anchor}
        place={placeClippedMenu}
        motion={contextMenuMotion()}
        byKeyboard={Boolean(actions.contextMenu()?.byKeyboard)}
        instantOpen
        onClose={() => actions.closeContextMenu()}
        class={styles.tabActions}
        data-blinking={actions.menuBlink.isBlinking() ? "true" : undefined}
        role="menu"
        aria-label="Terminal actions"
        onKeyDown={moveInMenu}
      >
        {(terminal) => {
          const stopping = () => store.isStopping(terminal().id);
          const confirming = () =>
            actions.menuStopConfirm.isArmed() ||
            actions.menuBlink.blinkingKey() === "stop" ||
            stopping();
          return (
            <div
              ref={(el) => {
                actions.setContextMenuEl(el);
                const frame = requestAnimationFrame(() => {
                  const target = el.querySelector<HTMLElement>(FIRST_MENU_ITEM);
                  target?.focus({ preventScroll: true });
                  if (target && typeof target.scrollIntoView === "function") {
                    target.scrollIntoView({ block: "nearest", inline: "nearest" });
                  }
                });
                onCleanup(() => cancelAnimationFrame(frame));
                attachMenuGlide(el);
                attachRovingTabIndex(el, { items: MENU_ITEMS });
              }}
              class={rows.scroll}
            >
              <button
                type="button"
                role="menuitem"
                class={rows.row}
                disabled={!store.connected()}
                onClick={() => actions.startRename(terminal())}
              >
                <span class={rows.rowLeft}>
                  <Pencil size={15} strokeWidth={1.85} class={rows.rowIcon} aria-hidden="true" />
                  <span class={rows.rowLabel}>Rename</span>
                </span>
                <ShortcutHint variant="caps" keys={["F2"]} aria-hidden="true" />
              </button>
              <button
                type="button"
                role="menuitem"
                data-arm={terminal().id}
                data-selected-blink={
                  actions.menuBlink.blinkingKey() === "stop" ? "true" : undefined
                }
                class={`${rows.row} ${confirming() ? rows.rowDanger : ""}`}
                disabled={!store.connected() || stopping()}
                onKeyDown={(e) => {
                  blockRepeatedEnter(e);
                }}
                onClick={(e) => {
                  if (actions.menuBlink.isBlinking()) return;
                  if (actions.menuStopConfirm.isArmed() && isKeyboardActivation(e)) {
                    ignoreHeldKey("Enter");
                  }
                  actions.menuStopConfirm.press();
                }}
                onBlur={actions.menuStopConfirm.blur}
              >
                <span class={rows.rowLeft}>
                  <Square
                    size={12}
                    fill="currentColor"
                    strokeWidth={0}
                    class={confirming() ? undefined : rows.rowIcon}
                    aria-hidden="true"
                  />
                  <span class={rows.rowLabel}>
                    <BusyLabel busy={stopping()} label="Stopping" size={13} inheritColor>
                      {confirming() ? "Confirm stop" : "Stop terminal"}
                    </BusyLabel>
                  </span>
                </span>
              </button>
            </div>
          );
        }}
      </Popover>

      <Popover
        when={switcher()}
        anchor={() => switcher()?.trigger}
        place={placeLocationMenu}
        motion={switcherMotion()}
        instantOpen
        onClose={() => {
          actions.rowStopConfirm.disarm();
          setSwitcher(null);
        }}
        onKeyDown={moveInMenu}
        initialFocus={switcherFocus()}
        class={styles.switcherMenu}
        role="menu"
        aria-label="Terminals"
      >
        {() => (
          <div
            ref={(el) => {
              switcherListEl = el;
              attachScrollFade(el);
              attachHoverGlide(el, {
                rows: `.${styles.railRowWrap}`,
                isSelected: (row) => row.dataset.active === "true",
              });
              attachRovingTabIndex(el, { items: MENU_ITEMS });
            }}
            class={rows.scroll}
            role="presentation"
          >
            <Keyed each={tabs()} by={(t) => t.id}>
              {(t) => renderItem("switcher", t)}
            </Keyed>
          </div>
        )}
      </Popover>

      <Popover
        when={actions.picker()}
        anchor={() => actions.picker() ?? undefined}
        place={placeLocationMenu}
        motion={pickerMotion()}
        byKeyboard={pickerByKeyboard()}
        instantOpen
        onClose={() => actions.setPicker(null)}
        class={styles.locationMenu}
        role="dialog"
        aria-label={TERMINAL_LOCATION_MENU_TITLE}
      >
        {() => (
          <TerminalLocationMenu
            sections={pickerSections()}
            hosts={pickerHosts()}
            selectedHost={hostValue(pickerHostId())}
            onHostChange={actions.setPickerHost}
            disabled={pickDisabled()}
            autofocus={pickerByKeyboard() || !isCoarsePointer()}
            onPick={(location, byKeyboard) => {
              if (byKeyboard) lastInputWasKeyboard = true;
              actions.pickLocation(location, byKeyboard);
            }}
          />
        )}
      </Popover>
    </>
  );
}
