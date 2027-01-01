import { createContext, createMemo, useContext, type Accessor } from "solid-js";
import { t } from "../i18n/runtime";
import {
  createDelayedPending,
  PEER_RECONNECT_NOTICE_DELAY_MS,
  PENDING_MIN_VISIBLE_MS,
  RECONNECT_NOTICE_DELAY_MS,
} from "../pending";
import type { HostId } from "./hostRef";

export const HostConnectionContext = createContext<(id: HostId | null) => boolean>(() => true);

export function useBlockedAction(
  host: Accessor<HostId | null>,
  available?: Accessor<boolean | undefined>,
) {
  const connected = useContext(HostConnectionContext);
  return createMemo(() => {
    const id = host();
    if (connected(id) && (!available || available())) return undefined;
    return id && connected(null) ? t("timeline.workflow.offline") : t("errors.common.notConnected");
  });
}

export function useActivityFreeze(
  host: Accessor<HostId | null>,
  blocked?: Accessor<boolean>,
  delay?: Accessor<number | undefined>,
) {
  const connected = useContext(HostConnectionContext);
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
