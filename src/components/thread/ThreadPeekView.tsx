import { createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import WifiOff from "@lucide/solid/icons/wifi-off";
import { previewConnectionNotice } from "../../lib/threads/threadPeek";
import { errorText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import type { RoutedRenDaemonClient } from "../../lib/daemon/client";
import type { HostScope } from "../../lib/harnesses/hostScope";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import {
  attachEdgeFade,
  bindScrollFadeRefresh,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import type { SkillCache } from "../../lib/composer/skills";
import { PromptCard } from "../composer/PromptCard";
import { Timeline, type TimelineHandle } from "../timeline/Timeline";
import { ReadingTranscript } from "../ui/ReadingDialog";
import {
  BusyLabel,
  ErrorBanner,
  FloatingNotice,
  LoadingPane,
  MessagePane,
  PaneAction,
} from "../ui/States";
import styles from "./ThreadPeekDialog.module.css";
import { hostIdFromKey } from "../../lib/daemon/hostRef";

type PeekScope = Pick<
  HostScope<RoutedRenDaemonClient>,
  | "client"
  | "epoch"
  | "catalog"
  | "alternateAccounts"
  | "hostLabel"
  | "offlineNotice"
  | "offlineBusy"
>;

export interface ThreadPeekViewProps {
  threadId: string;
  thread: RenAgent | null;
  lookupPending: boolean;
  scope: PeekScope;
  connState: DaemonConnState;
  threads: readonly RenAgent[];
  skillCache: SkillCache;
  isMobile: boolean;
  onReadyChange: (threadId: string | null) => void;
  onAtBottomChange: (atBottom: boolean) => void;
  onTurnStatusChange: (threadId: string, status: RenAgent["status"]) => void;
  onRespond: (
    threadId: string,
    requestId: string,
    response: RenAgentPermissionResponse,
  ) => Promise<void>;
  restoring: boolean;
  restoreError: string | null;
  onRestore: (thread: RenAgent) => Promise<void>;
}

const noop = () => {};
const reject = () => Promise.reject(new Error(t("thread.peek.readOnly")));

export default function ThreadPeekView(props: ThreadPeekViewProps) {
  const live = createMemo(() => (props.thread && !props.thread.archivedAt ? props.thread : null));
  const archived = createMemo(() => (props.thread?.archivedAt ? props.thread : null));
  const offlineNotice = createMemo(
    () => previewConnectionNotice(props.connState) ?? props.scope.offlineNotice(),
  );
  const reconnecting = createMemo(() => props.connState === "reconnecting");
  const showReconnect = createDelayedPending(reconnecting, RECONNECT_NOTICE_DELAY_MS);
  const transcriptNotice = createMemo(() =>
    reconnecting() && !showReconnect() ? null : offlineNotice(),
  );
  const danger = createMemo(() => props.connState === "error");
  const busy = createMemo(() =>
    props.connState === "connected" ? props.scope.offlineBusy() : !danger(),
  );
  const [timeline, setTimeline] = createSignal<TimelineHandle | null>(null);
  const notice = createMemo(() => {
    const handle = timeline();
    return handle && !handle.offlinePaneOpen() ? transcriptNotice() : null;
  });
  const connected = () => !offlineNotice();
  const onRestore = createMemo(() => props.onRestore);
  const restoreDisabled = createMemo(() => props.restoring || !connected());
  const prompts = createMemo(() => live()?.pendingPermissions ?? []);

  const [respondError, setRespondError] = createSignal<string | null>(null);
  let viewEpoch = 0;
  onCleanup(() => {
    viewEpoch++;
  });
  createEffect(
    () => props.threadId,
    () => {
      viewEpoch++;
      setRespondError(null);
    },
    { defer: true },
  );
  const promptPresence = createPresenceValue(
    () => (prompts().length > 0 ? prompts() : null),
    PRESENCE_EXIT_MS,
    () => props.threadId,
  );
  const promptEmpty = createMemo(() => promptPresence.value() === null && !respondError());
  const peekScrollLabel = createMemo(() => {
    const title = live()?.title?.trim();
    return title ? t("thread.peek.messagesIn", { title }) : t("timeline.scroll.defaultLabel");
  });
  const [atBottom, setAtBottom] = createSignal(true);
  let transcriptEl!: HTMLDivElement;
  let fade: ScrollFadeHandle | null = null;
  bindScrollFadeRefresh(atBottom, () => fade);

  const respond = async (requestId: string, response: RenAgentPermissionResponse) => {
    const threadId = props.threadId;
    const epoch = viewEpoch;
    setRespondError(null);
    try {
      await props.onRespond(threadId, requestId, response);
    } catch (err) {
      if (viewEpoch === epoch && props.threadId === threadId) setRespondError(errorText(err));
      throw err;
    }
  };

  return (
    <div class={styles.body} data-peek-body="">
      <Switch
        fallback={
          <MessagePane title={t("threads.link.unknown")} detail={t("thread.peek.unknownDetail")} />
        }
      >
        <Match when={!props.thread && offlineNotice()}>
          {(offline) => (
            <MessagePane
              icon={<WifiOff size={18} strokeWidth={1.85} aria-hidden="true" />}
              title={offline()}
              detail={t("thread.peek.offlineDetail")}
            />
          )}
        </Match>
        <Match when={live()}>
          {(thread) => (
            <>
              <Show when={notice()}>
                {(message) => (
                  <div class={styles.notice}>
                    <FloatingNotice busy={busy()} danger={danger()}>
                      {message()}
                    </FloatingNotice>
                  </div>
                )}
              </Show>
              <ReadingTranscript
                ref={(el) => {
                  transcriptEl = el;
                }}
                safeBottom={promptEmpty()}
              >
                <HarnessScopeContext value={props.scope}>
                  <Timeline
                    embedded
                    scrollLabel={peekScrollLabel()}
                    client={props.scope.client()}
                    clientEpoch={props.scope.epoch()}
                    threadId={props.threadId}
                    threads={props.threads}
                    skillCache={props.skillCache}
                    thread={thread()}
                    connState={props.scope.offlineNotice() ? "reconnecting" : props.connState}
                    handleRef={setTimeline}
                    hostOffline={transcriptNotice()}
                    bottomInset={0}
                    onReadyChange={props.onReadyChange}
                    onAtBottomChange={(next) => {
                      setAtBottom(next);
                      props.onAtBottomChange(next);
                    }}
                    scrollRef={(scrollEl, contentEl) => {
                      const handle = attachEdgeFade(scrollEl, {
                        frameEl: transcriptEl,
                        contentEl,
                        suppressEnd: atBottom,
                      });
                      fade = handle;
                      return () => {
                        if (fade === handle) fade = null;
                        handle.stop();
                      };
                    }}
                    onTurnStatusChange={(status) =>
                      props.onTurnStatusChange(props.threadId, status)
                    }
                    isMobile={props.isMobile}
                    refresh={null}
                    historyDiverged={false}
                    onDismissHistoryDiverged={noop}
                    onRewind={reject}
                    onFork={reject}
                    searchOpen={false}
                    onCloseSearch={noop}
                  />
                </HarnessScopeContext>
              </ReadingTranscript>
              <div class={styles.prompt} data-empty={promptEmpty() ? "" : undefined}>
                <ErrorBanner
                  class={styles.promptError}
                  message={connected() ? respondError() : null}
                  onDismiss={() => setRespondError(null)}
                />
                <PromptCard
                  threadId={props.threadId}
                  hostId={hostIdFromKey(props.threadId)}
                  readFile={props.scope.client()?.readFile ?? null}
                  cwd={thread().cwd}
                  threads={props.threads}
                  requests={prompts()}
                  disabled={!connected() || !props.scope.client()}
                  onRespond={respond}
                />
              </div>
            </>
          )}
        </Match>
        <Match when={archived()}>
          {(thread) => (
            <MessagePane
              title={
                props.restoreError ? t("thread.peek.restoreErrorTitle") : t("threads.link.archived")
              }
              detail={props.restoreError ?? t("thread.peek.archivedDetail")}
              error={Boolean(props.restoreError)}
            >
              <PaneAction disabled={restoreDisabled()} onClick={() => void onRestore()(thread())}>
                <BusyLabel busy={props.restoring} label={t("thread.peek.restoring")}>
                  {t("thread.peek.restore")}
                </BusyLabel>
              </PaneAction>
            </MessagePane>
          )}
        </Match>
        <Match when={props.lookupPending}>
          <LoadingPane label={t("threads.link.loading")} />
        </Match>
      </Switch>
    </div>
  );
}
