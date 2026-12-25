import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js";
import type { HostAdd, HostDirectory, HostSummary, HostUpdate } from "@ren/client";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { focusFirstAvailable, pickNeighbor } from "../../lib/interaction/focusHandoff";
import { reportActionFailure } from "../../lib/actionFailure";
import { errorText } from "../../lib/errorText";
import { PRIMARY_HOST_LABEL } from "../../lib/daemon/hostOptions";
import { hostDisplayLabel } from "../../lib/daemon/hostRef";
import {
  buildHostFacts,
  describeHostError,
  describeHostStatus,
  describeVersionDrift,
  hasPendingRetryCountdown,
  normalizeHostConnection,
  validateHostConnection,
} from "../../lib/daemon/hostsAdmin";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import type { NativeShell } from "../../lib/platform/platform";
import { getRemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
  type SettingsCloseGuard,
} from "../../lib/settings/settingsDirtyGuard";
import { daemonFacts } from "../../lib/settings/systemAdmin";
import { getSystemStore } from "../../lib/settings/systemStore";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import formControls from "../ui/FormControls.module.css";
import { HostGlyph } from "../ui/HostGlyph";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner, InlineEmpty, InlineLoading } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { ArmedButton } from "../ui/ArmedButton";
import { HostDiagnosticsView } from "./HostDiagnosticsView";
import { HostSystemActions } from "./HostSystemActions";
import { PrimaryHostCard } from "./PrimaryHostCard";
import { RemoteAccessPage } from "./RemoteAccessSettings";
import type { HostsEntryPage } from "./SettingsDialog";
import { FactList, HeaderAddButton, HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { glideSplitRows } from "./settingsGlide";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import styles from "./HostsSettings.module.css";

export interface HostsSettingsData {
  loaded: boolean;
  primaryHost: HostDirectory["self"] | null;
  hosts: readonly HostSummary[];
  onAddHost: (input: HostAdd) => Promise<HostSummary>;
  onUpdateHost: (registrationId: string, patch: HostUpdate) => Promise<HostSummary>;
  onRemoveHost: (registrationId: string) => Promise<void>;
  getHostClient?: (serverId: string) => RenDaemonClient | null;
}

interface HostsSettingsProps {
  data: HostsSettingsData;
  primaryClient: RenDaemonClient | null;
  current: BundleManifest;
  shell: NativeShell | null;
  connected: boolean;
  isMobile: boolean;
  entryPage?: HostsEntryPage | null;
  onEntryPageShown?: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
  onRequestDialogClose: () => void;
}

type HostsPage =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "edit"; registrationId: string }
  | { kind: "diagnostics"; text: string }
  | { kind: "remote-access" };

function AddHostForm(props: {
  connected: boolean;
  onAddHost: (input: HostAdd) => Promise<HostSummary>;
  onDone: (focusId?: string | null) => void;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}) {
  const [connection, setConnection] = createSignal("");
  const [label, setLabel] = createSignal("");
  const [connectionError, setConnectionError] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);
  const slowSubmit = createDelayedPending(submitting);
  let connectionInputEl: HTMLInputElement | undefined;

  const dirty = () => connection().trim().length > 0 || label().trim().length > 0;
  const leaving = createDirtyGuard({
    dirty,
    saving: submitting,
    back: () => props.onDone(),
    close: () => props.onDiscardClose(),
  });

  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), leaving.guard);

  useTrailStep({
    label: () => "Add host",
    busy: submitting,
    confirming: leaving.confirming,
    back: leaving.back,
  });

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
      const added = await props.onAddHost({
        connection: normalizeHostConnection(connection()),
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
      });
      props.onDone(added?.registrationId ?? null);
    } catch (err) {
      failed = true;
      setError(errorText(err, { fallback: "Couldn't add this host." }));
    } finally {
      setSubmitting(false);
    }
    if (failed) connectionInputEl?.focus();
  };

  return (
    <form class={parts.view} onSubmit={(e) => void submit(e)}>
      <ErrorBanner class={parts.banner} message={error()} onDismiss={() => setError(null)} />
      <SettingsScroll class={parts.form}>
        <div class={formControls.field}>
          <label class={formControls.label} for="ren-host-connection">
            Connection
          </label>
          <input
            ref={(el) => {
              connectionInputEl = el;
            }}
            id="ren-host-connection"
            type="text"
            class={formControls.input}
            placeholder="ssh://user@host, host:port, or wss://…"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            value={connection()}
            disabled={submitting()}
            aria-invalid={connectionError() ? "true" : undefined}
            aria-describedby={
              connectionError()
                ? "ren-host-connection-error ren-host-connection-hint"
                : "ren-host-connection-hint"
            }
            onInput={(e) => {
              setConnection(e.currentTarget.value);
              setConnectionError(null);
              setError(null);
            }}
          />
          <Show when={connectionError()}>
            {(message) => (
              <p id="ren-host-connection-error" class={formControls.fieldError} role="alert">
                {message()}
              </p>
            )}
          </Show>
          <p id="ren-host-connection-hint" class={formControls.hint}>
            Connect over SSH, direct host:port, or a wss:// URL.
          </p>
        </div>

        <div class={formControls.field}>
          <label class={formControls.label} for="ren-host-label">
            Label
          </label>
          <input
            id="ren-host-label"
            type="text"
            class={formControls.input}
            placeholder="Optional display name"
            maxLength={64}
            value={label()}
            disabled={submitting()}
            onInput={(e) => setLabel(e.currentTarget.value)}
          />
        </div>
      </SettingsScroll>

      <DialogFooter confirm={leaving.confirm()}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={submitting()}
          onClick={leaving.back}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!props.connected || submitting() || !connection().trim()}
          pending={slowSubmit()}
          aria-busy={submitting() || undefined}
        >
          Add
        </Button>
      </DialogFooter>
    </form>
  );
}

const focusDiagnostics = (view: HTMLElement | undefined) =>
  requestAnimationFrame(() =>
    view?.querySelector<HTMLElement>("[data-diagnostics]")?.focus({ preventScroll: true }),
  );

function EditHostView(props: {
  host: HostSummary;
  client: RenDaemonClient | null;
  nowMs: number;
  connected: boolean;
  onUpdateHost: (registrationId: string, patch: HostUpdate) => Promise<HostSummary>;
  onRemoveHost: (registrationId: string) => Promise<void>;
  onDone: (removed?: boolean) => void;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}) {
  const [labelEdit, setLabelEdit] = createSignal<string | null>(null);
  const [connection, setConnection] = createSignal("");
  const [connectionError, setConnectionError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [removing, setRemoving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [diagnostics, setDiagnostics] = createSignal<string | null>(null);
  let viewEl: HTMLDivElement | undefined;
  let connectionInputEl: HTMLInputElement | undefined;

  const system = createMemo(() =>
    props.host.enabled && props.host.status === "online" && props.client
      ? getSystemStore(props.client, { syncGlobalPredictions: false })
      : null,
  );
  const liveSystem = createMemo(() => (props.connected ? system() : null));
  createEffect(
    on(liveSystem, (store) => {
      store?.dismissError();
      void store?.refreshSummary();
    }),
  );

  const label = () => labelEdit() ?? props.host.label ?? "";
  const busy = () => saving() || removing();
  const slowSave = createDelayedPending(saving);
  const slowRemove = createDelayedPending(removing);
  const dirty = () => {
    const labelChanged = label().trim() !== (props.host.label ?? "").trim();
    return labelChanged || connection().trim().length > 0;
  };

  const leaving = createDirtyGuard({
    dirty,
    saving: busy,
    back: () => props.onDone(),
    close: () => props.onDiscardClose(),
  });

  let diagnosticsGuard: SettingsCloseGuard | null = null;
  useCloseGuard(
    (guard) => props.onRegisterCloseGuard(guard),
    (reason, departing) => {
      if (diagnosticsGuard?.(reason, departing)) return true;
      const isHeld = leaving.guard(reason, departing);
      if (isHeld) setDiagnostics(null);
      return isHeld;
    },
  );

  const leaveDiagnostics = () => {
    setDiagnostics(null);
    focusDiagnostics(viewEl);
  };

  useTrailStep({
    label: () => hostDisplayLabel(props.host),
    busy,
    confirming: leaving.confirming,
    back: leaving.back,
  });

  const removeConfirm = createArmConfirm({
    targetKey: () => props.host.registrationId,
    onConfirm: async () => {
      if (busy()) return;
      setRemoving(true);
      setError(null);
      try {
        await props.onRemoveHost(props.host.registrationId);
        props.onDone(true);
      } catch (err) {
        setError(errorText(err, { fallback: "Couldn't remove this host." }));
      } finally {
        setRemoving(false);
      }
    },
  });

  const facts = createMemo(() =>
    buildHostFacts(props.host, props.nowMs, daemonFacts(system()?.summary() ?? null)),
  );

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
    setSaving(true);
    setConnectionError(null);
    setError(null);
    let failed = false;
    try {
      const patch: HostUpdate = {};
      const nextLabel = label().trim();
      if (nextLabel !== (props.host.label ?? "").trim()) {
        patch.label = nextLabel || null;
      }
      if (nextConn) {
        patch.connection = nextConn;
      }
      await props.onUpdateHost(props.host.registrationId, patch);
      props.onDone();
    } catch (err) {
      failed = true;
      setError(errorText(err, { fallback: "Couldn't update this host." }));
    } finally {
      setSaving(false);
    }
    if (failed && nextConn) connectionInputEl?.focus();
  };

  return (
    <div ref={(el) => (viewEl = el)} class={parts.view}>
      <Show
        when={diagnostics() !== null}
        fallback={
          <form class={parts.view} onSubmit={(e) => void submit(e)}>
            <ErrorBanner
              class={parts.banner}
              message={error() ?? system()?.actionError()}
              onDismiss={() => {
                setError(null);
                system()?.dismissError();
              }}
            />
            <SettingsScroll class={parts.form}>
              <div class={formControls.field}>
                <label class={formControls.label} for="ren-edit-host-label">
                  Label
                </label>
                <input
                  id="ren-edit-host-label"
                  type="text"
                  class={formControls.input}
                  placeholder={props.host.targetDescription}
                  maxLength={64}
                  value={label()}
                  disabled={busy()}
                  onInput={(e) => setLabelEdit(e.currentTarget.value)}
                />
              </div>

              <div class={formControls.field}>
                <label class={formControls.label} for="ren-edit-host-connection">
                  Connection
                </label>
                <input
                  ref={(el) => {
                    connectionInputEl = el;
                  }}
                  id="ren-edit-host-connection"
                  type="text"
                  class={formControls.input}
                  placeholder="Leave blank to keep current connection"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  value={connection()}
                  disabled={busy()}
                  aria-invalid={connectionError() ? "true" : undefined}
                  aria-describedby={
                    connectionError() ? "ren-edit-host-connection-error" : undefined
                  }
                  onInput={(e) => {
                    setConnection(e.currentTarget.value);
                    setConnectionError(null);
                    setError(null);
                  }}
                />
                <Show when={connectionError()}>
                  {(message) => (
                    <p
                      id="ren-edit-host-connection-error"
                      class={formControls.fieldError}
                      role="alert"
                    >
                      {message()}
                    </p>
                  )}
                </Show>
              </div>

              <div class={`${list.groupCard} ${parts.formCard}`}>
                <FactList facts={facts()} />
                <Show when={system()}>
                  <HostSystemActions
                    store={liveSystem()}
                    hostKey={props.host.registrationId}
                    disabled={busy()}
                    onDiagnostics={setDiagnostics}
                  />
                </Show>
              </div>
            </SettingsScroll>

            <DialogFooter
              confirm={leaving.confirm()}
              start={
                <ArmedButton
                  disabled={!props.connected || busy()}
                  pending={slowRemove()}
                  confirm={removeConfirm}
                  armKey={props.host.registrationId}
                  label="Remove"
                  confirmLabel="Confirm remove"
                  acting={removing()}
                />
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy()}
                onClick={leaving.back}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!props.connected || busy() || !dirty()}
                pending={slowSave()}
                aria-busy={saving() || undefined}
              >
                Save
              </Button>
            </DialogFooter>
          </form>
        }
      >
        <HostDiagnosticsView
          text={diagnostics() ?? ""}
          onBack={leaveDiagnostics}
          onRegisterCloseGuard={(guard) => (diagnosticsGuard = guard)}
        />
      </Show>
    </div>
  );
}

export default function HostsSettings(props: HostsSettingsProps) {
  const [page, setPage] = createSignal<HostsPage>(
    untrack(() => props.entryPage) === "remote-access"
      ? { kind: "remote-access" }
      : { kind: "list" },
  );
  const [toggling, setToggling] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [nowMs, setNowMs] = createSignal(Date.now());
  const remoteAccess = getRemoteAccessStore();
  const primaryStore = createMemo(() =>
    props.primaryClient ? getSystemStore(props.primaryClient) : null,
  );

  onMount(() => onCleanup(remoteAccess.open()));

  createEffect(() => {
    if (props.entryPage !== "remote-access") return;
    untrack(() => {
      props.onEntryPageShown?.();
      setPage({ kind: "remote-access" });
    });
  });

  const needsCountdown = createMemo(() => hasPendingRetryCountdown(props.data.hosts, nowMs()));

  createEffect(() => {
    if (!needsCountdown()) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    onCleanup(() => window.clearInterval(id));
  });

  const findHost = (registrationId: string) =>
    props.data.hosts.find((h) => h.registrationId === registrationId);
  const hostClient = (registrationId: string) => {
    const serverId = findHost(registrationId)?.serverId;
    return serverId ? (props.data.getHostClient?.(serverId) ?? null) : null;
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
  let listScrollTop = 0;
  let editNeighborId: string | null = null;
  onCleanup(() => {
    disposed = true;
  });

  const saveListScroll = () => {
    listScrollTop = listScrollEl?.scrollTop ?? 0;
  };

  const showList = (focusId: string | null = null, fallbackId: string | null = null) => {
    setPage({ kind: "list" });
    requestAnimationFrame(() => {
      if (listScrollEl) listScrollEl.scrollTop = listScrollTop;
      const dialog = viewEl?.closest<HTMLElement>('[role="dialog"]') ?? viewEl;
      const row = (id: string | null) =>
        id
          ? (viewEl?.querySelector<HTMLElement>(
              `[data-host-row="${CSS.escape(id)}"] button:not([role="switch"])`,
            ) ?? viewEl?.querySelector<HTMLElement>(`[data-host-row="${CSS.escape(id)}"]`))
          : null;
      const addBtn = addHostBtnEl ?? dialog?.querySelector<HTMLElement>("[data-add-host]") ?? null;
      focusFirstAvailable([row(focusId), row(fallbackId), addBtn], { reveal: true });
    });
  };

  createEffect(() => {
    if (page().kind === "edit" && !editingHostId()) {
      showList(editNeighborId);
      editNeighborId = null;
    }
  });

  const showAddHost = createMemo(() => page().kind === "list");

  useTrailRoot({
    action: () => (
      <Show when={showAddHost()}>
        <HeaderAddButton
          ref={(el) => {
            addHostBtnEl = el;
          }}
          label="Add host"
          data-add-host=""
          isMobile={props.isMobile}
          disabled={!props.connected}
          onClick={() => {
            saveListScroll();
            setActionError(null);
            setPage({ kind: "add" });
          }}
        />
      </Show>
    ),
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
      await props.data.onUpdateHost(host.registrationId, { enabled });
    } catch (err) {
      const message = errorText(err, { fallback: "Couldn't update this host." });
      if (listHidden())
        reportActionFailure(`Couldn't update “${hostDisplayLabel(host)}”. ${message}`);
      else setActionError(message);
    } finally {
      setToggling((prev) => {
        const next = new Map(prev);
        next.delete(host.registrationId);
        return next;
      });
    }
  };

  return (
    <div ref={(el) => (viewEl = el)} class={parts.view}>
      <Switch>
        <Match when={page().kind === "add"}>
          <AddHostForm
            connected={props.connected}
            onAddHost={props.data.onAddHost}
            onDone={(createdId) => showList(createdId ?? null)}
            onDiscardClose={props.onRequestDialogClose}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        </Match>
        <Match when={editingHostId()} keyed>
          {(registrationId) => {
            const initial = findHost(registrationId)!;
            return (
              <EditHostView
                host={findHost(registrationId) ?? initial}
                client={hostClient(registrationId)}
                nowMs={nowMs()}
                connected={props.connected}
                onUpdateHost={props.data.onUpdateHost}
                onRemoveHost={(id) => {
                  const ids = props.data.hosts.map((h) => h.registrationId);
                  editNeighborId = pickNeighbor(ids, ids.indexOf(id));
                  return props.data.onRemoveHost(id);
                }}
                onDone={(removed) => {
                  const neighbor = editNeighborId;
                  editNeighborId = null;
                  showList(removed ? neighbor : registrationId, neighbor);
                }}
                onDiscardClose={props.onRequestDialogClose}
                onRegisterCloseGuard={props.onRegisterCloseGuard}
              />
            );
          }}
        </Match>
        <Match when={diagnosticsText() !== null}>
          <HostDiagnosticsView
            text={diagnosticsText() ?? ""}
            onBack={() => {
              setPage({ kind: "list" });
              requestAnimationFrame(() => {
                if (listScrollEl) listScrollEl.scrollTop = listScrollTop;
                const target = viewEl?.querySelector<HTMLElement>("[data-diagnostics]");
                focusFirstAvailable([target], { reveal: true });
              });
            }}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        </Match>
        <Match when={page().kind === "remote-access"}>
          <RemoteAccessPage
            store={remoteAccess}
            onBack={() => {
              setPage({ kind: "list" });
              requestAnimationFrame(() => {
                if (listScrollEl) listScrollEl.scrollTop = listScrollTop;
                const target = viewEl?.querySelector<HTMLElement>("[data-remote-access]");
                focusFirstAvailable([target], { reveal: true });
              });
            }}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        </Match>
        <Match when={true}>
          <HostBanner
            store={primaryStore()}
            connected={props.connected}
            sources={["status", "clients"]}
          />
          <ErrorBanner
            class={parts.banner}
            message={actionError()}
            onDismiss={() => setActionError(null)}
          />
          <SettingsScroll
            ref={(el) => {
              listScrollEl = el;
            }}
          >
            <div class={list.list}>
              <p class={parts.lead}>
                Computers running ren. Connect another Mac or server to run threads and projects
                there.
              </p>

              <section class={styles.section} aria-label={PRIMARY_HOST_LABEL}>
                <SectionHeader as="h3">{PRIMARY_HOST_LABEL}</SectionHeader>
                <PrimaryHostCard
                  host={props.data.primaryHost}
                  store={primaryStore()}
                  connected={props.connected}
                  current={props.current}
                  shell={props.shell}
                  remoteAccessStatus={remoteAccess.status()}
                  onOpenRemoteAccess={() => {
                    saveListScroll();
                    setPage({ kind: "remote-access" });
                  }}
                  onDiagnostics={(text) => {
                    saveListScroll();
                    setPage({ kind: "diagnostics", text });
                  }}
                />
              </section>

              <section class={styles.section} aria-label="Remote hosts">
                <SectionHeader as="h3">Remote hosts</SectionHeader>
                <Show
                  when={props.connected || props.data.loaded}
                  fallback={
                    <InlineEmpty class={parts.pending}>
                      Reconnect to this host to manage remote hosts
                    </InlineEmpty>
                  }
                >
                  <Show
                    when={props.data.loaded}
                    fallback={<InlineLoading class={parts.pending} label="Loading remote hosts" />}
                  >
                    <Show
                      when={props.data.hosts.length > 0}
                      fallback={
                        <InlineEmpty class={parts.pending}>No other hosts connected</InlineEmpty>
                      }
                    >
                      <div class={list.groupCard} ref={glideSplitRows}>
                        <Keyed each={props.data.hosts} by={(h) => h.registrationId}>
                          {(host) => {
                            const status = createMemo(() => describeHostStatus(host(), nowMs()));
                            const note = () =>
                              (status().tone === "error" && describeHostError(host().error)) ||
                              null;
                            const showWord = () =>
                              status().tone !== "online" && status().tone !== "disabled" && !note();
                            const retry = () =>
                              status().tone === "retrying" ? status().label : null;
                            const drift = () =>
                              describeVersionDrift(host(), primaryStore()?.summary()?.version);
                            const name = () => hostDisplayLabel(host());
                            const busy = () => toggling().has(host().registrationId);
                            const enabled = () =>
                              toggling().get(host().registrationId) ?? host().enabled;
                            return (
                              <SplitRow
                                off={!enabled()}
                                rowData={{ "data-host-row": host().registrationId }}
                                onClick={() => {
                                  saveListScroll();
                                  const ids = props.data.hosts.map((h) => h.registrationId);
                                  editNeighborId = pickNeighbor(
                                    ids,
                                    ids.indexOf(host().registrationId),
                                  );
                                  setPage({ kind: "edit", registrationId: host().registrationId });
                                }}
                                control={
                                  <Toggle
                                    class={split.control}
                                    checked={enabled()}
                                    disabled={!props.connected || busy()}
                                    aria-label={`Enable ${name()}`}
                                    onChange={(enabled) => void toggleHost(host(), enabled)}
                                  />
                                }
                              >
                                <span class={styles.statusSlot}>
                                  <HostGlyph tone={status().tone} size={15} />
                                </span>
                                <span class={list.body}>
                                  <span class={styles.line}>
                                    <span class={list.title}>{name()}</span>
                                    <span
                                      class={showWord() ? styles.stateText : styles.srOnly}
                                      data-tone={status().tone}
                                    >
                                      {retry() ? "Offline" : status().label}
                                    </span>
                                  </span>
                                  <span
                                    class={`${list.subtitle} ${list.subtitleTruncate} ${parts.mono}`}
                                    data-tooltip={host().targetDescription}
                                    data-tooltip-overflow="true"
                                  >
                                    {host().targetDescription}
                                  </span>
                                  <Show when={drift()}>
                                    {(text) => (
                                      <span class={`${list.subtitle} ${styles.drift}`}>
                                        {text()}
                                      </span>
                                    )}
                                  </Show>
                                  <Show when={retry()}>
                                    {(text) => (
                                      <span class={`${list.subtitle} ${styles.retry}`}>
                                        {text()}
                                      </span>
                                    )}
                                  </Show>
                                  <Show when={note()}>
                                    {(msg) => (
                                      <span
                                        class={styles.errorNote}
                                        data-tooltip={msg()}
                                        data-tooltip-overflow="true"
                                      >
                                        {msg()}
                                      </span>
                                    )}
                                  </Show>
                                </span>
                              </SplitRow>
                            );
                          }}
                        </Keyed>
                      </div>
                    </Show>
                  </Show>
                </Show>
              </section>
            </div>
          </SettingsScroll>
        </Match>
      </Switch>
    </div>
  );
}
