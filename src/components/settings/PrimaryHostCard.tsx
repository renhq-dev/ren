import { createMemo, Show } from "solid-js";
import type { HostDirectory } from "@ren/client";
import AppWindowMac from "lucide-solid/icons/app-window-mac";
import Download from "lucide-solid/icons/download";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Server from "lucide-solid/icons/server";
import Smartphone from "lucide-solid/icons/smartphone";
import { createAction } from "../../lib/actionStatus";
import { PRIMARY_HOST_LABEL } from "../../lib/daemon/hostOptions";
import { createServerMode, LOCAL_RESTART_URL } from "../../lib/daemon/reachability";
import { openExternalUrl } from "../../lib/links";
import { createDelayedPending } from "../../lib/pending";
import {
  createUpdateCheck,
  formatBuildTooltip,
  isIosShell,
  isUpdateOffered,
  RELEASES_URL,
  TESTFLIGHT_URL,
  updateCallout,
  type AppUpdateNotice,
  type AppUpdatesStore,
  type UpdateCalloutSpec,
} from "../../lib/platform/appUpdates";
import { copyText } from "../../lib/platform/clipboard";
import { isLoopbackHost } from "../../lib/platform/devServer";
import { setupUrl, type NativeShell, type NativeUpdateStatus } from "../../lib/platform/platform";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { describeDaemon, describePrimaryHost } from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { Button } from "../ui/Button";
import { EditorialCommand, EditorialCompactCard, EditorialStatus } from "../ui/EditorialCard";
import { HostGlyph } from "../ui/HostGlyph";
import list from "../ui/SettingsList.module.css";
import { InlineLoading } from "../ui/States";
import { HostSystemActions } from "./HostSystemActions";
import styles from "./PrimaryHostCard.module.css";
import parts from "./SettingsParts.module.css";
import { UpdateStatus } from "./UpdateStatus";

export interface UpdateCalloutProps {
  notice: AppUpdateNotice;
  shell: NativeShell | null;
  currentVersion?: string | null;
  latestVersion?: string | null;
  hostVersion?: string | null;
  hostLabel?: string | null;
  nativeStatus?: NativeUpdateStatus | null;
  nativeVersion?: string | null;
  nativeBusy?: boolean;
  nativePending?: boolean;
  nativeError?: string | null;
  busy?: boolean;
  pending?: boolean;
  as?: "h2" | "h3";
  class?: string;
  onReload?: () => void;
  onCheck?: () => void;
  onRelaunch?: () => void;
  onInstallNative?: () => void;
}

function calloutIcon(kind: UpdateCalloutSpec["icon"]) {
  switch (kind) {
    case "reload":
      return <RefreshCw size={15} strokeWidth={1.85} aria-hidden="true" />;
    case "download":
      return <Download size={15} strokeWidth={1.85} aria-hidden="true" />;
    case "host":
      return <Server size={15} strokeWidth={1.85} aria-hidden="true" />;
    case "smartphone":
      return <Smartphone size={15} strokeWidth={1.85} aria-hidden="true" />;
    case "app":
      return <AppWindowMac size={15} strokeWidth={1.85} aria-hidden="true" />;
  }
}

export function UpdateCallout(props: UpdateCalloutProps) {
  const spec = createMemo(() =>
    updateCallout(props.notice, props.shell, {
      currentVersion: props.currentVersion,
      latestVersion: props.latestVersion,
      hostVersion: props.hostVersion,
      hostLabel: props.hostLabel,
      nativeStatus: props.nativeStatus,
      nativeVersion: props.nativeVersion,
    }),
  );
  const copy = createAction(() => copyText(UPDATE_COMMAND));
  const onReload = createMemo(() => props.onReload);
  const onCheck = createMemo(() => props.onCheck);
  const onRelaunch = createMemo(() => props.onRelaunch);
  const onInstallNative = createMemo(() => props.onInstallNative);
  const icon = createMemo(() => calloutIcon(spec().icon));
  const badge = createMemo(() => spec().badge ?? undefined);
  const meta = createMemo(() => {
    if (props.nativeError) {
      return (
        <span role="alert">
          <EditorialStatus tone="danger">{props.nativeError}</EditorialStatus>
        </span>
      );
    }
    if (props.nativeBusy && props.nativeStatus?.status === "installing") {
      return <EditorialStatus live>Downloading…</EditorialStatus>;
    }
    return spec().meta ?? undefined;
  });
  const actions = createMemo(() => {
    const action = spec().action;
    const secondary = spec().secondaryAction === "open-releases" && (
      <Button variant="secondary" size="sm" onClick={() => openExternalUrl(RELEASES_URL)}>
        Releases ↗
      </Button>
    );
    if (action === "reload") {
      return (
        <Button
          variant="primary"
          size="sm"
          disabled={props.busy}
          pending={props.pending}
          onClick={() => onReload()?.()}
        >
          Reload
        </Button>
      );
    }
    if (action === "copy-command") {
      return (
        <Button
          variant="primary"
          size="sm"
          disabled={copy.busy()}
          done={copy.done()}
          onClick={() => void copy.start()}
        >
          Copy command
        </Button>
      );
    }
    if (action === "check-again") {
      return (
        <Button
          variant="secondary"
          size="sm"
          disabled={props.busy}
          pending={props.pending}
          onClick={() => onCheck()?.()}
        >
          Check again
        </Button>
      );
    }
    if (action === "open-testflight") {
      return (
        <Button variant="primary" size="sm" onClick={() => openExternalUrl(TESTFLIGHT_URL)}>
          Open TestFlight
        </Button>
      );
    }
    if (action === "relaunch-app") {
      return (
        <>
          {secondary}
          <Button
            variant="primary"
            size="sm"
            disabled={props.nativeBusy}
            pending={props.nativePending}
            onClick={() => onRelaunch()?.()}
          >
            Restart app
          </Button>
        </>
      );
    }
    if (action === "install-native-update") {
      return (
        <>
          {secondary}
          <Button
            variant="primary"
            size="sm"
            disabled={props.nativeBusy}
            pending={props.nativePending}
            onClick={() => onInstallNative()?.()}
          >
            Install & restart
          </Button>
        </>
      );
    }
    if (action === "open-releases") {
      return (
        <Button variant="primary" size="sm" onClick={() => openExternalUrl(RELEASES_URL)}>
          Releases ↗
        </Button>
      );
    }
    return undefined;
  });

  return (
    <div class={props.class} data-update-callout={props.notice}>
      <EditorialCompactCard
        as={props.as ?? "h3"}
        tone={spec().tone}
        icon={icon()}
        title={spec().title}
        badge={badge()}
        detail={spec().detail}
        meta={meta()}
        actions={actions()}
      >
        <Show when={spec().command}>{(command) => <EditorialCommand command={command()} />}</Show>
      </EditorialCompactCard>
    </div>
  );
}

interface PrimaryHostCardProps {
  host: HostDirectory["self"] | null;
  store: SystemStore | null;
  connected: boolean;
  updates: AppUpdatesStore;
  onDiagnostics: (text: string) => void;
}

export function PrimaryHostCard(props: PrimaryHostCardProps) {
  const serverMode = createServerMode(() => props.connected);
  const update = createUpdateCheck(() => props.updates);
  const checkSlow = createDelayedPending(() => props.updates.manualChecking());
  const nativeBusy = createMemo(() =>
    Boolean(props.updates.nativeBusy?.() ?? props.updates.nativeInstalling?.()),
  );
  const nativeSlow = createDelayedPending(nativeBusy);
  const summary = () => props.store?.summary() ?? null;
  const hostLabel = createMemo(() => props.host?.label || summary()?.hostname || null);
  const daemon = createMemo(() => describeDaemon(summary()));
  const isLoading = () =>
    props.connected &&
    !!props.store &&
    !props.store.loaded() &&
    !props.store.loadError(["status", "clients"]);
  const offered = createMemo(() => {
    const state = props.updates.state();
    return isUpdateOffered(state) ? state : null;
  });
  const pairedShell = () => (props.updates.shell?.platform === "ios" ? props.updates.shell : null);
  const buildTooltip = () =>
    formatBuildTooltip(props.updates.current.bundleId, props.updates.current.builtAt);
  const activeStore = createMemo(() => (props.connected ? props.store : null));
  const localServiceRestart = createMemo(
    () =>
      serverMode() === "service" &&
      isLoopbackHost(window.location.hostname) &&
      !isIosShell(props.updates.shell),
  );
  const restartTooltip = createMemo(() =>
    localServiceRestart() ? "Restarts ren and its background service" : "Restarts ren",
  );
  const restartLocalService = async () => {
    const store = activeStore();
    if (!store) return false;
    let fallback = false;
    const ok = await store.restart(async () => {
      const res = await fetch(LOCAL_RESTART_URL, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      });
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        fallback = true;
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const message =
          typeof body?.error === "string" && body.error.trim()
            ? body.error.trim()
            : `HTTP ${res.status}`;
        throw new Error(message);
      }
    });
    return fallback ? store.restart() : ok;
  };
  const onRestart = createMemo(() => (localServiceRestart() ? restartLocalService : undefined));

  return (
    <>
      <div class={list.groupCard} data-self-host="">
        <div class={`${list.row} ${styles.header}`}>
          <span class={`${styles.lineSlot} ${styles.glyph}`}>
            <HostGlyph tone={props.connected ? "online" : "offline"} size={15} />
          </span>
          <div class={list.body}>
            <span class={styles.line}>
              <span class={list.title}>{hostLabel() || PRIMARY_HOST_LABEL}</span>
              <span
                class={styles.version}
                data-selectable="true"
                data-tooltip={buildTooltip()}
              >{`v${__REN_VERSION__}`}</span>
            </span>
            <Show
              when={!isLoading()}
              fallback={<InlineLoading class={styles.loading} label="Loading host details" />}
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
            <Show when={daemon()?.text ?? props.host?.serverId}>
              {(text) => (
                <span
                  class={`${list.subtitle} ${styles.daemon}`}
                  data-selectable="true"
                  data-tooltip={daemon()?.tooltip}
                >
                  {text()}
                </span>
              )}
            </Show>
            <UpdateStatus status={update.status()} class={offered() ? styles.srOnly : undefined} />
          </div>
          <span class={styles.lineSlot}>
            <Button
              variant="secondary"
              size="sm"
              class={parts.action}
              disabled={props.updates.manualChecking()}
              pending={checkSlow()}
              aria-label="Check for updates"
              onClick={() => void update.check()}
            >
              Check
            </Button>
          </span>
        </div>
        <HostSystemActions
          store={activeStore()}
          hostKey="primary"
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
                aria-label="Change host"
                onClick={() => window.location.assign(setupUrl(paired()))}
              >
                Change
              </Button>
            )}
          </Show>
        </HostSystemActions>
      </div>
      <Show when={offered()}>
        {(notice) => (
          <UpdateCallout
            class={styles.callout}
            notice={notice()}
            shell={props.updates.shell}
            currentVersion={props.updates.current.appVersion}
            latestVersion={props.updates.latestVersion()}
            hostVersion={props.updates.hostManifest()?.appVersion ?? null}
            hostLabel={hostLabel()}
            nativeStatus={props.updates.nativeUpdateStatus?.() ?? null}
            nativeVersion={props.updates.nativeVersion?.() ?? null}
            nativeBusy={nativeBusy()}
            nativePending={nativeSlow()}
            nativeError={props.updates.nativeError?.() ?? null}
            busy={props.updates.manualChecking()}
            pending={checkSlow()}
            onReload={() => void props.updates.reload()}
            onCheck={() => void update.check()}
            onRelaunch={() => void props.updates.relaunchApp?.()}
            onInstallNative={() => void props.updates.installNativeUpdate?.()}
          />
        )}
      </Show>
    </>
  );
}
