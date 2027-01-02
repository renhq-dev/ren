import { createEffect, createMemo, createSignal } from "solid-js";
import { decodeHostValue, PRIMARY_HOST_VALUE, type HostOption } from "../daemon/hostOptions";
import { t } from "../i18n/runtime";
import {
  createPressToggle,
  ignoreHeldKey,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../interaction/inputGuards";
import { isMac } from "../interaction/keyboardShortcuts";
import { createKeyedSignal } from "../interaction/reactive";
import { MENU_ITEMS } from "../interaction/rovingFocus";
import { createOpenSnapshot, createStableOrder } from "../interaction/stableOrder";
import { createDelayedPending } from "../pending";
import { isCoarsePointer } from "../platform/media";
import { touchKeyboardOpen } from "../platform/viewport";
import type { TerminalLocation } from "./terminalLocations";
import type { TerminalInfo, TerminalPaneNotice } from "./terminalProtocol";
import { terminalLabel, terminalShortLabel, type TerminalsStore } from "./terminalsStore";
import { createTerminalViewActions, type TerminalViewRefs } from "./terminalViewActions";

const TERMINAL_SWITCHER_FIRST: readonly string[] = [
  '[role="menuitemradio"][aria-checked="true"]',
  MENU_ITEMS,
];

export type TerminalCreatePress = MouseEvent & { currentTarget: HTMLButtonElement };

type TerminalViewNotice =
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
  const signInSession = createMemo<TSignIn | null>((shown = null) =>
    store.isOpen() ? (options.signInSession() ?? null) : shown,
  );
  const isSplitMode = createMemo(() => !options.isMobile() && !signInSession());
  const closeLabel = createMemo(() =>
    signInSession() ? t("terminals.signIn.close") : t("terminals.close"),
  );
  const creatingSlow = createDelayedPending(() => store.creating());
  const keybar = () => options.isMobile() || touchKeyboardOpen();
  const tabs = createMemo(() => [...store.groups().local, ...store.groups().other]);
  const pickDisabled = createMemo(() => !store.connected() || store.creating());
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

  const refs: TerminalViewRefs = {};
  const [splitHeaderEl, setSplitHeaderEl] = createSignal<HTMLDivElement | undefined>();
  const bindRef = <K extends keyof TerminalViewRefs>(key: K, el: TerminalViewRefs[K]) => {
    refs[key] = el;
    return () => {
      if (refs[key] === el) refs[key] = undefined;
    };
  };

  const closeButtonSelector = () => `button[aria-label="${CSS.escape(closeLabel())}"]`;

  createEffect(
    () => ({ el: splitHeaderEl(), selector: closeButtonSelector() }),
    ({ el, selector }) => {
      const btn = el?.querySelector<HTMLButtonElement>(selector) ?? undefined;
      refs.close = btn;
      options.onStageCloseRef?.(btn);
      return () => {
        if (refs.close === btn) refs.close = undefined;
        options.onStageCloseRef?.(undefined);
      };
    },
  );

  const [switcher, setSwitcher] = createSignal<{
    trigger: HTMLElement;
    byKeyboard: boolean;
  } | null>(null);
  const switcherPress = createPressToggle(() => switcher() !== null);

  const actions = createTerminalViewActions({
    store,
    tabs,
    railCollapsed: options.railCollapsed,
    isSplitMode,
    switcherOpen: () => switcher() !== null,
    closeButtonSelector,
    refs,
  });

  createEffect(
    () => !store.isOpen() || isSplitMode() || tabs().length === 0,
    (close) => {
      if (close) setSwitcher(null);
    },
  );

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
  const startup = createMemo(() => store.active()?.startup);
  const failure = createMemo(() => {
    const terminal = store.active();
    return terminal?.startup?.kind === "failed"
      ? { terminal, message: terminal.startup.message }
      : null;
  });
  const tabsById = createMemo(() => {
    const byId = new Map<string, TerminalInfo>();
    for (const tab of tabs()) byId.set(tab.id, tab);
    return byId;
  });
  const terminalById = (id: string): TerminalInfo | null =>
    tabsById().get(id) ?? (store.activeId() === id ? store.active() : null);
  const showPool = createMemo(
    () => Boolean(store.activeId()) && !(store.creating() && !store.activeId()) && !failure(),
  );
  const pooledIds = createMemo<readonly string[]>((prev = []) => {
    const activeId = store.activeId();
    const activeFailed = Boolean(failure());
    if (!store.isOpen()) {
      return activeId && !activeFailed && prev.includes(activeId) ? [activeId] : [];
    }
    const byId = tabsById();
    const next = prev.filter((id) => {
      if (id === activeId) return !activeFailed;
      const tab = byId.get(id);
      return Boolean(tab && tab.startup?.kind !== "failed" && store.isTerminalOnline(id));
    });
    if (activeId && !activeFailed && !next.includes(activeId)) {
      next.push(activeId);
    }
    if (next.length === prev.length && next.every((id, i) => id === prev[i])) return prev;
    return next;
  });
  const starting = createMemo(() => Boolean(startup() && !failure()));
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
    return id ? store.keyHostLabelFor(id) : null;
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
    const selection = decodeHostValue(value);
    return selection.kind === "host" && store.onlineHosts().some((h) => h.value === value)
      ? selection.hostId
      : null;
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

  createEffect(store.isOpen, (open) => {
    if (!open) {
      setKeyboardExitCue(false);
      lastInputWasKeyboard = false;
      return undefined;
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
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  });

  createEffect(store.active, (active) => {
    if (!active) setKeyboardExitCue(false);
  });

  createEffect(
    store.activeId,
    () => {
      setTerminalFocused(false);
      setKeyboardExitCue(false);
    },
    { defer: true },
  );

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
  const shouldMountExitHint = () =>
    !options.isMobile() && Boolean(store.active()) && (!isCoarsePointer() || keyboardExitCue());
  const showExitHint = () => shouldMountExitHint() && terminalFocused();

  const noteKeyboard = (byKeyboard: boolean) => {
    if (byKeyboard) lastInputWasKeyboard = true;
    return byKeyboard;
  };

  const pressCreate = (e: TerminalCreatePress) => {
    const byKbd = noteKeyboard(isKeyboardActivation(e));
    setPickerByKeyboard(byKbd);
    actions.pressCreate(e.currentTarget, byKbd);
  };

  const pressEmptyCreate = (e: TerminalCreatePress) => {
    const byKbd = noteKeyboard(isKeyboardActivation(e));
    const location = currentLocation();
    if (location) actions.pickLocation(location, byKbd);
    else pressCreate(e);
  };

  const pickLocation = (location: TerminalLocation, byKeyboard: boolean) => {
    actions.pickLocation(location, noteKeyboard(byKeyboard));
  };

  const tabbableTerminalId = createMemo(() => {
    const list = tabs();
    const active = store.activeId();
    if (active && list.some((t) => t.id === active)) return active;
    return list[0]?.id ?? null;
  });

  const selectItem = (terminal: TerminalInfo, inMenu: boolean, byKeyboard: boolean) => {
    const origin = inMenu ? (refs.switcherBtn ?? null) : document.activeElement;
    if (inMenu) setSwitcher(null);
    actions.selectAndFocusPane(terminal.id, noteKeyboard(byKeyboard), origin);
  };

  const pressItemClose = (terminal: TerminalInfo, inMenu: boolean, byKeyboard: boolean) => {
    const closing = terminal.startup || actions.rowStopConfirm.isArmed(terminal.id);
    if (closing && byKeyboard) ignoreHeldKey("Enter");
    if (terminal.startup) void actions.stop(terminal.id);
    else actions.rowStopConfirm.press(terminal.id);
    if (inMenu && closing) setSwitcher(null);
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
      const target = refs.switcherList?.querySelector<HTMLElement>(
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
    viewNotice,
    paneNotice,
    setPaneNotice,
    switcher,
    switcherPress,
    switcherFocus,
    switcherMotion,
    contextMenuMotion,
    startup,
    failure,
    pooledIds,
    showPool,
    terminalById,
    starting,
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
    refs,
    bindRef,
    setSplitHeaderEl,
  };
}
