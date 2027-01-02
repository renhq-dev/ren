import { createMemo, Match, Show, Switch, useContext } from "solid-js";
import X from "@lucide/solid/icons/x";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import type { HostUpdateView } from "../../lib/platform/hostUpdates";
import { i18n, t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { changelogUrlForVersion } from "../../lib/platform/changelog";
import { openExternalUrl } from "../../lib/links";
import { ArmedButton } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { StatusDot } from "../ui/StatusDot";
import styles from "./HostUpdateCard.module.css";

export function describeWork(work: HostUpdateView["work"]) {
  if (!work?.blocking) return "";
  const items: string[] = [];
  if (work.activeWorkflows)
    items.push(t("platform.updates.workflows", { count: work.activeWorkflows }));
  if (work.activeAgents) items.push(t("platform.updates.threads", { count: work.activeAgents }));
  if (work.activeSwarms) items.push(t("platform.updates.swarms", { count: work.activeSwarms }));
  if (work.activeSchedules)
    items.push(t("platform.updates.schedules", { count: work.activeSchedules }));
  if (work.incompatibleTerminals)
    items.push(t("platform.updates.terminals", { count: work.incompatibleTerminals }));
  return i18n().format.list(items);
}

export function HostUpdateCard(props: {
  update: HostUpdateView;
  onDismiss?: (button: HTMLButtonElement) => void;
}) {
  const update = createMemo(() => props.update);
  const phase = () => update().phase;
  const version = () => update().version;
  const waiting = () => phase() === "waiting";
  const busy = () => phase() === "busy" || waiting();
  const progress = () => phase() === "applying" || phase() === "checking";
  const unavailable = () => phase() === "unavailable";
  const reload = () => phase() === "reload";
  const work = createMemo(() => describeWork(update().work));
  const key = createMemo(() => (busy() && work() ? [version(), phase(), work()].join("-") : null));
  const confirm = createArmConfirm({
    targetKey: key,
    onConfirm: () => update().act("apply-now"),
    timeoutMs: 8000,
  });
  const armed = () => confirm.isArmed();
  const warning = () => t("platform.updates.stopWork", { work: work() });
  const failed = () => update().failed || unavailable();
  const tones = { danger: "danger", busy: "warn", reload: "success", idle: "accent" } as const;
  const tone = createMemo(() =>
    failed() || armed() ? tones.danger : busy() ? tones.busy : reload() ? tones.reload : tones.idle,
  );
  const dismiss = createMemo(() =>
    !progress() && !waiting() && !armed() ? props.onDismiss : undefined,
  );
  const runtime = useContext(HostRuntimeContext);
  const primaryHostName = createMemo(() =>
    runtime.multiHostActive() ? runtime.hostLabel(null)?.trim() || null : null,
  );
  const title = createMemo(() => {
    if (waiting()) return t("platform.updates.waitingTitle");
    if (phase() === "applying") return t("platform.updates.applying");
    if (reload()) return t("platform.updates.bundleReadyTitle");
    const host = primaryHostName();
    return host
      ? t("platform.updates.namedHostVersionTitle", { host, version: version() })
      : t("platform.updates.hostVersionTitle", { version: version() });
  });
  const detail = createMemo(() => {
    if (armed()) return warning();
    if (waiting())
      return work()
        ? t("platform.updates.waiting", { work: work() })
        : t("platform.updates.checkingWork");
    if (phase() === "busy") return t("platform.updates.activeWork", { work: work() });
    if (phase() === "checking") return t("platform.updates.checkingWork");
    if (phase() === "applying") return t("platform.updates.reconnecting", { version: version() });
    if (reload()) return t("platform.updates.bundleReadyDetailVersion", { version: version() });
    return null;
  });
  const failure = createMemo(() => {
    if (update().failed) return update().error || t("settings.hosts.updateFailed");
    return unavailable() ? t("platform.updates.workUnavailable") : null;
  });
  const canInterrupt = () => busy() && !!work();
  const primary = () => {
    if (reload()) void update().reload();
    else if (unavailable()) void update().refresh();
    else void update().act(waiting() ? "cancel" : busy() ? "when-idle" : "apply-now");
  };
  const primaryLabel = createMemo(() => {
    if (reload()) return t("startup.reload");
    if (unavailable()) return t("ui.actions.retry");
    if (waiting()) return t("common.actions.cancel");
    return busy() ? t("platform.updates.whenIdle") : t("platform.updates.now");
  });
  return (
    <div class={styles.content} data-host-update={phase()} data-tone={tone()}>
      <div class={styles.header}>
        <span class={styles.statusSlot}>
          <Show when={progress()} fallback={<StatusDot tone={tone()} />}>
            <Spinner size={13} />
          </Show>
        </span>
        <span class={styles.title} role="status">
          {title()}
        </span>
        <Show when={dismiss()}>
          {(close) => (
            <Button
              icon
              size="xs"
              variant="ghost"
              class={styles.dismiss}
              aria-label={t("sidebar.update.dismissUpdate")}
              data-tooltip={t("sidebar.update.dismiss")}
              onClick={(event) => close()(event.currentTarget)}
            >
              <X size={13} strokeWidth={1.85} />
            </Button>
          )}
        </Show>
      </div>
      <Show when={failure()}>
        {(error) => (
          <span class={styles.error} role="alert">
            {error()}
          </span>
        )}
      </Show>
      <Show when={detail()}>{(text) => <span class={styles.detail}>{text()}</span>}</Show>
      <Show when={!progress()}>
        <div class={styles.actions}>
          <Button
            variant={waiting() ? "secondary" : "primary"}
            size="sm"
            disabled={update().sending}
            onClick={primary}
          >
            {primaryLabel()}
          </Button>
          <Switch>
            <Match when={canInterrupt()}>
              <ArmedButton
                confirm={confirm}
                armKey={key() ?? ""}
                disabled={update().sending}
                label={t("platform.updates.now")}
                confirmLabel={t("platform.updates.confirm")}
                confirmAriaLabel={[t("platform.updates.confirm"), warning()].join(" ")}
              />
            </Match>
            <Match when={!waiting()}>
              <Button
                variant="secondary"
                size="sm"
                external
                onClick={() => openExternalUrl(changelogUrlForVersion(version()))}
              >
                {t("platform.updates.actionWhatsNew")}
              </Button>
            </Match>
          </Switch>
        </div>
      </Show>
    </div>
  );
}
