import { flush as flushSync, createSignal, untrack } from "solid-js";
import type { HostAdd, HostSummary, HostUpdate } from "../../lib/daemon/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFleetUpdates } from "../../lib/daemon/fleetUpdates";
import type { PluginHosts } from "../../lib/daemon/pluginHosts";
import { fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import { t } from "../../lib/i18n/runtime";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { isDisabled } from "../../lib/interaction/inputGuards";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { sortPeerHosts } from "../../lib/daemon/hostsAdmin";
import { loadServerMode } from "../../lib/daemon/reachability";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import type { NativeShell } from "../../lib/platform/platform";
import { getSystemStore } from "../../lib/settings/systemStore";
import { clearNameRequest, nameRequest } from "../../lib/interaction/namePrompt";
import { MODAL_EXIT_MS } from "../../lib/motion/presence";
import { NameDialogHost } from "../shell/NameDialog";
import HostsSettings, { type HostsSettingsData } from "./HostsSettings";
import { mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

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
  clearNameRequest();
  view?.close();
  view = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const settle = () => new Promise((r) => setTimeout(r, 20));

const BUNDLE_MANIFEST: BundleManifest = {
  bundleId: "test",
  builtAt: "2026-01-01T00:00:00.000Z",
  minNativeApi: 1,
  appVersion: "0.12.0",
};

function fakeClient(version: string, renBuild = "56cba74c9911") {
  const admin = {
    invokePluginRpc: vi.fn<RenDaemonClient["admin"]["invokePluginRpc"]>(async () => {
      throw new Error("unsupported");
    }),
    getLastServerInfoMessage: () => ({ version, renBuild, hostname: "studio" }),
    getDaemonStatus: vi.fn(async () => ({
      version,
      renBuild,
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
    fleet?: PluginHosts;
    locationsReady?: () => boolean;
    shell?: NativeShell | null;
    serverUpdateVersion?: string;
    loaded?: boolean;
    connected?: boolean;
  } = {},
) {
  const [hosts, setHosts] = createSignal<readonly HostSummary[]>(initial);
  const [connected, setConnected] = createSignal(extra.connected ?? true);
  const addHost = vi.fn(async (input: HostAdd) => {
    const added: HostSummary = {
      registrationId: `reg_${untrack(hosts).length + 1}`,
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
      sortPeerHosts(
        p.map((h) =>
          h.registrationId === id
            ? (updated = {
                ...h,
                ...(patch.label !== undefined ? { label: patch.label } : {}),
                ...(patch.enabled !== undefined
                  ? { enabled: patch.enabled, status: patch.enabled ? "online" : "disabled" }
                  : {}),
              })
            : h,
        ),
      ),
    );
    return updated;
  });
  const removeHost = vi.fn(async (id: string) => {
    setHosts((p) => p.filter((h) => h.registrationId !== id));
  });
  const peer =
    extra.peer &&
    fakePeer("srv_gpu", extra.peer, {
      locationsAuthoritative: extra.locationsReady ?? (() => true),
    });
  const pool = fakeHostPool({ connectedChannels: () => (peer ? [peer] : []) });
  const [customLabel, setCustomLabel] = createSignal<string | null | undefined>(null);
  const setPrimaryHostLabel = vi.fn(async (label: string | null) => {
    setCustomLabel(label);
  });
  const data: HostsSettingsData = {
    loaded: extra.loaded ?? true,
    get primaryHost() {
      const hostname = "Mac Studio";
      return {
        serverId: "srv_mac",
        hostname,
        label: customLabel() ?? hostname,
        customLabel: customLabel(),
      };
    },
    onSetPrimaryHostLabel: setPrimaryHostLabel,
    get hosts() {
      return hosts();
    },
    onAddHost: addHost,
    onUpdateHost: updateHost,
    onRemoveHost: removeHost,
    peerSnapshot: (host) => pool.peerSnapshot(host, connected()),
  };
  view = mountSettings((onReg) => {
    const fleet = extra.fleet && createFleetUpdates(extra.fleet);
    return (
      <>
        <NameDialogHost sheet={false} />
        <HostsSettings
          data={data}
          fleet={fleet}
          primaryClient={extra.primary ?? null}
          current={BUNDLE_MANIFEST}
          shell={extra.shell ?? null}
          serverUpdateVersion={extra.serverUpdateVersion ?? null}
          connected={connected()}
          isMobile={false}
          onRegisterCloseGuard={onReg}
          onRequestDialogClose={() => {}}
        />
      </>
    );
  });
  container = view.container;
  return {
    addHost,
    updateHost,
    removeHost,
    setConnected,
    setHosts,
    setPrimaryHostLabel,
    setCustomLabel,
    view,
  };
}

function expectCopyCommand(scope: string) {
  const copy = container.querySelector<HTMLButtonElement>(
    `${scope} button[aria-label*="${UPDATE_COMMAND}"]`,
  )!;
  expect(copy.dataset.tooltip).toBe(t("common.actions.copy"));
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === name);

describe("HostsSettings contract", () => {
  it("waits for peer persistence before updating the primary and never sends to checkout or manual hosts", async () => {
    const idle = {
      activeAgents: 0,
      activeWorkflows: 0,
      activeSwarms: 0,
      activeSchedules: 0,
      incompatibleTerminals: 0,
      blocking: false,
    };
    const work = { ...idle, activeAgents: 2, blocking: true };
    const ack = Promise.withResolvers<void>();
    const actions: unknown[] = [];
    const host = (serverId: string, ownerKind = "managed") => {
      const { client, admin } = fakeClient("0.23.2");
      const status = {
        ownerKind,
        currentVersion: "0.6.0",
        latestVersion: "0.7.0",
        pending: null,
        work: serverId === "srv_mac" ? work : idle,
        canSelfUpdate: ownerKind === "managed",
      };
      admin.invokePluginRpc.mockImplementation(async (plugin, method, body) => {
        if (method === "status") return status;
        actions.push([serverId, plugin, method, body]);
        if (serverId === "srv_gpu") await ack.promise;
        return {
          ...status,
          pending: {
            targetVersion: "0.7.0",
            state: "pending",
            mode: method === "apply-now" ? "now" : "when-idle",
            requestedAt: "request",
            lastError: null,
          },
        };
      });
      return { serverId, client: client.admin };
    };
    const hosts = [
      host("srv_mac"),
      host("srv_gpu"),
      host("dev", "checkout"),
      host("terminal", "npm"),
    ];
    const { setCustomLabel } = mountHosts(
      [
        PEER_ONLINE,
        ...["dev", "terminal"].map((id) => ({
          ...PEER_ONLINE,
          registrationId: id,
          serverId: id,
          label: id,
        })),
      ],
      {
        primary: fakeClient("0.21.4").client,
        fleet: { hosts: () => hosts, primaryHostId: () => "srv_mac" },
      },
    );
    await vi.waitFor(() => expect(button("Update all")).toBeDefined());
    expect(actions).toEqual([]);
    expect(container.querySelector('[data-fleet-update][data-host-id="dev"]')).toBeNull();
    expect(container.querySelector('[data-host-id="terminal"] code')?.textContent).toBe(
      "ren update",
    );
    expectCopyCommand('[data-host-id="terminal"]');
    setCustomLabel("Studio");
    flushSync();
    const card = container.querySelector("[data-self-host]")!;
    expect(card.textContent).toContain("Mac Studio");
    expect(
      card.querySelector("[data-selectable][data-tooltip], [data-selectable] [data-tooltip]"),
    ).toBeNull();
    button("Update all")!.click();
    await vi.waitFor(() =>
      expect(actions).toEqual([
        ["srv_gpu", "ren-host-update", "apply-now", { targetVersion: "0.7.0" }],
      ]),
    );
    expect(container.querySelector('[data-fleet-update="applying"]')).toBeNull();
    ack.resolve();
    await vi.waitFor(() =>
      expect(actions[1]).toEqual([
        "srv_mac",
        "ren-host-update",
        "when-idle",
        { targetVersion: "0.7.0" },
      ]),
    );
    expect(actions).toHaveLength(2);
    expect(
      container.querySelector('[data-self-host] [data-fleet-update="waiting"]'),
    ).not.toBeNull();
    expect(button("Update all")).toBeUndefined();
  });

  it("requires confirmation before interrupting a busy peer and retains its disabled row across a disconnect", async () => {
    const { client, admin } = fakeClient("0.23.2");
    const work = {
      activeAgents: 1,
      activeWorkflows: 0,
      activeSwarms: 0,
      activeSchedules: 0,
      incompatibleTerminals: 0,
      blocking: true,
    };
    const status = {
      ownerKind: "managed",
      currentVersion: "0.6.0",
      latestVersion: "0.7.0",
      work,
      canSelfUpdate: true,
      pending: null,
    };
    const calls: string[] = [];
    admin.invokePluginRpc.mockImplementation(async (_, method) => {
      if (method !== "status") calls.push(method);
      return { ...status, work: { ...status.work } };
    });
    work.activeAgents = 0;
    work.blocking = false;
    const onlineHosts = [{ serverId: "srv_gpu", client: client.admin }];
    const [online, setOnline] = createSignal(true);
    const { setHosts } = mountHosts([PEER_ONLINE], {
      fleet: {
        hosts: () => (online() ? onlineHosts : []),
        primaryHostId: () => "srv_mac",
        registeredPeers: () => ["srv_gpu"],
      },
    });
    const now = () => container.querySelector<HTMLButtonElement>("[data-fleet-update] [data-arm]")!;
    await vi.waitFor(() =>
      expect(container.querySelector('[data-fleet-update="idle"]')).toBeTruthy(),
    );
    work.activeAgents = 1;
    work.blocking = true;
    container.querySelector<HTMLButtonElement>('[data-fleet-update="idle"] button')!.click();
    await vi.waitFor(() => expect(now()).toBeTruthy());
    expect(calls).toEqual([]);
    now().click();
    flushSync();
    expect(now().dataset.armed).toBe("true");
    expect(calls).toEqual([]);
    setOnline(false);
    setHosts([{ ...PEER_ONLINE, status: "offline" }]);
    flushSync();
    await vi.waitFor(() => expect(isDisabled(now())).toBe(true));
    now().click();
    expect(calls).toEqual([]);
    setOnline(true);
    setHosts([PEER_ONLINE]);
    await vi.waitFor(() => expect(isDisabled(now())).toBe(false));
    now().click();
    flushSync();
    expect(calls).toEqual([]);
    now().click();
    await vi.waitFor(() => expect(calls).toEqual(["apply-now"]));
  });

  it("switches the Mac app to the selected secure edge without changing the host registration", async () => {
    const shell: NativeShell = {
      platform: "macos",
      home: "tauri://localhost",
      commands: ["switch_primary_host"],
    };
    const invoke = vi.fn(async () => undefined);
    vi.stubGlobal("__REN_SHELL__", shell);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    const secure = { ...PEER_ONLINE, targetDescription: "wss://buildbox.example.test:5173/ws" };
    const { updateHost } = mountHosts([secure, PEER_ERROR], { shell });
    const picker = container.querySelector<HTMLButtonElement>("[data-self-host] [role=combobox]")!;
    picker.click();
    flushSync();
    const choices = document.querySelectorAll<HTMLElement>("[role=option]");
    expect(choices).toHaveLength(2);
    choices[1]!.click();
    flushSync();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("switch_primary_host", {
        url: "https://buildbox.example.test:5173",
      }),
    );
    expect(updateHost).not.toHaveBeenCalled();
  });

  it("keeps the primary host fixed on earlier Mac shells", () => {
    mountHosts([{ ...PEER_ONLINE, targetDescription: "wss://buildbox.test/ws" }], {
      shell: { platform: "macos", home: "tauri://localhost" },
    });
    expect(container.querySelector("[data-self-host] [role=combobox]")).toBeNull();
  });

  it("renames and resets the primary host, keeping the OS hostname visible and targeting the opener", async () => {
    vi.useFakeTimers();
    const { setPrimaryHostLabel, setConnected, setCustomLabel } = mountHosts();
    const card = container.querySelector("[data-self-host]")!;
    const trigger = card.querySelector<HTMLButtonElement>(
      'button[aria-label="Rename primary host"]',
    )!;
    const input = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    const submit = async (value: string) => {
      input().value = value;
      input().dispatchEvent(new InputEvent("input", { bubbles: true }));
      flushSync();
      input().form!.requestSubmit();
      flushSync();
      await vi.advanceTimersByTimeAsync(MODAL_EXIT_MS + 50);
      expect(input()).toBeNull();
    };
    setConnected(false);
    flushSync();
    expect(isDisabled(trigger)).toBe(true);
    setConnected(true);
    setCustomLabel(undefined);
    flushSync();
    expect(isDisabled(trigger)).toBe(true);
    trigger.click();
    flushSync();
    expect(input()).toBeNull();
    setCustomLabel(null);
    flushSync();
    trigger.click();
    await vi.advanceTimersByTimeAsync(32);
    expect(nameRequest()?.returnFocus?.()).toBe(trigger);
    expect(input().value).toBe("");
    expect(input().placeholder).toBe("Mac Studio");
    expect(input().maxLength).toBe(64);
    expect(input().form!.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(true);
    await submit("  Desk  ");
    expect(setPrimaryHostLabel).toHaveBeenCalledWith("Desk");
    expect(card.textContent).toContain("Desk");
    expect(card.textContent).toContain("Mac Studio");
    trigger.click();
    await vi.advanceTimersByTimeAsync(32);
    expect(input().value).toBe("Desk");
    await submit(" ");
    expect(setPrimaryHostLabel).toHaveBeenLastCalledWith(null);
    expect(card.textContent).not.toContain("Desk");
    expect(card.textContent?.match(/Mac Studio/g)).toHaveLength(1);
  });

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

  it("keeps the retry countdown on the details button while the switch has focus", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    mountHosts([
      { ...PEER_ONLINE, status: "offline", nextRetryAt: new Date(Date.now() + 5000).toISOString() },
    ]);
    const row = container.querySelector("[data-host-row]")!;
    const details = row.querySelector<HTMLButtonElement>("button:not([role=switch])")!;
    const toggle = row.querySelector<HTMLButtonElement>("[role=switch]")!;
    toggle.focus();
    expect(details.textContent).toContain("5s");
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(details.textContent).toContain("4s");
    expect(document.activeElement).toBe(toggle);
  });

  it("keeps selectable host facts mounted through retry ticks and error changes", () => {
    vi.useFakeTimers();
    const host: HostSummary = {
      ...PEER_ONLINE,
      status: "offline",
      nextRetryAt: new Date(Date.now() + 5000).toISOString(),
    };
    const { view: hosts, setHosts } = mountHosts([host]);
    hosts.click('[data-host-row="reg_gpu"] button:not([role=switch])');
    const fact = (value: string) =>
      [...container.querySelectorAll("dd")].find((el) => el.textContent === value);
    const target = fact(host.targetDescription);
    const id = fact("srv_gpu");
    expect(target).toBeDefined();
    expect(id).toBeDefined();
    expect(container.querySelector("dl")?.textContent).toContain("5s");
    vi.advanceTimersByTime(1000);
    flushSync();
    expect(container.querySelector("dl")?.textContent).toContain("4s");
    expect(fact(host.targetDescription)).toBe(target);
    expect(fact("srv_gpu")).toBe(id);
    setHosts([{ ...host, error: PEER_ERROR.error }]);
    flushSync();
    expect(fact("Authentication rejected.")).toBeDefined();
    setHosts([host]);
    flushSync();
    expect(fact("Authentication rejected.")).toBeUndefined();
    expect(fact(host.targetDescription)).toBe(target);
    expect(fact("srv_gpu")).toBe(id);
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
    conn.value = "bad host";
    conn.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
    expect(addHost).not.toHaveBeenCalled();
    expect(conn.getAttribute("aria-invalid")).toBe("true");
    expect(conn.getAttribute("aria-describedby")).toContain("ren-host-connection-error");
    expect(container.querySelector("#ren-host-connection-error")?.textContent).toBeTruthy();

    conn.value = "ssh dev@builder";
    conn.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(conn.getAttribute("aria-invalid")).toBeNull();
    await settle();
    container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
    expect(addHost).toHaveBeenCalledWith({ connection: "ssh://dev@builder" });
    expect(header.textContent?.trim()).toBe("Add host");

    container
      .querySelector<HTMLButtonElement>('[data-host-row="reg_1"] button:not([role=switch])')!
      .click();
    await settle();
    const editConn = container.querySelector<HTMLInputElement>("#ren-edit-host-connection")!;
    editConn.value = "bad host";
    editConn.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
    expect(updateHost).not.toHaveBeenCalled();
    expect(editConn.getAttribute("aria-invalid")).toBe("true");
    expect(editConn.getAttribute("aria-describedby")).toBe("ren-edit-host-connection-error");
    editConn.value = "";
    editConn.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(editConn.getAttribute("aria-invalid")).toBeNull();
    const label = container.querySelector<HTMLInputElement>("#ren-edit-host-label")!;
    label.value = "Builder";
    label.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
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
    flushSync();
    r2.click();
    await settle();
    r2.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flushSync();
    r2.click();
    await settle();
    expect(removeHost).toHaveBeenCalledWith("reg_1");
  });

  it("shows how the primary host runs, keeps ordinary version differences out of the list, and drills into diagnostics and back", async () => {
    const primary = fakeClient("0.22.3");
    await getSystemStore(primary.client).load();
    const { view: hosts } = mountHosts(undefined, { primary: primary.client });
    await settle();
    const card = container.querySelector("[data-self-host]")!;
    expect(card.querySelector("[data-host-summary]")?.textContent).toMatch(
      / on localhost(:\d+)?, 2\sclients$/,
    );
    expect(card.textContent).toContain("v0.22.3, 56cba74c");
    for (const id of [BUNDLE_MANIFEST.bundleId, "56cba74c9911"]) {
      const build = card.querySelector<HTMLElement>(`[data-tooltip="${id}"]`)!;
      build.focus();
      expect(document.activeElement).toBe(build);
    }
    expect(card.textContent).not.toContain("Daemon");
    expect(container.querySelector('[data-host-row="reg_gpu"]')?.textContent).not.toContain(
      "v0.21.4, older",
    );

    hosts.click("[data-diagnostics]");
    const restart = card.querySelector<HTMLButtonElement>('[data-arm="restart:primary"]')!;
    expect(isDisabled(restart)).toBe(true);
    expect(restart.dataset.tooltip).toBe(t("settings.hosts.diagnostics.collecting"));
    expect(restart.dataset.tooltipDetail).toBeUndefined();
    await settle();
    await vi.waitFor(() => expect(hosts.title()).toBe("Diagnostics"));
    const report = JSON.parse(container.querySelector("pre")!.textContent);
    expect(report.primary.version).toBe("0.22.3");
    expect(report.remotes[0]).toMatchObject({
      physicalLink: "online",
      routedSession: "recovering",
    });
    expect(container.textContent).not.toContain("daemon 0.22.3 report");
    expect(hosts.escape()).toBe(true);
    await settle();
    expect(hosts.title()).toBe("Settings");
    expect(document.activeElement).toBe(container.querySelector("[data-diagnostics]"));

    hosts.click("[data-remote-access]");
    await settle();
    expect(hosts.title()).toBe("Remote access");
    expect(hosts.escape()).toBe(true);
    await settle();
    expect(hosts.title()).toBe("Settings");
    expect(document.activeElement).toBe(container.querySelector("[data-remote-access]"));
  });

  it("tracks routed snapshots independently and saves sidebar policy on the primary", async () => {
    const primary = fakeClient("0.21.4");
    const peer = fakeClient("0.21.4", "abcdef012345");
    const [locationsReady, ready] = createSignal(false);
    const rpc = primary.admin.invokePluginRpc;
    const state = {
      inboundControllerId: null,
      inboundConnected: false,
      controlledPeers: ["srv_gpu"],
      peerPolicies: {},
    };
    rpc.mockResolvedValueOnce(state);
    const { view: hosts } = mountHosts([PEER_ONLINE], {
      primary: primary.client,
      peer: peer.client,
      locationsReady,
    });
    await settle();
    expect(rpc).toHaveBeenCalledWith("ren-sidebar", "get-delegation-status", {});
    const primaryCardText = container.querySelector("[data-self-host]")?.textContent ?? "";
    expect(primaryCardText).not.toMatch(/sidebars managed|managed by a remote host/i);
    expect(container.querySelector("[data-use-local-sidebar]")).toBeNull();
    expect(container.querySelector("[data-host-row]")?.textContent).not.toContain("abcdef01");
    hosts.click("[data-host-row] button:not([role=switch])");
    await settle();
    const fact = (label: string) =>
      [...container.querySelectorAll("dt")].find((el) => el.textContent === label)
        ?.nextElementSibling?.textContent;
    expect(fact("Version")).toContain("abcdef01");
    expect(fact("Host connection")).toBe("Online");
    expect(fact("Client connection")).toBe("Connected");
    expect(fact("Threads")).toBe("Ready");
    expect(fact("Locations")).toBe("Not ready");
    ready(true);
    flushSync();
    expect(fact("Locations")).toBe("Ready");
    const toggle = container.querySelector<HTMLButtonElement>("[role=switch]")!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    rpc.mockRejectedValueOnce(new Error("Control refused"));
    toggle.click();
    await settle();
    expect(rpc).toHaveBeenCalledWith("ren-sidebar", "set-peer-control", {
      peerId: "srv_gpu",
      enabled: false,
    });
    expect(container.textContent).toContain("Control refused");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    rpc
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...state, controlledPeers: [], peerPolicies: { srv_gpu: false } });
    toggle.focus();
    toggle.click();
    await settle();
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(peer.admin.invokePluginRpc).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Control refused");
  });

  it("recovers inbound-only delegation after a failed poll and redacts the controller", async () => {
    vi.useFakeTimers();
    const primary = fakeClient("0.22.3");
    const rpc = primary.admin.invokePluginRpc;
    const standalone = {
      inboundControllerId: null,
      inboundConnected: false,
      controlledPeers: [],
      peerPolicies: {},
    };
    rpc
      .mockResolvedValueOnce(standalone)
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({
        ...standalone,
        inboundControllerId: "private-id",
      });
    const { view: hosts } = mountHosts([], { primary: primary.client });
    await vi.advanceTimersByTimeAsync(0);
    const card = () => container.querySelector("[data-self-host]")!.textContent;
    expect(card()).not.toMatch(
      /managed by a remote host|managing host is offline|sidebars managed/i,
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(card()).not.toMatch(
      /managed by a remote host|managing host is offline|sidebars managed/i,
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(card()).toMatch(/managing host is offline/i);
    expect(card()).not.toMatch(/sidebars managed/i);
    hosts.click("[data-diagnostics]");
    await vi.advanceTimersByTimeAsync(100);
    const report = container.querySelector("pre")!.textContent;
    expect(JSON.parse(report).primary.sidebar).toEqual({
      hasController: true,
      connected: false,
    });
    expect(report).not.toContain("private-id");
    hosts.close();
    view = null;
    await vi.advanceTimersByTimeAsync(5000);
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it("can return to the local sidebar after the controller disconnects without a reverse host", async () => {
    const primary = fakeClient("0.22.3");
    const rpc = primary.admin.invokePluginRpc;
    const state = {
      inboundControllerId: "other",
      inboundConnected: true,
      controlledPeers: [],
      peerPolicies: {},
    };
    rpc
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({ ...state, inboundConnected: false })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...state, inboundControllerId: null, inboundConnected: false });
    vi.useFakeTimers();
    const { view: hosts } = mountHosts([], { primary: primary.client });
    await vi.advanceTimersByTimeAsync(0);
    const card = () => container.querySelector("[data-self-host]")!.textContent;
    const button = () => container.querySelector("[data-use-local-sidebar]");
    expect(card()).toContain("Managed by a remote host");
    expect(card()).not.toMatch(/sidebars managed/i);
    expect(button()).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(card()).toContain("Managing host is offline");
    hosts.click("[data-use-local-sidebar]");
    await vi.advanceTimersByTimeAsync(0);
    expect(rpc).toHaveBeenCalledWith("ren-sidebar", "release-controller", {
      controllerId: "other",
    });
    expect(card()).not.toMatch(/managed by a remote host|managing host is offline/i);
    expect(button()).toBeNull();
  });

  it("stops polling an unsupported method and keeps host details available on older servers", async () => {
    vi.useFakeTimers();
    const primary = fakeClient("0.22.3");
    primary.admin.invokePluginRpc.mockRejectedValueOnce(
      new Error("Plugin ren-sidebar does not contribute RPC get-delegation-status"),
    );
    const { setHosts, view: hosts } = mountHosts([], { primary: primary.client });
    await vi.advanceTimersByTimeAsync(5000);
    expect(primary.admin.invokePluginRpc).toHaveBeenCalledOnce();
    setHosts([PEER_ONLINE]);
    vi.useRealTimers();
    await settle();
    expect(primary.admin.invokePluginRpc).toHaveBeenCalledOnce();
    hosts.click("[data-host-row] button:not([role=switch])");
    await settle();
    expect(container.querySelector("[role=switch]")).toBeNull();
    expect(container.textContent).toContain("Reconnecting");
    expect(container.textContent).not.toContain("unsupported");
  });

  it("keeps unsaved edits through a remote host's diagnostics, and restarts that host only when confirmed", async () => {
    const primary = fakeClient("0.22.3");
    const peer = fakeClient("0.21.4");
    const { view: hosts, setConnected } = mountHosts(undefined, {
      primary: primary.client,
      peer: peer.client,
    });
    hosts.click('[data-host-row="reg_gpu"] button:not([role=switch])');
    await settle();
    expect(container.textContent).toContain("2 connected");
    const version = container.querySelector<HTMLElement>('dd[data-tooltip="56cba74c9911"]')!;
    expect(version.textContent).toContain(t("locations.host.versionDrift"));
    version.focus();
    expect(document.activeElement).toBe(version);
    expect(peer.get).not.toHaveBeenCalled();
    const label = container.querySelector<HTMLInputElement>("#ren-edit-host-label")!;
    label.value = "Trainer";
    label.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();

    hosts.click("[data-diagnostics]");
    await settle();
    expect(hosts.title()).toBe("Diagnostics");
    expect(peer.admin.collectDiagnostics).toHaveBeenCalledOnce();
    const report = JSON.parse(container.querySelector("pre")!.textContent);
    expect(report.remotes[0]).toMatchObject({ version: "0.21.4", routedSession: "connected" });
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
    expect(isDisabled(restart)).toBe(true);
    setConnected(false);
    await settle();
    expect(restart.dataset.armed).toBe("true");
    setConnected(true);
    await settle();
    expect(isDisabled(restart)).toBe(false);
    expect(primary.admin.restartServer).not.toHaveBeenCalled();
    expect(hosts.errors).toEqual([]);
  });

  it("keeps manual checks in About and shows the primary server update alongside host switching", () => {
    const update = () => container.querySelector('[data-self-host] a[href$="#v0.29.0"]');
    const { view: desktop } = mountHosts([]);
    expect(update()).toBeNull();
    expect(button("Change host")).toBeUndefined();
    desktop.close();

    mountHosts([], {
      shell: { platform: "ios", home: "ren://home" },
      serverUpdateVersion: "0.29.0",
    });
    expect(container.querySelector('[aria-label="Check for updates"]')).toBeNull();
    expect(update()).not.toBeNull();
    expectCopyCommand("[data-self-host]");
    expect(container.querySelector("[data-self-host] code")?.textContent).toBe("ren update");
    expect(button("Change host")).toBeDefined();
  });

  it("keeps the primary card available while disconnected or before remote hosts load", () => {
    mountHosts([], {
      loaded: false,
      connected: false,
      shell: { platform: "ios", home: "ren://home" },
    });
    expect(container.querySelector("[data-self-host]")?.textContent).toContain("Not connected");
    expect(button("Change host")).toBeDefined();
    expect(container.textContent).toContain("Reconnect to the primary host to manage remote hosts");
  });

  it("disables and disarms remote host actions when the primary connection drops", async () => {
    const peer = fakeClient("0.21.4");
    const { setConnected, view: hosts } = mountHosts(undefined, { peer: peer.client });
    hosts.click('[data-host-row="reg_gpu"] button:not([role=switch])');
    await settle();
    const restart = container.querySelector<HTMLButtonElement>('[data-arm="restart:reg_gpu"]')!;
    const diagnostics = container.querySelector<HTMLButtonElement>("[data-diagnostics]")!;
    restart.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flushSync();
    restart.click();
    await settle();
    expect(restart.textContent?.trim()).toBe("Confirm restart");
    expect(restart.dataset.tooltip).toBeUndefined();
    expect(restart.dataset.tooltipDetail).toBeUndefined();
    const notice = document.getElementById(restart.getAttribute("aria-describedby")!)!;
    expect(notice.textContent).toBe(t("settings.hosts.restartImpact"));

    setConnected(false);
    await settle();
    expect(isDisabled(restart)).toBe(true);
    expect(notice.isConnected).toBe(false);
    expect(restart.dataset.tooltipDetail).toBeUndefined();
    expect(restart.dataset.tooltip).toBe(
      t("locations.host.notice.offline", { host: t("locations.host.primary") }),
    );
    expect(isDisabled(diagnostics)).toBe(true);
    restart.focus();
    expect(document.activeElement).toBe(restart);
    restart.click();
    flushSync();
    expect(restart.textContent?.trim()).toBe("Restart");
    expect(peer.admin.restartServer).not.toHaveBeenCalled();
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
    expect(restartBtn1.dataset.tooltip).toBe(t("settings.hosts.restartServiceTooltip"));
    expect(restartBtn1.dataset.tooltipDetail).toBe(t("settings.hosts.restartImpact"));
    expect(restartBtn1.dataset.tooltip).not.toMatch(/[.。\n]/);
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
    expect(restartBtn4.dataset.tooltip).toBe(t("settings.hosts.restartTooltip"));
    expect(restartBtn4.dataset.tooltipDetail).toBe(t("settings.hosts.restartImpact"));
    expect(restartBtn4.dataset.tooltip).not.toMatch(/[.。\n]/);
    expect(restartBtn4.dataset.tooltipDetail).not.toMatch(/[.。\n]/);
    await confirmRestart();
    expect(termFetch.mock.calls.some(([url]) => url === "/api/restart")).toBe(false);
    expect(primary4.admin.restartServer).toHaveBeenCalledOnce();
  });

  it("focuses invalid connection field on submit and restores scroll and focus on drill-back", async () => {
    const scrollIntoView = vi.fn();
    const prevScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const { view: hosts } = mountHosts();
      await settle();

      hosts.click("[data-add-host]");
      await settle();
      const connInput = container.querySelector<HTMLInputElement>("#ren-host-connection")!;
      connInput.value = "not valid";
      connInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
      flushSync();
      container
        .querySelector<HTMLFormElement>("form")!
        .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      await settle();
      expect(document.activeElement).toBe(connInput);

      hosts.escape();
      await settle();
      const discardBtn = [...container.querySelectorAll("button")].find(
        (b) => b.textContent === "Discard",
      )!;
      discardBtn.click();
      await settle();
      expect(document.activeElement).toBe(container.querySelector("[data-add-host]"));

      const scroller = container.querySelector<HTMLDivElement>("[class*='scroll']")!;
      scroller.scrollTop = 120;
      hosts.click('[data-host-row="reg_gpu"] button:not([role=switch])');
      await settle();
      hosts.escape();
      await settle();
      expect(container.querySelector<HTMLDivElement>("[class*='scroll']")!.scrollTop).toBe(120);
      expect(document.activeElement).toBe(
        container.querySelector('[data-host-row="reg_gpu"] button:not([role="switch"])'),
      );
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      Element.prototype.scrollIntoView = prevScrollIntoView;
    }
  });

  it("keeps host rows in stable order when toggled off or cycling volatile statuses", async () => {
    const initial = sortPeerHosts([
      PEER_ERROR,
      PEER_ONLINE,
      {
        ...PEER_ONLINE,
        registrationId: "reg_alpha",
        serverId: "srv_alpha",
        label: "Alpha",
        status: "offline",
      },
    ]);
    const { setHosts } = mountHosts(initial);
    await settle();

    const rowIds = () =>
      [...container.querySelectorAll<HTMLElement>("[data-host-row]")].map(
        (el) => el.dataset.hostRow,
      );
    expect(rowIds()).toEqual(["reg_alpha", "reg_gpu", "reg_broken"]);

    container
      .querySelector<HTMLButtonElement>('[data-host-row="reg_gpu"] [role="switch"]')!
      .click();
    await settle();
    expect(rowIds()).toEqual(["reg_alpha", "reg_gpu", "reg_broken"]);

    setHosts((prev) =>
      sortPeerHosts(
        prev.map((h) =>
          h.registrationId === "reg_alpha"
            ? { ...h, status: "connecting" }
            : h.registrationId === "reg_broken"
              ? { ...h, status: "online", error: null }
              : h,
        ),
      ),
    );
    await settle();
    expect(rowIds()).toEqual(["reg_alpha", "reg_gpu", "reg_broken"]);
  });

  it("uses connected peer daemon hostname for unlabeled rows while keeping the raw target subtitle", async () => {
    const peer = fakeClient("0.22.0");
    const unlabeled: HostSummary = {
      ...PEER_ONLINE,
      registrationId: "reg_unlabeled",
      serverId: "srv_gpu",
      label: null,
      targetDescription: "tcp://10.0.0.5:6768",
    };
    const { setHosts } = mountHosts([unlabeled], { peer: peer.client });
    await settle();

    const row = container.querySelector<HTMLElement>('[data-host-row="reg_unlabeled"]')!;
    expect(row.textContent).toContain("studio");
    expect(row.textContent).toContain("tcp://10.0.0.5:6768");

    setHosts([{ ...unlabeled, label: "Pinned Name" }]);
    await settle();
    expect(row.textContent).toContain("Pinned Name");
  });
});
