import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
} from "solid-js";
import type { RenWorkspace } from "@ren/client";
import type {
  HostsSettingsData,
  ProfilesSettingsData,
  ProjectDefaults,
  SchedulesSettingsData,
  SettingsEntryPage,
  SettingsHostScope,
} from "./settingsData";
import { isHostSettingsTab, type SettingsPage, type SettingsView } from "./settingsTabs";
import { t } from "../i18n/runtime";
import { createDeferredClose } from "../interaction/dialog";
import {
  buildHostOptions,
  hostIdFromValue,
  hostValue,
  PRIMARY_HOST_VALUE,
} from "../daemon/hostOptions";
import { hostIdFromKey, isRemoteHostKey, parseHostKey, toHostKey } from "../daemon/hostRef";
import { createHostScope, type HostScopeDaemon } from "../harnesses/hostScope";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { primaryHarnessCatalog } from "../harnesses/harnesses";
import type { createDaemonStore, RenDaemonClient } from "../daemon/daemon";
import type { RegisterCloseGuard, SettingsCloseGuard } from "./settingsDirtyGuard";
import type { SidebarStore } from "../sidebar/sidebarStore";

type DaemonStore = ReturnType<typeof createDaemonStore>;

export function createHarnessCatalogSync(daemon: Pick<DaemonStore, "getClient">) {
  const [catalog, setCatalog] = createSignal(primaryHarnessCatalog.getCached());
  const [loaded, setLoaded] = createSignal(false);
  const [ready, setReady] = createSignal<HarnessCatalogEntry[]>([]);
  let current: { client: RenDaemonClient; isCurrent: () => boolean } | null = null;
  const load = (client: RenDaemonClient, isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    void primaryHarnessCatalog.load(client, isCurrent).then((result) => {
      if (!result || !isCurrent()) return;
      const { entries, settled, loading } = result;
      batch(() => {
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
    });
  };

  createEffect(() => {
    const client = daemon.getClient();
    if (!client) return;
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
    onCleanup(() => {
      cancelled = true;
      current = null;
      setLoaded(false);
      setReady([]);
      unsub();
    });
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
  sidebar: Pick<
    SidebarStore,
    | "state"
    | "setProjectDefault"
    | "setDefaultProject"
    | "setProjectLocation"
    | "clearProjectDefaults"
  > &
    Partial<Pick<SidebarStore, "peer">>;
  harnessCatalog: () => readonly HarnessCatalogEntry[];
  refreshCatalog: () => void;
  currentLocation: () => RenWorkspace | null;
  canOpenThread: (threadId: string) => boolean;
  openThread: (threadId: string) => void;
  beforeOpen: () => void;
  isMobile: () => boolean;
}

export type SettingsController = ReturnType<typeof createSettingsController>;

export function createSettingsController(options: SettingsControllerOptions) {
  const { daemon, sidebar } = options;
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [tab, setTab] = createSignal<SettingsView>("general");
  const [selectedHostId, setSelectedHostId] = createSignal<string | null>(null);
  const [entryPage, setEntryPage] = createSignal<SettingsEntryPage | null>(null);
  const [restoreFocus, setRestoreFocus] = createSignal(true);
  const deferredClose = createDeferredClose();
  let closeGuard: SettingsCloseGuard | null = null;
  const registerCloseGuard: RegisterCloseGuard = (next) => {
    closeGuard = next;
  };
  let returnFocusEl: HTMLElement | null = null;
  let discardTab: SettingsView | null = null;
  let discardHostId: string | null | undefined = undefined;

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

  const switchHost = (nextId: string | null) => {
    if (nextId === selectedHostId()) return;
    if (open() && isHostSettingsTab(tab())) {
      discardHostId = nextId;
      if (closeGuard?.("close", false)) return;
      discardHostId = undefined;
    }
    setSelectedHostId(nextId);
  };

  const missingHost = createMemo(() => {
    const pool = daemon.hostPool;
    const id = selectedHostId();
    return id && pool.loaded() && !pool.hostById().has(id) ? id : null;
  });
  createEffect(() => {
    if (!missingHost()) return;
    if (!open()) setSelectedHostId(null);
    else untrack(() => switchHost(null));
  });

  createComputed(() => {
    if (!options.isMobile() && tab() === "index") setTab("general");
  });

  const hostScope = createMemo<SettingsHostScope | null>(() => {
    const pool = daemon.hostPool;
    const currentId = selectedHostId();
    if (!pool.multiHost() && !currentId) return null;
    const hostOptions = buildHostOptions({
      primaryLabel: pool.hostLabelFor(null),
      primaryOnline: daemon.connState() === "connected",
      remoteHosts: pool.hosts(),
      isOnline: (host) =>
        host.enabled &&
        host.status === "online" &&
        typeof host.serverId === "string" &&
        host.serverId.length > 0 &&
        daemon.connState() === "connected" &&
        pool.getChannel(host.serverId) !== null,
    });
    if (currentId && !pool.hostById().has(currentId)) {
      hostOptions.push({ value: currentId, label: pool.hostLabelFor(currentId), online: false });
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
      options: hostOptions.map((option) =>
        option.value === PRIMARY_HOST_VALUE ? option : { ...option, disabled: !option.online },
      ),
      onChange: (value) => switchHost(hostIdFromValue(value)),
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
    onRemoveHost: async (registrationId) => {
      const id = daemon.hostPool.hosts().find((h) => h.registrationId === registrationId)?.serverId;
      await daemon.hostPool.removeHost(registrationId);
      if (id && hostIdFromKey(sidebar.state().defaultProjectId) === id)
        sidebar.setDefaultProject(null);
    },
    getHostChannel: (serverId) => daemon.hostPool.getChannel(serverId),
  };

  const activeHarnessCatalog = scope.catalog;

  const openSettings = (
    target: SettingsPage | SettingsEntryPage | null = null,
    opener: HTMLElement | null = null,
    hostId?: string | null,
    byKeyboard = false,
  ) => {
    const entry = typeof target === "string" ? null : target;
    const next = typeof target === "string" ? target : (target?.tab ?? null);
    deferredClose.cancel();
    batch(() => {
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
      setTab(next ?? (options.isMobile() ? "index" : "general"));
      setOpen(true);
    });
  };

  const close = () => {
    deferredClose.cancel();
    batch(() => {
      setRestoreFocus(true);
      setOpen(false);
    });
  };

  const changeTab = (next: SettingsView) => {
    deferredClose.cancel();
    setTab(next);
  };

  const openScheduleThread = (threadId: string) => {
    if (!open()) {
      options.openThread(threadId);
      return;
    }
    deferredClose.handoff(
      () => options.openThread(threadId),
      () => {
        batch(() => {
          setRestoreFocus(false);
          setOpen(false);
        });
      },
    );
  };

  const guard = (
    reason: "escape" | "close",
    nextTab: SettingsView | null = null,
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

  const projectDefaultsFor = (hostId: string | null): ProjectDefaults | null => {
    if (hostId && !daemon.getClientForHost(hostId)) return null;
    const store = hostId ? sidebar.peer?.(hostId) : sidebar;
    if (!store) return null;
    return {
      get defaultProjectId() {
        const key = sidebar.state().defaultProjectId;
        if (!key) return null;
        const pin = parseHostKey(key);
        return pin.hostId === hostId ? pin.rawId : null;
      },
      get locations() {
        return store.state().projectLocationDefaults ?? {};
      },
      setDefaultProject: (id) => {
        if (id) sidebar.setDefaultProject(toHostKey(hostId, id));
        else if (hostIdFromKey(sidebar.state().defaultProjectId) === hostId)
          sidebar.setDefaultProject(null);
      },
      setProjectLocation: store.setProjectLocation,
      clearProjectDefaults: (id) => {
        store.clearProjectDefaults(id);
        if (hostId && sidebar.state().defaultProjectId === toHostKey(hostId, id)) {
          sidebar.setDefaultProject(null);
        }
      },
      get harnesses() {
        return store.state().projectDefaults ?? {};
      },
      setHarness: store.setProjectDefault,
    };
  };

  const owner = getOwner();
  const schedulesByHost = new Map<string | null, SchedulesSettingsData>();

  const schedulesForHost = (value: string): SchedulesSettingsData => {
    const hostId = hostIdFromValue(value);
    const known = schedulesByHost.get(hostId);
    if (known) return known;
    const data = runWithOwner(owner, () => createSchedulesData(hostId));
    if (!data) throw new Error(t("settings.schedules.initFailed"));
    schedulesByHost.set(hostId, data);
    return data;
  };

  const createSchedulesData = (hostId: string | null): SchedulesSettingsData => {
    const scopeRunThreadId = (rawId: string) =>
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
