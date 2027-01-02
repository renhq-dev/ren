import { HostRuntimeContext } from "../../lib/hostRuntime";
import {
  createMemo,
  Errored,
  For,
  lazy,
  Loading,
  Match,
  Show,
  Switch,
  untrack,
  useContext,
} from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { reportActionFailure } from "../../lib/actionFailure";
import { t } from "../../lib/i18n/runtime";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { copyText } from "../../lib/platform/clipboard";
import { isLocalVideoUrl } from "../../lib/platform/edgeContract";
import {
  messageMenuItems,
  provideContextMenu,
  type ContextMenuItem,
} from "../../lib/interaction/contextMenu";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { resolveHarnessIdentity } from "../../lib/harnesses/harnessAccounts";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { Keyed, ofKind } from "../../lib/keyed";
import {
  formatUserMessageSegmentsText,
  hasPotentialRichUserText,
  parseUserMessageMentions,
  reconcileUserMessageSegments,
  type UserMessageSegment,
} from "../../lib/composer/mentionWire";
import type { RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import { isPrWakeMessage } from "../../lib/prWatch/prWatchCore";
import {
  parseMessageSegments,
  reconcileSegments,
  type MessageSegment,
} from "../../lib/timeline/segments";
import type { SkillEntry } from "../../lib/composer/skills";
import {
  canRewindTurn,
  emptyMessageLabel,
  resolveForkBoundary,
  type ForkBoundary,
  type RewindMode,
} from "../../lib/threads/threadActions";
import {
  API_KEY_SWITCH_TYPE,
  FORK_ORIGIN_TYPE,
  userVideoSrc,
  type TimelineItem,
  type UserItem,
  type UserFileRef,
} from "../../lib/timeline/timeline";
import {
  classifyTurnFailure,
  formatTurnFailureDiagnostic,
  parseTurnFailure,
  resolveErrorBoxCard,
} from "../../lib/usage/turnFailure";
import { BootHold, LazyBoundary } from "../shared/LazyBoundary";
import { createArrival } from "./MessageCard";
import { ThreadMessageCard } from "./ThreadMessageCard";
import {
  ApiKeyRule,
  CompactionRule,
  ForkChapterRule,
  HarnessSwitchRule,
  TimelineErrorCard,
  TimelineNotice,
  TimelineSignInCard,
} from "./TimelineMarkers";
import { UserFileChip, userFileKey, UserImage, UserVideo } from "./TimelineMedia";
import { ThreadLink } from "../shared/EntityTags";
import styles from "./TimelineRow.module.css";
import { createForkRun, TurnFooter, TurnFooterReserve } from "./TurnFooter";
import type { TurnDiff } from "../../lib/timeline/stepsSummary";
import type { ReviewTurn } from "./TurnDiffStrip";
import { MessageSegmentView } from "./MessageSegmentView";
import {
  registerTimelineChunkPreloader,
  swarmReference,
  workflowReference,
} from "../../lib/shell/timelinePreload";

const TurnDiffStrip = lazy(() =>
  import("./TurnDiffStrip").then((m) => ({ default: m.TurnDiffStrip })),
);
const SwarmRow = lazy(() => import("./SwarmRow"));
const WorkflowRow = lazy(() => import("./WorkflowRow"));
const PrTimelineRow = lazy(() => import("./PrWatchRows"));

registerTimelineChunkPreloader("swarm", () => SwarmRow.preload());
registerTimelineChunkPreloader("workflow", () => WorkflowRow.preload());
registerTimelineChunkPreloader("prWatch", () => PrTimelineRow.preload());
registerTimelineChunkPreloader("turnDiff", () => TurnDiffStrip.preload());

export interface TimelineRowProps {
  item: TimelineItem;
  threadId?: string | null;
  draftThreadId?: string | null | undefined;
  harnessId?: string | null | undefined;
  cwd?: string | null | undefined;
  hostId?: string | null | undefined;
  connected?: boolean;
  holdPosition?: (apply: () => void) => void;
  arrival?: ArrivalMotion | null;
  client?: RoutedRenDaemonClient | null;
  threads?: readonly Thread[] | undefined;
  mentionThreads?: readonly Pick<Thread, "id">[];
  skills?: readonly SkillEntry[] | null;
  isTurnStart?: boolean;
  isTurnEnd?: boolean;
  footerHeld?: boolean;
  footerReserved?: boolean;
  turnDurationMs?: number | undefined;
  streaming?: boolean;
  hydrating?: boolean;
  searchActive?: boolean | undefined;
  rewindModes?: readonly RewindMode[];
  rewindBlocked?: string | null;
  onRewind?: ((item: UserItem, preview: string, byKeyboard?: boolean) => void) | undefined;
  turnDiff?: TurnDiff | undefined;
  onReview?: ReviewTurn | undefined;
  forkDetail?: string | undefined;
  forkBlocked?: string | null;
  onFork?: ((boundary: ForkBoundary) => Promise<void>) | undefined;
  onOpenHarnesses?: ((harnessId: string | null, opener: HTMLElement) => void) | undefined;
  onSignInHarness?: ((harnessId: string, opener: HTMLElement) => void) | undefined;
  canSignInHarness?: ((harnessId: string) => boolean) | undefined;
}

type MessageMenuBuilder = (
  text: string,
  canFork: boolean,
  rewind?: (byKeyboard?: boolean) => void,
) => readonly ContextMenuItem[];

const userImageKey = (entry: { key: string }) => entry.key;

interface MessageRowProps<T> {
  item: T;
  row: TimelineRowProps;
  fork: ReturnType<typeof createForkRun>;
  forkAction: () => (() => Promise<void>) | undefined;
  messageMenu: MessageMenuBuilder;
}

function UserMessageRow(props: MessageRowProps<UserItem>) {
  const primaryHostId = useContext(HostRuntimeContext).primaryHostId;
  const item = createMemo(() => props.item);
  const images = createMemo(() => {
    const list = item().images;
    if (!list?.length) return [];
    const seen = new Map<string, number>();
    return list.map((img) => {
      const base = img.path || img.id;
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return { key: count === 0 ? base : `${base}\0${count}`, img };
    });
  });
  const hasImages = () => images().length > 0;
  const videos = createMemo(() =>
    (item().files ?? []).filter((file) => {
      const src = userVideoSrc(file);
      return Boolean(src && (!props.row.hostId || !isLocalVideoUrl(src)));
    }),
  );
  const hasMedia = () => hasImages() || videos().length > 0;
  const chips = createMemo(() => {
    const playable = new Set<UserFileRef>(videos());
    return (item().files ?? []).filter((file) => !playable.has(file));
  });
  const hasFiles = () => (item().files?.length ?? 0) > 0;
  const hasText = () => Boolean(item().text.trim());
  const isEmpty = () => !hasText() && !hasImages() && !hasFiles();
  const userSegments = createMemo<UserMessageSegment[]>((prev = []) => {
    const raw = item().text;
    if (!raw) return prev.length === 0 ? prev : [];
    if (!hasPotentialRichUserText(raw)) {
      return reconcileUserMessageSegments(prev, [{ kind: "text", text: raw }]);
    }
    return reconcileUserMessageSegments(
      prev,
      parseUserMessageMentions(
        raw,
        props.row.mentionThreads ?? props.row.threads ?? [],
        props.row.skills ?? null,
        {
          primaryHostId: primaryHostId(),
          sourceHostId: item().draftThreadLinks ? "" : (props.row.hostId ?? ""),
        },
      ),
    );
  });
  const messageText = createMemo(() => formatUserMessageSegmentsText(userSegments()));
  const canRewind = createMemo(() =>
    Boolean(
      props.row.onRewind && props.row.rewindModes && canRewindTurn(item(), props.row.rewindModes),
    ),
  );
  const runRewind = (byKeyboard = false) => props.row.onRewind?.(item(), messageText(), byKeyboard);
  const rewind = createMemo(() => (canRewind() ? runRewind : undefined));
  const arrival = createArrival(untrack(() => props.row.arrival));

  return (
    <div
      ref={(el) => provideContextMenu(el, () => props.messageMenu(messageText(), true, rewind()))}
      class={`${styles.userBlock} ${props.row.isTurnStart ? styles.turnStart : ""}`}
      data-user-message=""
      data-timeline-key={item().key}
      data-timeline-anchor-stack=""
      data-search-match={props.row.searchActive ? "active" : undefined}
    >
      <div
        class={styles.userRow}
        data-arrive={arrival.motion()}
        onAnimationEnd={arrival.settle}
        onAnimationCancel={arrival.settle}
      >
        <div
          class={`${styles.userBubble} ${(hasImages() || hasFiles()) && !hasText() ? styles.userBubbleMediaOnly : ""}`}
          data-selectable="true"
          data-timeline-anchor-stack=""
        >
          <Show when={hasMedia()}>
            <div class={styles.userMedia}>
              <Keyed each={images()} by={userImageKey}>
                {(entry) => {
                  const img = () => entry().img;
                  const alt = () => img().fileName || t("timeline.media.attachedImage");
                  return (
                    <UserImage
                      path={img().path}
                      alt={alt()}
                      hostId={props.row.hostId}
                      readFile={props.row.client?.readFile ?? null}
                      connected={props.row.connected}
                    />
                  );
                }}
              </Keyed>
              <Keyed each={videos()} by={userFileKey}>
                {(file) => <UserVideo file={file()} hostId={props.row.hostId} />}
              </Keyed>
            </div>
          </Show>
          <Show when={chips().length > 0}>
            <div class={styles.userFiles}>
              <Keyed each={chips()} by={userFileKey}>
                {(file) => <UserFileChip file={file()} />}
              </Keyed>
            </div>
          </Show>
          <Show when={hasText()}>
            <div class={styles.userText} data-search-text="">
              <For keyed={false} each={userSegments()}>
                {(seg) => (
                  <Switch fallback={ofKind(seg(), "text")?.text}>
                    <Match when={ofKind(seg(), "mention")}>
                      {(mention) => (
                        <ThreadLink threadId={mention().threadId} label={mention().label} />
                      )}
                    </Match>
                    <Match when={ofKind(seg(), "slash")}>
                      {(slash) => (
                        <span class={styles.slashToken} translate="no">
                          <Show when={slash().text.startsWith("/")} fallback={slash().text}>
                            <span class={styles.slashPrefix}>/</span>
                            {slash().text.slice(1)}
                          </Show>
                        </span>
                      )}
                    </Match>
                  </Switch>
                )}
              </For>
            </div>
          </Show>
          <Show when={isEmpty()}>
            <span class={styles.userEmpty}>{emptyMessageLabel()}</span>
          </Show>
        </div>
      </div>
      <TurnFooter
        text={messageText()}
        align="right"
        timestamp={item().timestamp}
        onRewind={rewind()}
        rewindBlocked={props.row.rewindBlocked}
        reserveRewind={
          Boolean(
            props.row.onRewind &&
            (props.row.rewindModes?.length ?? 0) > 0 &&
            item().messageId?.trim(),
          ) && !rewind()
        }
        onFork={props.forkAction()}
        forkDetail={props.row.forkDetail}
        forkBlocked={props.row.forkBlocked}
        reserveFork={Boolean(props.row.onFork) && !props.forkAction()}
        fork={props.fork}
      />
    </div>
  );
}

function AssistantMessageRow(
  props: MessageRowProps<Extract<TimelineItem, { type: "assistant_message" }>>,
) {
  const item = createMemo(() => props.item);
  const wasHeld = createMemo<boolean>((held = false) => held || Boolean(props.row.footerHeld));
  const assistantText = createMemo(() => item().text);
  const segmentsState = createMemo<{
    items: MessageSegment[];
    hasRendered: boolean;
    initialLive: boolean;
  }>(
    (
      prev = {
        items: [],
        hasRendered: false,
        initialLive: untrack(() => props.row.arrival === "materialize"),
      },
    ) => {
      const items = reconcileSegments(
        prev.items,
        parseMessageSegments(assistantText(), props.row.streaming ? prev.items : undefined),
      );
      return {
        items,
        hasRendered: prev.hasRendered || items.length > 0,
        initialLive: !prev.hasRendered && prev.initialLive,
      };
    },
  );
  const segments = () => segmentsState().items;
  const showFooter = createMemo(() => Boolean(props.row.isTurnEnd && !props.row.footerHeld));

  return (
    <Show when={segments().length > 0}>
      <div
        ref={(el) => provideContextMenu(el, () => props.messageMenu(assistantText(), showFooter()))}
        class={styles.row}
        tabindex={!showFooter() && assistantText().trim() ? 0 : undefined}
        data-timeline-key={item().key}
        data-timeline-anchor-stack=""
        data-search-match={props.row.searchActive ? "active" : undefined}
      >
        <div class={styles.segments} data-timeline-segments="">
          <Keyed each={segments()} by={(s) => s.key}>
            {(s, segIndex) => {
              const live = untrack(
                () =>
                  !props.row.hydrating &&
                  (Boolean(props.row.streaming) || segmentsState().initialLive),
              );
              const isTailStreaming = createMemo(
                () => Boolean(props.row.streaming) && segIndex() === segments().length - 1,
              );
              return (
                <MessageSegmentView
                  segment={s()}
                  hostId={props.row.hostId}
                  draftThreadId={props.row.draftThreadId}
                  readFile={props.row.client?.readFile ?? null}
                  connected={props.row.connected}
                  cwd={props.row.cwd}
                  live={live}
                  streaming={isTailStreaming()}
                  hydrating={props.row.hydrating}
                />
              );
            }}
          </Keyed>
        </div>
        <Show when={props.row.turnDiff}>
          {(diff) => (
            <LazyBoundary inline title={t("startup.somethingWentWrong")}>
              <TurnDiffStrip
                diff={diff()}
                held={!showFooter()}
                hostId={props.row.hostId}
                cwd={props.row.cwd}
                connected={props.row.connected !== false}
                onReview={props.row.onReview}
                holdPosition={props.row.holdPosition}
              />
            </LazyBoundary>
          )}
        </Show>
        <Show when={showFooter()}>
          <TurnFooter
            text={assistantText()}
            align="left"
            timestamp={item().timestamp}
            durationMs={props.row.turnDurationMs}
            onFork={props.forkAction()}
            forkDetail={props.row.forkDetail}
            forkBlocked={props.row.forkBlocked}
            arrive={wasHeld()}
            fork={props.fork}
          />
        </Show>
        <Show when={props.row.footerReserved}>
          <TurnFooterReserve />
        </Show>
      </div>
    </Show>
  );
}

function ErrorBox(props: Pick<TimelineRowProps, "item" | "arrival" | "searchActive">) {
  const card = createMemo(() =>
    resolveErrorBoxCard(props.item.type === "error" ? props.item.text : undefined),
  );
  return (
    <TimelineErrorCard
      itemKey={props.item.key}
      arrival={props.arrival}
      searchActive={props.searchActive}
      card={card()}
    />
  );
}

function SignInRecovery(props: {
  row: TimelineRowProps;
  kind: "sign_in" | "api_key";
  diagnostic: string;
}) {
  const harnessScope = useContext(HarnessScopeContext);
  const harnessId = createMemo(() => {
    if (props.row.harnessId !== undefined) return props.row.harnessId;
    return props.row.threadId
      ? props.row.threads?.find((t) => t.id === props.row.threadId)?.provider
      : null;
  });
  const harnessIdentity = createMemo(() =>
    resolveHarnessIdentity(
      harnessId(),
      harnessScope?.catalog(),
      harnessScope?.alternateAccounts?.(),
    ),
  );
  const onOpenHarnesses = createMemo(() => props.row.onOpenHarnesses);
  const onSignInHarness = createMemo(() => props.row.onSignInHarness);
  const canSignInHarness = createMemo(() => props.row.canSignInHarness);
  const handleOpenSignInHarnesses = (opener: HTMLElement) =>
    onOpenHarnesses()?.(harnessIdentity().parentId || null, opener);
  const openSignInHarnesses = createMemo(() =>
    onOpenHarnesses() ? handleOpenSignInHarnesses : undefined,
  );
  const handleStartSignIn = (opener: HTMLElement) => {
    const signIn = onSignInHarness();
    const harnessId = harnessIdentity().id;
    const canSignIn = canSignInHarness();
    if (!signIn || !harnessId || (canSignIn && !canSignIn(harnessId))) return;
    signIn(harnessId, opener);
  };
  const startSignIn = createMemo(() => {
    const signIn = onSignInHarness();
    const harnessId = harnessIdentity().id;
    const canSignIn = canSignInHarness();
    return signIn && harnessId && (!canSignIn || canSignIn(harnessId))
      ? handleStartSignIn
      : undefined;
  });
  return (
    <TimelineSignInCard
      itemKey={props.row.item.key}
      arrival={props.row.arrival}
      searchActive={props.row.searchActive}
      kind={props.kind}
      harnessLabel={harnessIdentity().baseLabel || t("timeline.signIn.harnessFallback")}
      accountTag={harnessIdentity().accountTag}
      diagnostic={props.diagnostic}
      onOpenHarnesses={openSignInHarnesses()}
      onSignIn={props.kind === "sign_in" ? startSignIn() : undefined}
    />
  );
}

export function TimelineRow(props: TimelineRowProps) {
  const item = () => props.item;
  const user = createMemo(() => props.item.type === "user_message" && props.item);
  const assistant = createMemo(() => props.item.type === "assistant_message" && props.item);
  const forkBoundary = createMemo(() => (props.onFork ? resolveForkBoundary(item()) : null));
  const runFork = () => {
    const onFork = props.onFork;
    const boundary = forkBoundary();
    return onFork && boundary ? onFork(boundary) : Promise.resolve();
  };
  const forkAction = createMemo(() => (forkBoundary() ? runFork : undefined));
  const harnessScope = useContext(HarnessScopeContext);
  const fork = createForkRun();
  const failure = createMemo(() =>
    props.item.type === "assistant_message" ? parseTurnFailure(props.item.text) : null,
  );
  const recoveryFailure = createMemo(() => {
    const failed = failure();
    if (!failed) return null;
    const kind = classifyTurnFailure(failed);
    return kind === "generic" ? null : { failed, kind };
  });
  const swarm = createMemo(() => swarmReference(item()));
  const workflow = createMemo(() => workflowReference(item()));
  const messageMenu: MessageMenuBuilder = (text, canFork, rewind) => {
    const forkNow = canFork && !fork.forking() ? forkAction() : undefined;
    return messageMenuItems({
      text,
      copy: (value) =>
        void copyText(value).then(
          (copied) => {
            if (copied) announcePolite(t("timeline.row.copiedMessage"));
            else reportActionFailure(t("timeline.row.couldNotCopy"));
          },
          () => reportActionFailure(t("timeline.row.couldNotCopy")),
        ),
      fork: forkNow ? { run: () => void fork.run(forkNow), blocked: props.forkBlocked } : undefined,
      rewind: rewind ? { run: rewind, blocked: props.rewindBlocked } : undefined,
    });
  };

  const messageProps = { row: props, fork, forkAction, messageMenu };
  return (
    <Switch fallback={<ErrorBox {...props} />}>
      <Match when={swarm()}>
        {(run) => (
          <Errored fallback={null}>
            <Loading fallback={<BootHold label={t("startup.splash.ariaLabel")} />}>
              <SwarmRow
                thread={props.threadId ?? null}
                id={run().id}
                launch={run().launch}
                itemKey={item().key}
                timestamp={item().timestamp}
                isTurnStart={props.isTurnStart}
                searchActive={props.searchActive}
                arrival={props.arrival}
                holdPosition={props.holdPosition}
              />
            </Loading>
          </Errored>
        )}
      </Match>
      <Match when={workflow()}>
        {(run) => (
          <Errored fallback={null}>
            <Loading fallback={<BootHold label={t("startup.splash.ariaLabel")} />}>
              <WorkflowRow
                thread={props.threadId ?? null}
                id={run().id}
                launch={run().launch}
                itemKey={item().key}
                timestamp={item().timestamp}
                isTurnStart={props.isTurnStart}
                searchActive={props.searchActive}
                arrival={props.arrival}
                holdPosition={props.holdPosition}
              />
            </Loading>
          </Errored>
        )}
      </Match>
      <Match when={isPrWakeMessage(item()) && user()}>
        {(wake) => (
          <Errored fallback={null}>
            <Loading fallback={<BootHold label={t("startup.splash.ariaLabel")} />}>
              <PrTimelineRow
                item={wake()}
                hostId={props.hostId}
                isTurnStart={props.isTurnStart}
                searchActive={props.searchActive}
                arrival={props.arrival}
                holdPosition={props.holdPosition}
              />
            </Loading>
          </Errored>
        )}
      </Match>
      <Match when={user()}>{(row) => <UserMessageRow item={row()} {...messageProps} />}</Match>
      <Match when={recoveryFailure()}>
        {(entry) => (
          <SignInRecovery
            row={props}
            kind={entry().kind}
            diagnostic={formatTurnFailureDiagnostic(entry().failed)}
          />
        )}
      </Match>
      <Match when={failure()}>
        {(failed) => (
          <TimelineNotice
            itemKey={item().key}
            arrival={props.arrival}
            searchActive={props.searchActive}
            level="error"
            text={failed().lead}
            detail={failed().detail}
            diagnostic={failed().diagnostic}
            code={failed().code}
          />
        )}
      </Match>
      <Match when={assistant()}>
        {(row) => <AssistantMessageRow item={row()} {...messageProps} />}
      </Match>
      <Match when={props.item.type === "tool_call" && props.item.threadMessage}>
        {(message) => {
          const parentHarnessByAccountId = createMemo(() => {
            const accounts = harnessScope?.alternateAccounts?.();
            return accounts ? buildParentHarnessByAccountId(accounts) : undefined;
          });
          return (
            <ThreadMessageCard
              itemKey={item().key}
              arrival={props.arrival}
              searchActive={props.searchActive}
              message={message()}
              timestamp={item().timestamp}
              isTurnStart={props.isTurnStart}
              hostId={props.hostId}
              draftThreadId={props.draftThreadId ?? null}
              connected={props.connected}
              client={props.client}
              threads={props.threads}
              holdPosition={props.holdPosition}
              catalog={harnessScope?.catalog() ?? []}
              parentHarnessByAccountId={parentHarnessByAccountId()}
            />
          );
        }}
      </Match>
      <Match when={props.item.type === "provider_switch" && props.item.harnessSwitch}>
        {(change) => (
          <HarnessSwitchRule
            itemKey={item().key}
            arrival={props.arrival}
            change={change()}
            catalog={harnessScope?.catalog() ?? []}
            alternateAccounts={harnessScope?.alternateAccounts?.()}
          />
        )}
      </Match>
      <Match when={props.item.type === "compaction" && props.item}>
        {(row) => (
          <CompactionRule itemKey={row().key} arrival={props.arrival} preTokens={row().preTokens} />
        )}
      </Match>
      <Match when={props.item.type === API_KEY_SWITCH_TYPE && props.item}>
        {(row) => <ApiKeyRule itemKey={row().key} arrival={props.arrival} text={row().text} />}
      </Match>
      <Match when={props.item.type === FORK_ORIGIN_TYPE && props.item.forkOrigin}>
        {(origin) => (
          <ForkChapterRule
            itemKey={item().key}
            arrival={props.arrival}
            origin={origin()}
            threadId={props.threadId}
            hostId={props.hostId}
            threads={props.threads}
          />
        )}
      </Match>
      <Match when={props.item.type === "notification" && props.item}>
        {(row) => (
          <TimelineNotice
            itemKey={row().key}
            arrival={props.arrival}
            searchActive={props.searchActive}
            level={row().level}
            text={row().text}
          />
        )}
      </Match>
    </Switch>
  );
}
