import { createMemo, lazy, Show } from "solid-js";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import {
  createHeartbeatDialog,
  type HeartbeatSource,
  type HeartbeatTarget,
} from "../../lib/threads/heartbeatDialog";
import { HostTag } from "../shared/EntityTags";
import { StatusDot } from "../ui/StatusDot";
import { LazyBoundary } from "../shared/LazyBoundary";
import { Pill } from "../ui/Pill";
import { ReadingDialog, ReadingHeader, ReadingError } from "../ui/ReadingDialog";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
const HeartbeatView = lazy(async () => {
  const [mod] = await Promise.all([
    import("./HeartbeatView"),
    ensureI18nNamespaces(["settings", "schedules"]),
  ]);
  return mod;
});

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
  const close = createMemo(() => props.onClose);
  return (
    <ReadingDialog
      kind="transcript"
      when={target()}
      sheet={props.isMobile}
      byKeyboard={props.byKeyboard}
      aria-label={current()?.title ?? t("timeline.waiting.heartbeat")}
      data-host-id={hostIdFromKey(current()?.threadId) ?? ""}
      offline={{
        hostId: () => {
          const item = target();
          return item ? hostIdFromKey(item.threadId) : null;
        },
      }}
      returnFocus={props.getReturnFocusEl}
      onClose={() => close()()}
    >
      {(value) => (
        <Show keyed when={value()}>
          {(item) => {
            const store = createHeartbeatDialog(item, {
              getClientForHost: props.getClientForHost,
              bgItems: props.bgItems,
              open: () => target() === item,
              onClose: () => close()(),
            });
            const hasStatus = createMemo(
              () => !store.removed() && (store.finished() || store.running()),
            );
            return (
              <>
                <ReadingHeader
                  title={item.title}
                  meta={
                    <>
                      <Show when={hasStatus()}>
                        <Show
                          when={store.finished()}
                          fallback={
                            <Pill size="xs" tone="accent">
                              <StatusDot pulse="live" />
                              {t("settings.schedules.liveBadge")}
                            </Pill>
                          }
                        >
                          <Pill size="xs" tone="neutral">
                            {t("schedules.state.finished")}
                          </Pill>
                        </Show>
                      </Show>
                      <Show when={hostIdFromKey(item.threadId)}>
                        {(id) => <HostTag hostId={id()} />}
                      </Show>
                    </>
                  }
                  closeLabel={t("common.actions.close")}
                  onClose={() => close()()}
                />
                <Show
                  when={store.snapshot()}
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
                      <LazyBoundary
                        title={t("thread.heartbeat.loadFailed")}
                        label={t("thread.heartbeat.loading")}
                      >
                        <HeartbeatView item={item} store={store} snapshot={data()} />
                      </LazyBoundary>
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
