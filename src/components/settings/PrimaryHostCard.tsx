import { createMemo, Show } from "solid-js";
import type { HostDirectory } from "@ren/client";
import { createAction } from "../../lib/actionStatus";
import { PRIMARY_HOST_LABEL } from "../../lib/daemon/hostOptions";
import { createServerMode } from "../../lib/daemon/reachability";
import { createDelayedPending } from "../../lib/pending";
import {
  createUpdateCheck,
  formatBuildTooltip,
  isUpdateOffered,
  updateCallout,
  type AppUpdateNotice,
  type AppUpdatesStore,
} from "../../lib/platform/appUpdates";
import { copyText } from "../../lib/platform/clipboard";
import { setupUrl } from "../../lib/platform/platform";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { describeDaemon, describePrimaryHost } from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { Button } from "../ui/Button";
import { HostGlyph } from "../ui/HostGlyph";
import list from "../ui/SettingsList.module.css";
import { InlineLoading } from "../ui/States";
import { HostSystemActions } from "./HostSystemActions";
import styles from "./PrimaryHostCard.module.css";
import parts from "./SettingsParts.module.css";
import { UpdateStatus } from "./UpdateStatus";

function UpdateCallout(props: { notice: AppUpdateNotice; updates: AppUpdatesStore }) {
  const callout = () =>
    updateCallout(props.notice, props.updates.shell, props.updates.latestVersion());
  const copy = createAction(() => copyText(UPDATE_COMMAND));
  return (
    <div class={styles.callout} data-update-callout={props.notice}>
      <div class={list.body} role="status">
        <span class={styles.calloutTitle}>{callout().title}</span>
        <Show when={callout().detail}>
          {(detail) => (
            <span
              class={`${styles.calloutDetail} ${callout().isCommand ? styles.command : ""}`}
              data-selectable="true"
            >
              {detail()}
            </span>
          )}
        </Show>
      </div>
      <Show when={props.notice === "release-available"}>
        <Button
          variant="primary"
          size="sm"
          class={parts.action}
          disabled={copy.busy()}
          done={copy.done()}
          onClick={() => void copy.start()}
        >
          Copy command
        </Button>
      </Show>
      <Show when={props.notice === "update-ready"}>
        <Button
          variant="primary"
          size="sm"
          class={parts.action}
          disabled={props.updates.manualChecking()}
          onClick={() => void props.updates.reload()}
        >
          Reload
        </Button>
      </Show>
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
  const summary = () => props.store?.summary() ?? null;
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

  return (
    <div class={list.groupCard} data-self-host="">
      <div class={`${list.row} ${styles.header}`}>
        <span class={`${styles.lineSlot} ${styles.glyph}`}>
          <HostGlyph tone={props.connected ? "online" : "offline"} size={15} />
        </span>
        <div class={list.body}>
          <span class={styles.line}>
            <span class={list.title}>
              {props.host?.label || summary()?.hostname || PRIMARY_HOST_LABEL}
            </span>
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
          <Show when={!offered()}>
            <UpdateStatus status={update.status()} />
          </Show>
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
      <Show when={offered()}>
        {(notice) => <UpdateCallout notice={notice()} updates={props.updates} />}
      </Show>
      <HostSystemActions
        store={props.connected ? props.store : null}
        hostKey="primary"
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
