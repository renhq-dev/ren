import { createMemo, Show } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import MonitorSmartphone from "lucide-solid/icons/monitor-smartphone";
import type { HostDirectory } from "@ren/client";
import { PRIMARY_HOST_LABEL } from "../../lib/daemon/hostOptions";
import { createServerMode, LOCAL_RESTART_URL } from "../../lib/daemon/reachability";
import { formatBuildTooltip, isIosShell } from "../../lib/platform/appUpdates";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import { isLoopbackHost } from "../../lib/platform/devServer";
import { setupUrl, type NativeShell } from "../../lib/platform/platform";
import type { RemoteAccessStatus } from "../../lib/platform/remoteAccess";
import { describeDaemon, describePrimaryHost } from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { Button } from "../ui/Button";
import { HostGlyph } from "../ui/HostGlyph";
import list from "../ui/SettingsList.module.css";
import { InlineLoading } from "../ui/States";
import { HostSystemActions } from "./HostSystemActions";
import styles from "./PrimaryHostCard.module.css";
import { glideSettingsRows } from "./settingsGlide";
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
      subtitle: "Open ren from iPhone, iPad, or another computer",
      state: null,
      tone: "muted",
    };
  }
  if (status.state === "active") {
    if (status.exposure === "public") {
      return {
        subtitle: "Public through Tailscale Funnel",
        state: "Public",
        tone: "danger",
      };
    }
    return {
      subtitle: status.url ?? "Private over Tailscale",
      state: "Tailscale",
      tone: "ok",
      mono: Boolean(status.url),
    };
  }
  if (status.state === "ready") {
    return {
      subtitle: "Open ren from iPhone, iPad, or another computer",
      state: "Off",
      tone: "muted",
    };
  }
  if (status.state === "conflict") {
    if (status.exposure === "public") {
      return {
        subtitle: "Tailscale Funnel may expose ren",
        state: "Public",
        tone: "danger",
      };
    }
    return {
      subtitle: `Tailscale uses port ${status.servePort}`,
      state: "Needs setup",
      tone: "warn",
    };
  }
  if (status.state === "no_https") {
    return {
      subtitle: "Enable HTTPS certificates in Tailscale",
      state: "Needs setup",
      tone: "warn",
    };
  }
  return {
    subtitle: "Open ren from iPhone, iPad, or another computer",
    state: "Needs setup",
    tone: "muted",
  };
}

interface PrimaryHostCardProps {
  host: HostDirectory["self"] | null;
  store: SystemStore | null;
  connected: boolean;
  current: BundleManifest;
  shell: NativeShell | null;
  remoteAccessStatus?: RemoteAccessStatus | null;
  onOpenRemoteAccess?: () => void;
  onDiagnostics: (text: string) => void;
}

export function PrimaryHostCard(props: PrimaryHostCardProps) {
  const serverMode = createServerMode(() => props.connected);
  const summary = () => props.store?.summary() ?? null;
  const hostLabel = createMemo(() => props.host?.label || summary()?.hostname || null);
  const daemon = createMemo(() => describeDaemon(summary()));
  const remoteAccess = createMemo(() => summarizeRemoteAccess(props.remoteAccessStatus ?? null));
  const isLoading = () =>
    props.connected &&
    !!props.store &&
    !props.store.loaded() &&
    !props.store.loadError(["status", "clients"]);
  const pairedShell = () => (props.shell?.platform === "ios" ? props.shell : null);
  const buildTooltip = () => formatBuildTooltip(props.current.bundleId, props.current.builtAt);
  const activeStore = createMemo(() => (props.connected ? props.store : null));
  const localServiceRestart = createMemo(
    () =>
      serverMode() === "service" &&
      isLoopbackHost(window.location.hostname) &&
      !isIosShell(props.shell),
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
    <div ref={glideSettingsRows} class={`${list.groupCard} ${styles.card}`} data-self-host="">
      <div class={`${list.row} ${styles.header}`}>
        <span class={styles.glyph}>
          <HostGlyph tone={props.connected ? "online" : "offline"} size={15} />
        </span>
        <div class={list.body}>
          <span class={styles.line}>
            <span class={list.title}>{hostLabel() || PRIMARY_HOST_LABEL}</span>
            <span
              class={`${styles.version} ${parts.mono}`}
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
                class={`${list.subtitle} ${styles.daemon} ${parts.mono}`}
                data-selectable="true"
                data-tooltip={daemon()?.tooltip}
              >
                {text()}
              </span>
            )}
          </Show>
        </div>
      </div>
      <Show when={props.onOpenRemoteAccess}>
        {(openRemoteAccess) => (
          <button
            type="button"
            class={list.row}
            data-remote-access=""
            onClick={() => openRemoteAccess()()}
          >
            <span class={styles.glyph}>
              <MonitorSmartphone size={15} strokeWidth={1.85} aria-hidden="true" />
            </span>
            <span class={list.body}>
              <span class={list.title}>Remote access</span>
              <span
                class={`${list.subtitle} ${remoteAccess().mono ? `${list.subtitleTruncate} ${parts.mono}` : ""}`}
                data-tooltip={remoteAccess().mono ? remoteAccess().subtitle : undefined}
                data-tooltip-overflow={remoteAccess().mono ? "true" : undefined}
              >
                {remoteAccess().subtitle}
              </span>
            </span>
            <Show when={remoteAccess().state}>
              {(state) => (
                <span class={`${list.state} ${styles.accessState}`} data-tone={remoteAccess().tone}>
                  {state()}
                </span>
              )}
            </Show>
            <ChevronRight size={15} strokeWidth={1.85} class={list.chevron} aria-hidden="true" />
          </button>
        )}
      </Show>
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
  );
}
