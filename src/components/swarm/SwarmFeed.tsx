import type { SwarmAttachment, SwarmMessage } from "@ren/protocol/ren/swarm";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import File from "@lucide/solid/icons/file";
import { createMemo, Match, Show, Switch, untrack } from "solid-js";
import type { HostId } from "../../lib/daemon/hostRef";
import { localDateFormat } from "../../lib/dateFormat";
import { bindObserver } from "../../lib/interaction/reactive";
import { i18n, t } from "../../lib/i18n/runtime";
import { Keyed, ofKind } from "../../lib/keyed";
import { isImageFilePath } from "../../lib/links";
import { fileOriginFromContentHost } from "../../lib/media/filePreview";
import { createImageFile } from "../../lib/media/imageFile";
import type { createBoard } from "../../lib/swarm/board";
import type { createSwarmGit } from "../../lib/swarm/swarmGit";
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
  openGit: ReturnType<typeof createSwarmGit>["open"];
}

function Message(props: FeedProps & { message: SwarmMessage }) {
  const message = createMemo(() => props.message);
  const commit = createMemo(() => ofKind(message(), "commit"));
  const chat = createMemo(() => ofKind(message(), "chat"));
  const user = createMemo(() => message().kind === "user");
  const time = createMemo(() =>
    localDateFormat({ hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(
      Date.parse(message().createdAt),
    ),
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
            <span class={paths() ? styles.clip : styles.success} translate="no">
              {message().sender}
            </span>
            <span>{eventLabel()}</span>
            <Show when={paths()}>
              {(path) => <MiddleTruncate class={styles.path} text={path()} tooltip />}
            </Show>
            <span class={styles.clip} translate="no">
              {message().body}
            </span>
            <time datetime={message().createdAt}>{time()}</time>
          </div>
        }
      >
        <Match when={commit()}>
          {(entry) => (
            <BaseButton
              class={styles.commit}
              data-host-id={props.hostId ?? ""}
              disabled={!props.board.online()}
              onClick={(event) => props.openGit("commits", event.currentTarget, entry().sha)}
            >
              <code>{entry().shortSha}</code>
              <span
                class={[styles.grow, styles.clip]}
                translate="no"
                data-tooltip={entry().subject}
                data-tooltip-overflow="true"
              >
                {entry().subject}
              </span>
              <span class={styles.clip} translate="no">
                {entry().sender}
              </span>
              <time datetime={entry().createdAt}>{time()}</time>
              <ArrowUpRight size={14} aria-hidden="true" />
            </BaseButton>
          )}
        </Match>
        <Match when={chat() || user()}>
          <div class={user() ? styles.bubble : undefined}>
            <div class={styles.byline}>
              <span class={styles.clip} translate="no">
                {user() ? t("timeline.swarm.you") : message().sender}
              </span>
              <time datetime={message().createdAt}>{time()}</time>
            </div>
            <Show when={message().body}>
              {(body) => (
                <p translate="no" data-selectable="true">
                  {body()}
                </p>
              )}
            </Show>
            <Keyed each={chat()?.attachments ?? []} by={(file) => file.path}>
              {(file) => <Attachment env={props.env} file={file()} hostId={props.hostId} />}
            </Keyed>
          </div>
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
