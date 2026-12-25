import { callEdgeRoute, type EdgeFetcher } from "../platform/edgeClient";
import type { SystemStore } from "./systemStore";

const acceptRestart = () => ({ ok: true as const, mode: "service" as const });

export async function requestLocalServiceRestart(
  fetcher?: EdgeFetcher,
): Promise<"restarted" | "unsupported"> {
  const res = await callEdgeRoute("localRestart", {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    fetcher,
    parse: acceptRestart,
  });
  if (res.ok) return "restarted";
  if (res.kind === "network") throw res.error;
  if (res.kind === "http") {
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return "unsupported";
    }
    throw new Error(res.errorMessage ?? `HTTP ${res.status}`);
  }
  return "restarted";
}

export async function restartLocalService(
  store: Pick<SystemStore, "restart">,
  fetcher?: EdgeFetcher,
): Promise<boolean> {
  const state = { fallback: false };
  const ok = await store.restart(async () => {
    if ((await requestLocalServiceRestart(fetcher)) === "unsupported") {
      state.fallback = true;
    }
  });
  return state.fallback ? store.restart() : ok;
}
