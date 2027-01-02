import { createMemo, createSignal, Match, Switch } from "solid-js";
import type { Thread, ThreadPermissionResponse } from "../../lib/daemon/domain";
import WifiOff from "@lucide/solid/icons/wifi-off";
import { previewConnectionNotice } from "../../lib/threads/threadPeek";
import { errorText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { bindObserver } from "../../lib/interaction/reactive";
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
import type { ReviewTurn } from "../timeline/TurnDiffStrip";
import { ReadingTranscript } from "../ui/ReadingDialog";
import { BusyLabel, LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import { ErrorBanner } from "../ui/Notice";
import styles from "./ThreadPeekDialog.module.css";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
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
  thread: Thread | null;
  lookupPending: boolean;
  scope: PeekScope;
  connState: DaemonConnState;
  threads: readonly Thread[];
  skillCache: SkillCache;
  isMobile: boolean;
  onReadyChange: (threadId: string | null) => void;
  onTimeline: (timeline: TimelineHandle | null) => void;
  onTurnStatusChange: (threadId: string, status: Thread["status"]) => void;
  onRespond: (
    threadId: string,
    requestId: string,
    response: ThreadPermissionResponse,
  ) => Promise<void>;
  restoring: boolean;
  restoreError: string | null;
  onRestore: (thread: Thread) => Promise<void>;
  onReview?: ReviewTurn | undefined;
  onOfflinePaneChange?: ((open: boolean) => void) | undefined;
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
  const [timeline, setTimeline] = createSignal<TimelineHandle | null>(null);
  const offlinePaneOpen = createMemo(() =>
    Boolean((!props.thread && offlineNotice()) || timeline()?.offlinePaneOpen()),
  );
  bindObserver(
    () => (offlinePaneOpen() ? props.onOfflinePaneChange : false),
    (notify) => {
      notify(true);
      return () => notify(false);
    },
  );
  const connected = () => !offlineNotice();
  const onRestore = createMemo(() => props.onRestore);
  const blocked = useBlockedAction(() => hostIdFromKey(props.threadId), connected);
  const restoreDisabled = createMemo(() => props.restoring || Boolean(blocked()));
  const prompts = createMemo(() => live()?.pendingPermissions ?? []);

  const threadId = createMemo(() => props.threadId);
  const response = createMemo(() => {
    const id = threadId();
    const [error, setError] = createSignal<string | null>(null);
    return { id, error, setError };
  });
  const promptPresence = createPresenceValue(
    () => (prompts().length > 0 ? prompts() : null),
    PRESENCE_EXIT_MS,
    () => props.threadId,
  );
  const promptEmpty = createMemo(() => promptPresence.value() === null && !response().error());
  const peekScrollLabel = createMemo(() => {
    const title = live()?.title?.trim();
    return title ? t("thread.peek.messagesIn", { title }) : t("timeline.scroll.defaultLabel");
  });
  const atBottom = createMemo(() => timeline()?.atBottom() ?? true);
  let transcriptEl: HTMLDivElement | undefined;
  let fade: ScrollFadeHandle | null = null;
  bindScrollFadeRefresh(atBottom, () => fade);

  const respond = async (requestId: string, responseValue: ThreadPermissionResponse) => {
    const current = response();
    current.setError(null);
    try {
      await props.onRespond(current.id, requestId, responseValue);
    } catch (err) {
      current.setError(errorText(err));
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
                    handleRef={(handle) => {
                      setTimeline(handle);
                      props.onTimeline(handle);
                    }}
                    hostOffline={transcriptNotice()}
                    bottomInset={0}
                    onReadyChange={props.onReadyChange}
                    scrollRef={(scrollEl, contentEl) => {
                      if (!transcriptEl) return undefined;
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
                    onReview={props.onReview}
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
                  message={connected() ? response().error() : null}
                  onDismiss={() => response().setError(null)}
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
                props.restoreError ? t("thread.peek.resumeErrorTitle") : t("threads.link.archived")
              }
              detail={props.restoreError ?? t("thread.peek.archivedDetail")}
              error={Boolean(props.restoreError)}
            >
              <PaneAction
                data-tooltip={blocked()}
                disabled={restoreDisabled()}
                onClick={() => void onRestore()(thread())}
              >
                <BusyLabel busy={props.restoring} label={t("thread.peek.resuming")}>
                  {t("thread.peek.resume")}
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
