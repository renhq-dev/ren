import { FleetUpdateRow } from "./FleetUpdateRow";
import { HostUpdateCard } from "./HostUpdateCard";
import { createMemo, createSignal, onSettled, Show } from "solid-js";
import ArrowUpCircle from "@lucide/solid/icons/circle-arrow-up";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Terminal from "@lucide/solid/icons/terminal";
import Laptop from "@lucide/solid/icons/laptop";
import Monitor from "@lucide/solid/icons/monitor";
import { HostGlyph } from "../shared/EntityTags";
import { Select } from "../ui/Select";
import type { primaryHostOptions } from "../../lib/settings/primaryHost";
import Pencil from "@lucide/solid/icons/pencil";
import MonitorSmartphone from "@lucide/solid/icons/monitor-smartphone";
import type { HostDirectory } from "../../lib/daemon/domain";
import type { createAction } from "../../lib/actionStatus";
import { primaryHostLabel } from "../../lib/daemon/hostOptions";
import { i18n, t } from "../../lib/i18n/runtime";
import { requestName } from "../../lib/interaction/namePrompt";
import { createServerMode } from "../../lib/daemon/reachability";
import { formatBuildTooltip, isIosShell } from "../../lib/platform/appUpdateState";
import type { FleetUpdate, HostUpdateView } from "../../lib/platform/hostUpdates";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import { changelogUrlForVersion } from "../../lib/platform/changelog";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { isLoopbackHost } from "../../lib/platform/devServer";
import {
  macHostSettings,
  setupUrl,
  type HostSettings,
  type NativeShell,
} from "../../lib/platform/platform";
import type { RemoteAccessStatus } from "../../lib/platform/remoteAccess";
import {
  describeServerBuild,
  describePrimaryHost,
  restartLocalService,
} from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { InlineExternalLink } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import list from "../ui/SettingsList.module.css";
import { DelayedSpinner } from "../ui/EmptyPane";
import { HostSystemActions } from "./HostSystemActions";
import styles from "./PrimaryHostCard.module.css";
import { glideSettingsRowsRef } from "./settingsGlide";
import parts from "./SettingsParts.module.css";

interface RemoteAccessRowSummary {
  subtitle: string;
  state: string | null;
  tone: "ok" | "warn" | "danger" | "muted";
  mono?: boolean;
}

function summarizeRemoteAccess(status: RemoteAccessStatus | null): RemoteAccessRowSummary {
  if (!status) {
    return {
      subtitle: t("settings.hosts.remoteAccess.defaultSubtitle"),
      state: null,
      tone: "muted",
    };
  }
  if (status.state === "active") {
    if (status.exposure === "public") {
      return {
        subtitle: t("settings.remoteAccess.state.publicFunnel"),
        state: t("settings.hosts.remoteAccess.state.public"),
        tone: "danger",
      };
    }
    return {
      subtitle: status.url ?? t("settings.remoteAccess.state.privateTailscale"),
      state: "Tailscale",
      tone: "ok",
      mono: Boolean(status.url),
    };
  }
  if (status.state === "ready") {
    return {
      subtitle: t("settings.hosts.remoteAccess.defaultSubtitle"),
      state: t("settings.hosts.remoteAccess.state.off"),
      tone: "muted",
    };
  }
  if (status.state === "conflict") {
    if (status.exposure === "public") {
      return {
        subtitle: t("settings.hosts.remoteAccess.funnelMayExpose"),
        state: t("settings.hosts.remoteAccess.state.public"),
        tone: "danger",
      };
    }
    return {
      subtitle: t("settings.hosts.remoteAccess.usesPort", { port: String(status.servePort) }),
      state: t("settings.hosts.remoteAccess.state.needsSetup"),
      tone: "warn",
    };
  }
  if (status.state === "no_https") {
    return {
      subtitle: t("settings.hosts.remoteAccess.enableHttps"),
      state: t("settings.hosts.remoteAccess.state.needsSetup"),
      tone: "warn",
    };
  }
  return {
    subtitle: t("settings.hosts.remoteAccess.defaultSubtitle"),
    state: t("settings.hosts.remoteAccess.state.needsSetup"),
    tone: "muted",
  };
}

interface PrimaryHostCardProps {
  picker: ReturnType<typeof primaryHostOptions> | null;
  switching: boolean;
  onChangePrimary: (value: string) => void;
  host: HostDirectory["self"] | null;
  onSetLabel: (label: string | null) => Promise<void>;
  sidebarSummary: string | null;
  useLocalSidebar: ReturnType<typeof createAction> | null;
  store: SystemStore | null;
  connected: boolean;
  current: BundleManifest;
  shell: NativeShell | null;
  serverUpdateVersion: string | null;
  fleetUpdate?: FleetUpdate | null | undefined;
  updatingAll?: boolean;
  hostUpdate?: HostUpdateView | null | undefined;
  remoteAccessStatus?: RemoteAccessStatus | null;
  onOpenRemoteAccess?: () => void;
  onDiagnostics: (text: string) => void;
}

export function PrimaryHostCard(props: PrimaryHostCardProps) {
  const [managed, setManaged] = createSignal<HostSettings | null>(null);
  const [hostError, setHostError] = createSignal(false);
  const canManage = createMemo(
    () =>
      props.shell?.platform === "macos" &&
      props.shell.commands?.includes("host_settings") &&
      window.location.hostname === "127.0.0.1",
  );
  onSettled(() => {
    if (canManage())
      void macHostSettings()
        .then(setManaged)
        .catch(() => setManaged(null));
  });
  const openManagement = () => {
    setHostError(false);
    void macHostSettings(true).catch(() => setHostError(true));
  };
  const fleetUpdate = createMemo(() => props.fleetUpdate);
  const hostUpdate = createMemo(() =>
    fleetUpdate() === undefined || (!fleetUpdate() && props.hostUpdate?.phase === "reload")
      ? props.hostUpdate
      : null,
  );
  const applying = () => fleetUpdate()?.phase === "applying" || hostUpdate()?.phase === "applying";
  const commandVersion = createMemo(() =>
    hostUpdate() || fleetUpdate() !== undefined ? null : props.serverUpdateVersion,
  );
  const serverMode = createServerMode(() => props.connected);
  const summary = () => props.store?.summary() ?? null;
  const hostname = createMemo(() => props.host?.hostname || summary()?.hostname);
  const hostLabel = createMemo(() => props.host?.label || hostname() || primaryHostLabel());
  const serverBuild = createMemo(() => describeServerBuild(summary()));
  const metadata = createMemo(() => {
    const name = hostname();
    if (fleetUpdate()) return props.host?.customLabel && name !== hostLabel() ? name : null;
    const details = serverBuild()?.text ?? props.host?.serverId;
    return name && props.host?.customLabel && name !== hostLabel() && details
      ? i18n().format.list([name, details], { type: "unit", style: "short" })
      : details;
  });
  const customLabel = createMemo(() => props.host?.customLabel);
  const setLabel = createMemo(() => props.onSetLabel);
  const rename = (trigger: HTMLButtonElement) => {
    const name = hostname();
    requestName({
      get title() {
        return t("settings.hosts.renamePrimary");
      },
      get inputLabel() {
        return t("settings.hosts.fields.label");
      },
      get placeholder() {
        return name || t("settings.hosts.fields.labelPlaceholder");
      },
      maxLength: 64,
      initialValue: customLabel() ?? "",
      allowEmpty: true,
      ...(name && {
        hint: () => (
          <Localized
            id="settings.hosts.renameHint"
            params={{ hostname: name }}
            slots={{
              host: (text) => (
                <span class={parts.mono} translate="no">
                  {text}
                </span>
              ),
            }}
          />
        ),
      }),
      get submitLabel() {
        return t("common.actions.save");
      },
      get errorFallback() {
        return t("settings.hosts.updateFailed");
      },
      normalize: (value) => value.trim(),
      returnFocus: () => trigger,
      onSubmit: (value) => setLabel()(value || null),
    });
  };
  const remoteAccess = createMemo(() => summarizeRemoteAccess(props.remoteAccessStatus ?? null));
  const isLoading = () =>
    props.connected &&
    !!props.store &&
    !props.store.summary() &&
    !props.store.loadError(["status", "clients"]);
  const pairedShell = () => (props.shell?.platform === "ios" ? props.shell : null);
  const buildTooltip = createMemo(() =>
    formatBuildTooltip(props.current.bundleId, props.current.builtAt),
  );
  const serverBuildTooltip = createMemo(() =>
    !fleetUpdate() && serverBuild()?.text ? serverBuild()?.tooltip : undefined,
  );
  const activeStore = createMemo(() => (props.connected ? props.store : null));
  const localServiceRestart = createMemo(
    () =>
      serverMode() === "service" &&
      (!managed() || managed() === "npm") &&
      isLoopbackHost(window.location.hostname) &&
      !isIosShell(props.shell),
  );
  const restartTooltip = createMemo(() =>
    localServiceRestart()
      ? t("settings.hosts.restartServiceTooltip")
      : t("settings.hosts.restartTooltip"),
  );
  const triggerLocalRestart = () => {
    const store = activeStore();
    return store ? restartLocalService(store) : Promise.resolve(false);
  };
  const onRestart = createMemo(() => (localServiceRestart() ? triggerLocalRestart : undefined));

  return (
    <div ref={glideSettingsRowsRef()} class={list.groupCard} data-self-host="" data-host-id="">
      <div class={`${list.row} ${styles.header}`}>
        <span class={styles.glyph}>
          <HostGlyph tone={props.connected ? "online" : "offline"} size={15} />
        </span>
        <div class={list.body}>
          <span class={styles.line}>
            <Show
              when={props.picker}
              fallback={
                <span class={list.title} translate="no">
                  <bdi>{hostLabel()}</bdi>
                </span>
              }
            >
              {(picker) => (
                <Select
                  class={styles.primaryPicker}
                  aria-label={primaryHostLabel()}
                  noTranslate
                  value={picker().value}
                  options={picker().options}
                  keepRemoved
                  disabled={props.switching}
                  icon={(option, place) =>
                    place === "menu" &&
                    (option.value ? (
                      <Laptop size={16} strokeWidth={1.85} aria-hidden="true" />
                    ) : (
                      <Monitor size={16} strokeWidth={1.85} aria-hidden="true" />
                    ))
                  }
                  description={(option) => option.description}
                  onChange={(value) => props.onChangePrimary(value)}
                />
              )}
            </Show>
            <Show when={!fleetUpdate()}>
              <span
                class={`${styles.version} ${parts.mono}`}
                data-selectable="true"
                tabindex={0}
                data-tooltip={buildTooltip().text}
                data-tooltip-detail={buildTooltip().detail ?? undefined}
              >
                {t("settings.nav.group.app")} <span translate="no">{`v${__REN_VERSION__}`}</span>
              </span>
            </Show>
          </span>
          <Show
            when={!isLoading()}
            fallback={
              <span class={styles.loading} aria-busy="true">
                <DelayedSpinner size={14} label={t("settings.hosts.loadingDetails")} />
              </span>
            }
          >
            <span class={styles.summary} data-host-summary="" data-selectable="true">
              {describePrimaryHost(
                props.connected,
                serverMode(),
                window.location.host,
                summary()?.clients ?? null,
              )}
            </span>
          </Show>
          <Show when={metadata()}>
            {(text) => (
              <span
                class={`${list.subtitle} ${styles.serverBuild} ${parts.mono}`}
                data-selectable="true"
              >
                <Show
                  when={serverBuildTooltip()}
                  fallback={
                    <>
                      {t("settings.nav.group.host")} <span translate="no">{text()}</span>
                    </>
                  }
                >
                  {(tip) => (
                    <span
                      tabindex={0}
                      data-tooltip={tip().text}
                      data-tooltip-detail={tip().detail ?? undefined}
                    >
                      {t("settings.nav.group.host")} <span translate="no">{text()}</span>
                    </span>
                  )}
                </Show>
              </span>
            )}
          </Show>
          <Show when={props.sidebarSummary}>
            {(summary) => <span class={list.subtitle}>{summary()}</span>}
          </Show>
          <Show when={props.useLocalSidebar}>
            {(action) => (
              <span class={styles.line}>
                <Button
                  variant="secondary"
                  size="sm"
                  data-use-local-sidebar
                  disabled={action().busy()}
                  pending={action().slow()}
                  onClick={() => void action().start()}
                >
                  {t("settings.hosts.sidebar.useLocal")}
                </Button>
              </span>
            )}
          </Show>
        </div>
        <Button
          icon
          variant="ghost"
          size="xs"
          class={styles.rename}
          data-tooltip={t("settings.hosts.rename")}
          aria-label={t("settings.hosts.renamePrimary")}
          disabled={!props.connected || customLabel() === undefined}
          onClick={(event) => rename(event.currentTarget)}
        >
          <Pencil size={14} strokeWidth={1.85} aria-hidden="true" />
        </Button>
      </div>
      <Show when={fleetUpdate()}>
        {(item) => (
          <FleetUpdateRow
            update={item()}
            hostId={null}
            label={hostLabel()}
            disabled={!props.connected || !!props.updatingAll}
          />
        )}
      </Show>
      <Show when={hostUpdate()}>
        {(update) => (
          <div class={list.row}>
            <HostUpdateCard update={update()} />
          </div>
        )}
      </Show>
      <Show when={commandVersion()}>
        {(version) => (
          <div class={list.row}>
            <span class={styles.glyph}>
              <ArrowUpCircle size={15} strokeWidth={1.85} aria-hidden="true" />
            </span>
            <div class={list.body}>
              <span class={list.title}>
                {t("platform.updates.hostVersionTitle", { version: version() })}
              </span>
              <span class={list.subtitle}>
                <Localized
                  id="settings.hosts.serverUpdate"
                  params={{ command: UPDATE_COMMAND, host: hostLabel() }}
                  slots={{
                    cmd: (text) => <code translate="no">{text}</code>,
                    name: (text) => <span translate="no">{text}</span>,
                  }}
                />
              </span>
              <span>
                <InlineExternalLink href={changelogUrlForVersion(version())}>
                  {t("platform.updates.actionWhatsNew")}
                </InlineExternalLink>
              </span>
            </div>
            <CopyButton
              text={UPDATE_COMMAND}
              label={t("common.actions.copy")}
              aria-label={t("sidebar.update.copyCommand", { command: UPDATE_COMMAND })}
            />
          </div>
        )}
      </Show>
      <Show when={managed()}>
        {(kind) => (
          <Show
            when={kind() !== "installed"}
            fallback={
              <div class={list.row}>
                <span class={styles.glyph}>
                  <Terminal size={15} strokeWidth={1.85} aria-hidden="true" />
                </span>
                <div class={list.body}>
                  <span class={list.title}>{t("platform.host.managed")}</span>
                  <span class={list.subtitle}>{t("platform.host.installed")}</span>
                </div>
              </div>
            }
          >
            <BaseButton
              class={list.row}
              disabled={props.switching || applying()}
              onClick={openManagement}
            >
              <span class={styles.glyph}>
                <Laptop size={15} strokeWidth={1.85} aria-hidden="true" />
              </span>
              <span class={list.body}>
                <span class={`${list.title} ${styles.management}`}>
                  {kind() === "npm"
                    ? t("platform.host.migrate")
                    : kind() === "approval"
                      ? t("platform.host.approval")
                      : t("platform.host.managed")}
                </span>
                <span class={list.subtitle}>
                  {hostError()
                    ? t("platform.host.failed")
                    : kind() === "npm"
                      ? t("platform.host.switchDetail")
                      : kind() === "approval"
                        ? t("platform.host.settings")
                        : t("platform.host.tools")}
                </span>
              </span>
              <ChevronRight
                size={15}
                strokeWidth={1.85}
                class={list.chevron ?? ""}
                aria-hidden="true"
              />
            </BaseButton>
          </Show>
        )}
      </Show>
      <Show when={props.onOpenRemoteAccess}>
        {(openRemoteAccess) => (
          <BaseButton class={list.row} data-remote-access="" onClick={() => openRemoteAccess()()}>
            <span class={styles.glyph}>
              <MonitorSmartphone size={15} strokeWidth={1.85} aria-hidden="true" />
            </span>
            <span class={list.body}>
              <span class={list.title}>{t("settings.remoteAccess.title")}</span>
              <span
                class={`${list.subtitle} ${styles.accessSubtitle} ${remoteAccess().mono ? `${list.subtitleTruncate} ${parts.mono}` : ""}`}
                data-tooltip={remoteAccess().mono ? remoteAccess().subtitle : undefined}
                data-tooltip-overflow={remoteAccess().mono ? "true" : undefined}
                translate={remoteAccess().mono ? "no" : undefined}
              >
                {remoteAccess().subtitle}
              </span>
            </span>
            <span
              class={`${list.state} ${styles.accessState}`}
              data-needs-setup={t("settings.hosts.remoteAccess.state.needsSetup")}
              data-tone={remoteAccess().state ? remoteAccess().tone : undefined}
            >
              {remoteAccess().state}
            </span>
            <ChevronRight
              size={15}
              strokeWidth={1.85}
              class={list.chevron ?? ""}
              aria-hidden="true"
            />
          </BaseButton>
        )}
      </Show>
      <HostSystemActions
        store={activeStore()}
        hostKey="primary"
        blockedReason={applying() ? t("platform.updates.applying") : undefined}
        onRestart={onRestart()}
        restartTooltip={restartTooltip()}
        onDiagnostics={props.onDiagnostics}
      >
        <Show when={pairedShell()}>
          {(paired) => (
            <Button
              variant="ghost"
              size="sm"
              class={parts.action}
              aria-label={t("settings.hosts.changeHostAria")}
              onClick={() => window.location.assign(setupUrl(paired()))}
            >
              {t("settings.hosts.changeHost")}
            </Button>
          )}
        </Show>
      </HostSystemActions>
    </div>
  );
}
