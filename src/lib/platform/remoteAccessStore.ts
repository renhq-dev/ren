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

type UnwrappedRemoteAccess<T> = { ok: true; data: T } | { ok: false; error: string };

function unwrapRemoteAccessResult<T>(result: EdgeCallResult<T>): UnwrappedRemoteAccess<T> {
  if (result.ok) return { ok: true, data: result.data };
  if (result.kind === "network")
    return { ok: false, error: pt("platform.remoteAccess.unreachable") };
  if (result.kind === "http") {
    if (result.status === 404 || result.status === 405) {
      return { ok: false, error: pt("platform.remoteAccess.outdated") };
    }
    if (result.errorCode) {
      return {
        ok: false,
        error: errorText({
          code: result.errorCode,
          ...(result.errorParams ? { params: result.errorParams } : {}),
          error: result.errorMessage ?? result.text.trim(),
        }),
      };
    }
    return {
      ok: false,
      error:
        result.errorMessage ??
        pt("platform.remoteAccess.httpStatus", { status: String(result.status) }),
    };
  }
  return { ok: false, error: pt("platform.remoteAccess.outdated") };
}

interface ActionFailure {
  message: string;
  adminUrl: string | null;
}

export function createRemoteAccessStore(options: RemoteAccessStoreOptions = {}) {
  const fetcher = options.fetch;
  const [status, setStatus] = createSignal<RemoteAccessStatus | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionFailure, setActionFailure] = createSignal<ActionFailure | null>(null);
  const [pending, setPending] = createSignal<RemoteAccessAction | null>(null);
  let seq = 0;
  let activePending: RemoteAccessAction | null = null;
  let latestStatus: RemoteAccessStatus | null = null;

  const actionError = () => actionFailure()?.message ?? null;
  const adminUrl = () => actionFailure()?.adminUrl ?? null;

  const dismissError = () => {
    setActionFailure(null);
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
    if (!result.ok) {
      setLoadError(result.error);
      return;
    }
    if (result.data.state !== latestStatus?.state) dismissError();
    latestStatus = result.data;
    setStatus(result.data);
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
    if (!result.ok) {
      latestStatus = null;
      setStatus(null);
      setLoadError(result.error);
      return;
    }
    latestStatus = result.data.status;
    setStatus(result.data.status);
    setLoadError(null);
    setActionFailure(
      result.data.error ? { message: result.data.error, adminUrl: result.data.adminUrl } : null,
    );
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
