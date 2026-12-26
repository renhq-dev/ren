import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import type { RenAgent } from "@ren/client";
import { Keyed } from "../../lib/keyed";
import type { HarnessSubagentInfo, RenDaemonClient } from "../../lib/daemon/daemon";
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
import { attachEdgeFade } from "../../lib/motion/scrollFade";
import { buildThreadNameMap, sameThreadNames } from "../../lib/daemon/threads";
import { t } from "../../lib/i18n/runtime";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { createDelayedPending } from "../../lib/pending";
import { stepsGroupOpen } from "../../lib/timeline/stepsGroupOpen";
import { createWorkingStatusHold } from "../../lib/timeline/statusRow";
import {
  createTurnFooterHold,
  sameTurnFooterState,
  type TimelineBlock,
} from "../../lib/timeline/turns";
import {
  deriveWorkingStatus,
  formatWorkingStatus,
  sameNullableWorkingStatus,
} from "../../lib/timeline/turnStatus";
import { preloadVisuals } from "../../lib/visuals/visualPreload";
import { TurnStatusRow } from "../timeline/StatusRow";
import { StepsGroup } from "../timeline/StepsGroup";
import { TimelineRow } from "../timeline/TimelineRow";
import { Button } from "../ui/Button";
import { ReadingError, ReadingTranscript } from "../ui/ReadingDialog";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import type {
  HarnessSubagentStore,
  HarnessSubagentSubscription,
} from "../../lib/threads/harnessSubagents";
import styles from "./SubagentView.module.css";
import { LinkPreview } from "../ui/LinkPreview";
import { hostIdFromKey } from "../../lib/daemon/hostRef";

interface TranscriptProps {
  timeline: SubagentTimeline;
  subagent: HarnessSubagentInfo;
  cwd: string | null;
  hostId: string | null;
  client: RenDaemonClient | null;
  threads: readonly RenAgent[];
  frameEl: HTMLDivElement;
}

function Transcript(props: TranscriptProps) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  const [revealed, setRevealed] = createSignal(false);
  let scrollEl!: HTMLDivElement;
  let columnEl!: HTMLDivElement;
  let anchor!: BottomAnchor;
  let revealFrame = 0;

  const state = () => props.timeline.state();
  const loaded = createMemo(() => state().loaded);
  const items = createMemo<readonly TimelineItem[]>(
    (prev) => settleSubagentItems(prev, state().items, props.subagent.status),
    [],
  );
  const streamState = createMemo<SubagentStreamState>(
    (prev) => trackSubagentStreamingKey(prev, items(), props.subagent.status),
    INITIAL_SUBAGENT_STREAM,
  );
  const streamingKey = () => (streamState().streaming ? streamState().key : null);
  const blocks = createMemo<TimelineBlock[]>((prev) => groupSubagentBlocks(prev, items()), []);
  const showWorking = () =>
    loaded() && props.subagent.status === "running" && streamingKey() === null;
  const rawWorkingStatus = createMemo(
    () => (showWorking() ? deriveWorkingStatus(items()) : null),
    undefined,
    { equals: sameNullableWorkingStatus },
  );
  const heldWorkingStatus = createWorkingStatusHold({
    status: rawWorkingStatus,
    resetKey: () => props.subagent.id,
  });
  const workingLabel = () => {
    const held = heldWorkingStatus();
    return held ? formatWorkingStatus(held) : formatWorkingStatus({ kind: "working" });
  };
  const footerHold = createTurnFooterHold();
  const turnFooter = createMemo(
    () =>
      footerHold(blocks(), {
        working: props.subagent.status === "running",
        streamingKey: streamingKey(),
        scope: props.subagent.id,
      }),
    undefined,
    { equals: sameTurnFooterState },
  );
  const threadNames = createMemo(() => buildThreadNameMap(props.threads), undefined, {
    equals: sameThreadNames,
  });
  const startedAtMs = () => {
    const parsed = Date.parse(props.subagent.createdAt);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const groupScope = createMemo(() => `subagent:${props.hostId ?? ""}:${props.subagent.id}`);
  const groupKey = (blockKey: string) => `${groupScope()}:${blockKey}`;

  onMount(() => {
    anchor = bindBottomAnchor({
      scrollEl,
      contentEl: columnEl,
      isEnabled: revealed,
      isKeyBlocked: isScrollKeyBlocked,
      onChange: setStickToBottom,
    });
    attachEdgeFade(scrollEl, {
      frameEl: props.frameEl,
      contentEl: columnEl,
      suppressEnd: stickToBottom,
    });
    onCleanup(() => {
      cancelAnimationFrame(revealFrame);
      anchor.dispose();
    });
  });

  createEffect(
    on(loaded, (isLoaded) => {
      cancelAnimationFrame(revealFrame);
      revealFrame = 0;
      if (!isLoaded) {
        setRevealed(false);
        return;
      }
      anchor.grace(450);
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0;
        anchor.grace(450);
        if (stickToBottom()) anchor.write();
        setRevealed(true);
        revealFrame = requestAnimationFrame(() => {
          revealFrame = 0;
          if (stickToBottom()) {
            anchor.grace(350);
            anchor.sync();
          }
        });
      });
    }),
  );

  const loadOlder = () => void props.timeline.loadOlder((apply) => anchor.holdOffset(apply));
  const olderSlow = createDelayedPending(() => state().loadingOlder);

  return (
    <div
      ref={(el) => {
        scrollEl = el;
      }}
      class={`${styles.body} ${stickToBottom() ? "" : styles.bodyAnchored}`}
      tabIndex={0}
      role="region"
      aria-label={t("thread.subagent.messagesFrom", { title: props.subagent.title })}
      aria-busy={!loaded()}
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
            const activeSteps = createMemo(() => props.subagent.status === "running" && isLast());
            const steps = () => {
              const b = block();
              return b.kind === "steps" ? b : null;
            };
            const message = () => {
              const b = block();
              return b.kind === "item" ? b : null;
            };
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
                      active={activeSteps()}
                      onToggle={() => {
                        const key = groupKey(b().key);
                        anchor.holdToggle(() => stepsGroupOpen.toggle(key), {
                          isLast: isLast() && !showWorking(),
                        });
                      }}
                      holdPosition={(apply) =>
                        anchor.holdToggle(apply, {
                          isLast: isLast() && !showWorking(),
                        })
                      }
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
      <LinkPreview root={() => scrollEl} />
    </div>
  );
}

export interface SubagentViewProps {
  client: RenDaemonClient | null;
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
  const timeline = createSubagentTimeline({
    client: () => props.client,
    subscription: () => props.subscription,
    recover: () => props.onRecover(),
    parentThreadId,
    subagentId: () => props.subagent.id,
    onTimeline: (handler) => props.onTimeline(handler),
    prepare: (items) => preloadVisuals(items, parentThreadId()),
  });

  let transcriptEl!: HTMLDivElement;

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
              frameEl={transcriptEl}
            />
          )}
        </Show>
      </ReadingTranscript>
    </>
  );
}
