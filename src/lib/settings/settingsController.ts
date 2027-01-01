import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
} from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import type { RenWorkspace } from "@ren/client";
import type {
  HostsSettingsData,
  ProfilesSettingsData,
  SchedulesSettingsData,
  SettingsEntryPage,
  SettingsHostScope,
} from "./settingsData";
import { isHostSettingsTab, type SettingsPage, type SettingsView } from "./settingsTabs";
import { t } from "../i18n/runtime";
import { createDeferredClose } from "../interaction/dialog";
import { poolHostOptions, decodeHostValue, hostValue } from "../daemon/hostOptions";
import {
  hostIdFromKey,
  isRemoteHostKey,
  relativeHost,
  toHostKey,
  type HostId,
  type HostIdInput,
  type RawIdInput,
} from "../daemon/hostRef";
import { createHostScope, type HostScopeDaemon } from "../harnesses/hostScope";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { primaryHarnessCatalog } from "../harnesses/harnesses";
import type { DaemonStore, RoutedRenDaemonClient } from "../daemon/daemon";
import type { RegisterCloseGuard, SettingsCloseGuard } from "./settingsDirtyGuard";
import { createProjectDefaultsFor, type ProjectDefaultsStore } from "../sidebar/sidebarStore";

export function createHarnessCatalogSync(daemon: Pick<DaemonStore, "getClient">) {
  const [catalog, setCatalog] = createSignal(primaryHarnessCatalog.getCached());
  const [loaded, setLoaded] = createSignal(false);
  const [ready, setReady] = createSignal<HarnessCatalogEntry[]>([]);
  let current: { client: RoutedRenDaemonClient; isCurrent: () => boolean } | null = null;
  const load = (client: RoutedRenDaemonClient, isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    void primaryHarnessCatalog.load(client, isCurrent).then((result) => {
      if (!result || !isCurrent()) return;
      const { entries, settled, loading } = result;
      setCatalog(entries);
      if (!settled) return;
      setLoaded(true);
      setReady((known) =>
        entries.filter(
          ({ provider: id }) =>
            !loading.includes(id) || known.some((entry) => entry.provider === id),
        ),
      );
    });
  };

  createEffect(daemon.getClient, (client) => {
    if (!client) return undefined;
    let cancelled = false;
    const isCurrent = () => !cancelled;
    current = { client, isCurrent };
    const syncCatalog = () => load(client, isCurrent);
    let waitingForReady = false;
    const waitForReady = () => {
      if (waitingForReady) return;
      waitingForReady = true;
      void client.providers
        .waitForReady()
        .then(syncCatalog)
        .catch(() => {})
        .finally(() => {
          waitingForReady = false;
        });
    };
    syncCatalog();
    const unsub = client.providers.subscribe(syncCatalog, {
      onRestored: () => {
        syncCatalog();
        if (!untrack(loaded)) waitForReady();
      },
    });
    waitForReady();
    return () => {
      cancelled = true;
      current = null;
      if (!getOwner()) {
        setLoaded(false);
        setReady([]);
      }
      unsub();
    };
  });

  return {
    catalog,
    loaded,
    ready,
    refresh: () => {
      if (current) load(current.client, current.isCurrent);
    },
  };
}

interface SettingsControllerOptions {
  daemon: Pick<DaemonStore, "getClient" | "getClientForHost" | "connect" | "profiles"> &
    HostScopeDaemon;
  sidebar: ProjectDefaultsStore;
  harnessCatalog: () => readonly HarnessCatalogEntry[];
  refreshCatalog: () => void;
  currentLocation: () => RenWorkspace | null;
  canOpenThread: (threadId: string) => boolean;
  openThread: (threadId: string) => void;
  beforeOpen: () => void;
  isMobile: () => boolean;
}

export type SettingsController = StoreAccessors<ReturnType<typeof createSettingsController>>;

const DEFAULT_SETTINGS_TAB: SettingsView = "general";

export function createSettingsController(options: SettingsControllerOptions) {
  const { daemon, sidebar } = options;
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const normalizeTab = (view: SettingsView) =>
    !options.isMobile() && view === "index" ? DEFAULT_SETTINGS_TAB : view;
  const [tab, setView] = createSignal<SettingsView>((prev = DEFAULT_SETTINGS_TAB) =>
    normalizeTab(prev),
  );
  const setTab = (view: SettingsView) => setView(normalizeTab(view));
  const registeredHosts = createMemo(() =>
    daemon.hostPool.loaded() ? daemon.hostPool.hostById() : null,
  );
  const availableHost = (id: HostIdInput | null) => {
    if (!id) return null;
    const host = relativeHost(id, daemon.hostPool.primaryHost()?.serverId);
    const hosts = registeredHosts();
    return host && hosts && !hosts.has(host) ? null : host;
  };
  const [requestedHostId, setRequestedHostId] = createSignal<HostIdInput | null>((prev = null) =>
    open() ? prev : availableHost(prev),
  );
  const setSelectedHostId = (id: HostIdInput | null) => setRequestedHostId(availableHost(id));
  const selectedHostId = createMemo(() =>
    relativeHost(requestedHostId(), daemon.hostPool.primaryHost()?.serverId),
  );
  const [entryPage, setEntryPage] = createSignal<SettingsEntryPage | null>(null);
  const [restoreFocus, setRestoreFocus] = createSignal(true);
  const deferredClose = createDeferredClose();
  let closeGuard: SettingsCloseGuard | null = null;
  const registerCloseGuard: RegisterCloseGuard = (next) => {
    closeGuard = next;
  };
  let returnFocusEl: HTMLElement | null = null;
  let discardTab: SettingsView | SettingsEntryPage | null = null;
  let discardHostId: HostId | null | undefined = undefined;

  const scope = createHostScope({
    daemon,
    hostId: selectedHostId,
    primaryCatalog: options.harnessCatalog,
    enabled: open,
  });
  const activeHostContext = scope.context;
  const activeClient = scope.client;
  const activeConnected = scope.connected;
  const primaryClient = () => daemon.getClientForHost(null);

  const switchHost = (nextId: HostId | null) => {
    if (nextId === untrack(selectedHostId)) return;
    if (untrack(open) && isHostSettingsTab(untrack(tab))) {
      discardHostId = nextId;
      if (closeGuard?.("close", false)) return;
      discardHostId = undefined;
    }
    setSelectedHostId(nextId);
  };

  createEffect(registeredHosts, (hosts, previous) => {
    const id = untrack(selectedHostId);
    if (untrack(open) && id && hosts && !hosts.has(id) && (!previous || previous.has(id)))
      switchHost(null);
  });

  const hostScope = createMemo<SettingsHostScope | null>(() => {
    const pool = daemon.hostPool;
    const currentId = selectedHostId();
    if (!currentId && !pool.multiHostActive()) return null;
    const hostOptions = poolHostOptions(pool, currentId, daemon.connState() === "connected");
    if (!hostOptions) return null;
    if (currentId && !pool.hostById().has(currentId)) {
      hostOptions.push({
        value: currentId,
        label: pool.hostLabelFor(currentId),
        online: false,
        disabled: true,
      });
    }
    return {
      get catalogLoaded() {
        return activeHostContext().loaded ?? true;
      },
      get offlineNotice() {
        return scope.offlineNotice();
      },
      value: hostValue(currentId),
      isRemote: currentId !== null,
      options: hostOptions,
      onChange: (value) => {
        const selection = decodeHostValue(value);
        if (selection.kind !== "unregistered") switchHost(selection.hostId);
      },
    };
  });

  const hosts: HostsSettingsData = {
    get loaded() {
      return daemon.hostPool.loaded();
    },
    get primaryHost() {
      return daemon.hostPool.primaryHost();
    },
    get hosts() {
      return daemon.hostPool.hosts();
    },
    onAddHost: daemon.hostPool.addHost,
    onUpdateHost: daemon.hostPool.updateHost,
    onSetPrimaryHostLabel: daemon.hostPool.setPrimaryHostLabel,
    onRemoveHost: async (registrationId) => {
      const id = daemon.hostPool.hosts().find((h) => h.registrationId === registrationId)?.serverId;
      await daemon.hostPool.removeHost(registrationId);
      if (id && hostIdFromKey(sidebar.state().defaultProjectId) === id)
        sidebar.setDefaultProject(null);
    },
    peerSnapshot: (host) => daemon.hostPool.peerSnapshot(host, daemon.connState() === "connected"),
  };

  const activeHarnessCatalog = scope.catalog;

  const openSettings = (
    target: SettingsPage | SettingsEntryPage | null = null,
    opener: HTMLElement | null = null,
    hostId?: HostIdInput | null,
    byKeyboard = false,
  ) => {
    const entry = typeof target === "string" ? null : target;
    const next = typeof target === "string" ? target : (target?.tab ?? null);
    if (open() && next !== null && hostId === undefined) {
      if (tab() === next && entry === null) return;
      if (guard("close", entry ?? next)) return;
      changeTab(entry ?? next);
      return;
    }
    deferredClose.cancel();
    setRestoreFocus(true);
    if (!open()) setOpenedByKeyboard(byKeyboard);
    if (opener || !open()) returnFocusEl = opener;
    options.beforeOpen();
    options.refreshCatalog();
    if (daemon.getClient() && !daemon.profiles.loaded()) {
      void daemon.profiles.refresh().catch(() => {});
    }
    if (hostId !== undefined) setSelectedHostId(hostId);
    setEntryPage(entry);
    setTab(next ?? (options.isMobile() ? "index" : DEFAULT_SETTINGS_TAB));
    setOpen(true);
  };

  const close = () => {
    deferredClose.cancel();
    setRestoreFocus(true);
    setOpen(false);
  };

  const changeTab = (next: SettingsView | SettingsEntryPage) => {
    deferredClose.cancel();
    setEntryPage(typeof next === "string" ? null : next);
    setTab(typeof next === "string" ? next : next.tab);
  };

  const openScheduleThread = (threadId: string) => {
    if (!open()) {
      options.openThread(threadId);
      return;
    }
    deferredClose.handoff(
      () => options.openThread(threadId),
      () => {
        setRestoreFocus(false);
        setOpen(false);
      },
    );
  };

  const guard = (
    reason: "escape" | "close",
    nextTab: SettingsView | SettingsEntryPage | null = null,
    departing = false,
  ) => {
    discardTab = nextTab;
    discardHostId = undefined;
    return closeGuard?.(reason, departing) ?? false;
  };

  const requestClose = () => {
    if (guard("close")) return;
    close();
  };

  const projectDefaultsFor = createProjectDefaultsFor(
    sidebar,
    (id) => !!daemon.getClientForHost(id),
  );

  let disposeSchedules: (() => void) | undefined;
  const schedulesOwner = createRoot((dispose) => {
    disposeSchedules = dispose;
    return getOwner();
  });
  onCleanup(() => disposeSchedules?.());
  const schedulesByHost = new Map<HostId | null, SchedulesSettingsData>();

  const schedulesForHost = (value: string): SchedulesSettingsData => {
    const selection = decodeHostValue(value);
    if (selection.kind === "unregistered") throw new Error(t("settings.schedules.initFailed"));
    const { hostId } = selection;
    const known = schedulesByHost.get(hostId);
    if (known) return known;
    if (!schedulesOwner) throw new Error(t("settings.schedules.initFailed"));
    const data = runWithOwner(schedulesOwner, () => createSchedulesData(hostId));
    schedulesByHost.set(hostId, data);
    return data;
  };

  const createSchedulesData = (hostId: HostId | null): SchedulesSettingsData => {
    const scopeRunThreadId = (rawId: RawIdInput) =>
      hostId ? toHostKey(hostId, rawId, daemon.hostPool.primaryHost()?.serverId ?? null) : rawId;
    const context = createMemo(() => daemon.getHostContext(hostId));
    const client = createMemo(() => context().client?.schedules ?? null);
    const connected = createMemo(() => context().connected);
    const readFile = createMemo(() => context().client?.readFile ?? null);
    return {
      hostId,
      get readFile() {
        return readFile();
      },
      get client() {
        return client();
      },
      get clientEpoch() {
        return daemon.epochForHost(hostId);
      },
      get connState() {
        const state = daemon.connState();
        if (hostId && state === "connected" && !connected()) return "reconnecting";
        return state;
      },
      get harnessCatalog() {
        return hostId
          ? selectedHostId() === hostId
            ? scope.remoteCatalog()
            : []
          : options.harnessCatalog();
      },
      get alternateAccounts() {
        return context().alternateAccounts;
      },
      get profiles() {
        return context().profiles.list();
      },
      get projects() {
        return context().projects;
      },
      canOpenThread: (threadId) => options.canOpenThread(scopeRunThreadId(threadId)),
      onReconnect: () => void daemon.connect(),
      onOpenThread: (threadId) => openScheduleThread(scopeRunThreadId(threadId)),
    };
  };

  const profilesCwd = createMemo(() => {
    const ctx = activeHostContext();
    const selected = ctx.isPrimary ? options.currentLocation() : null;
    const ownSelected =
      selected && !isRemoteHostKey(selected.id) ? selected.workspaceDirectory : "";
    return (
      ownSelected || ctx.locations[0]?.workspaceDirectory || ctx.projects[0]?.projectRootPath || ""
    );
  });

  const profiles: ProfilesSettingsData = {
    get client() {
      return activeClient();
    },
    get connState() {
      return activeConnected() ? daemon.connState() : "error";
    },
    get defaultCwd() {
      return profilesCwd();
    },
    get profiles() {
      return activeHostContext().profiles;
    },
    get harnessCatalog() {
      return activeHarnessCatalog();
    },
    get alternateAccounts() {
      return activeHostContext().alternateAccounts;
    },
  };

  const motion = createMemo<"none" | undefined>(() => (openedByKeyboard() ? "none" : undefined));

  return {
    open,
    motion,
    tab,
    selectedHostId,
    setSelectedHostId,
    scope,
    hostScope,
    hosts,
    entryPage,
    openSettings,
    returnFocus: () => returnFocusEl,
    restoreFocus,
    requestClose,
    toggle: (byKeyboard = false) =>
      open() ? requestClose() : openSettings(null, null, undefined, byKeyboard),
    client: activeClient,
    connected: activeConnected,
    primaryClient,
    harnessCatalog: activeHarnessCatalog,
    alternateAccounts: () => activeHostContext().alternateAccounts,
    setTab: changeTab,
    close,
    guard,
    completeDiscard: () => {
      if (discardHostId !== undefined) {
        const nextId = discardHostId;
        discardHostId = undefined;
        setSelectedHostId(nextId);
        return;
      }
      if (discardTab) changeTab(discardTab);
      else close();
    },
    clearEntryPage: () => setEntryPage(null),
    registerCloseGuard,
    projectDefaultsFor,
    get projectDefaults() {
      return projectDefaultsFor(selectedHostId());
    },
    schedulesForHost,
    profiles,
  };
}
