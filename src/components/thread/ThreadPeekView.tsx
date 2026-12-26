import { createEffect, createMemo, createSignal, Match, on, onCleanup, Switch } from "solid-js";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import WifiOff from "lucide-solid/icons/wifi-off";
import { errorText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import type { HostScope } from "../../lib/harnesses/hostScope";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { attachEdgeFade } from "../../lib/motion/scrollFade";
import type { SkillCache } from "../../lib/composer/skills";
import { PromptCard } from "../composer/PromptCard";
import { Timeline } from "../timeline/Timeline";
import { ReadingTranscript } from "../ui/ReadingDialog";
import { BusyLabel, ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import styles from "./ThreadPeekDialog.module.css";
import { hostIdFromKey } from "../../lib/daemon/hostRef";

type PeekScope = Pick<
  HostScope,
  "client" | "epoch" | "catalog" | "alternateAccounts" | "hostLabel" | "offlineNotice"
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
  onRestore: (thread: RenAgent) => Promise<void>;
}

const noop = () => {};
const reject = () => Promise.reject(new Error(t("thread.peek.readOnly")));

function ArchivedStage(props: {
  thread: RenAgent;
  connected: boolean;
  onRestore: ThreadPeekViewProps["onRestore"];
}) {
  const [restoring, setRestoring] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const restore = async () => {
    if (restoring()) return;
    setRestoring(true);
    setError(null);
    try {
      await props.onRestore(props.thread);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRestoring(false);
    }
  };
  return (
    <MessagePane
      title={error() ? t("thread.peek.restoreErrorTitle") : t("threads.link.archived")}
      detail={error() ?? t("thread.peek.archivedDetail")}
      error={Boolean(error())}
    >
      <PaneAction disabled={restoring() || !props.connected} onClick={() => void restore()}>
        <BusyLabel busy={restoring()} label={t("thread.peek.restoring")}>
          {t("thread.peek.restore")}
        </BusyLabel>
      </PaneAction>
    </MessagePane>
  );
}

export default function ThreadPeekView(props: ThreadPeekViewProps) {
  const live = createMemo(() => (props.thread && !props.thread.archivedAt ? props.thread : null));
  const archived = createMemo(() => (props.thread?.archivedAt ? props.thread : null));
  const prompts = createMemo(() => live()?.pendingPermissions ?? []);
  const connected = () => props.connState === "connected" && !props.scope.offlineNotice();

  const [respondError, setRespondError] = createSignal<string | null>(null);
  let viewEpoch = 0;
  onCleanup(() => {
    viewEpoch++;
  });
  createEffect(
    on(
      () => props.threadId,
      () => {
        viewEpoch++;
        setRespondError(null);
      },
      { defer: true },
    ),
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
        <Match when={!live() && props.scope.offlineNotice()}>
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
                <HarnessScopeContext.Provider value={props.scope}>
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
                    hostOffline={props.scope.offlineNotice()}
                    bottomInset={0}
                    onReadyChange={props.onReadyChange}
                    onAtBottomChange={(next) => {
                      setAtBottom(next);
                      props.onAtBottomChange(next);
                    }}
                    scrollRef={(scrollEl, contentEl) =>
                      attachEdgeFade(scrollEl, {
                        frameEl: transcriptEl,
                        contentEl,
                        suppressEnd: atBottom,
                      })
                    }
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
                </HarnessScopeContext.Provider>
              </ReadingTranscript>
              <div class={styles.prompt} data-empty={promptEmpty() ? "" : undefined}>
                <ErrorBanner
                  class={styles.promptError}
                  message={respondError()}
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
            <ArchivedStage thread={thread()} connected={connected()} onRestore={props.onRestore} />
          )}
        </Match>
        <Match when={props.lookupPending}>
          <LoadingPane label={t("threads.link.loading")} />
        </Match>
      </Switch>
    </div>
  );
}
