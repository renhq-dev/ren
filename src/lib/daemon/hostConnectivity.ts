import { HostRuntimeContext } from "../hostRuntime";
import { createMemo, useContext, type Accessor } from "solid-js";
import { t } from "../i18n/runtime";
import {
  createDelayedPending,
  PEER_RECONNECT_NOTICE_DELAY_MS,
  PENDING_MIN_VISIBLE_MS,
  RECONNECT_NOTICE_DELAY_MS,
} from "../pending";
import type { HostId } from "./hostRef";

export function blockedActionReason(
  host: HostId | null,
  connected: (host: HostId | null) => boolean,
  available = true,
): string | undefined {
  if (connected(host) && available) return undefined;
  return host && connected(null) ? t("timeline.workflow.offline") : t("errors.common.notConnected");
}

export function useBlockedAction(
  host: Accessor<HostId | null>,
  available?: Accessor<boolean | undefined>,
) {
  const connected = useContext(HostRuntimeContext).hostConnected;
  return createMemo(() =>
    blockedActionReason(host(), connected, !available || Boolean(available())),
  );
}

export function useActivityFreeze(
  host: Accessor<HostId | null>,
  blocked?: Accessor<boolean>,
  delay?: Accessor<number | undefined>,
) {
  const connected = useContext(HostRuntimeContext).hostConnected;
  const id = createMemo(host);
  const shown = createMemo(() =>
    createDelayedPending(
      blocked ?? (() => !connected(id())),
      delay?.() ?? (id() ? PEER_RECONNECT_NOTICE_DELAY_MS : RECONNECT_NOTICE_DELAY_MS),
      undefined,
      { minVisibleMs: PENDING_MIN_VISIBLE_MS },
    ),
  );
  return createMemo(() => shown()());
}
