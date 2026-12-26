import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import type { HostAdd, HostSummary, HostUpdate } from "@ren/client";
import { reportActionFailure } from "../actionFailure";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { RenDaemonClient } from "../daemon/daemon";
import { hostDisplayLabel } from "../daemon/hostRef";
import {
  buildHostFacts,
  hasPendingRetryCountdown,
  normalizeHostConnection,
  validateHostConnection,
} from "../daemon/hostsAdmin";
import { createArmConfirm } from "../interaction/confirm";
import { createDelayedPending } from "../pending";
import { createAnimationFrames, createInterval } from "../platform/clock";
import { getRemoteAccessStore } from "../platform/remoteAccessStore";
import type { HostsSettingsData } from "./settingsData";
import type { RegisterCloseGuard } from "./settingsDirtyGuard";
import { createSettingsDirtyForm, createSettingsListFocus } from "./settingsListPage";
import { bindHostResource, bindVanishedDetailFallback } from "./hostResource";
import { daemonFacts } from "./systemAdmin";
import { getSystemStore } from "./systemStore";

export type HostsPage =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "edit"; registrationId: string }
  | { kind: "diagnostics"; text: string }
  | { kind: "remote-access" };

interface AddHostControllerOptions {
  onAddHost: (input: HostAdd) => Promise<HostSummary>;
  onDone: (focusId?: string | null) => void;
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
    if (failed) connectionInputEl?.focus();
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

interface EditHostControllerOptions {
  host: () => HostSummary;
  client: () => RenDaemonClient | null;
  nowMs: () => number;
  connected: () => boolean;
  onUpdateHost: (registrationId: string, patch: HostUpdate) => Promise<HostSummary>;
  onRemoveHost: (registrationId: string) => Promise<void>;
  onDone: (removed?: boolean) => void;
  onDiscardClose: () => void;
  registerCloseGuard: RegisterCloseGuard;
}

export function createEditHostController(options: EditHostControllerOptions) {
  const frames = createAnimationFrames();
  const [labelEdit, setLabelEdit] = createSignal<string | null>(null);
  const [connection, setConnection] = createSignal("");
  const [connectionError, setConnectionError] = createSignal<string | null>(null);
  const [pending, setPending] = createSignal<"save" | "remove" | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [diagnostics, setDiagnostics] = createSignal<string | null>(null);
  let viewEl: HTMLDivElement | undefined;
  let connectionInputEl: HTMLInputElement | undefined;

  const system = createMemo(() => {
    const host = options.host();
    const client = options.client();
    return host.enabled && host.status === "online" && client ? getSystemStore(client) : null;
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
    frames.replace(() =>
      viewEl?.querySelector<HTMLElement>("[data-diagnostics]")?.focus({ preventScroll: true }),
    );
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

  const facts = createMemo(() =>
    buildHostFacts(options.host(), options.nowMs(), daemonFacts(system()?.summary() ?? null)),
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
    if (failed && nextConn) connectionInputEl?.focus();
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
    setDiagnostics,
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
  data: () => HostsSettingsData;
  primaryClient: () => RenDaemonClient | null;
  entryPage: () => "remote-access" | null | undefined;
  onEntryPageShown?: () => void;
}

export function createHostsSettingsController(options: HostsSettingsControllerOptions) {
  const listFocus = createSettingsListFocus();
  const [page, setPage] = createSignal<HostsPage>(
    untrack(options.entryPage) === "remote-access" ? { kind: "remote-access" } : { kind: "list" },
  );
  const [toggling, setToggling] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [nowMs, setNowMs] = createSignal(Date.now());
  const remoteAccess = getRemoteAccessStore();
  const primaryStore = createMemo(() => {
    const client = options.primaryClient();
    return client ? getSystemStore(client) : null;
  });

  onMount(() => onCleanup(remoteAccess.open()));

  createEffect(() => {
    if (options.entryPage() !== "remote-access") return;
    untrack(() => {
      options.onEntryPageShown?.();
      setPage({ kind: "remote-access" });
    });
  });

  const needsCountdown = createMemo(() => hasPendingRetryCountdown(options.data().hosts, nowMs()));
  createInterval(() => setNowMs(Date.now()), 1000, { when: needsCountdown, immediate: true });

  const findHost = (registrationId: string) =>
    options.data().hosts.find((h) => h.registrationId === registrationId);
  const hostClient = (registrationId: string) => {
    const serverId = findHost(registrationId)?.serverId;
    return serverId ? (options.data().getHostClient?.(serverId) ?? null) : null;
  };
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
  let viewEl: HTMLDivElement | undefined;
  let listScrollEl: HTMLDivElement | undefined;
  let addHostBtnEl: HTMLButtonElement | undefined;
  onCleanup(() => {
    disposed = true;
  });

  const showList = (focusId: string | null = null, fallbackId: string | null = null) => {
    setPage({ kind: "list" });
    listFocus.restoreFocus(
      () => listScrollEl,
      () => {
        const dialog = viewEl?.closest<HTMLElement>('[role="dialog"]') ?? viewEl;
        const row = (id: string | null) =>
          id
            ? (viewEl?.querySelector<HTMLElement>(
                `[data-host-row="${CSS.escape(id)}"] button:not([role="switch"])`,
              ) ?? viewEl?.querySelector<HTMLElement>(`[data-host-row="${CSS.escape(id)}"]`))
            : null;
        const addBtn =
          addHostBtnEl ?? dialog?.querySelector<HTMLElement>("[data-add-host]") ?? null;
        return [row(focusId), row(fallbackId), addBtn];
      },
    );
  };

  bindVanishedDetailFallback({
    inDetail: () => page().kind === "edit",
    found: () => editingHostId() !== null,
    onVanished: () => showList(listFocus.takeNeighbor()),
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
        reportActionFailure(
          t("settings.hosts.updateNamedFailed", { host: hostDisplayLabel(host), error: message }),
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
    listFocus.saveScroll(listScrollEl);
    setActionError(null);
    setPage({ kind: "add" });
  };

  const openEdit = (registrationId: string) => {
    listFocus.saveScroll(listScrollEl);
    listFocus.rememberNeighbor(
      options.data().hosts.map((h) => h.registrationId),
      registrationId,
    );
    setPage({ kind: "edit", registrationId });
  };

  const removeEditedHost = (id: string) => {
    listFocus.rememberNeighbor(
      options.data().hosts.map((h) => h.registrationId),
      id,
    );
    return options.data().onRemoveHost(id);
  };

  const finishEdit = (registrationId: string, removed?: boolean) => {
    const neighbor = listFocus.takeNeighbor();
    showList(removed ? neighbor : registrationId, neighbor);
  };

  const openRemoteAccess = () => {
    listFocus.saveScroll(listScrollEl);
    setPage({ kind: "remote-access" });
  };

  const openDiagnostics = (text: string) => {
    listFocus.saveScroll(listScrollEl);
    setPage({ kind: "diagnostics", text });
  };

  const backToSelector = (selector: string) => {
    setPage({ kind: "list" });
    listFocus.restoreFocus(
      () => listScrollEl,
      () => [viewEl?.querySelector<HTMLElement>(selector)],
    );
  };

  const showAddHost = createMemo(() => page().kind === "list");

  return {
    page,
    toggling,
    actionError,
    clearActionError: () => setActionError(null),
    nowMs,
    remoteAccess,
    primaryStore,
    findHost,
    hostClient,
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
