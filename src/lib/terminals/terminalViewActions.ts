import { onSettled, createEffect, createMemo, createSignal } from "solid-js";
import { t } from "../i18n/runtime";
import { requestName } from "../interaction/namePrompt";
import { isCoarsePointer } from "../platform/media";
import { PRIMARY_HOST_VALUE } from "../daemon/hostOptions";
import { createArmConfirm } from "../interaction/confirm";
import { ignoreHeldKey, isImeKeyEvent } from "../interaction/inputGuards";
import { canTakeFocus, firstFocusable, SHADOW_FOCUS_HOST } from "../interaction/overlay";
import { resolveTabKey } from "../interaction/tabs";
import type { TerminalLocation } from "./terminalLocations";
import type { TerminalInfo } from "./terminalProtocol";
import {
  readTerminalRename,
  TERMINAL_TITLE_MAX,
  terminalLabel,
  type TerminalsStore,
} from "./terminalsStore";

interface TerminalContextTarget {
  id: string;
  anchor: {
    element: HTMLElement;
    rect: () => { left: number; top: number; width: number; height: number };
  };
  byKeyboard: boolean;
}

export interface TerminalViewRefs {
  list?: HTMLDivElement | undefined;
  header?: HTMLDivElement | undefined;
  switcherList?: HTMLDivElement | undefined;
  switcherBtn?: HTMLButtonElement | undefined;
  toggleBtn?: HTMLButtonElement | undefined;
  createBtn?: HTMLButtonElement | undefined;
  create?: HTMLButtonElement | undefined;
  close?: HTMLButtonElement | undefined;
  body?: HTMLDivElement | undefined;
}

interface TerminalViewActionsOptions {
  store: TerminalsStore;
  tabs: () => readonly TerminalInfo[];
  railCollapsed: () => boolean;
  isSplitMode: () => boolean;
  switcherOpen: () => boolean;
  closeButtonSelector: () => string;
  refs: TerminalViewRefs;
}

const RAIL_NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);
const TERMINAL_FOCUS_OPTIONS = { includeAriaDisabled: false, requireLayout: false } as const;

export function createTerminalViewActions(options: TerminalViewActionsOptions) {
  const { store, refs } = options;
  const activeListEl = () =>
    options.switcherOpen() ? refs.switcherList : options.isSplitMode() ? refs.list : refs.header;
  const createEl = () => refs.createBtn ?? refs.create;
  const closeEl = () =>
    refs.close ??
    refs.header?.querySelector<HTMLButtonElement>(options.closeButtonSelector()) ??
    undefined;
  const [keepRailFocus, setKeepRailFocus] = createSignal(false);
  const [keyboardPick, setKeyboardPick] = createSignal<string | null>(null);
  const [contextMenu, setContextMenu] = createSignal<TerminalContextTarget | null>(null);
  const [picker, setPicker] = createSignal<HTMLElement | null>(null);
  const [pickerHost, setPickerHost] = createSignal<string>(PRIMARY_HOST_VALUE);
  const [autofocusOrigin, setAutofocusOrigin] = createSignal<Element | null>(null);

  const paneAutofocus = (terminalId: string) =>
    (!isCoarsePointer() || keyboardPick() === terminalId) && !keepRailFocus();

  const menuTerminal = createMemo<TerminalInfo | null>(() => {
    const id = contextMenu()?.id;
    if (!id) return null;
    return options.tabs().find((t) => t.id === id) ?? null;
  });

  const findTerminalTextarea = (): HTMLTextAreaElement | null => {
    const hosts = refs.body?.querySelectorAll<HTMLElement>(`[${SHADOW_FOCUS_HOST}]`);
    if (!hosts) return null;
    for (const host of hosts) {
      const textarea =
        host.shadowRoot?.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
      if (textarea) return textarea;
    }
    return null;
  };

  const focusTerminalTextarea = () => {
    findTerminalTextarea()?.focus();
  };

  const stop = async (id: string) => {
    await store.stop(id);
    if (!store.isOpen() || isCoarsePointer()) return;
    if (document.activeElement !== document.body) return;
    const list = activeListEl();
    const selectedEl =
      list?.querySelector<HTMLElement>('[aria-current="true"]') ??
      list?.querySelector<HTMLElement>("button[aria-keyshortcuts]");
    const target = firstFocusable([selectedEl, createEl(), closeEl()], TERMINAL_FOCUS_OPTIONS);
    if (target) {
      ignoreHeldKey("Enter");
      target.focus({ preventScroll: true });
    }
  };

  const closeContextMenu = () => {
    setContextMenu(null);
  };

  const rowStopConfirm = createArmConfirm({
    onConfirm: (id) => void stop(id),
  });
  const menuStopConfirm = createArmConfirm({
    targetKey: () => (store.isOpen() ? (menuTerminal()?.id ?? null) : null),
    onConfirm: (id) => {
      void stop(id);
      closeContextMenu();
    },
  });

  const exitTerminalFocus = () => {
    setAutofocusOrigin(null);
    setKeepRailFocus(true);
    const list = options.railCollapsed() ? undefined : activeListEl();
    const activeRow =
      list?.querySelector<HTMLElement>('[aria-current="true"]') ??
      list?.querySelector<HTMLElement>("button[aria-keyshortcuts]");
    const target = firstFocusable(
      [activeRow, refs.switcherBtn, createEl(), refs.toggleBtn, closeEl()],
      TERMINAL_FOCUS_OPTIONS,
    );
    if (target) {
      target.focus({ preventScroll: true });
      if (typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "nearest" });
      }
    }
  };

  const resetMenus = (disarmMenu: boolean) => {
    closeContextMenu();
    setPicker(null);
    setKeepRailFocus(false);
    setAutofocusOrigin(null);
    rowStopConfirm.disarm();
    if (disarmMenu) menuStopConfirm.disarm();
  };

  createEffect(store.isOpen, () => resetMenus(true), { defer: true });
  createEffect(options.railCollapsed, () => resetMenus(false), { defer: true });
  createEffect(
    () => contextMenu() && !menuTerminal(),
    (gone) => {
      if (gone) setContextMenu(null);
    },
  );
  createEffect(store.activeId, () => {
    requestAnimationFrame(() => {
      const parent = activeListEl()?.querySelector('[aria-current="true"]')?.parentElement;
      if (parent && typeof parent.scrollIntoView === "function") {
        parent.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
  });

  const resetPickerHost = () => {
    const preferred = store.quickCreateScope()?.hostId;
    const online = store.onlineHosts().some((h) => h.value === preferred);
    setPickerHost(preferred && online ? preferred : PRIMARY_HOST_VALUE);
  };

  createEffect(
    () => {
      const host = pickerHost();
      if (!picker() || host === PRIMARY_HOST_VALUE) return undefined;
      return !store.onlineHosts().some((h) => h.value === host);
    },
    (offline) => {
      if (offline) setPicker(null);
    },
  );

  const soleLocation = createMemo<TerminalLocation | null>(() => {
    if (store.onlineHosts().length >= 2) return null;
    const { current, worktrees, home } = store.locations();
    const all = [current, ...worktrees, home].filter((location) => location !== null);
    return all.length === 1 ? (all[0] ?? null) : null;
  });

  const startTerminal = (byKeyboard: boolean, start: () => void) => {
    if (byKeyboard) ignoreHeldKey("Enter");

    setAutofocusOrigin(picker() ?? document.activeElement);
    setPicker(null);
    setKeepRailFocus(false);
    start();
    onSettled(() => {
      setKeyboardPick(byKeyboard ? store.activeId() : null);
    });
  };

  const pickLocation = (location: TerminalLocation, byKeyboard = false) =>
    startTerminal(byKeyboard, () => void store.create(location.scope));

  const retryCreate = (terminal: TerminalInfo, byKeyboard: boolean) =>
    startTerminal(byKeyboard, () => store.retryCreate(terminal));

  let openAtPress = false;
  const pressCreate = (trigger: HTMLElement, byKeyboard: boolean) => {
    if (byKeyboard) ignoreHeldKey("Enter");
    if (picker() === trigger || (openAtPress && !byKeyboard)) {
      setPicker(null);
      return;
    }
    const only = soleLocation();
    if (only) {
      pickLocation(only, byKeyboard);
      return;
    }
    resetPickerHost();
    setPicker(trigger);
  };

  const pickerTriggerRef = (trigger: HTMLElement) => {
    trigger.addEventListener("pointerdown", () => {
      openAtPress = picker() === trigger;
    });
    return () => {
      setPicker((current) => (current === trigger ? null : current));
    };
  };

  const openContextMenu = (
    terminal: TerminalInfo,
    e: MouseEvent & { currentTarget: HTMLElement },
  ) => {
    if (terminal.startup || !store.isTerminalOnline(terminal.id)) return;
    e.preventDefault();
    rowStopConfirm.disarm();
    const byKeyboard = e.clientX === 0 && e.clientY === 0;
    const row = e.currentTarget;
    const element = row.querySelector<HTMLElement>("button[aria-keyshortcuts]") ?? row;
    const point = byKeyboard
      ? element.getBoundingClientRect()
      : { left: e.clientX, top: e.clientY, width: 0, height: 0 };
    setContextMenu({ id: terminal.id, anchor: { element, rect: () => point }, byKeyboard });
  };

  const startRename = (terminal: TerminalInfo) => {
    if (terminal.startup || !store.isTerminalOnline(terminal.id)) return;
    const currentLabel = terminalLabel(terminal);
    const active = document.activeElement;
    const fromShadow = Boolean(active?.hasAttribute(SHADOW_FOCUS_HOST));
    rowStopConfirm.disarm();
    setKeepRailFocus(true);
    store.select(terminal.id);
    const returnFocus = (): HTMLElement | null => {
      const list = activeListEl();
      const row =
        list?.querySelector<HTMLElement>(
          `[data-terminal-row="${CSS.escape(terminal.id)}"] > button[aria-keyshortcuts]`,
        ) ??
        list?.querySelector<HTMLElement>(
          `[data-focus-key="${CSS.escape(`terminal:${terminal.id}`)}"]`,
        ) ??
        null;
      if (row) return fromShadow ? (findTerminalTextarea() ?? row) : row;
      return (
        list?.querySelector<HTMLElement>('[aria-current="true"]') ??
        list?.querySelector<HTMLElement>("button[aria-keyshortcuts]") ??
        createEl() ??
        closeEl() ??
        null
      );
    };
    requestName({
      title: t("terminals.rename.title"),
      inputLabel: t("terminals.rename.inputLabel"),
      placeholder: t("terminals.rename.placeholder"),
      maxLength: TERMINAL_TITLE_MAX,
      initialValue: currentLabel,
      submitLabel: t("common.actions.save"),
      errorFallback: t("terminals.error.renameFailed"),
      normalize: (value) => value.trim() || null,
      returnFocus,
      onSubmit: async (title) => {
        const next = readTerminalRename(currentLabel, title);
        if (!next) return;
        const ok = await store.rename(terminal.id, next);
        if (!ok) {
          const message = store.actionError() ?? store.error() ?? t("terminals.error.renameFailed");
          if (store.actionError()) store.clearError();
          throw new Error(message);
        }
      },
    });
    closeContextMenu();
  };

  const selectAndFocusPane = (
    terminalId: string,
    byKeyboard = false,
    origin: Element | null = document.activeElement,
  ) => {
    if (byKeyboard) ignoreHeldKey("Enter");
    const wasActive = store.activeId() === terminalId;
    setKeepRailFocus(false);
    setKeyboardPick(byKeyboard ? terminalId : null);
    setAutofocusOrigin(origin);
    store.select(terminalId);
    if (wasActive && (byKeyboard || !isCoarsePointer())) focusTerminalTextarea();
  };

  const onRailKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const rowWrap = active?.closest<HTMLElement>("[data-terminal-row]") ?? null;
    if (e.key === "ArrowRight" && rowWrap) {
      const stopBtn = rowWrap.querySelector<HTMLElement>("[data-arm]");
      if (stopBtn && active !== stopBtn && canTakeFocus(stopBtn, TERMINAL_FOCUS_OPTIONS)) {
        e.preventDefault();
        stopBtn.focus({ preventScroll: true });
      }
      return;
    }
    if (e.key === "ArrowLeft" && rowWrap) {
      const mainBtn = rowWrap.querySelector<HTMLElement>("button[aria-keyshortcuts]");
      if (mainBtn && active !== mainBtn && canTakeFocus(mainBtn, TERMINAL_FOCUS_OPTIONS)) {
        e.preventDefault();
        mainBtn.focus({ preventScroll: true });
      }
      return;
    }
    if (!RAIL_NAV_KEYS.has(e.key)) return;
    const items = options.tabs();
    if (items.length === 0) return;
    const focusedId = rowWrap?.dataset.terminalRow ?? null;
    const focusedIdx = focusedId ? items.findIndex((t) => t.id === focusedId) : -1;
    const current =
      focusedIdx >= 0 ? focusedIdx : items.findIndex((t) => t.id === store.activeId());
    const next = resolveTabKey(
      e.key,
      items.map(() => true),
      current,
      "radiogroup",
    );
    if (next === null) return;
    e.preventDefault();
    const target = items[next];
    if (!target) return;
    setAutofocusOrigin(null);
    setKeepRailFocus(true);
    store.select(target.id);
    const row = activeListEl()?.querySelector<HTMLElement>(
      `[data-terminal-row="${CSS.escape(target.id)}"] > button[aria-keyshortcuts]`,
    );
    row?.focus({ preventScroll: true });
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  };

  return {
    paneAutofocus,
    autofocusOrigin,
    exitTerminalFocus,
    contextMenu,
    closeContextMenu,
    menuTerminal,
    picker,
    setPicker,
    pickerHost,
    setPickerHost,
    stop,
    rowStopConfirm,
    menuStopConfirm,
    soleLocation,
    pickLocation,
    retryCreate,
    pressCreate,
    pickerTriggerRef,
    openContextMenu,
    startRename,
    selectAndFocusPane,
    onRailKeyDown,
  };
}
