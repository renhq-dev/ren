import { sameValue } from "../../lib/sameValue";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { Keyed, ofKind } from "../../lib/keyed";
import type { HarnessSubagentInfo, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import {
  createSubagentTimeline,
  groupSubagentBlocks,
  INITIAL_SUBAGENT_STREAM,
  settleSubagentItems,
  trackSubagentStreamingKey,
  type SubagentStreamState,
  type SubagentTimeline,
} from "../../lib/threads/subagentTimeline";
import { isScrollKeyBlocked } from "../../lib/interaction/overlay";
import { bindBottomAnchor, type BottomAnchor } from "../../lib/motion/scrollAnchor";
import { edgeFadeRef } from "../../lib/motion/scrollFade";
import { buildThreadNameMap, sameThreadNames } from "../../lib/daemon/threads";
import { t } from "../../lib/i18n/runtime";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { createDelayedPending } from "../../lib/pending";
import { stepsGroupOpen } from "../../lib/timeline/stepsGroupOpen";
import {
  createTurnFooterHold,
  sameTurnFooterState,
  type TimelineBlock,
} from "../../lib/timeline/turns";
import {
  currentTurnTodos,
  deriveWorkingStatus,
  formatWorkingStatus,
} from "../../lib/timeline/turnStatus";
import { preloadTimelineRows } from "../../lib/shell/timelinePreload";
import { TurnStatusRow } from "../timeline/StatusRow";
import { StepsGroup } from "../timeline/StepsGroup";
import { TimelineRow } from "../timeline/TimelineRow";
import { Button } from "../ui/Button";
import { ReadingError, ReadingTranscript } from "../ui/ReadingDialog";
import { ErrorBanner } from "../ui/Notice";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import type {
  HarnessSubagentStore,
  HarnessSubagentSubscription,
} from "../../lib/threads/harnessSubagents";
import styles from "./SubagentView.module.css";
import { hostIdFromKey } from "../../lib/daemon/hostRef";

interface TranscriptProps {
  timeline: SubagentTimeline;
  subagent: HarnessSubagentInfo;
  cwd: string | null;
  hostId: string | null;
  client: RoutedRenDaemonClient | null;
  threads: readonly RenAgent[];
  frameEl: () => HTMLDivElement | undefined;
}

function Transcript(props: TranscriptProps) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  const [revealed, setRevealed] = createSignal(false);
  let scrollEl: HTMLDivElement | undefined;
  let columnEl: HTMLDivElement | undefined;
  let anchor: BottomAnchor | null = null;
  let disposed = false;
  let revealFrame = 0;

  const state = () => props.timeline.state();
  const loaded = createMemo(() => state().loaded);
  const items = createMemo<readonly TimelineItem[]>((prev = []) =>
    settleSubagentItems(prev, state().items, props.subagent.status),
  );
  const streamState = createMemo<SubagentStreamState>((prev = INITIAL_SUBAGENT_STREAM) =>
    trackSubagentStreamingKey(prev, items(), props.subagent.status),
  );
  const streamingKey = () => (streamState().streaming ? streamState().key : null);
  const blocks = createMemo<TimelineBlock[]>((prev = []) => groupSubagentBlocks(prev, items()));
  const working = () => loaded() && props.subagent.status === "running";
  const todos = createMemo(() => (working() ? currentTurnTodos(items()) : null));
  const showWorking = () => working() && (streamingKey() === null || Boolean(todos()));
  const workingStatus = createMemo(() => (showWorking() ? deriveWorkingStatus(items()) : null), {
    equals: sameValue,
  });
  const workingLabel = () => formatWorkingStatus(workingStatus() ?? { kind: "working" });
  const footerHold = createTurnFooterHold();
  const turnFooter = createMemo(
    () =>
      footerHold(blocks(), {
        working: props.subagent.status === "running",
        streamingKey: streamingKey(),
        scope: props.subagent.id,
      }),
    { equals: sameTurnFooterState },
  );
  const threadNames = createMemo(() => buildThreadNameMap(props.threads), {
    equals: sameThreadNames,
  });
  const startedAtMs = () => {
    const parsed = Date.parse(props.subagent.createdAt);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const groupScope = createMemo(() => `subagent:${props.hostId ?? ""}:${props.subagent.id}`);
  const groupKey = (blockKey: string) => `${groupScope()}:${blockKey}`;

  const bindFade = edgeFadeRef({
    frameEl: () => props.frameEl(),
    contentEl: () => columnEl,
    suppressEnd: stickToBottom,
  });
  const ensureAnchor = (): BottomAnchor | null => {
    if (anchor || disposed || !scrollEl || !columnEl) return anchor;
    anchor = bindBottomAnchor({
      scrollEl,
      contentEl: columnEl,
      isEnabled: revealed,
      isKeyBlocked: isScrollKeyBlocked,
      onChange: setStickToBottom,
    });
    return anchor;
  };
  onSettled(() => {
    ensureAnchor();
    if (scrollEl) bindFade(scrollEl);
  });
  onCleanup(() => {
    disposed = true;
    cancelAnimationFrame(revealFrame);
    anchor?.dispose();
  });

  createEffect(loaded, (isLoaded) => {
    cancelAnimationFrame(revealFrame);
    revealFrame = 0;
    if (!isLoaded) {
      setRevealed(false);
      return;
    }
    ensureAnchor()?.grace(450);
    revealFrame = requestAnimationFrame(() => {
      revealFrame = 0;
      const current = ensureAnchor();
      current?.grace(450);
      if (stickToBottom()) current?.write();
      setRevealed(true);
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0;
        if (stickToBottom()) {
          const settled = ensureAnchor();
          settled?.grace(350);
          settled?.sync();
        }
      });
    });
  });

  const loadOlder = () =>
    void props.timeline.loadOlder((apply) => {
      const current = ensureAnchor();
      if (current) current.holdOffset(apply);
      else apply();
    });
  const olderSlow = createDelayedPending(() => state().loadingOlder);

  return (
    <div
      ref={(el) => {
        scrollEl = el;
      }}
      class={`${styles.body} ${stickToBottom() ? "" : styles.bodyAnchored}`}
      tabindex={0}
      role="region"
      aria-label={t("thread.subagent.messagesFrom", { title: props.subagent.title })}
      aria-busy={!loaded() ? "true" : "false"}
    >
      <div
        ref={(el) => {
          columnEl = el;
        }}
        class={`${styles.column} ${revealed() ? styles.columnReady : styles.columnHidden}`}
      >
        <Show when={state().hasOlder}>
          <div class={styles.loadOlderRow}>
            <Show
              when={!state().loadingOlder && state().olderFailed}
              fallback={
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={state().loadingOlder}
                  pending={olderSlow()}
                  onClick={loadOlder}
                >
                  {t("timeline.state.loadEarlier")}
                </Button>
              }
            >
              <ErrorBanner
                class={styles.loadOlderError}
                message={t("thread.subagent.loadEarlierError")}
                action={t("timeline.state.retry")}
                onAction={loadOlder}
              />
            </Show>
          </div>
        </Show>
        <Keyed each={blocks()} by={(block) => block.key}>
          {(block, index) => {
            const isLast = createMemo(() => index() === blocks().length - 1);
            const steps = () => ofKind(block(), "steps");
            const message = () => ofKind(block(), "item");
            return (
              <>
                <Show when={message()}>
                  {(b) => (
                    <TimelineRow
                      item={b().item}
                      hostId={props.hostId}
                      client={props.client}
                      threads={props.threads}
                      isTurnStart={b().isTurnStart}
                      isTurnEnd={b().isTurnEnd}
                      footerHeld={turnFooter().held === b().key}
                      footerReserved={turnFooter().reserved === b().key}
                      turnDurationMs={b().turnDurationMs}
                      streaming={b().item.key === streamingKey()}
                      hydrating
                    />
                  )}
                </Show>
                <Show when={steps()}>
                  {(b) => (
                    <StepsGroup
                      items={b().items}
                      toolImages={b().toolImages}
                      hostId={props.hostId}
                      readFile={props.client?.readFile ?? null}
                      cwd={props.cwd}
                      threadNames={threadNames()}
                      open={stepsGroupOpen.isOpen(groupKey(b().key))}
                      onToggle={() => {
                        const key = groupKey(b().key);
                        const apply = () => stepsGroupOpen.toggle(key);
                        const current = ensureAnchor();
                        if (current) {
                          current.holdToggle(apply, {
                            isLast: isLast() && !showWorking(),
                          });
                        } else {
                          apply();
                        }
                      }}
                      holdPosition={(apply) => {
                        const current = ensureAnchor();
                        if (current) {
                          current.holdToggle(apply, {
                            isLast: isLast() && !showWorking(),
                          });
                        } else {
                          apply();
                        }
                      }}
                    />
                  )}
                </Show>
              </>
            );
          }}
        </Keyed>
        <Show when={showWorking()}>
          <TurnStatusRow
            label={workingLabel()}
            todos={todos()}
            hostId={props.hostId}
            startedAtMs={startedAtMs()}
            resetKey={props.subagent.id}
          />
        </Show>
      </div>
      <Show when={loaded() && blocks().length === 0 && !showWorking() && !state().hasOlder}>
        <MessagePane class={styles.placeholder} title={t("timeline.state.emptyTitle")} />
      </Show>
      <Show when={!loaded()}>
        <Show
          when={state().error}
          fallback={<LoadingPane class={styles.placeholder} label={t("thread.subagent.loading")} />}
        >
          {(message) => (
            <MessagePane
              class={styles.placeholder}
              error
              title={t("thread.subagent.loadError")}
              detail={message()}
            >
              <PaneAction onClick={() => props.timeline.refresh()}>
                {t("timeline.state.retry")}
              </PaneAction>
            </MessagePane>
          )}
        </Show>
      </Show>
    </div>
  );
}

export interface SubagentViewProps {
  client: RoutedRenDaemonClient | null;
  subscription: HarnessSubagentSubscription;
  parentThreadId: string;
  subagent: HarnessSubagentInfo;
  cwd: string | null;
  threads: readonly RenAgent[];
  onTimeline: HarnessSubagentStore["onTimeline"];
  onRecover: () => void;
}

export default function SubagentView(props: SubagentViewProps) {
  const parentThreadId = createMemo(() => props.parentThreadId);
  const client = createMemo(() => props.client);
  const timeline = createSubagentTimeline({
    client,
    subscription: () => props.subscription,
    recover: () => props.onRecover(),
    parentThreadId,
    subagentId: () => props.subagent.id,
    onTimeline: (handler) => untrack(() => props.onTimeline)(handler),
    prepare: (items) => preloadTimelineRows(items, parentThreadId(), client()?.readFile ?? null),
  });

  let transcriptEl: HTMLDivElement | undefined;

  return (
    <>
      <ReadingError
        message={timeline()?.state().loaded ? timeline()?.state().error : null}
        action={t("timeline.state.retry")}
        onAction={() => timeline()?.refresh()}
      />
      <ReadingTranscript
        ref={(el) => {
          transcriptEl = el;
        }}
        safeBottom
      >
        <Show when={timeline()} keyed>
          {(current) => (
            <Transcript
              timeline={current}
              subagent={props.subagent}
              cwd={props.subagent.cwd ?? props.cwd}
              hostId={hostIdFromKey(parentThreadId())}
              client={props.client}
              threads={props.threads}
              frameEl={() => transcriptEl}
            />
          )}
        </Show>
      </ReadingTranscript>
    </>
  );
}
