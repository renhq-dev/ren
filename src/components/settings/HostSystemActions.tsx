import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal } from "solid-js";
import { createAction } from "../../lib/actionStatus";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { createDelayedPending } from "../../lib/pending";
import type { SystemStore } from "../../lib/settings/systemStore";
import { Button } from "../ui/Button";
import { ArmedButton } from "../ui/ArmedButton";
import styles from "./HostSystemActions.module.css";
import parts from "./SettingsParts.module.css";

interface HostSystemActionsProps {
  store: SystemStore | null;
  hostKey: string;
  disabled?: boolean;
  onRestart?: (() => Promise<boolean>) | undefined;
  restartTooltip?: string;
  onDiagnostics: (text: string) => void;
  children?: JSX.Element;
}

export function HostSystemActions(props: HostSystemActionsProps) {
  const [restarting, setRestarting] = createSignal(false);
  const restartSlow = createDelayedPending(restarting);
  const onRestart = createMemo(() => props.onRestart);
  const restartTooltip = createMemo(
    () => props.restartTooltip ?? t("settings.hosts.restartTooltip"),
  );
  const armKey = () => `restart:${props.hostKey}`;
  const restart = createArmConfirm({
    targetKey: () => (props.store ? armKey() : null),
    onConfirm: async () => {
      const store = props.store;
      if (!store) return;
      setRestarting(true);
      const custom = onRestart();
      if (!(await (custom ? custom() : store.restart()))) setRestarting(false);
    },
  });
  const collect = createAction(async (isCurrent) => {
    const store = props.store;
    if (!store || !(await store.collectDiagnostics()) || !isCurrent()) return false;
    props.onDiagnostics(store.diagnostics() ?? "");
    return true;
  });
  const blocked = () => props.disabled || !props.store || restarting() || collect.busy();

  createEffect(
    () => props.store,
    (store) => {
      if (store) setRestarting(false);
    },
  );

  return (
    <div class={styles.actions}>
      <div class={styles.start}>
        <ArmedButton
          class={parts.action}
          disabled={blocked()}
          pending={restartSlow()}
          confirm={restart}
          armKey={armKey()}
          label={t("settings.hosts.actions.restart")}
          confirmLabel={t("settings.hosts.actions.confirmRestart")}
          acting={restarting()}
          data-tooltip={restartTooltip()}
        />
        {props.children}
      </div>
      <Button
        variant="secondary"
        size="sm"
        class={parts.action}
        data-diagnostics
        disabled={blocked()}
        pending={collect.slow()}
        onClick={() => void collect.start()}
      >
        {t("settings.hosts.diagnostics.title")}
      </Button>
    </div>
  );
}
