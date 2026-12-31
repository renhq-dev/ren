import { createRoot, createSignal } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import { errorText } from "../errorText";
import { callEdgeRoute, type EdgeCallResult, type EdgeFetcher } from "./edgeClient";
import { pt } from "./platformText";
import {
  parseRemoteAccessResult,
  parseRemoteAccessStatus,
  type RemoteAccessAction,
  type RemoteAccessStatus,
} from "./remoteAccess";
import { onWake, type WakeSource } from "./wake";

export type RemoteAccessStore = StoreAccessors<ReturnType<typeof createRemoteAccessStore>>;

interface RemoteAccessStoreOptions {
  fetch?: EdgeFetcher;
  onWake?: WakeSource;
}

function unwrapRemoteAccessResult<T>(result: EdgeCallResult<T>): T | string {
  if (result.ok) return result.data;
  if (result.kind === "network") return pt("platform.remoteAccess.unreachable");
  if (result.kind === "http") {
    if (result.status === 404 || result.status === 405) return pt("platform.remoteAccess.outdated");
    if (result.errorCode) {
      return errorText({
        code: result.errorCode,
        ...(result.errorParams ? { params: result.errorParams } : {}),
        error: result.errorMessage ?? result.text.trim(),
      });
    }
    return (
      result.errorMessage ??
      pt("platform.remoteAccess.httpStatus", { status: String(result.status) })
    );
  }
  return pt("platform.remoteAccess.outdated");
}

export function createRemoteAccessStore(options: RemoteAccessStoreOptions = {}) {
  const fetcher = options.fetch;
  const [status, setStatus] = createSignal<RemoteAccessStatus | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [adminUrl, setAdminUrl] = createSignal<string | null>(null);
  const [pending, setPending] = createSignal<RemoteAccessAction | null>(null);
  let seq = 0;
  let activePending: RemoteAccessAction | null = null;
  let latestStatus: RemoteAccessStatus | null = null;

  const dismissError = () => {
    setActionError(null);
    setAdminUrl(null);
  };

  const load = async () => {
    if (activePending) return;
    const current = ++seq;
    const result = unwrapRemoteAccessResult(
      await callEdgeRoute("remoteAccessStatus", {
        cache: "no-store",
        acceptJson: true,
        fetcher,
        parse: parseRemoteAccessStatus,
      }),
    );
    if (current !== seq) return;
    if (typeof result === "string") {
      setLoadError(result);
      return;
    }
    if (result.state !== latestStatus?.state) dismissError();
    latestStatus = result;
    setStatus(result);
    setLoadError(null);
  };

  const act = async (action: RemoteAccessAction) => {
    if (activePending) return;
    const current = ++seq;
    activePending = action;
    setPending(action);
    dismissError();
    const result = unwrapRemoteAccessResult(
      await callEdgeRoute("remoteAccessAction", {
        body: { action },
        cache: "no-store",
        acceptJson: true,
        fetcher,
        parse: parseRemoteAccessResult,
      }),
    );
    activePending = null;
    setPending(null);
    if (current !== seq) return;
    if (typeof result === "string") {
      latestStatus = null;
      setStatus(null);
      setLoadError(result);
      return;
    }
    latestStatus = result.status;
    setStatus(result.status);
    setLoadError(null);
    setActionError(result.error);
    setAdminUrl(result.adminUrl);
  };

  const refresh = () => void load();
  const open = () => {
    refresh();
    return (options.onWake ?? onWake)(refresh);
  };

  return { status, loadError, actionError, adminUrl, pending, load, act, dismissError, open };
}

let shared: RemoteAccessStore | null = null;

export function getRemoteAccessStore(): RemoteAccessStore {
  shared ??= createRoot(() => createRemoteAccessStore());
  return shared;
}
