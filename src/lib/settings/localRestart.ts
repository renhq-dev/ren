import { LOCAL_RESTART_URL } from "../daemon/reachability";
import type { SystemStore } from "./systemStore";

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export async function requestLocalServiceRestart(
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<"restarted" | "unsupported"> {
  const res = await fetcher(LOCAL_RESTART_URL, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
  });
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    return "unsupported";
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    const message =
      typeof body?.error === "string" && body.error.trim()
        ? body.error.trim()
        : `HTTP ${res.status}`;
    throw new Error(message);
  }
  return "restarted";
}

export async function restartLocalService(
  store: Pick<SystemStore, "restart">,
  fetcher?: Fetcher,
): Promise<boolean> {
  const state = { fallback: false };
  const ok = await store.restart(async () => {
    if ((await requestLocalServiceRestart(fetcher)) === "unsupported") {
      state.fallback = true;
    }
  });
  return state.fallback ? store.restart() : ok;
}
