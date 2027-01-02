import type { SwarmAttachment, SwarmMessage, SwarmPeer } from "@ren/protocol/ren/swarm";
import File from "@lucide/solid/icons/file";
import { createMemo, createSignal, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import type { HostId } from "../../lib/daemon/hostRef";
import { createAnimationFrames } from "../../lib/platform/clock";
import { formatRelativeTime, formatFullTimestamp } from "../../lib/timeFormat";
import { bindObserver } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { Keyed, ofKind } from "../../lib/keyed";
import { isImageFilePath } from "../../lib/links";
import { fileOriginFromContentHost } from "../../lib/media/filePreview";
import { createImageFile } from "../../lib/media/imageFile";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import type { createBoard } from "../../lib/swarm/board";
import { PeerLink } from "./PeerLink";
import type { SwarmEnvironment } from "./environment";
import { BaseButton } from "../ui/BaseButton";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { ErrorBanner } from "../ui/Notice";
import styles from "./SwarmDialog.module.css";

function Attachment(props: {
  env: SwarmEnvironment;
  file: SwarmAttachment;
  hostId: HostId | null;
}) {
  const app = untrack(() => props.env);
  const image = createMemo(() => isImageFilePath(props.file.path));
  const thumbnail = createImageFile({
    file: () =>
      image() ? { path: props.file.path, origin: fileOriginFromContentHost(props.hostId) } : null,
    readFile: () =>
      app.daemon.connState() === "connected"
        ? (app.daemon.getClientForHost(props.hostId)?.readFile ?? null)
        : null,
  });
  return (
    <BaseButton
      class={styles.attachment}
      data-host-id={props.hostId ?? ""}
      data-file-path={props.file.path}
      onClick={app.onContentClick}
    >
      <Show when={image()} fallback={<File size={16} strokeWidth={1.85} aria-hidden="true" />}>
        <span class={styles.preview}>
          <Show when={thumbnail.url()}>{(url) => <img src={url()} alt="" />}</Show>
        </span>
      </Show>
      <MiddleTruncate text={props.file.name} tooltip class={styles.path} />
    </BaseButton>
  );
}

interface FeedProps {
  env: SwarmEnvironment;
  board: ReturnType<typeof createBoard>;
  visible: boolean;
  hostId: HostId | null;
  peers: readonly SwarmPeer[];
  now: number;
}

function Message(props: FeedProps & { message: SwarmMessage }) {
  const message = createMemo(() => props.message);
  const chat = createMemo(() => ofKind(message(), "chat"));
  const user = createMemo(() => message().kind === "user");
  const timestamp = () => (
    <time
      tabindex={0}
      datetime={message().createdAt}
      data-tooltip={formatFullTimestamp(message().createdAt)}
    >
      {formatRelativeTime(message().createdAt, props.now)}
    </time>
  );
  const sender = () => (
    <PeerLink
      name={message().sender}
      peers={props.peers}
      hostId={props.hostId}
      peek={props.env.peek}
      icon={Boolean(chat())}
    />
  );
  const [expanded, setExpanded] = createSignal(false);
  const paths = createMemo(() => {
    const entry = message();
    return entry.kind === "claim" || entry.kind === "release" ? entry.paths : null;
  });
  const firstPath = createMemo(() => paths()?.[0]);
  const longPath = createMemo(() => (firstPath()?.length ?? 0) > 180);
  const remaining = createMemo(() => (paths()?.length ?? 0) - 1);
  const eventLabel = createMemo(() =>
    message().kind === "claim"
      ? t("timeline.swarm.claimed")
      : message().kind === "release"
        ? t("timeline.swarm.released")
        : t("timeline.swarm.signedOff"),
  );
  return (
    <li data-host-id={props.hostId ?? ""}>
      <Switch
        fallback={
          <>
            <div class={styles.event}>
              {sender()}
              <span class={paths() ? undefined : styles.success}>{eventLabel()}</span>
              <Show when={!longPath() && firstPath()}>
                {(path) => (
                  <MiddleTruncate class={styles.path} text={path()} tooltip tabindex={0} />
                )}
              </Show>
              <Show when={remaining() > 0}>
                <BaseButton
                  class={styles.morePaths}
                  aria-expanded={expanded() ? "true" : "false"}
                  onClick={() => setExpanded((value) => !value)}
                >
                  {t("timeline.swarm.morePaths", { count: remaining() })}
                </BaseButton>
              </Show>
            </div>
            <Show when={longPath()}>
              <p class={styles.path} translate="no" data-selectable="true">
                {firstPath()}
              </p>
            </Show>
            <Show when={expanded()}>
              <p class={styles.path} translate="no" data-selectable="true">
                {paths()?.slice(1).join("\n")}
              </p>
            </Show>
            <Show when={message().body}>
              {(body) => (
                <p translate="no" data-selectable="true">
                  {body()}
                </p>
              )}
            </Show>
          </>
        }
      >
        <Match when={user()}>
          <div class={styles.userRow}>
            <div class={styles.userBubble}>
              <span class={styles.userText} translate="no" data-selectable="true">
                {message().body}
              </span>
            </div>
          </div>
          <div class={styles.noteTime}>{timestamp()}</div>
        </Match>
        <Match when={chat()}>
          {(entry) => (
            <>
              <div class={styles.byline}>
                {sender()}
                {timestamp()}
              </div>
              <Show when={entry().body}>
                {(body) => (
                  <p translate="no" data-selectable="true">
                    {body()}
                  </p>
                )}
              </Show>
              <Keyed each={entry().attachments} by={(file) => file.path}>
                {(file) => <Attachment env={props.env} file={file()} hostId={props.hostId} />}
              </Keyed>
            </>
          )}
        </Match>
      </Switch>
    </li>
  );
}

export function SwarmFeed(props: FeedProps) {
  const board = untrack(() => props.board);
  const fadeRef = scrollFadeRef({ observeMutations: true });
  const scrollFrames = createAnimationFrames();
  onCleanup(() => scrollFrames.cancel());
  let feed: HTMLDivElement | undefined;
  let following = true;
  bindObserver(
    () => props.visible && board.messages().length,
    (count) => {
      if (count && following && feed) feed.scrollTop = feed.scrollHeight;
    },
  );
  const empty = createMemo(() => !board.messages().length && !board.failure() && board.online());
  const failure = createMemo(() => (board.online() ? board.failure() : null));
  return (
    <div
      ref={(el) => {
        feed = el;
        fadeRef(el);
      }}
      class={styles.feed}
      data-terminal={!board.active() || undefined}
      role="region"
      aria-label={t("timeline.swarm.board")}
      tabindex={0}
      onScroll={() =>
        scrollFrames.replace(() => {
          if (feed) following = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 24;
        })
      }
    >
      <Show when={empty()}>
        <Show when={board.behind()} fallback={<MessagePane title={t("timeline.swarm.empty")} />}>
          <LoadingPane label={t("timeline.swarm.board")} />
        </Show>
      </Show>
      <Show when={board.messages().length > 0}>
        <ol aria-label={t("timeline.swarm.board")}>
          <Keyed each={board.messages()} by={(item) => String(item.id)}>
            {(message) => <Message {...props} message={message()} />}
          </Keyed>
        </ol>
      </Show>
      <Show when={failure()}>
        {(message) => (
          <Show
            when={board.messages().length > 0}
            fallback={
              <MessagePane error title={message()}>
                <PaneAction onClick={board.retry}>{t("timeline.state.retry")}</PaneAction>
              </MessagePane>
            }
          >
            <ErrorBanner
              class={styles.feedError}
              message={message()}
              action={t("timeline.state.retry")}
              onAction={board.retry}
            />
          </Show>
        )}
      </Show>
    </div>
  );
}
