import {
  createComputed,
  createMemo,
  ErrorBoundary,
  For,
  lazy,
  Match,
  Show,
  Suspense,
  Switch,
  untrack,
  useContext,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { reportActionFailure } from "../../lib/actionFailure";
import { t } from "../../lib/i18n/runtime";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { copyText } from "../../lib/platform/clipboard";
import { isLocalVideoUrl } from "../../lib/platform/edgeContract";
import { messageMenuItems, type ContextMenuItem } from "../../lib/interaction/contextMenu";
import { resolveHarnessIdentity } from "../../lib/harnesses/harnessAccounts";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { Keyed } from "../../lib/keyed";
import {
  formatUserMessageSegmentsText,
  hasPotentialRichUserText,
  parseUserMessageMentions,
  reconcileUserMessageSegments,
  type UserMessageSegment,
} from "../../lib/composer/mentions";
import { PrimaryHostContext } from "../../lib/daemon/hostRef";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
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
  type UserFileRef,
} from "../../lib/timeline/timeline";
import {
  classifyTurnFailure,
  formatTurnFailureDiagnostic,
  parseTurnFailure,
  resolveErrorBoxCard,
} from "../../lib/usage/turnFailure";
import { provideContextMenu } from "../ui/ContextMenu";
import { ThreadLink } from "../ui/ThreadLink";
import { CodeBlock } from "./CodeBlock";
import { Markdown } from "../ui/Markdown";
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
import {
  StandaloneImage,
  StandaloneVideo,
  UserFileChip,
  userFileKey,
  UserImage,
  UserVideo,
} from "./TimelineMedia";
import styles from "./TimelineRow.module.css";
import { createForkRun, TurnFooter, TurnFooterReserve } from "./TurnFooter";
import { VisualFrame } from "./VisualFrame";

const PrTimelineRow = lazy(() => import("./PrWatchRows"));

export interface TimelineRowProps {
  item: TimelineItem;
  threadId?: string | null;
  draftThreadId?: string | null | undefined;
  harnessId?: string | null | undefined;
  hostId?: string | null | undefined;
  connected?: boolean;
  holdPosition?: (apply: () => void) => void;
  arrival?: ArrivalMotion | null;
  client?: RenDaemonClient | null;
  threads?: readonly RenAgent[] | undefined;
  skills?: readonly SkillEntry[] | null;
  isTurnStart?: boolean;
  isTurnEnd?: boolean;
  footerHeld?: boolean;
  footerReserved?: boolean;
  turnDurationMs?: number | undefined;
  streaming?: boolean;
  hydrating?: boolean;
  searchActive?: boolean;
  rewindModes?: readonly RewindMode[];
  rewindBlocked?: string | null;
  onRewind?: ((item: TimelineItem, preview: string) => void) | undefined;
  forkBlocked?: string | null;
  onFork?: ((boundary: ForkBoundary) => Promise<void>) | undefined;
  onOpenHarnesses?: ((harnessId: string | null, opener: HTMLElement) => void) | undefined;
  onSignInHarness?: ((harnessId: string, opener: HTMLElement) => void) | undefined;
  canSignInHarness?: ((harnessId: string) => boolean) | undefined;
}

type MessageMenuBuilder = (
  text: string,
  canFork: boolean,
  rewind?: () => void,
) => readonly ContextMenuItem[];

const userImageKey = (entry: { key: string }) => entry.key;

interface MessageRowProps {
  row: TimelineRowProps;
  fork: ReturnType<typeof createForkRun>;
  forkAction: () => (() => Promise<void>) | undefined;
  messageMenu: MessageMenuBuilder;
}

function UserMessageRow(props: MessageRowProps) {
  const primaryHostId = useContext(PrimaryHostContext);
  const item = () => props.row.item;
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
  const hasText = () => Boolean(item().text?.trim());
  const isEmpty = () => !hasText() && !hasImages() && !hasFiles();
  const userSegments = createMemo<UserMessageSegment[]>((prev) => {
    const raw = item().text ?? "";
    if (!raw) return prev.length === 0 ? prev : [];
    if (!hasPotentialRichUserText(raw)) {
      return reconcileUserMessageSegments(prev, [{ kind: "text", text: raw }]);
    }
    return reconcileUserMessageSegments(
      prev,
      parseUserMessageMentions(raw, props.row.threads ?? [], props.row.skills ?? null, {
        primaryHostId: primaryHostId(),
        sourceHostId: item().draftThreadLinks ? "" : (props.row.hostId ?? ""),
      }),
    );
  }, []);
  const messageText = createMemo(() => formatUserMessageSegmentsText(userSegments()));
  const canRewind = createMemo(() =>
    Boolean(
      props.row.onRewind && props.row.rewindModes && canRewindTurn(item(), props.row.rewindModes),
    ),
  );
  const runRewind = () => props.row.onRewind?.(item(), messageText());
  const rewind = createMemo(() => (canRewind() ? runRewind : undefined));
  const arrival = createArrival(untrack(() => props.row.arrival));

  return (
    <div
      ref={(el) => provideContextMenu(el, () => props.messageMenu(messageText(), true, rewind()))}
      class={`${styles.userBlock} ${props.row.isTurnStart ? styles.turnStart : ""}`}
      data-user-message=""
      data-timeline-key={item().key}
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
              <For each={userSegments()}>
                {(seg) => (
                  <Switch>
                    <Match when={seg.kind === "mention" ? seg : undefined}>
                      {(mention) => (
                        <ThreadLink threadId={mention().threadId} label={mention().label} />
                      )}
                    </Match>
                    <Match when={seg.kind === "slash" ? seg : undefined}>
                      {(slash) => (
                        <span class={styles.slashToken}>
                          <Show when={slash().text.startsWith("/")} fallback={slash().text}>
                            <span class={styles.slashPrefix}>/</span>
                            {slash().text.slice(1)}
                          </Show>
                        </span>
                      )}
                    </Match>
                    <Match when={seg.kind === "text" ? seg : undefined}>
                      {(text) => text().text}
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
        forkBlocked={props.row.forkBlocked}
        reserveFork={Boolean(props.row.onFork) && !props.forkAction()}
        fork={props.fork}
      />
    </div>
  );
}

function AssistantMessageRow(props: MessageRowProps) {
  const item = () => props.row.item;
  let wasHeld = untrack(() => Boolean(props.row.footerHeld));
  createComputed(() => {
    if (props.row.footerHeld) wasHeld = true;
  });
  const assistantText = createMemo(() => item().text ?? "");
  const segmentsState = createMemo<{
    items: MessageSegment[];
    hasRendered: boolean;
    initialLive: boolean;
  }>(
    (prev) => {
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
    {
      items: [],
      hasRendered: false,
      initialLive: untrack(() => props.row.arrival === "materialize"),
    },
  );
  const segments = () => segmentsState().items;
  const showFooter = createMemo(() => Boolean(props.row.isTurnEnd && !props.row.footerHeld));

  return (
    <Show when={segments().length > 0}>
      <div
        ref={(el) => provideContextMenu(el, () => props.messageMenu(assistantText(), showFooter()))}
        class={styles.row}
        tabIndex={!showFooter() && assistantText().trim() ? 0 : undefined}
        data-timeline-key={item().key}
        data-search-match={props.row.searchActive ? "active" : undefined}
      >
        <div class={styles.segments}>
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
              const visual = () => {
                const seg = s();
                return seg.kind === "visual" ? seg : null;
              };
              const code = () => {
                const seg = s();
                return seg.kind === "code" ? seg : null;
              };
              const image = () => {
                const seg = s();
                return seg.kind === "image" ? seg : null;
              };
              const video = () => {
                const seg = s();
                return seg.kind === "video" ? seg : null;
              };
              const markdown = () => {
                const seg = s();
                return seg.kind === "markdown" ? seg : null;
              };
              return (
                <Switch>
                  <Match when={visual()}>
                    {(seg) => (
                      <VisualFrame
                        title={seg().title}
                        path={seg().path}
                        hostId={props.row.hostId}
                        draftThreadId={props.row.draftThreadId ?? null}
                        readFile={props.row.client?.readFile ?? null}
                        arrive={live}
                      />
                    )}
                  </Match>
                  <Match when={code()}>
                    {(seg) => (
                      <CodeBlock
                        lang={seg().lang}
                        code={seg().code}
                        arrive={live}
                        streaming={isTailStreaming()}
                        hydrating={props.row.hydrating}
                      />
                    )}
                  </Match>
                  <Match when={image()}>
                    {(seg) => (
                      <StandaloneImage
                        src={seg().src}
                        alt={seg().alt}
                        hostId={props.row.hostId}
                        readFile={props.row.client?.readFile ?? null}
                        connected={props.row.connected}
                      />
                    )}
                  </Match>
                  <Match when={video()}>
                    {(seg) => (
                      <Show when={!props.row.hostId || !isLocalVideoUrl(seg().src)}>
                        <StandaloneVideo src={seg().src} caption={seg().caption} arrive={live} />
                      </Show>
                    )}
                  </Match>
                  <Match when={markdown()}>
                    {(seg) => (
                      <Markdown
                        segment
                        listCode={(block) => (
                          <CodeBlock
                            lang={block.lang}
                            code={block.code}
                            arrive={untrack(() => isTailStreaming() && !props.row.hydrating)}
                            streaming={isTailStreaming()}
                            hydrating={props.row.hydrating}
                          />
                        )}
                        text={seg().text}
                        streaming={isTailStreaming()}
                        liveArrival={live}
                        hydrating={props.row.hydrating}
                        hostId={props.row.hostId}
                        readFile={props.row.client?.readFile ?? null}
                        connected={props.row.connected}
                      />
                    )}
                  </Match>
                </Switch>
              );
            }}
          </Keyed>
        </div>
        <Show when={showFooter()}>
          <TurnFooter
            text={assistantText()}
            align="left"
            timestamp={item().timestamp}
            durationMs={props.row.turnDurationMs}
            onFork={props.forkAction()}
            forkBlocked={props.row.forkBlocked}
            arrive={wasHeld}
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

function ErrorBox(props: {
  itemKey: string;
  arrival?: ArrivalMotion | null | undefined;
  text: string | undefined;
}) {
  const card = createMemo(() => resolveErrorBoxCard(props.text));
  return <TimelineErrorCard itemKey={props.itemKey} arrival={props.arrival} card={card()} />;
}

export function TimelineRow(props: TimelineRowProps) {
  const item = () => props.item;
  const forkBoundary = createMemo(() => (props.onFork ? resolveForkBoundary(item()) : null));
  const runFork = () => {
    const onFork = props.onFork;
    const boundary = forkBoundary();
    return onFork && boundary ? onFork(boundary) : Promise.resolve();
  };
  const forkAction = createMemo(() => (forkBoundary() ? runFork : undefined));
  const harnessScope = useContext(HarnessScopeContext);
  const currentThread = createMemo(() =>
    props.threadId ? (props.threads?.find((t) => t.id === props.threadId) ?? null) : null,
  );
  const harnessIdentity = createMemo(() =>
    resolveHarnessIdentity(
      props.harnessId ?? currentThread()?.provider,
      harnessScope?.catalog(),
      harnessScope?.alternateAccounts?.(),
    ),
  );
  const parentHarnessByAccountId = createMemo(() => harnessIdentity().parentHarnessByAccountId);
  const fork = createForkRun();
  const failure = createMemo(() =>
    item().type === "assistant_message" ? parseTurnFailure(item().text) : null,
  );
  const recoveryFailure = createMemo(() => {
    const failed = failure();
    if (!failed) return null;
    const kind = classifyTurnFailure(failed);
    return kind === "generic" ? null : { failed, kind };
  });
  const onOpenHarnesses = createMemo(() => props.onOpenHarnesses);
  const onSignInHarness = createMemo(() => props.onSignInHarness);
  const canSignInHarness = createMemo(() => props.canSignInHarness);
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

  return (
    <Switch fallback={<ErrorBox itemKey={item().key} arrival={props.arrival} text={item().text} />}>
      <Match when={isPrWakeMessage(item())}>
        <ErrorBoundary fallback={null}>
          <Suspense>
            <PrTimelineRow
              item={item()}
              hostId={props.hostId}
              isTurnStart={props.isTurnStart}
              searchActive={props.searchActive}
              arrival={props.arrival}
              holdPosition={props.holdPosition}
            />
          </Suspense>
        </ErrorBoundary>
      </Match>
      <Match when={item().type === "user_message"}>
        <UserMessageRow row={props} fork={fork} forkAction={forkAction} messageMenu={messageMenu} />
      </Match>
      <Match when={recoveryFailure()}>
        {(entry) => (
          <TimelineSignInCard
            itemKey={item().key}
            arrival={props.arrival}
            kind={entry().kind}
            harnessLabel={harnessIdentity().baseLabel || t("timeline.signIn.harnessFallback")}
            accountTag={harnessIdentity().accountTag}
            diagnostic={formatTurnFailureDiagnostic(entry().failed)}
            onOpenHarnesses={openSignInHarnesses()}
            onSignIn={entry().kind === "sign_in" ? startSignIn() : undefined}
          />
        )}
      </Match>
      <Match when={failure()}>
        {(failed) => (
          <TimelineNotice
            itemKey={item().key}
            arrival={props.arrival}
            level="error"
            text={failed().lead}
            detail={failed().detail}
            diagnostic={failed().diagnostic}
            code={failed().code}
          />
        )}
      </Match>
      <Match when={item().type === "assistant_message"}>
        <AssistantMessageRow
          row={props}
          fork={fork}
          forkAction={forkAction}
          messageMenu={messageMenu}
        />
      </Match>
      <Match when={item().type === "tool_call" ? item().threadMessage : undefined}>
        {(message) => (
          <ThreadMessageCard
            itemKey={item().key}
            arrival={props.arrival}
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
        )}
      </Match>
      <Match when={item().type === "provider_switch" ? item().harnessSwitch : undefined}>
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
      <Match when={item().type === "compaction"}>
        <CompactionRule itemKey={item().key} arrival={props.arrival} preTokens={item().preTokens} />
      </Match>
      <Match when={item().type === API_KEY_SWITCH_TYPE}>
        <ApiKeyRule itemKey={item().key} arrival={props.arrival} text={item().text ?? ""} />
      </Match>
      <Match when={item().type === FORK_ORIGIN_TYPE ? item().forkOrigin : undefined}>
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
      <Match when={item().type === "notification"}>
        <TimelineNotice
          itemKey={item().key}
          arrival={props.arrival}
          level={item().level}
          text={item().text ?? ""}
        />
      </Match>
    </Switch>
  );
}
