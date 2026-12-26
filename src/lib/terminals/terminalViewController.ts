import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { hostIdFromValue, PRIMARY_HOST_VALUE, type HostOption } from "../daemon/hostOptions";
import { t } from "../i18n/runtime";
import { ignoreHeldKey } from "../interaction/heldEnter";
import { isImeKeyEvent, isKeyboardActivation } from "../interaction/keyGuards";
import { isMac } from "../interaction/keyboardShortcuts";
import { createPressToggle } from "../interaction/pressToggle";
import { createKeyedSignal } from "../interaction/reactive";
import { MENU_ITEMS } from "../interaction/rovingFocus";
import { createOpenSnapshot, createStableOrder } from "../interaction/stableOrder";
import { createDelayedPending } from "../pending";
import { isCoarsePointer } from "../platform/media";
import { touchKeyboardOpen } from "../platform/viewport";
import type { TerminalLocation } from "./terminalLocations";
import type { TerminalInfo, TerminalPaneNotice } from "./terminalProtocol";
import {
  terminalLabel,
  terminalShortLabel,
  terminalSpokenName,
  type TerminalsStore,
} from "./terminalsStore";
import { createTerminalViewActions } from "./terminalViewActions";

const TERMINAL_SWITCHER_FIRST: readonly string[] = [
  '[role="menuitemradio"][aria-checked="true"]',
  MENU_ITEMS,
];

export type TerminalCreatePress = MouseEvent & { currentTarget: HTMLButtonElement };

export type TerminalViewNotice =
  | { kind: "action-error"; message: string }
  | { kind: "list-error"; message: string };

interface TerminalViewControllerOptions<TSignIn> {
  store: TerminalsStore;
  isMobile: () => boolean;
  signInSession: () => TSignIn | undefined;
  railCollapsed: () => boolean;
  onStageCloseRef?: (el: HTMLButtonElement | undefined) => void;
}

export function createTerminalViewController<TSignIn>(
  options: TerminalViewControllerOptions<TSignIn>,
) {
  const { store } = options;
  const signInSession = createMemo<TSignIn | null>(
    (shown) => (store.isOpen() ? (options.signInSession() ?? null) : shown),
    null,
  );
  const isSplitMode = createMemo(() => !options.isMobile() && !signInSession());
  const closeLabel = createMemo(() =>
    signInSession() ? t("terminals.signIn.close") : t("terminals.close"),
  );
  const creatingSlow = createDelayedPending(() => store.creating());
  const keybar = () => options.isMobile() || touchKeyboardOpen();
  const tabs = createMemo(() => [...store.groups().local, ...store.groups().other]);
  const pickDisabled = createMemo(() => !store.connected() || store.creating());
  const label = () => {
    const active = store.active();
    return active ? terminalSpokenName(active) : t("terminals.singleTitle");
  };
  const viewNotice = createMemo<TerminalViewNotice | null>(() => {
    const actionError = store.actionError();
    if (actionError) return { kind: "action-error", message: actionError };
    if (store.activeId() && store.listState() === "failed") {
      return {
        kind: "list-error",
        message: store.listError() ?? t("terminals.error.loadListNotice"),
      };
    }
    return null;
  });
  const [paneNotice, setPaneNotice] = createKeyedSignal<TerminalPaneNotice | null, string | null>(
    () => store.activeId(),
    () => null,
  );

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

  const closeButtonSelector = () => `button[aria-label="${CSS.escape(closeLabel())}"]`;

  createEffect(() => {
    const el = splitHeaderEl();
    const btn = el?.querySelector<HTMLButtonElement>(closeButtonSelector()) ?? undefined;
    closeEl = btn;
    options.onStageCloseRef?.(btn);
    onCleanup(() => {
      if (closeEl === btn) closeEl = undefined;
      options.onStageCloseRef?.(undefined);
    });
  });

  const [switcher, setSwitcher] = createSignal<{
    trigger: HTMLElement;
    byKeyboard: boolean;
  } | null>(null);
  const switcherPress = createPressToggle(() => switcher() !== null);

  const actions = createTerminalViewActions({
    store,
    tabs,
    railCollapsed: options.railCollapsed,
    getListEl: () => (switcher() ? switcherListEl : isSplitMode() ? listEl : headerEl),
    getBodyEl: () => bodyEl,
    getSwitcherEl: () => switcherBtnEl,
    getToggleEl: () => toggleBtnEl,
    getCreateEl: () => createBtnEl ?? createEl,
    getCloseEl: () =>
      closeEl ?? headerEl?.querySelector<HTMLButtonElement>(closeButtonSelector()) ?? undefined,
  });

  createEffect(() => {
    if (!store.isOpen() || isSplitMode() || tabs().length === 0) setSwitcher(null);
  });

  const switcherFocus = createMemo(() =>
    switcher()?.byKeyboard ? TERMINAL_SWITCHER_FIRST : undefined,
  );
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
    return active ? terminalShortLabel(active) : t("terminals.title");
  });
  const paneTitle = createMemo(() => {
    const active = store.active();
    if (active) return terminalLabel(active);
    return options.railCollapsed() ? t("terminals.title") : t("terminals.singleTitle");
  });
  const activeHostLabel = createMemo(() => {
    const id = store.activeId();
    return id ? store.hostLabelFor(id) : null;
  });
  const pickerOpen = () => actions.picker() !== null;
  const pinnedPickerHosts = createStableOrder({
    items: () => store.onlineHosts(),
    key: (host) => host.value,
    when: pickerOpen,
    onAdd: "defer",
    onRemove: "keep",
  });
  const pickerHosts = createMemo<readonly HostOption[]>(() => {
    if (!pickerOpen()) return pinnedPickerHosts();
    const liveValues = new Set<string>();
    for (const host of store.onlineHosts()) liveValues.add(host.value);
    return pinnedPickerHosts().map((host) => {
      const online =
        host.value === PRIMARY_HOST_VALUE ? store.connected() : liveValues.has(host.value);
      return online || host.disabled ? host : { ...host, disabled: true };
    });
  });
  const pickerHostId = createMemo(() => {
    const value = actions.pickerHost();
    return store.onlineHosts().some((h) => h.value === value) ? hostIdFromValue(value) : null;
  });
  const pickerSections = createOpenSnapshot(
    () => store.locations(pickerHostId()),
    pickerOpen,
    pickerHostId,
  );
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

  const exitHintLabel = () =>
    isMac() ? t("terminals.exitHint.mac") : t("terminals.exitHint.other");
  const showExitHint = () => terminalFocused() && (!isCoarsePointer() || keyboardExitCue());
  const shouldMountExitHint = () =>
    Boolean(store.active()) && (!isCoarsePointer() || keyboardExitCue());

  const pressCreate = (e: TerminalCreatePress) => {
    const byKbd = isKeyboardActivation(e);
    if (byKbd) lastInputWasKeyboard = true;
    setPickerByKeyboard(byKbd);
    actions.pressCreate(e.currentTarget, byKbd);
  };

  const pressEmptyCreate = (e: TerminalCreatePress) => {
    const byKbd = isKeyboardActivation(e);
    if (byKbd) lastInputWasKeyboard = true;
    const location = currentLocation();
    if (location) actions.pickLocation(location, byKbd);
    else pressCreate(e);
  };

  const pickLocation = (location: TerminalLocation, byKeyboard: boolean) => {
    if (byKeyboard) lastInputWasKeyboard = true;
    actions.pickLocation(location, byKeyboard);
  };

  const tabbableTerminalId = createMemo(() => {
    const list = tabs();
    const active = store.activeId();
    if (active && list.some((t) => t.id === active)) return active;
    return list[0]?.id ?? null;
  });

  const selectItem = (terminal: TerminalInfo, inMenu: boolean, byKeyboard: boolean) => {
    if (byKeyboard) lastInputWasKeyboard = true;
    const origin = inMenu ? (switcherBtnEl ?? null) : document.activeElement;
    if (inMenu) setSwitcher(null);
    actions.selectAndFocusPane(terminal.id, byKeyboard, origin);
  };

  const pressItemClose = (terminal: TerminalInfo, inMenu: boolean, byKeyboard: boolean) => {
    const confirming = actions.rowStopConfirm.isArmed(terminal.id);
    if (confirming && byKeyboard) ignoreHeldKey("Enter");
    actions.rowStopConfirm.press(terminal.id);
    if (inMenu && confirming) setSwitcher(null);
  };

  const startItemRename = (terminal: TerminalInfo, inMenu: boolean) => {
    actions.startRename(terminal);
    if (inMenu) setSwitcher(null);
  };

  const onSwitcherClick = (e: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const trigger = e.currentTarget;
    const byKeyboard = e.detail === 0 && !("pointerType" in e && Boolean(e.pointerType));
    const wasOpen = switcherPress.closes(e) || switcher() !== null;
    actions.rowStopConfirm.disarm();
    setSwitcher(wasOpen ? null : { trigger, byKeyboard });
  };

  const onSwitcherKeyDown = (e: KeyboardEvent) => {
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
  };

  const closeSwitcher = () => {
    actions.rowStopConfirm.disarm();
    setSwitcher(null);
  };

  const pressMenuStop = (e: MouseEvent) => {
    if (actions.menuBlink.isBlinking()) return;
    if (actions.menuStopConfirm.isArmed() && isKeyboardActivation(e)) {
      ignoreHeldKey("Enter");
    }
    actions.menuStopConfirm.press();
  };

  return {
    actions,
    signInSession,
    isSplitMode,
    closeLabel,
    creatingSlow,
    keybar,
    tabs,
    pickDisabled,
    label,
    viewNotice,
    paneNotice,
    setPaneNotice,
    switcher,
    switcherPress,
    switcherFocus,
    switcherMotion,
    contextMenuMotion,
    activeTitle,
    paneTitle,
    activeHostLabel,
    pickerHosts,
    pickerHostId,
    pickerSections,
    currentLocation,
    opensPicker,
    pickerByKeyboard,
    pickerMotion,
    exitHintLabel,
    showExitHint,
    shouldMountExitHint,
    tabbableTerminalId,
    handleTerminalFocusChange,
    pressCreate,
    pressEmptyCreate,
    pickLocation,
    selectItem,
    pressItemClose,
    startItemRename,
    onSwitcherClick,
    onSwitcherKeyDown,
    closeSwitcher,
    pressMenuStop,
    getBodyEl: () => bodyEl,
    setListEl: (el: HTMLDivElement | undefined) => {
      listEl = el;
    },
    setHeaderEl: (el: HTMLDivElement | undefined) => {
      headerEl = el;
    },
    clearHeaderEl: (el: HTMLDivElement) => {
      if (headerEl === el) headerEl = undefined;
    },
    setSplitHeaderEl,
    setSwitcherListEl: (el: HTMLDivElement | undefined) => {
      switcherListEl = el;
    },
    setSwitcherBtnEl: (el: HTMLButtonElement | undefined) => {
      switcherBtnEl = el;
    },
    clearSwitcherBtnEl: (el: HTMLButtonElement) => {
      if (switcherBtnEl === el) switcherBtnEl = undefined;
    },
    setToggleBtnEl: (el: HTMLButtonElement | undefined) => {
      toggleBtnEl = el;
    },
    clearToggleBtnEl: (el: HTMLButtonElement) => {
      if (toggleBtnEl === el) toggleBtnEl = undefined;
    },
    setCreateBtnEl: (el: HTMLButtonElement | undefined) => {
      createBtnEl = el;
    },
    clearCreateBtnEl: (el: HTMLButtonElement) => {
      if (createBtnEl === el) createBtnEl = undefined;
    },
    setCreateEl: (el: HTMLButtonElement | undefined) => {
      createEl = el;
    },
    setBodyEl: (el: HTMLDivElement | undefined) => {
      bodyEl = el;
    },
  };
}
