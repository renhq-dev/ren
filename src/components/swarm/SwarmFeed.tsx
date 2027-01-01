import type { SwarmAttachment, SwarmMessage, SwarmPeer } from "@ren/protocol/ren/swarm";
import File from "@lucide/solid/icons/file";
import { createMemo, Match, Show, Switch, untrack } from "solid-js";
import type { HostId } from "../../lib/daemon/hostRef";
import { formatRelativeTime, formatFullTimestamp } from "../../lib/timeFormat";
import { bindObserver } from "../../lib/interaction/reactive";
import { i18n, t } from "../../lib/i18n/runtime";
import { Keyed, ofKind } from "../../lib/keyed";
import { isImageFilePath } from "../../lib/links";
import { fileOriginFromContentHost } from "../../lib/media/filePreview";
import { createImageFile } from "../../lib/media/imageFile";
import type { createBoard } from "../../lib/swarm/board";
import { PeerLink } from "./PeerLink";
import type { SwarmEnvironment } from "./environment";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { LoadingPane } from "../ui/States";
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
      <Show when={image()} fallback={<File size={16} aria-hidden="true" />}>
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
    <time datetime={message().createdAt} data-tooltip={formatFullTimestamp(message().createdAt)}>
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
  const paths = createMemo(() => {
    const entry = message();
    return entry.kind === "claim" || entry.kind === "release"
      ? i18n().format.list(entry.paths, { type: "unit", style: "short" })
      : null;
  });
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
          <div
            class={styles.event}
            data-tooltip={[message().sender, eventLabel(), paths(), message().body]
              .filter(Boolean)
              .join(" ")}
            data-tooltip-overflow="true"
          >
            {sender()}
            <span class={paths() ? undefined : styles.success}>{eventLabel()}</span>
            <Show when={paths()}>
              {(path) => <MiddleTruncate class={styles.path} text={path()} tooltip />}
            </Show>
            <Show when={message().body}>
              {(body) => (
                <span class={[styles.clip, styles.detail]} translate="no">
                  {body()}
                </span>
              )}
            </Show>
          </div>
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
  let feed!: HTMLDivElement;
  let following = true;
  bindObserver(
    () => props.visible && board.messages().length,
    (count) => {
      if (count && following) feed.scrollTop = feed.scrollHeight;
    },
  );
  const empty = createMemo(() => !board.messages().length && !board.failure() && board.online());
  return (
    <div
      ref={(el) => {
        feed = el;
      }}
      class={styles.feed}
      data-terminal={!board.active() || undefined}
      tabindex={0}
      onScroll={() => {
        following = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 24;
      }}
    >
      <Show when={empty()}>
        <Show when={board.behind()} fallback={t("timeline.swarm.empty")}>
          <LoadingPane label={t("timeline.swarm.board")} />
        </Show>
      </Show>
      <ol aria-label={t("timeline.swarm.board")}>
        <Keyed each={board.messages()} by={(item) => String(item.id)}>
          {(message) => <Message {...props} message={message()} />}
        </Keyed>
      </ol>
      <Show when={board.failure() && board.online()}>
        <div role="alert">
          {board.failure()} <Button onClick={board.retry}>{t("timeline.state.retry")}</Button>
        </div>
      </Show>
    </div>
  );
}
