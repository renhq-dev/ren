import { createComputed, createEffect, on, type Accessor } from "solid-js";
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
    options
      .panel()
      ?.querySelector<HTMLElement>(
        `[data-settings-tab="${tab}"], [data-settings-utility="${tab}"]`,
      );
  const backEl = () => options.header()?.querySelector<HTMLElement>("[data-crumb-back]");
  const moveFocus = (target: HTMLElement | null | undefined) => {
    (target ?? options.panel())?.focus({ preventScroll: true });
    if (target?.dataset.settingsTab && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  };

  createEffect(() => {
    if (!options.open()) options.cancelTrail();
  });

  let hostScopeHadFocus = false;
  createComputed(
    on(
      options.hostScopeKey,
      () => {
        hostScopeHadFocus =
          isHostSettingsTab(options.tab()) &&
          Boolean(options.content()?.contains(document.activeElement));
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      options.hostScopeKey,
      () => {
        if (!isHostSettingsTab(options.tab())) return;
        options.cancelTrail();
        if (!options.open() || !hostScopeHadFocus) return;
        hostScopeHadFocus = false;
        if (!options.panel()?.contains(document.activeElement)) {
          moveFocus(options.isMobile() ? backEl() : navRow(options.tab()));
        }
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      options.tab,
      (tab, previous) => {
        const active = document.activeElement;
        const panelEl = options.panel();
        if (!options.open() || (active !== panelEl && panelEl?.contains(active))) return;
        if (tab === "index") moveFocus(previous && navRow(previous));
        else moveFocus(options.isMobile() ? backEl() : null);
      },
      { defer: true },
    ),
  );

  let focused: Element | null = null;
  let crumbFocused = false;
  createComputed(
    on(
      options.isMobile,
      () => {
        focused = document.activeElement;
        crumbFocused =
          !!focused?.closest('[aria-label="Breadcrumb"]') && !!options.header()?.contains(focused);
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      options.isMobile,
      (mobile) => {
        if (!options.open() || !focused || (focused.isConnected && !crumbFocused)) return;
        moveFocus((mobile || crumbFocused ? backEl() : null) ?? navRow(options.tab()));
      },
      { defer: true },
    ),
  );
}
