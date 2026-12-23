import { batch, createRoot, createSignal, type Accessor } from "solid-js";
import { isRecord } from "../records";
import {
  parseRemoteAccessResult,
  parseRemoteAccessStatus,
  REMOTE_ACCESS_URL,
  type RemoteAccessAction,
  type RemoteAccessResult,
  type RemoteAccessStatus,
} from "./remoteAccess";
import { onWake, type WakeSource } from "./wake";

const UNREACHABLE = "Couldn't reach ren's web server.";
const OUTDATED = "The web server is older than this page. Restart ren on the host, then try again.";

export interface RemoteAccessStore {
  status: Accessor<RemoteAccessStatus | null>;
  loadError: Accessor<string | null>;
  actionError: Accessor<string | null>;
  adminUrl: Accessor<string | null>;
  pending: Accessor<RemoteAccessAction | null>;
  load: () => Promise<void>;
  act: (action: RemoteAccessAction) => Promise<void>;
  dismissError: () => void;
  open: () => () => void;
}

interface RemoteAccessStoreOptions {
  fetch?: typeof fetch;
  onWake?: WakeSource;
}

export function createRemoteAccessStore(options: RemoteAccessStoreOptions = {}): RemoteAccessStore {
  const doFetch =
    options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const [status, setStatus] = createSignal<RemoteAccessStatus | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [adminUrl, setAdminUrl] = createSignal<string | null>(null);
  const [pending, setPending] = createSignal<RemoteAccessAction | null>(null);
  let seq = 0;

  const dismissError = () =>
    batch(() => {
      setActionError(null);
      setAdminUrl(null);
    });

  const request = async <T>(
    init: RequestInit,
    parse: (body: unknown) => T | null,
  ): Promise<T | string> => {
    try {
      const res = await doFetch(REMOTE_ACCESS_URL, { cache: "no-store", ...init });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok && res.status !== 404 && res.status !== 405) {
        return isRecord(body) && typeof body.error === "string"
          ? body.error
          : `The web server answered ${res.status}.`;
      }
      return parse(body) ?? OUTDATED;
    } catch {
      return UNREACHABLE;
    }
  };

  const load = async () => {
    if (pending()) return;
    const current = ++seq;
    const result = await request<RemoteAccessStatus>(
      { headers: { Accept: "application/json" } },
      parseRemoteAccessStatus,
    );
    if (current !== seq) return;
    batch(() => {
      if (typeof result === "string") {
        setLoadError(result);
        return;
      }
      if (result.state !== status()?.state) dismissError();
      setStatus(result);
      setLoadError(null);
    });
  };

  const act = async (action: RemoteAccessAction) => {
    if (pending()) return;
    const current = ++seq;
    batch(() => {
      setPending(action);
      dismissError();
    });
    const result = await request<RemoteAccessResult>(
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action }),
      },
      parseRemoteAccessResult,
    );
    batch(() => {
      setPending(null);
      if (current !== seq) return;
      if (typeof result === "string") {
        setStatus(null);
        setLoadError(result);
        return;
      }
      setStatus(result.status);
      setLoadError(null);
      setActionError(result.error);
      setAdminUrl(result.adminUrl);
    });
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
