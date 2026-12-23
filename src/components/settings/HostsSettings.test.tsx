import { createSignal } from "solid-js";
import type { HostAdd, HostSummary, HostUpdate } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import { isDisabled } from "../../lib/interaction/disabled";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { loadServerMode } from "../../lib/daemon/reachability";
import { RELEASES_URL, TESTFLIGHT_URL, type AppUpdatesStore } from "../../lib/platform/appUpdates";
import { getSystemStore } from "../../lib/settings/systemStore";
import HostsSettings, { type HostsSettingsData } from "./HostsSettings";
import { fakeStore, mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const PEER_ONLINE: HostSummary = {
  registrationId: "reg_gpu",
  serverId: "srv_gpu",
  label: "GPU Box",
  source: { id: "manual", key: "k1" },
  metadata: {},
  enabled: true,
  status: "online",
  targetDescription: "ssh ml@gpu-box",
  lastOnlineAt: "2026-12-18T10:00:00.000Z",
  nextRetryAt: null,
  error: null,
  version: "0.21.4",
};
const PEER_ERROR: HostSummary = {
  registrationId: "reg_broken",
  serverId: null,
  label: "Staging",
  source: { id: "manual", key: "k3" },
  metadata: {},
  enabled: true,
  status: "error",
  targetDescription: "wss://staging.example.com/ws",
  lastOnlineAt: null,
  nextRetryAt: null,
  error: { code: "auth_failed", message: "Authentication rejected." },
};

let container: HTMLElement;
let view: MountedSettings | null = null;
beforeEach(() => {
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
});
afterEach(() => {
  view?.close();
  view = null;
  vi.unstubAllGlobals();
});
const settle = () => new Promise((r) => setTimeout(r, 20));

const appUpdates = (fields: Record<string, unknown> = {}) =>
  fakeStore<AppUpdatesStore>({
    current: {
      bundleId: "test",
      builtAt: "2026-01-01T00:00:00.000Z",
      minNativeApi: 1,
      appVersion: "0.12.0",
    },
    shell: null,
    state: () => "idle",
    manualChecking: () => false,
    releaseFailed: () => false,
    ...fields,
  });

function fakeClient(version: string) {
  const admin = {
    getLastServerInfoMessage: () => ({ version, hostname: "studio" }),
    getDaemonStatus: vi.fn(async () => ({
      version,
      renBuild: "56cba74c99",
      listen: "127.0.0.1:6768",
    })),
    listConnectedClients: async () => ({ sessions: [{ socketCount: 1 }, { socketCount: 1 }] }),
    listLocalSpeechModels: async () => [],
    collectDiagnostics: vi.fn(async () => ({ diagnostic: `daemon ${version} report` })),
    restartServer: vi.fn(async () => {}),
  };
  const get = vi.fn(async () => ({ config: { ren: { promptPredictions: { enabled: false } } } }));
  return { admin, get, client: { admin, config: { get } } as unknown as RenDaemonClient };
}

function mountHosts(
  initial: readonly HostSummary[] = [PEER_ONLINE, PEER_ERROR],
  extra: {
    primary?: RenDaemonClient;
    peer?: RenDaemonClient;
    updates?: AppUpdatesStore;
    loaded?: boolean;
    connected?: boolean;
  } = {},
) {
  const [hosts, setHosts] = createSignal<readonly HostSummary[]>(initial);
  const [connected, setConnected] = createSignal(extra.connected ?? true);
  const addHost = vi.fn(async (input: HostAdd) => {
    const added: HostSummary = {
      registrationId: `reg_${hosts().length + 1}`,
      serverId: "srv_new",
      label: input.label ?? null,
      source: { id: "manual", key: "new" },
      metadata: {},
      enabled: true,
      status: "connecting",
      targetDescription: input.connection,
      lastOnlineAt: null,
      nextRetryAt: null,
      error: null,
    };
    setHosts((p) => [...p, added]);
    return added;
  });
  const updateHost = vi.fn(async (id: string, patch: HostUpdate) => {
    let updated!: HostSummary;
    setHosts((p) =>
      p.map((h) =>
        h.registrationId === id
          ? (updated = {
              ...h,
              ...(patch.label !== undefined ? { label: patch.label } : {}),
              ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            })
          : h,
      ),
    );
    return updated;
  });
  const removeHost = vi.fn(async (id: string) => {
    setHosts((p) => p.filter((h) => h.registrationId !== id));
  });
  const data: HostsSettingsData = {
    loaded: extra.loaded ?? true,
    primaryHost: { serverId: "srv_mac", label: "Mac Studio" },
    get hosts() {
      return hosts();
    },
    onAddHost: addHost,
    onUpdateHost: updateHost,
    onRemoveHost: removeHost,
    getHostClient: (serverId) => (serverId === "srv_gpu" ? (extra.peer ?? null) : null),
  };
  view = mountSettings((onReg) => (
    <HostsSettings
      data={data}
      primaryClient={extra.primary ?? null}
      appUpdates={extra.updates ?? appUpdates()}
      connected={connected()}
      isMobile={false}
      onRegisterCloseGuard={onReg}
      onRequestDialogClose={() => {}}
    />
  ));
  container = view.container;
  return { addHost, updateHost, removeHost, setConnected, view };
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === name);

describe("HostsSettings contract", () => {
  it("lists self/peer hosts with statuses and toggles enabled state", async () => {
    const { updateHost } = mountHosts();
    await settle();
    expect(container.querySelector("[data-self-host]")?.textContent).toContain("srv_mac");
    expect(container.querySelector('[data-host-row="reg_broken"]')?.textContent).toContain(
      "Authentication rejected.",
    );
    container
      .querySelector<HTMLButtonElement>('[data-host-row="reg_gpu"] [role="switch"]')!
      .click();
    await settle();
    expect(updateHost).toHaveBeenCalledWith("reg_gpu", { enabled: false });
  });

  it("translates daemon host error codes in both the list row and detail view", async () => {
    const selfError: HostSummary = {
      ...PEER_ERROR,
      registrationId: "reg_self",
      label: "Loopback",
      error: { code: "self_host", message: "This connection reaches this daemon." },
    };
    const { view: hosts } = mountHosts([selfError]);
    await settle();
    const rowText = container.querySelector('[data-host-row="reg_self"]')?.textContent ?? "";
    expect(rowText).toContain("This connection reaches the primary host.");
    expect(rowText).not.toMatch(/\bdaemon\b/i);

    hosts.click('[data-host-row="reg_self"] button:not([role=switch])');
    await settle();
    expect(container.textContent).toContain("This connection reaches the primary host.");
    expect(container.textContent).not.toMatch(/\bdaemon\b/i);
  });

  it("keeps Add host in the header, disabled, while disconnected", async () => {
    mountHosts(undefined, { connected: false });
    await settle();
    expect(isDisabled(container.querySelector("[data-probe-action] button")!)).toBe(true);
  });

  it("adds a host via header CTA while empty and requires two-step confirm before remove", async () => {
    const { addHost, removeHost, updateHost } = mountHosts([]);
    await settle();
    const header = container.querySelector("[data-probe-action]")!;
    expect(header.textContent?.trim()).toBe("Add host");
    expect(button("Add host")).toBe(header.querySelector("button"));
    header.querySelector<HTMLButtonElement>("button")!.click();
    await settle();
    const conn = container.querySelector<HTMLInputElement>("#ren-host-connection")!;
    conn.value = "ssh dev@builder";
    conn.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
    expect(addHost).toHaveBeenCalledWith({ connection: "ssh://dev@builder" });
    expect(header.textContent?.trim()).toBe("Add host");

    container
      .querySelector<HTMLButtonElement>('[data-host-row="reg_1"] button:not([role=switch])')!
      .click();
    await settle();
    const label = container.querySelector<HTMLInputElement>("#ren-edit-host-label")!;
    label.value = "Builder";
    label.dispatchEvent(new InputEvent("input", { bubbles: true }));
    const remove = container.querySelector<HTMLButtonElement>('[data-arm="reg_1"]')!;
    remove.click();
    await settle();
    expect(removeHost).not.toHaveBeenCalled();
    container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
    expect(updateHost).toHaveBeenCalledWith("reg_1", { label: "Builder" });

    container
      .querySelector<HTMLButtonElement>('[data-host-row="reg_1"] button:not([role=switch])')!
      .click();
    await settle();
    const r2 = container.querySelector<HTMLButtonElement>('[data-arm="reg_1"]')!;
    r2.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    r2.click();
    await settle();
    r2.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    r2.click();
    await settle();
    expect(removeHost).toHaveBeenCalledWith("reg_1");
  });

  it("shows how the primary host runs, flags older remote hosts, and drills into diagnostics and back", async () => {
    const primary = fakeClient("0.22.3");
    await getSystemStore(primary.client).load();
    const { view: hosts } = mountHosts(undefined, { primary: primary.client });
    await settle();
    const card = container.querySelector("[data-self-host]")!;
    expect(card.querySelector("[data-host-summary]")?.textContent).toMatch(
      / on localhost(:\d+)?, 2\sclients$/,
    );
    expect(card.textContent).toContain("v0.22.3, 56cba74c");
    expect(card.textContent).not.toContain("Daemon");
    expect(container.querySelector('[data-host-row="reg_gpu"]')?.textContent).toContain(
      "v0.21.4, update available",
    );

    hosts.click("[data-diagnostics]");
    await settle();
    expect(hosts.title()).toBe("Diagnostics");
    expect(container.textContent).toContain("daemon 0.22.3 report");
    expect(hosts.escape()).toBe(true);
    await settle();
    expect(hosts.title()).toBe("Settings");
    expect(document.activeElement).toBe(container.querySelector("[data-diagnostics]"));
  });

  it("keeps unsaved edits through a remote host's diagnostics, and restarts that host only when confirmed", async () => {
    const primary = fakeClient("0.22.3");
    const peer = fakeClient("0.21.4");
    const { view: hosts } = mountHosts(undefined, { primary: primary.client, peer: peer.client });
    hosts.click('[data-host-row="reg_gpu"] button:not([role=switch])');
    await settle();
    expect(container.textContent).toContain("2 connected");
    expect(peer.get).not.toHaveBeenCalled();
    const label = container.querySelector<HTMLInputElement>("#ren-edit-host-label")!;
    label.value = "Trainer";
    label.dispatchEvent(new InputEvent("input", { bubbles: true }));

    hosts.click("[data-diagnostics]");
    await settle();
    expect(hosts.title()).toBe("Diagnostics");
    expect(container.textContent).toContain("daemon 0.21.4 report");
    expect(hosts.requestClose()).toBe(true);
    await settle();
    expect(hosts.title()).toBe("GPU Box");
    expect(container.querySelector<HTMLInputElement>("#ren-edit-host-label")?.value).toBe(
      "Trainer",
    );
    expect(container.textContent).toContain("Discard unsaved changes?");

    const restart = container.querySelector<HTMLButtonElement>('[data-arm="restart:reg_gpu"]')!;
    const press = async () => {
      restart.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      restart.click();
      await settle();
    };
    await press();
    expect(peer.admin.restartServer).not.toHaveBeenCalled();
    await press();
    expect(peer.admin.restartServer).toHaveBeenCalledOnce();
    expect(primary.admin.restartServer).not.toHaveBeenCalled();
    expect(hosts.errors).toEqual([]);
  });

  it("offers the update command on a computer, and iOS-safe guidance with Check again and host switching on a paired iPhone", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const checkNow = vi.fn(async () => "release-available" as const);
    const release = { state: () => "release-available", latestVersion: () => "0.13.0", checkNow };
    const { view: desktop } = mountHosts([], { updates: appUpdates(release) });
    const callout = () => container.querySelector('[data-update-callout="release-available"]');
    expect(callout()?.textContent).toContain("ren v0.13.0 available");
    expect(callout()?.querySelector("code")?.textContent).toBe("ren update");
    button("Copy command")!.click();
    await settle();
    expect(writeText).toHaveBeenCalledWith("ren update");
    expect(button("Change")).toBeUndefined();
    desktop.close();

    const [iosState, setIosState] = createSignal<"release-available" | "update-ready">(
      "release-available",
    );
    mountHosts([], {
      updates: appUpdates({
        ...release,
        state: iosState,
        shell: { platform: "ios", home: "ren://home" },
      }),
    });
    const liveStatus = container.querySelector('[data-self-host] [role="status"]');
    expect(liveStatus?.textContent).toContain("Host update v0.13.0 available");
    expect(callout()?.textContent).toContain("Host update v0.13.0 available");
    expect(callout()?.textContent).toContain(
      "Tap Check again once the host restarts, then reload.",
    );
    expect(button("Copy command")).toBeUndefined();
    expect(callout()?.querySelector("code")).toBeNull();
    button("Check again")!.click();
    await settle();
    expect(checkNow).toHaveBeenCalledOnce();
    setIosState("update-ready");
    expect(liveStatus?.textContent).toBe("Update ready");
    expect(container.querySelector('[data-update-callout="update-ready"]')).not.toBeNull();
    expect(button("Change")).toBeDefined();
  });

  it("blocks a second update check at once, and spins only once the check runs long", () => {
    vi.useFakeTimers();
    const [manualChecking, setManualChecking] = createSignal(false);
    mountHosts([], { updates: appUpdates({ state: () => "up-to-date", manualChecking }) });
    const check = container.querySelector<HTMLButtonElement>('[aria-label="Check for updates"]')!;
    setManualChecking(true);
    expect(check.disabled).toBe(true);
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS - 1);
    expect(check.querySelector("[data-status=pending]")).toBeNull();
    vi.advanceTimersByTime(1);
    expect(check.querySelector("[data-status=pending]")).not.toBeNull();
    vi.useRealTimers();
  });

  it("keeps the primary card available while disconnected or before remote hosts load", () => {
    mountHosts([], {
      loaded: false,
      connected: false,
      updates: appUpdates({ shell: { platform: "ios", home: "ren://home" } }),
    });
    expect(container.querySelector("[data-self-host]")?.textContent).toContain("Not connected");
    expect(button("Change")).toBeDefined();
    expect(container.textContent).toContain("Reconnect to this host to manage remote hosts");
  });

  it("disables and disarms remote host actions when the primary connection drops", async () => {
    const peer = fakeClient("0.21.4");
    const { setConnected, view: hosts } = mountHosts(undefined, { peer: peer.client });
    hosts.click('[data-host-row="reg_gpu"] button:not([role=switch])');
    await settle();
    const restart = container.querySelector<HTMLButtonElement>('[data-arm="restart:reg_gpu"]')!;
    const diagnostics = container.querySelector<HTMLButtonElement>("[data-diagnostics]")!;
    restart.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    restart.click();
    await settle();
    expect(restart.textContent?.trim()).toBe("Confirm restart");

    setConnected(false);
    await settle();
    expect(isDisabled(restart)).toBe(true);
    expect(diagnostics.disabled).toBe(true);
    expect(restart.textContent?.trim()).toBe("Restart");
    expect(peer.admin.restartServer).not.toHaveBeenCalled();
  });

  it("opens TestFlight from the iOS native-update-required callout", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mountHosts([], {
      updates: appUpdates({
        state: () => "native-update-required",
        shell: { platform: "ios", home: "tauri://localhost" },
      }),
    });
    const callout = container.querySelector('[data-update-callout="native-update-required"]')!;
    expect(callout.textContent).toContain("Update ren in TestFlight");
    expect(callout.textContent).not.toContain("Open TestFlight on this device to update");
    button("Open TestFlight")!.click();
    expect(open).toHaveBeenCalledWith(TESTFLIGHT_URL, "_blank", "noopener,noreferrer");
    open.mockRestore();
  });

  it("renders macOS staged update and native-update-required callouts with Restart app, Install & restart, and Releases fallback", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const relaunchApp = vi.fn(async () => {});
    const installNativeUpdate = vi.fn(async () => {});
    const macShell = {
      platform: "macos" as const,
      home: "tauri://localhost",
      commands: ["native_update_status", "check_native_update", "relaunch_app"] as const,
    };

    const m1 = mountHosts([], {
      updates: appUpdates({
        state: () => "native-update-ready",
        shell: macShell,
        nativeUpdateStatus: () => ({ status: "ready", version: "0.29.0" }),
        nativeVersion: () => "0.29.0",
        relaunchApp,
      }),
    });
    const staged = container.querySelector('[data-update-callout="native-update-ready"]')!;
    expect(staged.textContent).toContain("Mac app update ready");
    expect(staged.textContent).toContain("v0.29.0");
    expect(staged.textContent).toContain("Running threads keep going on your host");
    button("Restart app")!.click();
    expect(relaunchApp).toHaveBeenCalledOnce();
    m1.view.close();

    const m2 = mountHosts([], {
      updates: appUpdates({
        state: () => "native-update-required",
        shell: macShell,
        hostManifest: () => ({
          bundleId: "next",
          builtAt: "2026-12-23T10:00:00.000Z",
          minNativeApi: 2,
          appVersion: "0.29.0",
        }),
        nativeUpdateStatus: () => ({ status: "idle" }),
        nativeError: () => "No newer app build is published yet.",
        installNativeUpdate,
      }),
    });
    const required = container.querySelector('[data-update-callout="native-update-required"]')!;
    expect(required.textContent).toContain("Update ren app");
    expect(required.textContent).toContain("v0.29.0");
    expect(required.querySelector('[role="alert"]')?.textContent).toContain(
      "No newer app build is published yet.",
    );
    button("Install & restart")!.click();
    expect(installNativeUpdate).toHaveBeenCalledOnce();
    button("Releases ↗")!.click();
    expect(open).toHaveBeenCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");
    m2.view.close();

    const m3 = mountHosts([], {
      updates: appUpdates({
        state: () => "native-update-required",
        shell: macShell,
        nativeUpdateStatus: () => ({ status: "installing", version: "0.29.0" }),
        nativeBusy: () => true,
        installNativeUpdate,
      }),
    });
    expect(button("Install & restart")?.disabled).toBe(true);
    expect(button("Releases ↗")?.disabled).toBe(false);
    expect(container.textContent).toContain("Downloading…");
    m3.view.close();

    const m4 = mountHosts([], {
      updates: appUpdates({
        state: () => "native-update-required",
        shell: macShell,
        nativeUpdateStatus: () => ({ status: "ready", version: "0.29.0" }),
        nativeVersion: () => "0.29.0",
        relaunchApp,
      }),
    });
    expect(button("Restart app")).toBeDefined();
    expect(button("Releases ↗")).toBeDefined();
    m4.view.close();

    mountHosts([], {
      updates: appUpdates({
        state: () => "native-update-required",
        shell: { platform: "macos", home: "tauri://localhost" },
      }),
    });
    expect(button("Install & restart")).toBeUndefined();
    expect(button("Restart app")).toBeUndefined();
    button("Releases ↗")!.click();
    expect(open).toHaveBeenCalledTimes(2);
    open.mockRestore();
  });

  it("routes local service primary restarts through POST /api/restart with fallback and error handling", async () => {
    const confirmRestart = async () => {
      const btn = container.querySelector<HTMLButtonElement>('[data-arm="restart:primary"]')!;
      btn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      btn.click();
      await settle();
      btn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      btn.click();
      await settle();
    };
    const mockFetch = (mode: "service" | "terminal", restart: () => Promise<Response>) => {
      const fn = vi.fn(async (input: string) => {
        if (input === "/api/daemon") {
          return new Response(JSON.stringify({ address: "127.0.0.1:6768", serverMode: mode }), {
            status: 200,
          });
        }
        if (input === "/api/restart") return restart();
        return new Response("{}", { status: 404 });
      });
      vi.stubGlobal("fetch", fn);
      return fn;
    };

    const okFetch = mockFetch(
      "service",
      async () => new Response(JSON.stringify({ ok: true, mode: "service" }), { status: 202 }),
    );
    await loadServerMode(async () => "service");
    const primary1 = fakeClient("0.22.3");
    const m1 = mountHosts([], { primary: primary1.client });
    await settle();
    const restartBtn1 = container.querySelector<HTMLButtonElement>('[data-arm="restart:primary"]')!;
    expect(restartBtn1.dataset.tooltip).toBe("Restarts ren and its background service");
    await confirmRestart();
    expect(okFetch).toHaveBeenCalledWith(
      "/api/restart",
      expect.objectContaining({ method: "POST", credentials: "same-origin" }),
    );
    expect(primary1.admin.restartServer).not.toHaveBeenCalled();
    m1.view.close();

    mockFetch(
      "service",
      async () => new Response(JSON.stringify({ error: "Unsupported" }), { status: 501 }),
    );
    const primary2 = fakeClient("0.22.3");
    const m2 = mountHosts([], { primary: primary2.client });
    await settle();
    await confirmRestart();
    expect(primary2.admin.restartServer).toHaveBeenCalledOnce();
    m2.view.close();

    mockFetch("service", async () => new Response("Method not allowed", { status: 405 }));
    const primary2b = fakeClient("0.22.3");
    const m2b = mountHosts([], { primary: primary2b.client });
    await settle();
    await confirmRestart();
    expect(primary2b.admin.restartServer).toHaveBeenCalledOnce();
    m2b.view.close();

    mockFetch(
      "service",
      async () => new Response(JSON.stringify({ error: "Restart blocked" }), { status: 403 }),
    );
    const primary3 = fakeClient("0.22.3");
    const m3 = mountHosts([], { primary: primary3.client });
    await settle();
    await confirmRestart();
    expect(primary3.admin.restartServer).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Couldn't restart ren.");
    expect(container.textContent).toContain("Restart blocked");
    m3.view.close();

    const termFetch = mockFetch("terminal", async () => new Response("{}", { status: 202 }));
    await loadServerMode(async () => "terminal");
    const primary4 = fakeClient("0.22.3");
    mountHosts([], { primary: primary4.client });
    await settle();
    const restartBtn4 = container.querySelector<HTMLButtonElement>('[data-arm="restart:primary"]')!;
    expect(restartBtn4.dataset.tooltip).toBe("Restarts ren");
    await confirmRestart();
    expect(termFetch.mock.calls.some(([url]) => url === "/api/restart")).toBe(false);
    expect(primary4.admin.restartServer).toHaveBeenCalledOnce();
  });
});
