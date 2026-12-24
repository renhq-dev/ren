import { createMemo, Show } from "solid-js";
import type { HostDirectory } from "@ren/client";
import { PRIMARY_HOST_LABEL } from "../../lib/daemon/hostOptions";
import { createServerMode, LOCAL_RESTART_URL } from "../../lib/daemon/reachability";
import { formatBuildTooltip, isIosShell } from "../../lib/platform/appUpdates";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import { isLoopbackHost } from "../../lib/platform/devServer";
import { setupUrl, type NativeShell } from "../../lib/platform/platform";
import { describeDaemon, describePrimaryHost } from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { Button } from "../ui/Button";
import { HostGlyph } from "../ui/HostGlyph";
import list from "../ui/SettingsList.module.css";
import { InlineLoading } from "../ui/States";
import { HostSystemActions } from "./HostSystemActions";
import styles from "./PrimaryHostCard.module.css";
import parts from "./SettingsParts.module.css";

interface PrimaryHostCardProps {
  host: HostDirectory["self"] | null;
  store: SystemStore | null;
  connected: boolean;
  current: BundleManifest;
  shell: NativeShell | null;
  onDiagnostics: (text: string) => void;
}

export function PrimaryHostCard(props: PrimaryHostCardProps) {
  const serverMode = createServerMode(() => props.connected);
  const summary = () => props.store?.summary() ?? null;
  const hostLabel = createMemo(() => props.host?.label || summary()?.hostname || null);
  const daemon = createMemo(() => describeDaemon(summary()));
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
        </div>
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
  );
}
