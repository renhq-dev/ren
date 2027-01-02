import {
  createEffect,
  createMemo,
  createRenderEffect,
  onFlush,
  untrack,
  type Accessor,
} from "solid-js";
import type { RenDaemonClient } from "../daemon/daemon";
import { loadServerMode } from "../daemon/reachability";
import { ensureI18nNamespaces } from "../i18n/runtime";
import { isHostSettingsTab, type SettingsView } from "./settingsTabs";

interface SettingsDialogFocusOptions {
  open: Accessor<boolean>;
  tab: Accessor<SettingsView>;
  isMobile: Accessor<boolean>;
  hostScopeKey: Accessor<string>;
  panel: Accessor<HTMLDivElement | undefined>;
  header: () => HTMLDivElement | undefined;
  content: () => HTMLDivElement | undefined;
  cancelTrail: () => void;
}

export function bindSettingsDialogFocus(options: SettingsDialogFocusOptions): void {
  const navRow = (tab: SettingsView) =>
    untrack(options.panel)?.querySelector<HTMLElement>(
      `[data-settings-tab="${tab}"], [data-settings-utility="${tab}"]`,
    );
  const backEl = () => options.header()?.querySelector<HTMLElement>("[data-crumb-back]");
  const moveFocus = (target: HTMLElement | null | undefined) => {
    (target ?? untrack(options.panel))?.focus({ preventScroll: true });
    if (target?.dataset.settingsTab && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  };

  createEffect(options.open, (open) => {
    if (!open) options.cancelTrail();
  });

  const hostScopeKey = createMemo(options.hostScopeKey);
  let hostScopeHadFocus = false;
  createRenderEffect(
    hostScopeKey,
    () => {
      hostScopeHadFocus =
        isHostSettingsTab(untrack(options.tab)) &&
        Boolean(options.content()?.contains(document.activeElement));
    },
    { defer: true },
  );

  createEffect(
    hostScopeKey,
    () => {
      const currentTab = untrack(options.tab);
      if (!isHostSettingsTab(currentTab)) return;
      options.cancelTrail();
      if (!untrack(options.open) || !hostScopeHadFocus) return;
      hostScopeHadFocus = false;
      if (!untrack(options.panel)?.contains(document.activeElement)) {
        moveFocus(untrack(options.isMobile) ? backEl() : navRow(currentTab));
      }
    },
    { defer: true },
  );

  let prevTab = untrack(options.tab);
  createEffect(
    options.tab,
    (tab) => {
      const previous = prevTab;
      prevTab = tab;
      onFlush(() => {
        const active = document.activeElement;
        const panelEl = options.panel();
        if (!options.open() || (active !== panelEl && panelEl?.contains(active))) return;
        if (tab === "index") moveFocus(navRow(previous));
        else moveFocus(options.isMobile() ? backEl() : null);
      });
    },
    { defer: true },
  );

  let focused: Element | null = null;
  let crumbFocused = false;
  createRenderEffect(
    options.isMobile,
    () => {
      focused = document.activeElement;
      crumbFocused =
        !!focused?.closest('[aria-label="Breadcrumb"]') && !!options.header()?.contains(focused);
    },
    { defer: true },
  );

  createEffect(
    options.isMobile,
    (mobile) => {
      if (!untrack(options.open) || !focused || (focused.isConnected && !crumbFocused)) return;
      moveFocus((mobile || crumbFocused ? backEl() : null) ?? navRow(untrack(options.tab)));
    },
    { defer: true },
  );
}

export async function warmSystemSettings(client: RenDaemonClient, isLive: () => boolean) {
  const [{ getSystemStore }, { getRemoteAccessStore }] = await Promise.all([
    import("./systemStore"),
    import("../platform/remoteAccessStore"),
    ensureI18nNamespaces(["settings"]),
  ]);
  if (!isLive()) return undefined;
  void loadServerMode();
  const stopSystem = getSystemStore(client).open();
  const stopRemoteAccess = getRemoteAccessStore().open();
  return () => {
    stopSystem();
    stopRemoteAccess();
  };
}
