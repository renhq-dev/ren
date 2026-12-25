import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { callEdgeRoute } from "./edgeClient";
import { parseDaemonInfo } from "./edgeContract";

function hasIpc(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export async function probeServer(url: string): Promise<void> {
  if (hasIpc()) {
    await invoke("probe_server", { url });
    return;
  }
  const host = hostOf(url);
  const result = await callEdgeRoute("daemon", {
    baseUrl: url,
    cache: "no-store",
    credentials: "omit",
    parse: parseDaemonInfo,
  });
  if (result.ok) return;
  if (result.kind === "network") throw new Error(`Couldn't reach ${host}.`);
  if (result.kind === "http") throw new Error(`${host} answered ${result.status}.`);
  throw new Error(`${host} isn't running ren.`);
}

export async function attachLocalServer(): Promise<string> {
  if (!hasIpc()) throw new Error("Only ren.app can attach to ren on this Mac.");
  return invoke<string>("local_server");
}

export async function onNavigationBlocked(listener: (target: string) => void): Promise<() => void> {
  if (!hasIpc()) return () => {};
  return listen<string>("navigation-blocked", (event) => listener(event.payload));
}
