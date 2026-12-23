import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isDaemonInfoBody } from "./platform";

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
  let response: Response;
  try {
    response = await fetch(`${url}/api/daemon`, { cache: "no-store", credentials: "omit" });
  } catch {
    throw new Error(`Couldn't reach ${host}.`);
  }
  if (!response.ok) throw new Error(`${host} answered ${response.status}.`);
  if (!isDaemonInfoBody(await response.json().catch(() => null))) {
    throw new Error(`${host} isn't running ren.`);
  }
}

export async function attachLocalServer(): Promise<string> {
  if (!hasIpc()) throw new Error("Only ren.app can attach to ren's local server.");
  return invoke<string>("local_server");
}

export async function onNavigationBlocked(listener: (target: string) => void): Promise<() => void> {
  if (!hasIpc()) return () => {};
  return listen<string>("navigation-blocked", (event) => listener(event.payload));
}
