import { createMemo, onCleanup, Show } from "solid-js";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { focusFirstAvailable, isFocusLost } from "../../lib/interaction/focusHandoff";
import { isCoarsePointer } from "../../lib/platform/media";
import { createDelayedPending } from "../../lib/pending";
import { scheduleReadout } from "../../lib/settings/schedules";
import {
  createHeartbeatDialog,
  type HeartbeatSource,
  type HeartbeatTarget,
} from "../../lib/threads/heartbeatDialog";
import { SettingsScroll } from "../settings/SettingsParts";
import { ScheduleReadout } from "../settings/schedules/ScheduleDetail";
import { ArmedButton } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { LiveDot } from "../ui/LiveDot";
import { Pill } from "../ui/Pill";
import { ReadingDialog, ReadingHeader, ReadingError } from "../ui/ReadingDialog";
import list from "../ui/SettingsList.module.css";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
import styles from "./HeartbeatDialog.module.css";

interface HeartbeatDialogProps extends HeartbeatSource {
  target: HeartbeatTarget | null;
  isMobile: boolean;
  byKeyboard: boolean;
  getReturnFocusEl: () => HTMLElement | null;
  onClose: () => void;
}

export function HeartbeatDialog(props: HeartbeatDialogProps) {
  const target = createMemo(() => props.target);
  const current = createMemo<HeartbeatTarget | undefined>((previous) => target() ?? previous);
  const returnFocus = createMemo(() => props.getReturnFocusEl);
  const close = createMemo(() => props.onClose);
  return (
    <ReadingDialog
      kind="transcript"
      when={target()}
      sheet={props.isMobile}
      byKeyboard={props.byKeyboard}
      aria-label={current()?.title ?? t("timeline.waiting.heartbeat")}
      data-host-id={hostIdFromKey(current()?.threadId) ?? ""}
      returnFocus={returnFocus()}
      onClose={() => close()()}
    >
      {(value) => (
        <Show keyed when={value()}>
          {(item) => {
            onCleanup(() => {
              if (target() || !isCoarsePointer()) return;
              queueMicrotask(() => {
                if (isFocusLost()) focusFirstAvailable([returnFocus()()]);
              });
            });
            const store = createHeartbeatDialog(item, {
              getClientForHost: props.getClientForHost,
              bgItems: props.bgItems,
              open: () => target() === item,
              onClose: () => close()(),
            });
            const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            const time = createMemo(() => ({ nowMs: store.nowMs(), timeZone }));
            const schedule = createMemo(() => {
              const snapshot = store.snapshot();
              return snapshot && scheduleReadout(snapshot);
            });
            const pendingSlow = createDelayedPending(() => store.pending() !== null);
            const disabled = () => !store.client() || Boolean(store.pending());
            const confirm = createArmConfirm({ onConfirm: () => store.write("stop") });
            const meta = createMemo(() => {
              if (store.removed()) return undefined;
              if (store.finished())
                return (
                  <Pill size="xs" tone="neutral">
                    {t("schedules.state.finished")}
                  </Pill>
                );
              if (store.running())
                return (
                  <Pill size="xs" tone="accent">
                    <LiveDot />
                    {t("settings.schedules.liveBadge")}
                  </Pill>
                );
              return undefined;
            });
            return (
              <>
                <ReadingHeader
                  title={item.title}
                  meta={meta()}
                  closeLabel={t("common.actions.close")}
                  onClose={() => close()()}
                />
                <Show
                  when={schedule()}
                  fallback={
                    <Show
                      when={store.error() || store.removed()}
                      fallback={<LoadingPane label={t("thread.heartbeat.loading")} />}
                    >
                      <MessagePane
                        error
                        title={
                          store.removed()
                            ? t("thread.heartbeat.removed")
                            : t("thread.heartbeat.loadFailed")
                        }
                        detail={store.error()}
                      >
                        <Show when={!store.removed()}>
                          <PaneAction onClick={() => void store.inspect()}>
                            {t("rightSidebar.actions.retry")}
                          </PaneAction>
                        </Show>
                      </MessagePane>
                    </Show>
                  }
                >
                  {(data) => (
                    <>
                      <Show when={store.removed()}>
                        <ReadingError message={t("thread.heartbeat.removed")} />
                      </Show>
                      <ReadingError
                        message={store.error()}
                        action={t("rightSidebar.actions.retry")}
                        onAction={() => void store.inspect()}
                      />
                      <SettingsScroll role="region" aria-label={item.title} tabIndex={0}>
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
                              aria-disabled={disabled()}
                              pending={store.pending() === "stop" && pendingSlow()}
                              confirm={confirm}
                              armKey={item.scheduleId}
                              label={t("rightSidebar.activity.stop")}
                              confirmLabel={t("thread.heartbeat.confirmStop")}
                              acting={store.pending() === "stop"}
                            />
                          }
                        >
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-disabled={disabled() || store.running()}
                            pending={store.pending() === "run" && pendingSlow()}
                            onClick={() => void store.write("run")}
                          >
                            {t("settings.schedules.detail.runNow")}
                          </Button>
                        </DialogFooter>
                      </Show>
                    </>
                  )}
                </Show>
              </>
            );
          }}
        </Show>
      )}
    </ReadingDialog>
  );
}
