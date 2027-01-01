import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, Show } from "solid-js";
import { createAction } from "../../lib/actionStatus";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { createDelayedPending } from "../../lib/pending";
import type { SystemStore } from "../../lib/settings/systemStore";
import { Button } from "../ui/Button";
import { ArmedButton } from "../ui/ArmedButton";
import list from "../ui/SettingsList.module.css";
import styles from "./HostSystemActions.module.css";
import parts from "./SettingsParts.module.css";

interface HostSystemActionsProps {
  store: SystemStore | null;
  hostKey: string;
  blockedReason?: string | undefined;
  onRestart?: (() => Promise<boolean>) | undefined;
  restartTooltip?: string;
  onDiagnostics: (text: string) => void;
  children?: JSX.Element;
}

export function HostSystemActions(props: HostSystemActionsProps) {
  const currentStore = createMemo(() => props.store);
  const [restarting, setRestarting] = createSignal<boolean>((previous = false) =>
    currentStore() ? false : previous,
  );
  const restartSlow = createDelayedPending(restarting);
  const onRestart = createMemo(() => props.onRestart);
  const restartTooltip = createMemo(
    () => props.restartTooltip ?? t("settings.hosts.restartTooltip"),
  );
  const warningId = createUniqueId();
  const impact = () => t("settings.hosts.restartImpact");
  const armKey = createMemo(() => `restart:${props.hostKey}`);
  const collect = createAction(async (isCurrent) => {
    const store = currentStore();
    if (!store || !(await store.collectDiagnostics()) || !isCurrent()) return false;
    props.onDiagnostics(store.diagnostics() ?? "");
    return true;
  });
  const blockedReason = createMemo(() => {
    if (!currentStore())
      return t("locations.host.notice.offline", { host: t("locations.host.primary") });
    if (restarting()) return t("settings.hosts.restarting");
    if (collect.busy()) return t("settings.hosts.diagnostics.collecting");
    return props.blockedReason;
  });
  const restart = createArmConfirm({
    targetKey: () => (blockedReason() ? null : armKey()),
    onConfirm: async () => {
      const store = currentStore();
      if (!store) return;
      setRestarting(true);
      const custom = onRestart();
      if (!(await (custom ? custom() : store.restart()))) setRestarting(false);
    },
  });

  return (
    <div class={styles.actions}>
      <div class={styles.start}>
        <ArmedButton
          idleVariant="secondary"
          class={parts.action}
          disabled={!!blockedReason()}
          pending={restartSlow()}
          confirm={restart}
          armKey={armKey()}
          label={t("settings.hosts.actions.restart")}
          confirmLabel={t("settings.hosts.actions.confirmRestart")}
          acting={restarting()}
          aria-describedby={restart.isArmed() ? warningId : undefined}
          data-tooltip={blockedReason() ?? restartTooltip()}
          data-tooltip-detail={blockedReason() ? undefined : impact()}
        />
        {props.children}
      </div>
      <Button
        variant="secondary"
        size="sm"
        class={parts.action}
        data-diagnostics
        data-tooltip={blockedReason()}
        disabled={!!blockedReason()}
        pending={collect.slow()}
        onClick={() => void collect.start()}
      >
        {t("settings.hosts.diagnostics.title")}
      </Button>
      <Show when={restart.isArmed()}>
        <span id={warningId} class={`${list.subtitle} ${styles.warning}`} role="status">
          {impact()}
        </span>
      </Show>
    </div>
  );
}
