import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { Location } from "../daemon/domain";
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
import type { HostRegistry, HostState } from "../harnesses/hostScope";
import type { DaemonStore } from "../daemon/daemon";
import type { RegisterCloseGuard, SettingsCloseGuard } from "./settingsDirtyGuard";
import { createProjectDefaultsFor, type ProjectDefaultsStore } from "../sidebar/sidebarStore";

interface SettingsControllerOptions {
  daemon: Pick<
    DaemonStore,
    "getClient" | "getClientForHost" | "connect" | "profiles" | "hostPool" | "connState"
  >;
  sidebar: ProjectDefaultsStore;
  hostRegistry: HostRegistry;
  currentLocation: () => Location | null;
  canOpenThread: (threadId: string) => boolean;
  openThread: (threadId: string) => void;
  beforeOpen: () => void;
  isMobile: () => boolean;
}

const DEFAULT_SETTINGS_TAB: SettingsView = "general";

export function createSettingsController(options: SettingsControllerOptions) {
  const { daemon, sidebar, hostRegistry } = options;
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

  const scope = hostRegistry.select({ hostId: selectedHostId, enabled: open });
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
    if (!hostRegistry.harnessCatalog.loaded() || hostRegistry.harnessCatalog.isLive?.() === false) {
      hostRegistry.harnessCatalog.refresh();
    }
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

  const scheduleBindings = new WeakMap<HostState, SchedulesSettingsData>();
  const schedulesForHost = (value: string): SchedulesSettingsData => {
    const selection = decodeHostValue(value);
    if (selection.kind === "unregistered") throw new Error(t("settings.schedules.initFailed"));
    const host = hostRegistry.get(selection.hostId);
    const known = scheduleBindings.get(host);
    if (known) return known;
    const hostId = host.id;
    const scopeRunThreadId = (rawId: RawIdInput) =>
      hostId ? toHostKey(hostId, rawId, daemon.hostPool.primaryHost()?.serverId ?? null) : rawId;
    const data: SchedulesSettingsData = {
      hostId,
      get readFile() {
        return host.client()?.readFile ?? null;
      },
      get client() {
        return host.client()?.schedules ?? null;
      },
      get clientEpoch() {
        return host.epoch();
      },
      get connState() {
        const state = daemon.connState();
        if (hostId && state === "connected" && !host.connected()) return "reconnecting";
        return state;
      },
      get harnessCatalog() {
        return hostId
          ? selectedHostId() === hostId
            ? scope.remoteCatalog()
            : []
          : hostRegistry.harnessCatalog.catalog();
      },
      get alternateAccounts() {
        return host.session().alternateAccounts;
      },
      get profiles() {
        return host.profiles();
      },
      get projects() {
        return host.session().projects;
      },
      canOpenThread: (threadId) => options.canOpenThread(scopeRunThreadId(threadId)),
      onReconnect: () => void daemon.connect(),
      onOpenThread: (threadId) => openScheduleThread(scopeRunThreadId(threadId)),
    };
    scheduleBindings.set(host, data);
    return data;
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
