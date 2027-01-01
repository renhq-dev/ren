import type { JSX } from "@solidjs/web";
import { createMemo, createSignal } from "solid-js";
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
  const currentStore = createMemo(() => props.store);
  const [restarting, setRestarting] = createSignal<boolean>((previous = false) =>
    currentStore() ? false : previous,
  );
  const restartSlow = createDelayedPending(restarting);
  const onRestart = createMemo(() => props.onRestart);
  const restartTooltip = createMemo(
    () => props.restartTooltip ?? t("settings.hosts.restartTooltip"),
  );
  const armKey = () => `restart:${props.hostKey}`;
  const restart = createArmConfirm({
    targetKey: () => (currentStore() ? armKey() : null),
    onConfirm: async () => {
      const store = currentStore();
      if (!store) return;
      setRestarting(true);
      const custom = onRestart();
      if (!(await (custom ? custom() : store.restart()))) setRestarting(false);
    },
  });
  const collect = createAction(async (isCurrent) => {
    const store = currentStore();
    if (!store || !(await store.collectDiagnostics()) || !isCurrent()) return false;
    props.onDiagnostics(store.diagnostics() ?? "");
    return true;
  });
  const blocked = () => props.disabled || !currentStore() || restarting() || collect.busy();

  return (
    <div class={styles.actions}>
      <div class={styles.start}>
        <ArmedButton
          idleVariant="secondary"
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
