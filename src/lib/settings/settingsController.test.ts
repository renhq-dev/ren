import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { asHostId, type HostId } from "../daemon/hostRef";
import { createEffect, createRoot, createSignal, flush as flushSolid } from "solid-js";
import type { Project, Location } from "../daemon/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { PRIMARY_HOST_VALUE } from "../daemon/hostOptions";
import { createPrimaryCatalog } from "../harnesses/hostCatalog";
import { createSettingsController } from "./settingsController";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { setDefaultProject, setProjectDefault, type SidebarState } from "../sidebar/sidebar";
import { fakePluginClient } from "../../test/fakePluginClient";
import { stubFrames } from "../../test/domStubs";
import { fakeDaemon, fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
import { must } from "../../test/assert";

const catalogs = vi.hoisted(() => ({
  pending: [] as Array<
    (entries: HarnessCatalogEntry[] | null, settled?: boolean, loading?: string[]) => void
  >,
  hostPending: [] as Array<(entries: HarnessCatalogEntry[] | null, settled?: boolean) => void>,
  hostCached: [] as HarnessCatalogEntry[],
}));
vi.mock("../harnesses/harnesses", () => ({
  hostHarnessCatalog: () => ({
    getCached: () => catalogs.hostCached,
    getRawSnapshot: () => null,
    load: () =>
      new Promise<{ entries: HarnessCatalogEntry[]; settled: boolean; loading: string[] } | null>(
        (resolve) =>
          catalogs.hostPending.push((entries, settled = true) =>
            resolve(entries && { entries, settled, loading: [] }),
          ),
      ),
  }),
  primaryHarnessCatalog: {
    getCached: () => [],
    getRawSnapshot: () => null,
    load: () =>
      new Promise<{ entries: HarnessCatalogEntry[]; settled: boolean; loading: string[] } | null>(
        (resolve) =>
          catalogs.pending.push((entries, settled = true, loading = []) =>
            resolve(entries && { entries, settled, loading }),
          ),
      ),
  },
}));

const entry = (harnessId: string) => ({ harnessId }) as unknown as HarnessCatalogEntry;
const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSolid();
};

function fakeClient() {
  let ready!: () => void;
  const listeners = new Set<() => void>();
  const restored = new Set<() => void>();
  const client = {
    harnesses: {
      subscribe: (fn: () => void, options?: { onRestored?: () => void }) => {
        listeners.add(fn);
        if (options?.onRestored) restored.add(options.onRestored);
        return () => {
          listeners.delete(fn);
          if (options?.onRestored) restored.delete(options.onRestored);
        };
      },
      waitForReady: () => new Promise<void>((resolve) => (ready = resolve)),
    },
  } as unknown as RenDaemonClient;
  return {
    client,
    listeners,
    restore: () => {
      for (const fn of restored) fn();
    },
    ready: () => ready(),
  };
}

describe("createPrimaryCatalog", () => {
  afterEach(() => {
    catalogs.pending.length = 0;
  });

  it("refreshes on client attach, updates, and restore without tearing down across connState drops or calling waitForReady", async () => {
    const first = fakeClient();
    const second = fakeClient();
    const { sync, setClient, setConn, dispose } = createRoot((dispose) => {
      const [client, setClient] = createSignal<RenDaemonClient | null>(null);
      const [conn, setConn] = createSignal<DaemonConnState>("connecting");
      return {
        sync: createPrimaryCatalog(fakeDaemon({ getClient: client, connState: conn }).getClient),
        setClient: (next: RenDaemonClient | null) => {
          setClient(next);
          flushSolid();
        },
        setConn: (next: DaemonConnState) => {
          setConn(next);
          flushSolid();
        },
        dispose,
      };
    });
    flushSolid();
    expect(catalogs.pending).toHaveLength(0);
    setClient(first.client);
    must(catalogs.pending[0])([entry("claude")]);
    await flush();
    expect(sync.catalog()).toEqual([entry("claude")]);

    for (const fn of first.listeners) fn();
    await flush();
    expect(catalogs.pending).toHaveLength(2);

    setConn("reconnecting");
    expect(first.listeners.size).toBe(1);
    expect(sync.catalog()).toEqual([entry("claude")]);

    first.restore();
    catalogs.pending.at(-1)!([entry("codex")]);
    await flush();
    expect(sync.catalog()).toEqual([entry("codex")]);

    setClient(null);
    expect(first.listeners.size).toBe(0);
    must(catalogs.pending[1])([entry("stale")]);
    await flush();
    expect(sync.catalog()).toEqual([entry("codex")]);
    sync.refresh();
    expect(catalogs.pending).toHaveLength(3);

    setClient(second.client);
    sync.refresh();
    catalogs.pending.at(-1)!([entry("antigravity")]);
    await flush();
    expect(sync.catalog()).toEqual([entry("antigravity")]);
    dispose();
  });

  it("reports a harness ready only once it has finished loading, keeps it through brief reconnects, and resets on client change", async () => {
    const { client, listeners } = fakeClient();
    const { sync, setClient, setConn, dispose } = createRoot((dispose) => {
      const [currentClient, setClient] = createSignal<RenDaemonClient | null>(client);
      const [conn, setConn] = createSignal<DaemonConnState>("connected");
      return {
        sync: createPrimaryCatalog(
          fakeDaemon({ getClient: currentClient, connState: conn }).getClient,
        ),
        setClient: (next: RenDaemonClient | null) => {
          setClient(next);
          flushSolid();
        },
        setConn: (next: DaemonConnState) => {
          setConn(next);
          flushSolid();
        },
        dispose,
      };
    });
    flushSolid();
    const update = async (entries: HarnessCatalogEntry[], loading: string[]) => {
      for (const fn of listeners) fn();
      catalogs.pending.at(-1)!(entries, true, loading);
      await flush();
      return sync.ready().map((item) => item.harnessId);
    };
    expect(await update([entry("codex")], ["codex"])).toEqual([]);
    expect(await update([entry("claude"), entry("codex")], ["codex"])).toEqual(["claude"]);
    expect(await update([entry("claude"), entry("codex")], ["claude", "codex"])).toEqual([
      "claude",
    ]);
    expect(await update([entry("codex")], [])).toEqual(["codex"]);
    setConn("reconnecting");
    expect(sync.ready().map((item) => item.harnessId)).toEqual(["codex"]);
    setClient(null);
    expect(sync.ready()).toEqual([]);
    dispose();
  });

  it("gates loaded() on a settled load from the active client and ignores superseded or stale callbacks", async () => {
    const readies: Array<() => void> = [];
    const listeners = new Set<() => void>();
    const makeClient = () =>
      ({
        harnesses: {
          subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)),
          waitForReady: () => new Promise<void>((resolve) => readies.push(resolve)),
        },
      }) as unknown as RenDaemonClient;
    const firstClient = makeClient();
    const secondClient = makeClient();
    const { sync, setClient, dispose } = createRoot((dispose) => {
      const [currentClient, setClient] = createSignal<RenDaemonClient | null>(firstClient);
      return {
        sync: createPrimaryCatalog(fakeDaemon({ getClient: currentClient }).getClient),
        setClient: (next: RenDaemonClient | null) => {
          setClient(next);
          flushSolid();
        },
        dispose,
      };
    });
    flushSolid();
    must(catalogs.pending[0])([], false);
    await flush();
    expect(sync.loaded()).toBe(false);

    for (const fn of listeners) fn();
    must(catalogs.pending[1])([], true);
    await flush();
    must(catalogs.pending[0])(null);
    await flush();
    expect(sync.loaded()).toBe(true);

    sync.refresh();
    const staleRefresh = catalogs.pending.at(-1)!;
    setClient(null);
    expect(sync.loaded()).toBe(false);
    staleRefresh([], true);
    await flush();
    expect(sync.loaded()).toBe(false);

    setClient(secondClient);
    catalogs.pending.at(-1)!([entry("claude")], false);
    await flush();
    expect(sync.loaded()).toBe(false);
    dispose();
  });

  it("never opens a duplicate waitForReady subscription and refreshes on explicit reconnect restore", async () => {
    const restored = new Set<() => void>();
    const waitForReady = vi.fn();
    const client = {
      harnesses: {
        subscribe: (_fn: () => void, options?: { onRestored?: () => void }) => {
          if (options?.onRestored) restored.add(options.onRestored);
          return () => {
            if (options?.onRestored) restored.delete(options.onRestored);
          };
        },
        waitForReady,
      },
    } as unknown as RenDaemonClient;

    const { dispose } = createRoot((dispose) => {
      createPrimaryCatalog(fakeDaemon({ getClient: () => client }).getClient);
      return { dispose };
    });
    flushSolid();

    expect(waitForReady).not.toHaveBeenCalled();
    expect(catalogs.pending).toHaveLength(1);
    for (const fn of restored) fn();
    expect(catalogs.pending).toHaveLength(2);
    expect(waitForReady).not.toHaveBeenCalled();
    dispose();
  });
});

describe("createSettingsController", () => {
  afterEach(() => {
    catalogs.pending.length = 0;
  });

  function setup(
    options: {
      client?: boolean;
      onlinePeer?: string;
      profilesLoaded?: boolean;
      catalogLoaded?: boolean;
      catalogLive?: boolean;
      mobile?: boolean;
    } = {},
  ) {
    const out = createRoot((dispose) => {
      const [workspace, setWorkspace] = createSignal<Location | null>(null);
      const [state, setState] = createSignal<SidebarState>(DEFAULT_SIDEBAR_STATE);
      const [isMobile, setMobile] = createSignal(options.mobile ?? false);
      const refreshProfiles = vi.fn(async () => []);
      const refreshCatalog = vi.fn();
      const beforeOpen = vi.fn();
      const openThread = vi.fn();
      const plugin = fakePluginClient(async (_, _method, state) => ({ saved: true, state }));
      const [online, setOnline] = createSignal(true);
      const [registered, setRegistered] = createSignal(true);
      const channels = options.onlinePeer
        ? [
            fakePeer(
              options.onlinePeer,
              Object.assign(fakeClient().client, { admin: plugin.client }),
            ),
          ]
        : [];
      const daemon = fakeDaemon({
        getClient: () =>
          options.client === false
            ? null
            : ({
                schedules: "schedules",
                harnesses: { subscribe: () => () => {} },
              } as unknown as RenDaemonClient),
        locations: () => [{ workspaceDirectory: "/first" }] as unknown as Location[],
        profiles: fakeProfiles({
          loaded: () => options.profilesLoaded ?? false,
          refresh: refreshProfiles,
        }),
        hostPool: fakeHostPool(
          options.onlinePeer
            ? {
                hosts: () =>
                  !registered()
                    ? []
                    : ([
                        {
                          registrationId: "reg",
                          serverId: options.onlinePeer!,
                          label: "Peer",
                          hostname: null,
                          url: "http://peer",
                          enabled: true,
                          status: online() ? "online" : "offline",
                          nextRetryAt: null,
                          lastError: null,
                        },
                      ] as never),
                connectedChannels: () => (online() && registered() ? channels : []),
                removeHost: async () => {},
              }
            : {},
        ),
      });
      const baseRegistry = fakeHostRegistry(
        daemon,
        () => [entry("claude")],
        () => options.catalogLoaded ?? true,
        refreshCatalog,
      );
      const hostRegistry =
        options.catalogLive === undefined
          ? baseRegistry
          : {
              ...baseRegistry,
              harnessCatalog: {
                ...baseRegistry.harnessCatalog,
                isLive: () => options.catalogLive ?? true,
              },
            };
      const settings = createSettingsController({
        daemon,
        hostRegistry,
        sidebar: {
          peer: hostRegistry.sidebar.peer,
          state,
          setDefaultProject: (id) => {
            setState(setDefaultProject(state(), id));
            flushSolid();
          },
          setProjectLocation: () => {},
          clearProjectDefaults: () => {},
          setProjectDefault: (projectId, value) => {
            setState(setProjectDefault(state(), projectId, value));
            flushSolid();
          },
        },
        currentLocation: workspace,
        canOpenThread: (id) => id === "a",
        openThread,
        beforeOpen,
        isMobile,
      });
      const wrap =
        <Args extends unknown[], R>(fn: (...args: Args) => R) =>
        (...args: Args): R => {
          const res = fn(...args);
          flushSolid();
          return res;
        };
      const wrappedSettings = {
        ...settings,
        openSettings: wrap(settings.openSettings),
        clearEntryPage: wrap(settings.clearEntryPage),
        close: wrap(settings.close),
        toggle: wrap(settings.toggle),
        requestClose: wrap(settings.requestClose),
        completeDiscard: wrap(settings.completeDiscard),
        setTab: wrap(settings.setTab),
        setSelectedHostId: wrap(settings.setSelectedHostId),
        guard: wrap(settings.guard),
        get projectDefaults() {
          return settings.projectDefaults;
        },
      };
      return {
        settings: wrappedSettings,
        setOnline: (next: boolean) => {
          setOnline(next);
          flushSolid();
        },
        setRegistered: (next: boolean) => {
          setRegistered(next);
          flushSolid();
        },
        plugin: {
          ...plugin,
          push: (...args: Parameters<typeof plugin.push>) => {
            plugin.push(...args);
            flushSolid();
          },
        },
        state,
        setMobile: (next: boolean) => {
          setMobile(next);
          flushSolid();
        },
        setWorkspace: (next: Location | null) => {
          setWorkspace(next);
          flushSolid();
        },
        refreshProfiles,
        refreshCatalog,
        beforeOpen,
        openThread,
        dispose,
      };
    });
    flushSolid();
    return out;
  }

  it("opens on requested tab/page, refreshes catalog only when unloaded or unobserved and profiles once when connected, and tracks host scope", () => {
    const unloaded = setup({ catalogLoaded: false });
    unloaded.settings.openSettings("shortcuts");
    expect(unloaded.refreshCatalog).toHaveBeenCalledTimes(1);
    unloaded.dispose();

    const unobserved = setup({ catalogLoaded: true, catalogLive: false });
    unobserved.settings.openSettings("shortcuts");
    expect(unobserved.refreshCatalog).toHaveBeenCalledTimes(1);
    unobserved.dispose();

    const ctx = setup({ onlinePeer: "peer-1", catalogLoaded: true, catalogLive: true });
    const button = {} as HTMLElement;
    ctx.settings.openSettings("shortcuts", button);
    expect([
      ctx.beforeOpen.mock.calls.length,
      ctx.refreshCatalog.mock.calls.length,
      ctx.refreshProfiles.mock.calls.length,
    ]).toEqual([1, 0, 1]);
    expect([
      ctx.settings.open(),
      ctx.settings.tab(),
      ctx.settings.entryPage(),
      ctx.settings.returnFocus(),
    ]).toEqual([true, "shortcuts", null, button]);

    ctx.settings.openSettings({ tab: "hosts", page: "remote-access" });
    expect([ctx.settings.tab(), ctx.settings.entryPage()]).toEqual([
      "hosts",
      { tab: "hosts", page: "remote-access" },
    ]);
    ctx.settings.clearEntryPage();
    expect(ctx.settings.entryPage()).toBeNull();

    ctx.settings.openSettings(
      { tab: "harnesses", page: { harnessId: "claude", verifyAccountId: "claude-work" } },
      null,
      "peer-1",
    );
    expect([ctx.settings.selectedHostId(), ctx.settings.entryPage()]).toEqual([
      "peer-1",
      { tab: "harnesses", page: { harnessId: "claude", verifyAccountId: "claude-work" } },
    ]);
    ctx.settings.openSettings({ tab: "profiles", page: "new-profile" });
    expect([
      ctx.settings.selectedHostId(),
      ctx.settings.entryPage(),
      ctx.settings.returnFocus(),
    ]).toEqual(["peer-1", { tab: "profiles", page: "new-profile" }, button]);
    ctx.settings.openSettings(
      { tab: "instructions", page: { scope: "harness", key: "claude", edit: false } },
      null,
    );
    expect([ctx.settings.selectedHostId(), ctx.settings.entryPage()]).toEqual([
      "peer-1",
      { tab: "instructions", page: { scope: "harness", key: "claude", edit: false } },
    ]);
    ctx.settings.openSettings("profiles");
    expect(ctx.settings.entryPage()).toBeNull();
    ctx.settings.close();
    ctx.settings.toggle();
    expect([ctx.settings.open(), ctx.settings.returnFocus()]).toEqual([true, null]);
    ctx.dispose();

    const offline = setup({ client: false });
    offline.settings.openSettings("schedules");
    expect([offline.refreshProfiles.mock.calls.length, offline.settings.tab()]).toEqual([
      0,
      "schedules",
    ]);
    offline.dispose();
  });

  it("ignores pending registration selections without changing the active peer", () => {
    const { settings, dispose } = setup({ onlinePeer: "srv_gpu" });
    settings.openSettings("projects", null, "srv_gpu");
    const guard = vi.fn(() => false);
    settings.registerCloseGuard(guard);
    settings.hostScope()!.onChange("reg:pending");
    expect(settings.selectedHostId()).toBe("srv_gpu");
    expect(guard).not.toHaveBeenCalled();
    expect(() => settings.schedulesForHost("reg:pending")).toThrow(/schedules/i);
    dispose();
  });

  it("hides the host picker when the only registration points back to primary", () => {
    const { settings, setOnline, dispose } = setup({ onlinePeer: "srv_mac" });
    setOnline(false);
    settings.openSettings("projects");
    expect(settings.hostScope()).toBeNull();
    dispose();
  });

  it("keeps the selected offline host and asks before abandoning a dirty page, including on removal", () => {
    const { settings, setOnline, setRegistered, dispose } = setup({ onlinePeer: "srv_gpu" });
    settings.openSettings("projects", null, "srv_mac");
    expect(settings.selectedHostId()).toBeNull();
    expect(settings.hostScope()?.value).toBe(PRIMARY_HOST_VALUE);
    settings.openSettings("projects", null, "srv_gpu");
    const client = settings.client();
    const guard = vi.fn(() => true);
    settings.registerCloseGuard(guard);
    const schedules = settings.schedulesForHost("srv_gpu");
    expect(schedules.connState).toBe("connected");
    setOnline(false);
    expect(schedules.connState).toBe("reconnecting");
    expect(settings.selectedHostId()).toBe("srv_gpu");
    expect(settings.connected()).toBe(false);
    expect(settings.client()).toBeNull();
    expect(settings.hostScope()?.offlineNotice).toContain("Peer");
    const option = () => settings.hostScope()?.options.find((row) => row.value === "srv_gpu");
    expect(option()).toMatchObject({ online: false, disabled: true });
    expect(guard).not.toHaveBeenCalled();
    settings.hostScope()!.onChange(PRIMARY_HOST_VALUE);
    expect(guard).toHaveBeenCalledWith("close", false);
    expect(settings.selectedHostId()).toBe("srv_gpu");
    setOnline(true);
    expect(schedules.connState).toBe("connected");
    expect(settings.connected()).toBe(true);
    expect(settings.client()).toBe(client);
    expect(option()).toMatchObject({ online: true, disabled: false });
    expect(settings.hostScope()?.offlineNotice).toBeNull();
    setRegistered(false);
    expect(guard).toHaveBeenCalledTimes(2);
    expect(settings.hostScope()?.value).toBe("srv_gpu");
    settings.completeDiscard();
    expect(settings.selectedHostId()).toBeNull();
    dispose();

    const closedAfterGuard = setup({ onlinePeer: "srv_gpu" });
    closedAfterGuard.settings.openSettings("projects", null, "srv_gpu");
    closedAfterGuard.settings.registerCloseGuard(() => true);
    closedAfterGuard.setRegistered(false);
    expect(closedAfterGuard.settings.selectedHostId()).toBe("srv_gpu");
    closedAfterGuard.settings.registerCloseGuard(null);
    closedAfterGuard.settings.requestClose();
    expect(closedAfterGuard.settings.selectedHostId()).toBeNull();
    closedAfterGuard.dispose();
  });

  it("guards dirty pages before tab switch or close, passes departing flag, and handles mobile index", () => {
    const ctx = setup({ profilesLoaded: true });
    ctx.settings.openSettings("profiles");
    ctx.settings.registerCloseGuard(() => true);
    expect(ctx.settings.guard("escape", "schedules")).toBe(true);
    ctx.settings.completeDiscard();
    expect([ctx.settings.open(), ctx.settings.tab()]).toEqual([true, "schedules"]);
    ctx.settings.requestClose();
    expect(ctx.settings.open()).toBe(true);
    ctx.settings.completeDiscard();
    expect(ctx.settings.open()).toBe(false);

    ctx.settings.openSettings();
    const asked: [string, boolean | undefined][] = [];
    ctx.settings.registerCloseGuard(
      (reason, departing) => (asked.push([reason, departing]), false),
    );
    ctx.settings.guard("close", null, true);
    ctx.settings.guard("close");
    expect(asked).toEqual([
      ["close", true],
      ["close", false],
    ]);
    ctx.dispose();

    const phone = setup({ mobile: true });
    phone.settings.openSettings();
    expect(phone.settings.tab()).toBe("index");
    phone.setMobile(false);
    expect(phone.settings.tab()).toBe("general");
    phone.setMobile(true);
    expect(phone.settings.tab()).toBe("general");
    phone.settings.registerCloseGuard(() => true);
    expect(phone.settings.guard("escape", "index")).toBe(true);
    phone.settings.completeDiscard();
    expect([phone.settings.open(), phone.settings.tab()]).toEqual([true, "index"]);
    phone.dispose();
  });

  it("keeps settings edits bound to their host even if removal finishes after a switch", () => {
    const ctx = setup({ onlinePeer: "gpu" });
    const { settings } = ctx;
    settings.projectDefaults!.setProfile("p1", { kind: "profile", profileId: "fast" });
    const primary = ctx.state();
    settings.setSelectedHostId("gpu");
    expect(settings.projectDefaults).toBeNull();
    expect(settings.projectDefaultsFor("offline")).toBeNull();
    ctx.plugin.push({ rev: 6, defaultProjectId: "p1" });
    const defaults = settings.projectDefaults!;
    expect(defaults.defaultProjectId).toBeNull();
    defaults.setDefaultProject("p1");
    expect(ctx.state().defaultProjectId).toBe("gpu:p1");
    expect(defaults.profiles).toEqual({});
    defaults.setProfile("p1", { kind: "profile", profileId: "build" });
    defaults.setProjectLocation("p1", "main");
    flushSolid();
    settings.setSelectedHostId(null);
    expect(settings.projectDefaultsFor("gpu")?.locations.p1).toBe("main");
    defaults.clearProjectDefaults("p1");
    flushSolid();
    expect(settings.projectDefaultsFor("gpu")).toMatchObject({
      defaultProjectId: null,
      locations: {},
      profiles: {},
    });
    expect(ctx.state()).toEqual(primary);
    ctx.dispose();
  });

  it("moves a single primary star between hosts and clears it only on matching removal", async () => {
    const ctx = setup({ onlinePeer: "gpu" });
    const { settings } = ctx;
    ctx.plugin.push({ rev: 1 });
    const local = settings.projectDefaults!;
    const remote = settings.projectDefaultsFor("gpu")!;
    local.setDefaultProject("p1");
    expect(remote.defaultProjectId).toBeNull();
    remote.setDefaultProject("p1");
    expect([local.defaultProjectId, remote.defaultProjectId]).toEqual([null, "p1"]);
    remote.setDefaultProject(null);
    expect(ctx.state().defaultProjectId).toBeUndefined();
    local.setDefaultProject("p1");
    remote.clearProjectDefaults("p1");
    expect(ctx.state().defaultProjectId).toBe("p1");
    remote.setDefaultProject("p2");
    await settings.hosts.onRemoveHost("reg");
    expect(ctx.state().defaultProjectId).toBeUndefined();
    ctx.dispose();
  });

  it("keeps schedule/profile/project bindings live and defers schedule-thread close by two frames", () => {
    const frames = stubFrames();
    try {
      const ctx = setup();
      expect(ctx.settings.profiles.defaultCwd).toBe("/first");
      ctx.setWorkspace({ workspaceDirectory: "/picked" } as Location);
      expect(ctx.settings.profiles.defaultCwd).toBe("/picked");
      ctx.settings.projectDefaults!.setProfile("p1", { kind: "profile", profileId: "fast" });
      expect(ctx.state().projectDefaults).toEqual({ p1: { kind: "profile", profileId: "fast" } });

      ctx.settings.openSettings("schedules");
      ctx.settings.schedulesForHost(PRIMARY_HOST_VALUE).onOpenThread("a");
      ctx.settings.schedulesForHost(PRIMARY_HOST_VALUE).onOpenThread("b");
      expect(ctx.openThread).toHaveBeenCalledTimes(1);
      expect(ctx.openThread).toHaveBeenCalledWith("a");
      frames.flush();
      flushSolid();
      expect(ctx.settings.open()).toBe(true);
      frames.flush();
      flushSolid();
      expect([ctx.settings.open(), ctx.settings.restoreFocus()]).toEqual([false, false]);

      ctx.settings.openSettings("schedules");
      ctx.settings.schedulesForHost(PRIMARY_HOST_VALUE).onOpenThread("a");
      frames.flush();
      flushSolid();
      ctx.settings.setTab("general");
      frames.flush();
      frames.flush();
      flushSolid();
      expect([ctx.settings.open(), ctx.settings.restoreFocus()]).toEqual([true, true]);

      ctx.settings.schedulesForHost(PRIMARY_HOST_VALUE).onOpenThread("a");
      ctx.settings.close();
      expect([ctx.settings.open(), ctx.settings.restoreFocus(), frames.pending()]).toEqual([
        false,
        true,
        0,
      ]);
      ctx.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("settings host accessors & remote catalog", () => {
  afterEach(() => {
    catalogs.hostPending.length = 0;
    catalogs.hostCached = [];
  });

  it("only notifies fetch keys on real connection changes and caches host schedule bindings", () => {
    const [projects, setProjects] = createSignal<Project[]>([]);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const client = { schedules: {} } as unknown as RenDaemonClient;
    const runs: Record<string, number> = {};
    const count = (key: string) => () => void (runs[key] = (runs[key] ?? 0) + 1);
    const dispose = createRoot((disposeRoot) => {
      const [state, setState] = createSignal<SidebarState>(DEFAULT_SIDEBAR_STATE);
      const daemon = fakeDaemon({
        getClient: () => client,
        connState,
        projects,
        locations: () => [{ workspaceDirectory: "/Users/me/app" }] as unknown as Location[],
      });
      const hostRegistry = fakeHostRegistry(daemon);
      const settings = createSettingsController({
        daemon,
        hostRegistry,
        sidebar: {
          state,
          setDefaultProject: () => {},
          setProjectLocation: () => {},
          clearProjectDefaults: () => {},
          setProjectDefault: (projectId, value) =>
            setState(setProjectDefault(state(), projectId, value)),
        },
        currentLocation: () =>
          ({ id: "srv_gpu:w1", workspaceDirectory: "/home/peer/ren" }) as unknown as Location,
        canOpenThread: () => false,
        openThread: () => {},
        beforeOpen: () => {},
        isMobile: () => false,
      });
      createEffect(() => settings.profiles.defaultCwd, count("profilesCwd"));
      createEffect(settings.connected, count("connected"));
      createEffect(settings.client, count("client"));
      createEffect(
        () => settings.schedulesForHost(PRIMARY_HOST_VALUE).connState,
        count("schedules"),
      );
      return () => {
        expect(settings.schedulesForHost(PRIMARY_HOST_VALUE)).toBe(
          settings.schedulesForHost(PRIMARY_HOST_VALUE),
        );
        const peer = settings.schedulesForHost("srv_gpu");
        expect(settings.schedulesForHost("srv_gpu")).toBe(peer);
        expect(peer.connState).toBe("reconnecting");
        disposeRoot();
      };
    });
    flushSolid();
    for (let i = 0; i < 3; i++) {
      setProjects([{ projectId: `p${i}` } as Project]);
      flushSolid();
    }
    expect(runs).toEqual({ connected: 1, client: 1, schedules: 1, profilesCwd: 1 });
    setConnState("reconnecting");
    flushSolid();
    expect(runs.connected).toBe(2);
    dispose();
  });

  it("loads remote host catalog lazily when enabled and falls back to primary for self", async () => {
    const peer = fakeClient();
    const primaryEntries = [entry("codex")];
    const remoteEntries = [entry("claude"), entry("claude-alt")];
    const { hostCatalog, setHostId, setEnabled, dispose } = createRoot((dispose) => {
      const [hostId, setHostId] = createSignal<HostId | null>(null);
      const [enabled, setEnabled] = createSignal(false);
      const hostCatalog = fakeHostRegistry(
        fakeDaemon({
          hostPool: fakeHostPool({
            connectedChannels: () => [fakePeer("srv_remote", peer.client)],
          }),
          getClient: () => peer.client,
        }),
        () => primaryEntries,
      ).select({ hostId, enabled });
      return { hostCatalog, setHostId, setEnabled, dispose };
    });
    flushSolid();
    expect(hostCatalog.catalog()).toBe(primaryEntries);
    setHostId(asHostId("srv_remote"));
    flushSolid();
    expect([hostCatalog.catalog(), catalogs.hostPending.length]).toEqual([[], 0]);
    setEnabled(true);
    flushSolid();
    catalogs.hostPending.shift()?.(remoteEntries, true);
    await flush();
    expect([hostCatalog.catalog(), hostCatalog.remoteCatalogLoaded()]).toEqual([
      remoteEntries,
      true,
    ]);
    setHostId(null);
    flushSolid();
    expect(hostCatalog.catalog()).toBe(primaryEntries);
    dispose();
  });
});
