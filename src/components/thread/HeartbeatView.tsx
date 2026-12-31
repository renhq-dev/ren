import { createMemo, Show, untrack } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { createDelayedPending } from "../../lib/pending";
import { scheduleReadout } from "../../lib/settings/schedules";
import type { createHeartbeatDialog, HeartbeatTarget } from "../../lib/threads/heartbeatDialog";
import { SettingsScroll } from "../settings/SettingsParts";
import { ScheduleReadout } from "../settings/schedules/ScheduleDetail";
import { ArmedButton } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import list from "../ui/SettingsList.module.css";
import styles from "./HeartbeatDialog.module.css";

type HeartbeatStore = ReturnType<typeof createHeartbeatDialog>;

export default function HeartbeatView(props: {
  item: HeartbeatTarget;
  store: HeartbeatStore;
  snapshot: NonNullable<ReturnType<HeartbeatStore["snapshot"]>>;
}) {
  const { item, store } = untrack(() => props);
  const data = createMemo(() => scheduleReadout(props.snapshot));
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = createMemo(() => ({ nowMs: store.nowMs(), timeZone }));
  const pendingSlow = createDelayedPending(() => store.pending() !== null);
  const disabled = () => !store.client() || Boolean(store.pending());
  const confirm = createArmConfirm({ onConfirm: () => store.write("stop") });
  return (
    <>
      <SettingsScroll role="region" aria-label={item.title} tabindex={0}>
        <div class={`${list.list} ${styles.column}`}>
          <ScheduleReadout
            schedule={data()}
            time={time()}
            hostId={store.hostId}
            readFile={store.client()?.readFile ?? null}
          />
        </div>
      </SettingsScroll>
      <Show when={!store.removed() && !store.finished()}>
        <DialogFooter
          class={styles.footer}
          start={
            <ArmedButton
              aria-disabled={disabled() ? "true" : "false"}
              pending={store.pending() === "stop" && pendingSlow()}
              confirm={confirm}
              armKey={item.scheduleId}
              label={t("thread.heartbeat.delete")}
              confirmLabel={t("thread.heartbeat.confirmDelete")}
              acting={store.pending() === "stop"}
            />
          }
        >
          <Button
            variant="secondary"
            size="sm"
            aria-disabled={disabled() || store.running() ? "true" : "false"}
            pending={store.pending() === "run" && pendingSlow()}
            onClick={() => void store.write("run")}
          >
            {t("settings.schedules.detail.runNow")}
          </Button>
        </DialogFooter>
      </Show>
    </>
  );
}
