import { createMemo, onCleanup } from "solid-js";
import { createAction } from "../actionStatus";
import { t } from "../i18n/runtime";
import type { RemoteAccessAction, RemoteAccessStatus } from "../platform/remoteAccess";
import type { RemoteAccessStore } from "../platform/remoteAccessStore";
import { useCloseGuard, type RegisterCloseGuard } from "./settingsDirtyGuard";

interface AccessCopy {
  title: string;
  detail: string;
}

export function describeAccess(status: RemoteAccessStatus): AccessCopy {
  switch (status.state) {
    case "missing":
      return {
        title: t("settings.remoteAccess.status.missingTitle"),
        detail: t("settings.remoteAccess.status.missingDetail"),
      };
    case "stopped":
      return status.signedOut
        ? {
            title: t("settings.remoteAccess.status.signedOutTitle"),
            detail: t("settings.remoteAccess.status.signedOutDetail"),
          }
        : {
            title: t("settings.remoteAccess.status.disconnectedTitle"),
            detail: t("settings.remoteAccess.status.disconnectedDetail"),
          };
    case "no_https":
      return {
        title: t("settings.remoteAccess.status.noHttpsTitle"),
        detail: t("settings.remoteAccess.status.noHttpsDetail"),
      };
    case "ready":
      return {
        title: t("settings.remoteAccess.status.readyTitle"),
        detail: t("settings.remoteAccess.status.readyDetail"),
      };
    case "active":
      return status.exposure === "public"
        ? {
            title: t("settings.remoteAccess.status.publicTitle"),
            detail: t("settings.remoteAccess.status.publicDetail"),
          }
        : {
            title: t("settings.remoteAccess.status.activeTitle"),
            detail: t("settings.remoteAccess.status.activeDetail"),
          };
    case "conflict": {
      const port = String(status.servePort);
      if (status.exposure === "public") {
        return {
          title: t("settings.remoteAccess.status.conflictPublicTitle"),
          detail: t("settings.remoteAccess.status.conflictPublicDetail", { port }),
        };
      }
      if (status.exposure === "tailnet") {
        return {
          title: t("settings.remoteAccess.status.conflictTailnetTitle"),
          detail: t("settings.remoteAccess.status.conflictTailnetDetail", { port }),
        };
      }
      return {
        title: t("settings.remoteAccess.status.conflictPortTitle", { port }),
        detail: status.conflict
          ? t("settings.remoteAccess.status.conflictPortDetailNamed", { service: status.conflict })
          : t("settings.remoteAccess.status.conflictPortDetailOther"),
      };
    }
    default:
      return status.state satisfies never;
  }
}

export function accessTone(status: RemoteAccessStatus): "neutral" | "warn" | "danger" {
  if (status.exposure === "public") return "danger";
  return status.state === "no_https" || status.state === "conflict" ? "warn" : "neutral";
}

export function commandTitle(state: RemoteAccessStatus["state"]): string {
  if (state === "active") return t("settings.remoteAccess.commandTurnOff");
  if (state === "conflict") return t("settings.remoteAccess.commandInspect");
  return t("settings.remoteAccess.commandTurnOn");
}

export function conflictSteps(status: RemoteAccessStatus) {
  const port = String(status.servePort);
  const look = status.command ? [{ detail: t("settings.remoteAccess.conflictStepLook") }] : [];
  return [
    ...look,
    {
      detail:
        status.exposure === "public"
          ? t("settings.remoteAccess.conflictStepFunnel", { port })
          : t("settings.remoteAccess.conflictStepRemove", { port }),
    },
    { detail: t("settings.remoteAccess.conflictStepRecheck") },
  ];
}

export function createRemoteAccessSettingsController(props: { store: RemoteAccessStore }) {
  const check = createAction(() => props.store.load());
  let viewEl: HTMLDivElement | undefined;

  const restoreFocus = (row: "access" | "service") => {
    if (
      !viewEl?.isConnected ||
      (document.activeElement && document.activeElement !== document.body)
    )
      return;
    const target = viewEl.querySelector<HTMLElement>(`[data-access-row="${row}"]`) ?? viewEl;
    (
      target.querySelector<HTMLElement>(
        '[data-access-action]:not(:disabled):not([aria-disabled="true"])',
      ) ??
      target.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])') ??
      target
    ).focus({
      preventScroll: true,
    });
  };
  const act = async (action: RemoteAccessAction) => {
    await props.store.act(action);
    restoreFocus(action === "install-service" ? "service" : "access");
  };
  const recheck = async () => {
    await check.start();
    restoreFocus("access");
  };

  const setRoot = (el: HTMLDivElement) => {
    viewEl = el;
  };
  return { check, act, recheck, setRoot };
}
export function createRemoteAccessPageController(props: {
  store: RemoteAccessStore;
  onBack: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}) {
  const onBack = createMemo(() => props.onBack);
  useCloseGuard(
    (guard) => props.onRegisterCloseGuard(guard),
    (reason) => {
      if (props.store.pending() !== null) return true;
      if (reason !== "escape") return false;
      onBack()();
      return true;
    },
  );
  onCleanup(() => queueMicrotask(() => props.store.dismissError()));
  return onBack;
}
