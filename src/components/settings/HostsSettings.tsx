import { createMemo, lazy, Match, Show, Switch, untrack } from "solid-js";
import type { AccessorValues } from "../../lib/interaction/reactive";
import { primaryHostOptions } from "../../lib/settings/primaryHost";
import { primaryHostLabel } from "../../lib/daemon/hostOptions";
import { hostDisplayLabel } from "../../lib/daemon/hostRef";
import { describeHostError, describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { FleetUpdateRow } from "./FleetUpdateRow";
import type { FleetUpdates, HostUpdateView } from "../../lib/platform/hostUpdates";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import type { NativeShell } from "../../lib/platform/platform";
import type { RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import type { HostsSettingsData } from "../../lib/settings/settingsData";
import {
  createAddHostController,
  createEditHostController,
  createHostsSettingsController,
} from "../../lib/settings/hostsSettingsController";
import { HostGlyph } from "../shared/EntityTags";
import { StatusDot } from "../ui/StatusDot";
import { ArmedButton } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import formControls from "../ui/FormControls.module.css";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import { ErrorBanner } from "../ui/Notice";
import { InlineEmpty, InlineLoading } from "../ui/EmptyPane";
import { Switch as Toggle } from "../ui/Switch";
import { LazyBoundary } from "../shared/LazyBoundary";
import { HostSystemActions } from "./HostSystemActions";
import { PrimaryHostCard } from "./PrimaryHostCard";
import { RemoteAccessPage } from "./RemoteAccessSettings";
import type { HostsEntryPage } from "./SettingsDialog";
import { FactList, HeaderAddButton, HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { glideSplitRowsRef } from "./settingsGlide";
import styles from "./HostsSettings.module.css";

const HostDiagnosticsView = lazy(() => import("./HostDiagnosticsView"));

export type { HostsSettingsData };

function Diagnostics(props: {
  text: string;
  onBack: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}) {
  const page = () => t("settings.hosts.diagnostics.title");
  return (
    <LazyBoundary
      title={t("settings.dialog.loadPageFailed", { page: page() })}
      label={t("settings.dialog.loadingPage", { page: page() })}
    >
      <HostDiagnosticsView {...props} />
    </LazyBoundary>
  );
}

type HostsOptions = Parameters<typeof createHostsSettingsController>[0];
type EditHostOptions = Parameters<typeof createEditHostController>[0];

interface HostsSettingsProps
  extends
    AccessorValues<HostsOptions, "data" | "primaryClient" | "connected">,
    Pick<HostsOptions, "onEntryPageShown"> {
  current: BundleManifest;
  shell: NativeShell | null;
  serverUpdateVersion: string | null;
  fleet?: FleetUpdates | undefined;
  hostUpdate?: HostUpdateView | null | undefined;
  isMobile: boolean;
  entryPage?: HostsEntryPage | null;
  onRegisterCloseGuard: RegisterCloseGuard;
  onRequestDialogClose: () => void;
}

type HostFormProps = Pick<HostsSettingsProps, "connected" | "onRegisterCloseGuard">;

function AddHostForm(
  props: HostFormProps & Omit<Parameters<typeof createAddHostController>[0], "registerCloseGuard">,
) {
  const ctrl = createAddHostController({
    onAddHost: (input) => props.onAddHost(input),
    onDone: (focusId) => props.onDone(focusId),
    onDiscardClose: () => props.onDiscardClose(),
    registerCloseGuard: (guard) => props.onRegisterCloseGuard(guard),
  });

  useTrailStep({
    label: () => t("settings.hosts.addHost"),
    busy: ctrl.submitting,
    confirming: ctrl.leaving.confirming,
    back: ctrl.leaving.back,
  });

  return (
    <form class={parts.view} onSubmit={(e) => void ctrl.submit(e)}>
      <ErrorBanner class={parts.banner} message={ctrl.error()} onDismiss={ctrl.clearError} />
      <SettingsScroll class={parts.form}>
        <div class={formControls.field}>
          <label class={formControls.label} for="ren-host-connection">
            {t("settings.hosts.fields.connection")}
          </label>
          <input
            ref={ctrl.setConnectionInputEl}
            id="ren-host-connection"
            name="host-connection"
            type="text"
            class={formControls.input}
            placeholder={t("settings.hosts.fields.connectionPlaceholder")}
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            enterkeyhint="done"
            value={ctrl.connection()}
            disabled={ctrl.submitting()}
            aria-invalid={ctrl.connectionError() ? "true" : undefined}
            aria-describedby={
              ctrl.connectionError()
                ? "ren-host-connection-error ren-host-connection-hint"
                : "ren-host-connection-hint"
            }
            onInput={(e) => ctrl.onConnectionInput(e.currentTarget.value)}
          />
          <Show when={ctrl.connectionError()}>
            {(message) => (
              <p id="ren-host-connection-error" class={formControls.fieldError} role="alert">
                {message()}
              </p>
            )}
          </Show>
          <p id="ren-host-connection-hint" class={formControls.hint}>
            {t("settings.hosts.fields.connectionHint")}
          </p>
        </div>

        <div class={formControls.field}>
          <label class={formControls.label} for="ren-host-label">
            {t("settings.hosts.fields.label")}
          </label>
          <input
            id="ren-host-label"
            name="host-label"
            type="text"
            class={formControls.input}
            enterkeyhint="done"
            placeholder={t("settings.hosts.fields.labelPlaceholder")}
            maxlength={64}
            value={ctrl.label()}
            disabled={ctrl.submitting()}
            onInput={(e) => ctrl.setLabel(e.currentTarget.value)}
          />
        </div>
      </SettingsScroll>

      <DialogFooter confirm={ctrl.leaving.confirm()}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={ctrl.submitting()}
          onClick={ctrl.leaving.back}
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!props.connected || ctrl.submitting() || !ctrl.connection().trim()}
          pending={ctrl.slowSubmit()}
          aria-busy={ctrl.submitting() ? "true" : undefined}
        >
          {t("settings.actions.add")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function EditHostView(
  props: HostFormProps &
    AccessorValues<EditHostOptions, "host" | "hosts"> &
    Pick<EditHostOptions, "onUpdateHost" | "onRemoveHost" | "onDone" | "onDiscardClose"> & {
      hostname?: string | null | undefined;
    },
) {
  const ctrl = createEditHostController({
    host: () => props.host,
    hosts: () => props.hosts,
    connected: () => props.connected,
    onUpdateHost: (registrationId, patch) => props.onUpdateHost(registrationId, patch),
    onRemoveHost: (registrationId) => props.onRemoveHost(registrationId),
    onDone: (removed) => props.onDone(removed),
    onDiscardClose: () => props.onDiscardClose(),
    registerCloseGuard: (guard) => props.onRegisterCloseGuard(guard),
  });

  useTrailStep({
    label: () =>
      hostDisplayLabel(props.hostname ? { ...props.host, hostname: props.hostname } : props.host),
    busy: ctrl.busy,
    confirming: ctrl.leaving.confirming,
    back: ctrl.leaving.back,
  });

  return (
    <div ref={ctrl.setViewEl} class={parts.view}>
      <Show
        when={ctrl.diagnostics() !== null}
        fallback={
          <form class={parts.view} onSubmit={(e) => void ctrl.submit(e)}>
            <ErrorBanner
              class={parts.banner}
              message={ctrl.error() ?? ctrl.system()?.actionError()}
              onDismiss={ctrl.dismissBanner}
            />
            <SettingsScroll class={parts.form}>
              <div class={formControls.field}>
                <label class={formControls.label} for="ren-edit-host-label">
                  {t("settings.hosts.fields.label")}
                </label>
                <input
                  id="ren-edit-host-label"
                  name="edit-host-label"
                  type="text"
                  class={formControls.input}
                  enterkeyhint="done"
                  placeholder={props.host.targetDescription}
                  maxlength={64}
                  value={ctrl.label()}
                  disabled={ctrl.busy()}
                  onInput={(e) => ctrl.setLabelEdit(e.currentTarget.value)}
                />
              </div>

              <div class={formControls.field}>
                <label class={formControls.label} for="ren-edit-host-connection">
                  {t("settings.hosts.fields.connection")}
                </label>
                <input
                  ref={ctrl.setConnectionInputEl}
                  id="ren-edit-host-connection"
                  name="edit-host-connection"
                  type="text"
                  class={formControls.input}
                  placeholder={t("settings.hosts.fields.keepConnectionPlaceholder")}
                  autocomplete="off"
                  autocapitalize="off"
                  autocorrect="off"
                  spellcheck="false"
                  enterkeyhint="done"
                  value={ctrl.connection()}
                  disabled={ctrl.busy()}
                  aria-invalid={ctrl.connectionError() ? "true" : undefined}
                  aria-describedby={
                    ctrl.connectionError() ? "ren-edit-host-connection-error" : undefined
                  }
                  onInput={(e) => ctrl.onConnectionInput(e.currentTarget.value)}
                />
                <Show when={ctrl.connectionError()}>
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

              <Show when={ctrl.sidebar()}>
                {(sidebar) => (
                  <div class={`${list.groupCard} ${parts.formCard}`}>
                    <div class={list.row}>
                      <div class={list.body}>
                        <span class={`${list.title} ${styles.sidebarTitle}`}>
                          {t("settings.hosts.sidebar.title")}
                        </span>
                        <span class={list.subtitle} id="ren-sidebar-control">
                          {sidebar().detail}
                        </span>
                      </div>
                      <Toggle
                        checked={sidebar().enabled}
                        disabled={!props.connected || ctrl.busy()}
                        aria-label={t("settings.hosts.sidebar.title")}
                        aria-describedby="ren-sidebar-control"
                        onChange={(enabled) => void ctrl.toggleSidebar(enabled)}
                      />
                    </div>
                  </div>
                )}
              </Show>
              <div class={`${list.groupCard} ${parts.formCard}`}>
                <FactList facts={ctrl.facts()} />
                <Show when={ctrl.system()}>
                  <HostSystemActions
                    store={ctrl.liveSystem()}
                    hostKey={props.host.registrationId}
                    blockedReason={ctrl.busy() ? t("settings.hosts.busy") : undefined}
                    onDiagnostics={ctrl.openDiagnostics}
                  />
                </Show>
              </div>
            </SettingsScroll>

            <DialogFooter
              confirm={ctrl.leaving.confirm()}
              notice={
                ctrl.removeConfirm.isArmed(props.host.registrationId)
                  ? t("settings.hosts.removeWarning")
                  : undefined
              }
              start={
                <ArmedButton
                  disabled={!props.connected || ctrl.busy()}
                  pending={ctrl.slowRemove()}
                  confirm={ctrl.removeConfirm}
                  armKey={props.host.registrationId}
                  label={t("settings.actions.remove")}
                  confirmLabel={t("settings.actions.confirmRemove")}
                  acting={ctrl.removing()}
                />
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={ctrl.busy()}
                onClick={ctrl.leaving.back}
              >
                {t("common.actions.cancel")}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!props.connected || ctrl.busy() || !ctrl.dirty()}
                pending={ctrl.slowSave()}
                aria-busy={ctrl.saving() ? "true" : undefined}
              >
                {t("common.actions.save")}
              </Button>
            </DialogFooter>
          </form>
        }
      >
        <Diagnostics
          text={ctrl.diagnostics() ?? ""}
          onBack={ctrl.leaveDiagnostics}
          onRegisterCloseGuard={ctrl.registerChildGuard}
        />
      </Show>
    </div>
  );
}

export default function HostsSettings(props: HostsSettingsProps) {
  const ctrl = createHostsSettingsController({
    data: () => props.data,
    fleet: () => props.fleet,
    primaryClient: () => props.primaryClient,
    connected: () => props.connected,
    entryPage: () => props.entryPage,
    onEntryPageShown: () => props.onEntryPageShown?.(),
  });

  const picker = createMemo(() => {
    if (props.shell?.platform !== "macos" || !props.shell.commands?.includes("switch_primary_host"))
      return null;
    const choices = primaryHostOptions(props.data, new URL(window.location.href));
    return choices.options.length > 1 ? choices : null;
  });

  useTrailRoot({
    action: () => (
      <Show when={ctrl.showAddHost()}>
        <HeaderAddButton
          ref={ctrl.setAddHostBtnEl}
          label={t("settings.hosts.addHost")}
          data-add-host=""
          isMobile={props.isMobile}
          disabled={!props.connected}
          onClick={ctrl.openAdd}
        />
      </Show>
    ),
  });

  return (
    <div ref={ctrl.setViewEl} class={parts.view}>
      <Switch>
        <Match when={ctrl.page().kind === "add"}>
          <AddHostForm
            connected={props.connected}
            onAddHost={props.data.onAddHost}
            onDone={(createdId) => ctrl.showList(createdId ?? null)}
            onDiscardClose={props.onRequestDialogClose}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        </Match>
        <Match when={ctrl.editingHostId()} keyed>
          {(registrationId) => {
            const initial = untrack(() => ctrl.findHost(registrationId));
            if (!initial) return null;
            const currentHost = () => ctrl.findHost(registrationId) ?? initial;
            return (
              <EditHostView
                host={currentHost()}
                hostname={props.data.peerSnapshot?.(currentHost()).hostname}
                hosts={ctrl}
                connected={props.connected}
                onUpdateHost={props.data.onUpdateHost}
                onRemoveHost={ctrl.removeEditedHost}
                onDone={(removed) => ctrl.finishEdit(registrationId, removed)}
                onDiscardClose={props.onRequestDialogClose}
                onRegisterCloseGuard={props.onRegisterCloseGuard}
              />
            );
          }}
        </Match>
        <Match when={ctrl.diagnosticsText() !== null}>
          <Diagnostics
            text={ctrl.diagnosticsText() ?? ""}
            onBack={ctrl.backFromDiagnostics}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        </Match>
        <Match when={ctrl.page().kind === "remote-access"}>
          <RemoteAccessPage
            store={ctrl.remoteAccess}
            onBack={ctrl.backFromRemoteAccess}
            onRegisterCloseGuard={props.onRegisterCloseGuard}
          />
        </Match>
        <Match when={true}>
          <HostBanner
            store={ctrl.primaryStore()}
            connected={props.connected}
            sources={["status", "clients"]}
            onRetry={() => void ctrl.primaryStore()?.refreshSummary()}
          />
          <ErrorBanner
            class={parts.banner}
            message={ctrl.actionError()}
            onDismiss={ctrl.clearActionError}
          />
          <SettingsScroll ref={ctrl.setListScrollEl}>
            <div class={list.list}>
              <p class={parts.lead}>
                {picker() ? t("settings.hosts.primaryLead") : t("settings.hosts.lead")}
              </p>

              <section class={styles.section} aria-label={primaryHostLabel()}>
                <SectionHeader
                  as="h3"
                  action={
                    <Show when={ctrl.showUpdateAll()}>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-description={t("settings.hosts.remoteFirst")}
                        data-tooltip={t("settings.hosts.remoteFirst")}
                        disabled={ctrl.updateAll.busy() || !props.connected}
                        pending={ctrl.updateAll.slow()}
                        onClick={() => void ctrl.updateAll.start()}
                      >
                        {t("settings.hosts.updateAll")}
                      </Button>
                    </Show>
                  }
                >
                  {primaryHostLabel()}
                </SectionHeader>
                <PrimaryHostCard
                  host={props.data.primaryHost}
                  picker={picker()}
                  switching={ctrl.switching()}
                  onChangePrimary={ctrl.changePrimary}
                  onSetLabel={props.data.onSetPrimaryHostLabel}
                  sidebarSummary={ctrl.sidebarSummary()}
                  useLocalSidebar={ctrl.localSidebarAction()}
                  store={ctrl.primaryStore()}
                  connected={props.connected}
                  current={props.current}
                  shell={props.shell}
                  serverUpdateVersion={props.serverUpdateVersion}
                  hostUpdate={props.hostUpdate}
                  fleetUpdate={ctrl.primaryUpdate()}
                  updatingAll={ctrl.updateAll.busy()}
                  remoteAccessStatus={ctrl.remoteAccess.status()}
                  onOpenRemoteAccess={ctrl.openRemoteAccess}
                  onDiagnostics={ctrl.openDiagnostics}
                />
              </section>

              <section class={styles.section} aria-label={t("settings.hosts.section.remote")}>
                <SectionHeader as="h3">{t("settings.hosts.section.remote")}</SectionHeader>
                <Show
                  when={props.connected || props.data.loaded}
                  fallback={
                    <InlineEmpty class={parts.pending}>
                      {t("settings.hosts.remoteOffline")}
                    </InlineEmpty>
                  }
                >
                  <Show
                    when={props.data.loaded}
                    fallback={
                      <InlineLoading
                        class={parts.pendingLoading}
                        label={t("settings.hosts.loadingRemote")}
                      />
                    }
                  >
                    <Show
                      when={props.data.hosts.length > 0}
                      fallback={
                        <InlineEmpty class={parts.pending}>
                          {t("settings.hosts.remoteEmpty")}
                        </InlineEmpty>
                      }
                    >
                      <div class={list.groupCard} ref={glideSplitRowsRef()}>
                        <Keyed each={props.data.hosts} by={(h) => h.registrationId}>
                          {(host) => {
                            const status = createMemo(() =>
                              describeHostStatus(host(), ctrl.nowMs()),
                            );
                            const note = () =>
                              (status().tone === "error" && describeHostError(host().error)) ||
                              null;
                            const isOnline = () => status().tone === "online";
                            const showWord = () => status().tone !== "disabled" && !note();
                            const update = createMemo(() => ctrl.peerUpdate(host()));
                            const name = () => {
                              const current = host();
                              const hostname = props.data.peerSnapshot?.(current).hostname;
                              return hostDisplayLabel(
                                hostname ? { ...current, hostname } : current,
                              );
                            };
                            const busy = () => ctrl.toggling().has(host().registrationId);
                            const enabled = () =>
                              ctrl.toggling().get(host().registrationId) ?? host().enabled;
                            return (
                              <>
                                <SplitRow
                                  off={!enabled()}
                                  rowData={{
                                    "data-host-row": host().registrationId,
                                    "data-host-id": host().serverId ?? host().registrationId,
                                  }}
                                  onClick={() => ctrl.openEdit(host().registrationId)}
                                  control={
                                    <Toggle
                                      class={split.control}
                                      checked={enabled()}
                                      disabled={!props.connected || busy()}
                                      aria-label={t("settings.hosts.enableAria", { host: name() })}
                                      onChange={(next) => void ctrl.toggleHost(host(), next)}
                                    />
                                  }
                                >
                                  <span class={styles.statusSlot}>
                                    <HostGlyph tone={status().tone} size={15} />
                                  </span>
                                  <span class={list.body}>
                                    <span class={list.title} translate="no">
                                      <bdi>{name()}</bdi>
                                    </span>
                                    <span
                                      class={`${list.subtitle} ${list.subtitleTruncate} ${parts.mono} ${showWord() ? `${list.subtitleClamp2} ${styles.target}` : ""}`}
                                      data-tooltip={host().targetDescription}
                                      data-tooltip-overflow="true"
                                      translate="no"
                                    >
                                      {host().targetDescription}
                                    </span>
                                    <Show when={note()}>
                                      {(msg) => <span class={styles.errorNote}>{msg()}</span>}
                                    </Show>
                                  </span>
                                  <span
                                    class={
                                      showWord()
                                        ? `${styles.stateText} ${isOnline() ? styles.stateOnline : ""}`
                                        : styles.srOnly
                                    }
                                    data-tone={status().tone}
                                  >
                                    <Show when={isOnline()}>
                                      <StatusDot tone="success" />
                                    </Show>
                                    {status().label}
                                  </span>
                                </SplitRow>
                                <Show when={update()}>
                                  {(item) => (
                                    <FleetUpdateRow
                                      update={item()}
                                      label={name()}
                                      hostId={item().id}
                                      disabled={
                                        !props.connected ||
                                        busy() ||
                                        ctrl.updateAll.busy() ||
                                        host().status !== "online"
                                      }
                                    />
                                  )}
                                </Show>
                              </>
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
