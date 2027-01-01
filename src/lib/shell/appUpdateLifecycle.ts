import { createEffect, createMemo, createSignal, onSettled, type Accessor } from "solid-js";
import { warmWhatsNew } from "../i18n/whats-new/loader";
import {
  BACKGROUND_POLL_INTERVAL_MS,
  createAppUpdatesStore,
  createManualUpdateCheck,
} from "../platform/appUpdates";
import { updateDotTone } from "../platform/appUpdateState";
import type { BundleManifest } from "../platform/bundleManifest";
import {
  markWhatsNewSeen,
  resolvePostUpdateRelease,
  type ReleaseMetadata,
} from "../platform/changelog";
import { createInterval } from "../platform/clock";
import { NATIVE_UPDATE_EVENT, nativeShell } from "../platform/platform";
import { onWake } from "../platform/wake";
import type { FleetUpdates } from "../platform/hostUpdates";
import type { ShellLayout } from "./shellLayout";

interface AppUpdateLifecycleOptions {
  fleet?: FleetUpdates;
  current: BundleManifest;
  version: string;
  whatsNew: ReleaseMetadata | null;
  hasBooted?: Accessor<boolean>;
  autoCheck: boolean;
  connState: Accessor<string>;
  layout: Pick<ShellLayout, "isMobile" | "main" | "closeMobileLeftSidebar" | "openLeftSidebar">;
  overlays: {
    openWhatsNew: (returnFocusEl: HTMLElement | null, byKeyboard?: boolean) => void;
    whatsNewReturnFocus: Accessor<HTMLElement | null>;
  };
  settings: {
    open: Accessor<boolean>;
    openSettings: (tab: "hosts") => void;
    close: () => void;
  };
}

export function createAppUpdateLifecycle(options: AppUpdateLifecycleOptions) {
  const { current, version, whatsNew, autoCheck, connState, layout, overlays, settings } = options;

  const appUpdates = createAppUpdatesStore({
    fleet: options.fleet,
    current,
    shell: nativeShell(),
    autoCheck,
  });

  const [postUpdateNotes, setPostUpdateNotes] = createSignal(
    resolvePostUpdateRelease(version, whatsNew),
  );

  const dismissPostUpdate = () => {
    markWhatsNewSeen(version);
    setPostUpdateNotes(null);
  };

  const resolveWhatsNewReturnFocus = (returnFocusEl: HTMLElement | null): HTMLElement | null => {
    if (layout.isMobile() && (!returnFocusEl || returnFocusEl.closest("aside"))) {
      return (
        layout.main()?.querySelector<HTMLElement>('[data-focus-key="left-sidebar"]') ??
        returnFocusEl
      );
    }
    return returnFocusEl;
  };

  const markWhatsNewViewed = () => {
    if (!whatsNew) return;
    dismissPostUpdate();
  };

  const openWhatsNew = (returnFocusEl: HTMLElement | null = null, byKeyboard = false) => {
    if (!whatsNew) return;
    void warmWhatsNew(whatsNew);
    layout.closeMobileLeftSidebar();
    overlays.openWhatsNew(resolveWhatsNewReturnFocus(returnFocusEl), byKeyboard);
  };

  const whatsNewReturnFocus = () => resolveWhatsNewReturnFocus(overlays.whatsNewReturnFocus());

  const manualUpdateCheck = createManualUpdateCheck(() => appUpdates);
  const collapsedUpdateDot = createMemo(() =>
    updateDotTone(appUpdates.notice(), appUpdates.remoteHostUpdate()),
  );

  const checkForUpdates = (openSidebar = false) => {
    if (openSidebar) layout.openLeftSidebar();
    void manualUpdateCheck.run().then((outcome) => {
      if (
        outcome === "offered" &&
        !appUpdates.notice() &&
        appUpdates.remoteHostUpdate() &&
        !settings.open()
      ) {
        settings.openSettings("hosts");
      }
    });
  };

  const showUpdateInSidebar = () => {
    if (!settings.open()) return;
    settings.close();
    layout.openLeftSidebar();
  };

  let sawPrimaryDisconnect = false;
  createEffect(
    connState,
    (next) => {
      if (next === "connected") {
        if (sawPrimaryDisconnect) {
          sawPrimaryDisconnect = false;
          void appUpdates.checkManifestNow();
        }
        return;
      }
      if (next === "reconnecting" || next === "error") {
        sawPrimaryDisconnect = true;
      }
    },
    { defer: true },
  );

  onSettled(() => {
    void appUpdates.checkInBackground();
    void appUpdates.syncNativeUpdateStatus();
    const onNativeUpdate = () => void appUpdates.syncNativeUpdateStatus();
    window.addEventListener(NATIVE_UPDATE_EVENT, onNativeUpdate);
    const offWake = onWake(() => {
      void appUpdates.checkInBackground();
      void appUpdates.syncNativeUpdateStatus();
    });
    return () => {
      window.removeEventListener(NATIVE_UPDATE_EVENT, onNativeUpdate);
      offWake();
    };
  });

  createInterval(() => {
    if (document.visibilityState === "visible") {
      void appUpdates.checkInBackground();
    }
  }, BACKGROUND_POLL_INTERVAL_MS);

  return {
    appUpdates,
    manualUpdateCheck,
    postUpdateNotes,
    dismissPostUpdate,
    markWhatsNewViewed,
    openWhatsNew,
    whatsNewReturnFocus,
    collapsedUpdateDot,
    checkForUpdates,
    showUpdateInSidebar,
  };
}
