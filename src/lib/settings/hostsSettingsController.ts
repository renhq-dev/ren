import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onFlush,
  onSettled,
  untrack,
} from "solid-js";
import type { HostSummary, HostUpdate } from "../daemon/domain";
import { peerControlEnabled } from "@ren/protocol/ren/sidebar";
import { switchPrimaryHost } from "../platform/platform";
import { createAction } from "../actionStatus";
import { reportActionFailure } from "../actionFailure";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { RenDaemonClient } from "../daemon/daemon";
import { isUnsupportedDaemonRequest } from "../daemon/client";
import { invokeRenRpc } from "../daemon/daemonRpc";
import {
  hostDisplayLabel,
  type RegistrationIdInput,
  asRegistrationId,
  type RegistrationId,
} from "../daemon/hostRef";
import {
  buildHostDiagnostics,
  buildHostFacts,
  describeVersionDrift,
  type DelegationStatus,
  type HostRuntime,
  peerHealth,
  hasPendingRetryCountdown,
  normalizeHostConnection,
  validateHostConnection,
} from "../daemon/hostsAdmin";
import { createArmConfirm } from "../interaction/confirm";
import { createDelayedPending } from "../pending";
import { createAnimationFrames, createInterval, createTimeouts } from "../platform/clock";
import { getRemoteAccessStore } from "../platform/remoteAccessStore";
import type { HostsEntryPage, HostsSettingsData } from "./settingsData";
import type { RegisterCloseGuard } from "./settingsDirtyGuard";
import { createSettingsDirtyForm, createSettingsDrilldown } from "./settingsListPage";
import { bindHostResource, bindVanishedDetailFallback } from "./hostResource";
import { serverFacts } from "./systemAdmin";
import type { FleetUpdates } from "../platform/hostUpdates";
import { getSystemStore, updateAllHosts } from "./systemStore";

type HostsPage =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "edit"; registrationId: RegistrationId }
  | { kind: "diagnostics"; text: string }
  | { kind: "remote-access" };

interface AddHostControllerOptions extends Pick<HostsSettingsData, "onAddHost"> {
  onDone: (focusId?: RegistrationIdInput | null) => void;
  onDiscardClose: () => void;
  registerCloseGuard: RegisterCloseGuard;
}

export function createAddHostController(options: AddHostControllerOptions) {
  const [connection, setConnection] = createSignal("");
  const [label, setLabel] = createSignal("");
  const [connectionError, setConnectionError] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);
  const slowSubmit = createDelayedPending(submitting);
  let connectionInputEl: HTMLInputElement | undefined;

  const dirty = () => connection().trim().length > 0 || label().trim().length > 0;
  const { leaving } = createSettingsDirtyForm({
    dirty,
    saving: submitting,
    back: () => options.onDone(),
    close: () => options.onDiscardClose(),
    registerCloseGuard: options.registerCloseGuard,
  });

  const onConnectionInput = (value: string) => {
    setConnection(value);
    setConnectionError(null);
    setError(null);
  };

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (submitting()) return;
    const validation = validateHostConnection(connection());
    if (validation) {
      setConnectionError(validation);
      setError(null);
      connectionInputEl?.focus();
      return;
    }
    setSubmitting(true);
    setConnectionError(null);
    setError(null);
    let failed = false;
    try {
      const trimmedLabel = label().trim();
      const added = await options.onAddHost({
        connection: normalizeHostConnection(connection()),
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
      });
      options.onDone(added.registrationId);
    } catch (err) {
      failed = true;
      setError(errorText(err, { fallback: t("settings.hosts.addFailed") }));
    } finally {
      setSubmitting(false);
    }
    if (failed) queueMicrotask(() => connectionInputEl?.focus());
  };

  return {
    connection,
    label,
    setLabel,
    connectionError,
    error,
    clearError: () => setError(null),
    submitting,
    slowSubmit,
    leaving,
    onConnectionInput,
    submit,
    setConnectionInputEl: (el: HTMLInputElement | undefined) => {
      connectionInputEl = el;
    },
  };
}

interface EditHostControllerOptions extends Pick<
  HostsSettingsData,
  "onUpdateHost" | "onRemoveHost"
> {
  host: () => HostSummary;
  hosts: () => ReturnType<typeof createHostsSettingsController>;
  connected: () => boolean;
  onDone: (removed?: boolean) => void;
  onDiscardClose: () => void;
  registerCloseGuard: RegisterCloseGuard;
}

export function createEditHostController(options: EditHostControllerOptions) {
  const frames = createAnimationFrames();
  const [labelEdit, setLabelEdit] = createSignal<string | null>(null);
  const [connection, setConnection] = createSignal("");
  const [connectionError, setConnectionError] = createSignal<string | null>(null);
  const [pending, setPending] = createSignal<"save" | "remove" | "sidebar" | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [diagnostics, setDiagnostics] = createSignal<string | null>(null);
  let viewEl: HTMLDivElement | undefined;
  let connectionInputEl: HTMLInputElement | undefined;

  const system = createMemo(() => {
    const client = options.hosts().hostClient(options.host());
    return client ? getSystemStore(client) : null;
  });
  const liveSystem = createMemo(() => (options.connected() ? system() : null));
  bindHostResource(liveSystem, (store) => {
    store.dismissError();
    void store.refreshSummary();
  });

  const label = () => labelEdit() ?? options.host().label ?? "";
  const saving = () => pending() === "save";
  const removing = () => pending() === "remove";
  const busy = () => pending() !== null;
  const slowSave = createDelayedPending(saving);
  const slowRemove = createDelayedPending(removing);
  const dirty = () => {
    const labelChanged = label().trim() !== (options.host().label ?? "").trim();
    return labelChanged || connection().trim().length > 0;
  };

  const { leaving, registerChildGuard } = createSettingsDirtyForm({
    dirty,
    saving: busy,
    back: () => options.onDone(),
    close: () => options.onDiscardClose(),
    registerCloseGuard: options.registerCloseGuard,
    onHold: () => setDiagnostics(null),
  });

  const leaveDiagnostics = () => {
    setDiagnostics(null);
    frames.replace(() => viewEl?.querySelector<HTMLElement>("[data-diagnostics]")?.focus());
  };

  const removeConfirm = createArmConfirm({
    targetKey: () => options.host().registrationId,
    onConfirm: async () => {
      if (busy()) return;
      setPending("remove");
      setError(null);
      try {
        await options.onRemoveHost(options.host().registrationId);
        options.onDone(true);
      } catch (err) {
        setError(errorText(err, { fallback: t("settings.hosts.removeFailed") }));
      } finally {
        setPending(null);
      }
    },
  });

  const sidebar = createMemo(() => {
    const id = options.host().serverId;
    const state = options.hosts().delegation();
    if (!id || !state) return null;
    const enabled = peerControlEnabled(state, id);
    const active = state.controlledPeers.includes(id);
    const inbound = state.inboundControllerId === id;
    return {
      id,
      enabled,
      detail: inbound
        ? t(
            state.inboundConnected
              ? "settings.hosts.sidebar.inbound"
              : "settings.hosts.sidebar.inboundOffline",
          )
        : active
          ? t("settings.hosts.sidebar.active")
          : t(enabled ? "settings.hosts.sidebar.waiting" : "settings.hosts.sidebar.off"),
    };
  });
  const toggleSidebar = async (enabled: boolean) => {
    const current = sidebar();
    if (!current || busy() || !options.connected()) return;
    setPending("sidebar");
    setError(null);
    try {
      await options.hosts().setPeerControl(current.id, enabled);
    } catch (err) {
      setError(errorText(err, { fallback: t("settings.hosts.updateFailed") }));
    } finally {
      setPending(null);
    }
  };

  const facts = createMemo(() =>
    buildHostFacts(
      options.host(),
      options.hosts().nowMs(),
      serverFacts(system()?.summary() ?? null),
      options.hosts().health(options.host()),
      undefined,
      options.hosts().drift(options.host()),
    ),
  );

  const onConnectionInput = (value: string) => {
    setConnection(value);
    setConnectionError(null);
    setError(null);
  };

  const dismissBanner = () => {
    setError(null);
    system()?.dismissError();
  };

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy() || !dirty()) return;
    const nextConn = normalizeHostConnection(connection());
    if (nextConn) {
      const validation = validateHostConnection(nextConn);
      if (validation) {
        setConnectionError(validation);
        setError(null);
        connectionInputEl?.focus();
        return;
      }
    }
    setPending("save");
    setConnectionError(null);
    setError(null);
    let failed = false;
    try {
      const patch: HostUpdate = {};
      const nextLabel = label().trim();
      if (nextLabel !== (options.host().label ?? "").trim()) {
        patch.label = nextLabel || null;
      }
      if (nextConn) {
        patch.connection = nextConn;
      }
      await options.onUpdateHost(options.host().registrationId, patch);
      options.onDone();
    } catch (err) {
      failed = true;
      setError(errorText(err, { fallback: t("settings.hosts.updateFailed") }));
    } finally {
      setPending(null);
    }
    if (failed && nextConn) onFlush(() => connectionInputEl?.focus());
  };

  return {
    system,
    liveSystem,
    label,
    setLabelEdit,
    connection,
    connectionError,
    saving,
    removing,
    busy,
    slowSave,
    slowRemove,
    dirty,
    error,
    diagnostics,
    openDiagnostics: (text: string) =>
      setDiagnostics(options.hosts().report(text, options.host().registrationId)),
    sidebar,
    toggleSidebar,
    leaveDiagnostics,
    leaving,
    registerChildGuard,
    removeConfirm,
    facts,
    onConnectionInput,
    dismissBanner,
    submit,
    setViewEl: (el: HTMLDivElement | undefined) => {
      viewEl = el;
    },
    setConnectionInputEl: (el: HTMLInputElement | undefined) => {
      connectionInputEl = el;
    },
  };
}

interface HostsSettingsControllerOptions {
  fleet?: () => FleetUpdates | undefined;
  data: () => HostsSettingsData;
  primaryClient: () => RenDaemonClient | null;
  connected: () => boolean;
  entryPage: () => HostsEntryPage | null | undefined;
  onEntryPageShown?: () => void;
}

export function createHostsSettingsController(options: HostsSettingsControllerOptions) {
  let viewEl: HTMLDivElement | undefined;
  let listScrollEl: HTMLDivElement | undefined;
  let addHostBtnEl: HTMLButtonElement | undefined;
  const drilldown = createSettingsDrilldown({
    getRoot: () => viewEl,
    getScrollEl: () => listScrollEl,
  });
  const [page, setPage] = createSignal<HostsPage>(
    untrack(options.entryPage) === "remote-access" ? { kind: "remote-access" } : { kind: "list" },
  );
  const [toggling, setToggling] = createSignal<ReadonlyMap<RegistrationIdInput, boolean>>(
    new Map(),
  );
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [switching, setSwitching] = createSignal(false);
  const changePrimary = async (value: string) => {
    if (switching()) return;
    setActionError(null);
    setSwitching(true);
    try {
      await switchPrimaryHost(value || null);
    } catch (err) {
      const message = errorText(err, { fallback: t("settings.hosts.updateFailed") });
      if (listHidden()) reportActionFailure(message);
      else setActionError(message);
    } finally {
      setSwitching(false);
    }
  };
  const [nowMs, setNowMs] = createSignal(Date.now());
  const remoteAccess = getRemoteAccessStore();
  const primaryStore = createMemo(() => {
    const client = options.primaryClient();
    return client ? getSystemStore(client) : null;
  });

  bindHostResource(
    () => (options.connected() ? primaryStore() : null),
    (store) => {
      void store.refreshSummary();
    },
  );

  onSettled(() => remoteAccess.open());

  createEffect(options.entryPage, (entry) => {
    if (entry !== "remote-access") return;
    options.onEntryPageShown?.();
    setPage({ kind: "remote-access" });
  });

  const needsCountdown = createMemo(() => hasPendingRetryCountdown(options.data().hosts, nowMs()));
  createInterval(() => setNowMs(Date.now()), 1000, { when: needsCountdown, immediate: true });

  const findHost = (registrationId: RegistrationIdInput) =>
    options.data().hosts.find((h) => h.registrationId === registrationId);
  const snapshot = (host: HostSummary) => options.data().peerSnapshot?.(host);
  const primary = createMemo<HostRuntime>(() => {
    const info = options.primaryClient()?.admin.getLastServerInfoMessage();
    const summary = primaryStore()?.summary();
    return {
      version: summary?.version ?? info?.version ?? null,
      build: summary?.build ?? info?.renBuild ?? null,
    };
  });
  const health = (host: HostSummary) => peerHealth(host, snapshot(host));

  const [delegation, setDelegation] = createSignal<DelegationStatus | null>(null);
  const sidebarClient = createMemo(() => (options.connected() ? options.primaryClient() : null));
  const timer = createTimeouts();
  let sequence = 0;
  const refreshDelegation = async (client: RenDaemonClient) => {
    const request = ++sequence;
    timer.cancel();
    try {
      const state = await invokeRenRpc(client.admin, "ren-sidebar", "get-delegation-status", {});
      if (request !== sequence) return;
      setDelegation(state);
    } catch (err) {
      if (request !== sequence) return;
      setDelegation(null);
      if (
        isUnsupportedDaemonRequest(err) ||
        (err instanceof Error &&
          /Plugin ren-sidebar does not contribute RPC get-delegation-status\b/.test(err.message))
      )
        return;
    }
    if (request === sequence) timer.schedule(() => void refreshDelegation(client), 5000);
  };
  bindHostResource(sidebarClient, (client) => {
    void refreshDelegation(client);
    return () => {
      sequence++;
      timer.cancel();
      setDelegation(null);
    };
  });
  const setPeerControl = async (peerId: string, enabled: boolean) => {
    const client = sidebarClient();
    if (!client) throw new Error(t("errors.common.notConnected"));
    await invokeRenRpc(client.admin, "ren-sidebar", "set-peer-control", { peerId, enabled });
    if (client === sidebarClient()) await refreshDelegation(client);
  };
  const offlineController = createMemo(() => {
    const state = delegation();
    return state && !state.inboundConnected ? state.inboundControllerId : null;
  });
  const useLocalSidebar = createAction(async () => {
    const client = sidebarClient();
    const controllerId = offlineController();
    if (!client || !controllerId) return;
    setActionError(null);
    try {
      await invokeRenRpc(client.admin, "ren-sidebar", "release-controller", { controllerId });
    } catch (err) {
      setActionError(errorText(err, { fallback: t("settings.hosts.updateFailed") }));
    }
    if (client === sidebarClient()) await refreshDelegation(client);
  });
  const localSidebarAction = createMemo(() => (offlineController() ? useLocalSidebar : null));
  const sidebarSummary = createMemo(() => {
    const state = delegation();
    if (!state?.inboundControllerId) return null;
    return t(
      state.inboundConnected
        ? "settings.hosts.sidebar.inbound"
        : "settings.hosts.sidebar.inboundOffline",
    );
  });
  const report = (text: string, selectedId?: RegistrationIdInput) =>
    buildHostDiagnostics(
      primary(),
      options.data().hosts.map((host) => ({ host, health: health(host) })),
      delegation(),
      text,
      selectedId,
    );
  const diagnosticsText = createMemo(() => {
    const current = page();
    return current.kind === "diagnostics" ? current.text : null;
  });
  const editingHostId = createMemo(() => {
    const current = page();
    return current.kind === "edit"
      ? (findHost(current.registrationId)?.registrationId ?? null)
      : null;
  });

  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const showList = (
    focusId: RegistrationIdInput | null = null,
    fallbackId: RegistrationIdInput | null = null,
  ) => {
    setPage({ kind: "list" });
    drilldown.restoreFocus(() => {
      const dialog = viewEl?.closest<HTMLElement>('[role="dialog"]') ?? viewEl;
      const row = (id: string | null) =>
        id
          ? (viewEl?.querySelector<HTMLElement>(
              `[data-host-row="${CSS.escape(id)}"] button:not([role="switch"])`,
            ) ?? viewEl?.querySelector<HTMLElement>(`[data-host-row="${CSS.escape(id)}"]`))
          : null;
      const addBtn = addHostBtnEl ?? dialog?.querySelector<HTMLElement>("[data-add-host]") ?? null;
      return [row(focusId), row(fallbackId), addBtn];
    });
  };

  bindVanishedDetailFallback({
    inDetail: () => page().kind === "edit",
    found: () => editingHostId() !== null,
    onVanished: () => showList(drilldown.takeNeighbor()),
  });

  const listHidden = () =>
    disposed ||
    !viewEl?.isConnected ||
    viewEl.closest('[data-dialog-host][aria-hidden="true"]') !== null;

  const toggleHost = async (host: HostSummary, enabled: boolean) => {
    if (toggling().has(host.registrationId)) return;
    setActionError(null);
    setToggling((prev) => new Map(prev).set(host.registrationId, enabled));
    try {
      await options.data().onUpdateHost(host.registrationId, { enabled });
    } catch (err) {
      const message = errorText(err, { fallback: t("settings.hosts.updateFailed") });
      if (listHidden()) {
        const hostname = options.data().peerSnapshot?.(host).hostname;
        reportActionFailure(
          t("settings.hosts.updateNamedFailed", {
            host: hostDisplayLabel(hostname ? { ...host, hostname } : host),
            error: message,
          }),
        );
      } else {
        setActionError(message);
      }
    } finally {
      setToggling((prev) => {
        const next = new Map(prev);
        next.delete(host.registrationId);
        return next;
      });
    }
  };

  const openAdd = () => {
    drilldown.saveScroll();
    setActionError(null);
    setPage({ kind: "add" });
  };

  const openEdit = (registrationId: RegistrationIdInput) => {
    drilldown.saveScroll();
    drilldown.rememberNeighbor(
      options.data().hosts.map((h) => h.registrationId),
      registrationId,
    );
    setPage({ kind: "edit", registrationId: asRegistrationId(registrationId) });
  };

  const removeEditedHost = (id: RegistrationIdInput) => {
    drilldown.rememberNeighbor(
      options.data().hosts.map((h) => h.registrationId),
      id,
    );
    return options.data().onRemoveHost(id);
  };

  const finishEdit = (registrationId: RegistrationIdInput, removed?: boolean) => {
    const neighbor = drilldown.takeNeighbor();
    showList(removed ? neighbor : registrationId, neighbor);
  };

  const openRemoteAccess = () => {
    drilldown.saveScroll();
    setPage({ kind: "remote-access" });
  };

  const openDiagnostics = (text: string) => {
    drilldown.saveScroll();
    setPage({ kind: "diagnostics", text: report(text) });
  };

  const backToSelector = (selector: string) => {
    setPage({ kind: "list" });
    drilldown.restoreFocus(() => [viewEl?.querySelector<HTMLElement>(selector)]);
  };

  const showAddHost = createMemo(() => page().kind === "list");
  const fleet = createMemo(() => options.fleet?.());
  const primaryUpdate = createMemo(() => {
    const store = fleet();
    return store?.row(store.primary());
  });
  const peerUpdate = (host: HostSummary) => {
    if (!host.enabled || !host.serverId || host.serverId === fleet()?.primary()) return null;
    return fleet()?.row(host.serverId);
  };
  const targets = createMemo(() => {
    if (!options.connected()) return [];
    const peers = options
      .data()
      .hosts.filter((h) => h.status === "online" && !toggling().has(h.registrationId))
      .map(peerUpdate);
    return [...peers, primaryUpdate()].flatMap((update) =>
      update?.online && !update.sending && (update.phase === "idle" || update.phase === "busy")
        ? [update]
        : [],
    );
  });
  const updateAll = createAction(async () => {
    const selected = targets();
    if (selected.length >= 2) await updateAllHosts(selected, fleet()?.primary() ?? null);
  });
  const showUpdateAll = createMemo(() => targets().length >= 2 || updateAll.busy());
  createInterval(
    () => {
      if (document.visibilityState === "visible") void fleet()?.refresh(true);
    },
    3000,
    { when: () => showAddHost() && !!fleet() },
  );
  createEffect(
    () => showAddHost() && fleet(),
    (store) => {
      if (store) void store.refresh();
    },
  );

  return {
    page,
    toggling,
    switching,
    changePrimary,
    actionError,
    clearActionError: () => setActionError(null),
    nowMs,
    remoteAccess,
    primaryStore,
    primaryUpdate,
    peerUpdate,
    showUpdateAll,
    updateAll,
    findHost,
    hostClient: (host: HostSummary) => snapshot(host)?.sessionClient ?? null,
    health,
    drift: (host: HostSummary) => describeVersionDrift(host, primary(), health(host)),
    delegation,
    setPeerControl,
    sidebarSummary,
    localSidebarAction,
    report,
    diagnosticsText,
    editingHostId,
    showAddHost,
    showList,
    openAdd,
    openEdit,
    removeEditedHost,
    finishEdit,
    openRemoteAccess,
    openDiagnostics,
    backFromDiagnostics: () => backToSelector("[data-diagnostics]"),
    backFromRemoteAccess: () => backToSelector("[data-remote-access]"),
    toggleHost,
    setViewEl: (el: HTMLDivElement | undefined) => {
      viewEl = el;
    },
    setListScrollEl: (el: HTMLDivElement | undefined) => {
      listScrollEl = el;
    },
    setAddHostBtnEl: (el: HTMLButtonElement | undefined) => {
      addHostBtnEl = el;
    },
  };
}
