import { createMemo, Match, Show, Switch } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { changelogUrlForVersion } from "../../lib/platform/changelog";
import type { FleetUpdate } from "../../lib/platform/hostUpdates";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { ArmedButton } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { InlineExternalLink } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import list from "../ui/SettingsList.module.css";
import { describeWork } from "./HostUpdateCard";
import styles from "./HostsSettings.module.css";

export function FleetUpdateRow(props: {
  update: FleetUpdate;
  hostId: string | null;
  label: string;
  disabled: boolean;
}) {
  const update = createMemo(() => props.update);
  const phase = () => update().phase;
  const waiting = () => phase() === "waiting";
  const busy = () => phase() === "busy";
  const offline = () => !update().online;
  const disabled = () => props.disabled || offline() || update().sending;
  const work = createMemo(() => describeWork(update().work));
  const armKey = createMemo(() =>
    busy() && !disabled() ? JSON.stringify([update().id, update().version, work()]) : null,
  );
  const confirm = createArmConfirm({
    targetKey: armKey,
    onConfirm: () => update().act("apply-now"),
    timeoutMs: 8000,
  });
  const warning = () => t("platform.updates.stopWork", { work: work() });
  const summary = createMemo(() => {
    if (confirm.isArmed()) return warning();
    if (waiting())
      return work()
        ? t("settings.hosts.waitingFor", { work: work() })
        : t("platform.updates.waitingTitle");
    if (phase() === "applying") return t("platform.updates.applying");
    if (!update().work) return t("platform.updates.workUnavailable");
    return work() ? t("platform.updates.activeWork", { work: work() }) : t("settings.hosts.idle");
  });
  const run = () => void update().act(waiting() ? "cancel" : busy() ? "when-idle" : "apply-now");
  const actionLabel = () =>
    waiting()
      ? t("common.actions.cancel")
      : busy()
        ? t("platform.updates.whenIdle")
        : t("platform.updates.now");
  const actionable = () => busy() || waiting() || phase() === "idle";
  const delta = createMemo(() => {
    const { currentVersion, version } = update();
    return currentVersion
      ? t("settings.hosts.updateVersions", { current: currentVersion, target: version })
      : t("platform.updates.serverVersionTitle", { version });
  });
  return (
    <div
      class={`${list.row} ${styles.update}`}
      role="group"
      aria-label={props.label}
      data-host-id={props.hostId ?? ""}
      data-fleet-update={phase()}
    >
      <div class={styles.updateBody}>
        <div class={styles.release}>
          <span translate="no">{delta()}</span>
          <InlineExternalLink href={changelogUrlForVersion(update().version)}>
            {t("platform.updates.actionWhatsNew")}
          </InlineExternalLink>
        </div>
        <span class={list.subtitle} role="status" data-warning={confirm.isArmed() || undefined}>
          {offline() ? t("settings.hosts.lastKnown", { status: summary() }) : summary()}
        </span>
        <Show when={update().error}>
          {(error) => (
            <span class={styles.errorNote} role="alert">
              {error()}
            </span>
          )}
        </Show>
      </div>
      <Switch>
        <Match when={phase() === "manual"}>
          <div class={styles.command}>
            <span class={list.subtitle}>
              <Localized
                id="settings.hosts.serverUpdate"
                params={{ command: UPDATE_COMMAND, host: props.label }}
                slots={{
                  cmd: (text) => <code translate="no">{text}</code>,
                  name: (text) => <span translate="no">{text}</span>,
                }}
              />
            </span>
            <CopyButton
              text={UPDATE_COMMAND}
              label={t("common.actions.copy")}
              aria-label={t("sidebar.update.copyCommand", { command: UPDATE_COMMAND })}
            />
          </div>
        </Match>
        <Match when={actionable()}>
          <div class={styles.updateActions}>
            <Button size="sm" variant="secondary" disabled={disabled()} onClick={run}>
              {actionLabel()}
            </Button>
            <Show when={busy()}>
              <ArmedButton
                confirm={confirm}
                armKey={armKey() ?? ""}
                disabled={disabled()}
                label={t("platform.updates.now")}
                confirmLabel={t("platform.updates.confirm")}
                confirmAriaLabel={[t("platform.updates.confirm"), warning()].join(" ")}
              />
            </Show>
          </div>
        </Match>
      </Switch>
    </div>
  );
}
