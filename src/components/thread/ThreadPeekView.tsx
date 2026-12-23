import { createEffect, createMemo, createSignal, Match, on, Show, Switch } from "solid-js";
import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import WifiOff from "lucide-solid/icons/wifi-off";
import { errorText } from "../../lib/errorText";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import type { HostScope } from "../../lib/daemon/hostScope";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { attachEdgeFade } from "../../lib/motion/scrollFade";
import type { SkillCache } from "../../lib/composer/skills";
import { PromptCard } from "../composer/PromptCard";
import { Timeline } from "../timeline/Timeline";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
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
  showOpen: boolean;
  opening: boolean;
  onOpen: () => void;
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
const reject = () => Promise.reject(new Error("Read-only"));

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
      title={error() ? "Couldn't restore thread" : "Archived thread"}
      detail={error() ?? "Restore it to read its messages and open it again."}
      error={Boolean(error())}
    >
      <PaneAction disabled={restoring() || !props.connected} onClick={() => void restore()}>
        <BusyLabel busy={restoring()} label="Restoring thread">
          Restore thread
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
  createEffect(
    on(
      () => props.threadId,
      () => setRespondError(null),
      { defer: true },
    ),
  );
  const promptPresence = createPresenceValue(
    () => (prompts().length > 0 ? prompts() : null),
    PRESENCE_EXIT_MS,
    () => props.threadId,
  );
  const promptEmpty = createMemo(() => promptPresence.value() === null && !respondError());
  const showFooter = createMemo(() => promptEmpty() && props.showOpen);
  const [atBottom, setAtBottom] = createSignal(true);
  let transcriptEl!: HTMLDivElement;

  const respond = async (requestId: string, response: RenAgentPermissionResponse) => {
    const threadId = props.threadId;
    setRespondError(null);
    try {
      await props.onRespond(threadId, requestId, response);
    } catch (err) {
      if (props.threadId === threadId) setRespondError(errorText(err));
      throw err;
    }
  };

  return (
    <div class={styles.body} data-peek-body="">
      <Switch
        fallback={
          <MessagePane
            title="Unknown thread"
            detail="It may have been deleted, or it belongs to another host."
          />
        }
      >
        <Match when={!live() && props.scope.offlineNotice()}>
          {(offline) => (
            <MessagePane
              icon={<WifiOff size={18} strokeWidth={1.85} aria-hidden="true" />}
              title={offline()}
              detail="This thread will load once the host reconnects."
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
                safeBottom={promptEmpty() && !showFooter()}
              >
                <HarnessScopeContext.Provider value={props.scope}>
                  <Timeline
                    embedded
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
                  cwd={thread().cwd ?? null}
                  threads={props.threads}
                  requests={prompts()}
                  disabled={!connected() || !props.scope.client()}
                  onRespond={respond}
                />
              </div>
              <Show when={showFooter()}>
                <DialogFooter
                  class={styles.footer}
                  start={<span class={styles.footerHint}>Open thread to reply</span>}
                >
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={props.opening}
                    onClick={() => props.onOpen()}
                  >
                    Open thread
                    <ArrowUpRight size={14} strokeWidth={1.85} aria-hidden="true" />
                  </Button>
                </DialogFooter>
              </Show>
            </>
          )}
        </Match>
        <Match when={archived()}>
          {(thread) => (
            <ArchivedStage thread={thread()} connected={connected()} onRestore={props.onRestore} />
          )}
        </Match>
        <Match when={props.lookupPending}>
          <LoadingPane label="Loading thread" />
        </Match>
      </Switch>
    </div>
  );
}
