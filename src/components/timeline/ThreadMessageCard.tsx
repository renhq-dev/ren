import { createMemo, Match, Show, Switch, useContext } from "solid-js";
import type { RenAgent } from "@ren/client";
import { PrimaryHostContext, toHostKey } from "../../lib/daemon/hostRef";
import {
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { Keyed } from "../../lib/keyed";
import { fileBaseName } from "../../lib/links";
import { isLocalVideoUrl, parseLocalVideoQueryPath } from "../../lib/platform/edgeContract";
import { createSenderModel } from "../../lib/threads/senderLookup";
import { parseMessageSegments } from "../../lib/timeline/segments";
import {
  formatThreadMessageText,
  MessageFileReaderContext,
  threadMessageHostId,
  type ThreadMessage,
} from "../../lib/timeline/timeline";
import { t } from "../../lib/i18n/runtime";
import {
  formatThreadMessageVerb,
  threadMessagePreview,
  threadSenderName,
} from "../../lib/timeline/turnCards";
import { ModelIcon } from "../ui/ModelIcon";
import { ThreadLink } from "../ui/ThreadLink";
import { Markdown } from "../ui/Markdown";
import { CodeBlock } from "./CodeBlock";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import { StandaloneImage, StandaloneVideo } from "./TimelineMedia";
import styles from "./TimelineRow.module.css";
import { TurnFooter } from "./TurnFooter";
import { VisualFrame } from "./VisualFrame";

const THREAD_MESSAGE_TONES: Partial<Record<ThreadMessage["event"], string | undefined>> = {
  errored: styles.threadMessageVerbDanger,
  needs_input: styles.threadMessageVerbWarn,
};

function remoteVideoFallbackText(src: string, caption: string): string | null {
  const path = parseLocalVideoQueryPath(src);
  if (!path) return null;
  const label = (caption || fileBaseName(path)).replace(/([\\[\]])/g, "\\$1");
  const encodedPath = path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
  return ["[", label, "](file://", encodedPath, ")"].join("");
}

interface ThreadMessageCardProps extends MessageCardRowProps {
  message: ThreadMessage;
  hostId?: string | null | undefined;
  draftThreadId?: string | null | undefined;
  connected?: boolean | undefined;
  client?: RenDaemonClient | null | undefined;
  threads?: readonly RenAgent[] | undefined;
  catalog: readonly HarnessCatalogEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
}

export function ThreadMessageCard(props: ThreadMessageCardProps) {
  const primaryHostId = useContext(PrimaryHostContext);
  const readerForHost = useContext(MessageFileReaderContext);
  const hostId = createMemo(() =>
    threadMessageHostId(props.message, props.hostId, primaryHostId()),
  );
  const senderKey = createMemo(() => {
    const host = hostId();
    const id = props.message.senderId;
    return host !== undefined && id ? toHostKey(host, id) : null;
  });
  const content = createMemo(() => {
    const host = hostId();
    if (host === undefined) return null;
    if (host === (props.hostId || null)) {
      return { readFile: props.client?.readFile ?? null, connected: props.connected };
    }
    const readFile = readerForHost(host);
    return { readFile, connected: readFile !== null };
  });
  const sender = createMemo(() => {
    const id = senderKey();
    return id ? (props.threads ?? []).find((thread) => thread.id === id) : undefined;
  });
  const senderModel = createSenderModel(
    () => props.client,
    senderKey,
    () => props.threads ?? [],
  );
  const senderName = () => threadSenderName(props.message, sender(), senderModel()?.title);
  const bodyText = createMemo(() => formatThreadMessageText(props.message));
  const segments = createMemo(() =>
    hostId() === undefined ? [] : parseMessageSegments(bodyText()),
  );
  const preview = createMemo(() => threadMessagePreview(bodyText()));
  const expandable = createMemo(() => Boolean(bodyText()));
  const peek = createMemo(() => {
    const id = senderKey();
    return id ? { threadId: id, label: senderName() } : null;
  });
  const verb = () => formatThreadMessageVerb(props.message.event);
  const bodyId = () => `thread-message-body-${props.itemKey.replace(/[^\w-]/g, "_")}`;

  return (
    <div
      class={`${styles.threadMessageBlock} ${props.isTurnStart ? styles.turnStart : ""}`}
      data-timeline-key={props.itemKey}
    >
      <MessageCard
        bodyId={bodyId()}
        bodyHostId={hostId()}
        expandable={expandable()}
        toggleLabel={(open) =>
          open
            ? t("timeline.card.hideMessageFrom", { sender: senderName() })
            : t("timeline.card.showMessageFrom", { sender: senderName() })
        }
        peek={peek()}
        arrival={props.arrival}
        holdPosition={props.holdPosition}
        preview={preview()}
        head={
          <>
            <span class={styles.threadMessageModel} aria-hidden="true">
              <Show
                when={senderModel()}
                fallback={<ModelIcon brand="generic" label={senderName()} size={14} monochrome />}
              >
                {(model) => (
                  <ModelIcon
                    brand={resolveModelBrand(
                      model().model,
                      model().provider,
                      props.parentHarnessByAccountId,
                    )}
                    label={resolveModelIconLabel(
                      props.catalog,
                      model().provider,
                      model().model,
                      props.parentHarnessByAccountId,
                    )}
                    size={14}
                  />
                )}
              </Show>
            </span>
            <Show
              when={senderKey()}
              fallback={
                <span
                  class={styles.threadMessageSender}
                  data-tooltip={senderName()}
                  data-tooltip-overflow="true"
                >
                  {senderName()}
                </span>
              }
            >
              {(id) => (
                <ThreadLink
                  threadId={id()}
                  data-host-id={hostId() ?? ""}
                  label={senderName()}
                  truncate
                  class={styles.threadMessageSenderLink}
                />
              )}
            </Show>
            <span
              class={`${styles.threadMessageVerb} ${THREAD_MESSAGE_TONES[props.message.event] ?? ""}`}
            >
              {verb()}
            </span>
          </>
        }
      >
        <div class={styles.threadMessageSegments}>
          <Show when={hostId() === undefined}>{bodyText()}</Show>
          <Keyed each={segments()} by={(seg) => seg.key}>
            {(seg) => {
              const code = () => {
                const current = seg();
                return current.kind === "code" ? current : null;
              };
              const visual = () => {
                const current = seg();
                return current.kind === "visual" ? current : null;
              };
              const image = () => {
                const current = seg();
                return current.kind === "image" ? current : null;
              };
              const video = () => {
                const current = seg();
                return current.kind === "video" ? current : null;
              };
              const markdown = () => {
                const current = seg();
                return current.kind === "markdown" ? current : null;
              };
              return (
                <Switch>
                  <Match when={visual()}>
                    {(item) => (
                      <VisualFrame
                        title={item().title}
                        path={item().path}
                        hostId={hostId()}
                        draftThreadId={props.draftThreadId ?? null}
                        readFile={content()?.readFile ?? null}
                      />
                    )}
                  </Match>
                  <Match when={code()}>
                    {(item) => <CodeBlock lang={item().lang} code={item().code} />}
                  </Match>
                  <Match when={image()}>
                    {(item) => (
                      <StandaloneImage
                        src={item().src}
                        alt={item().alt}
                        hostId={hostId()}
                        readFile={content()?.readFile ?? null}
                        connected={content()?.connected}
                      />
                    )}
                  </Match>
                  <Match when={video()}>
                    {(item) => {
                      const fallback = createMemo(() =>
                        hostId() && isLocalVideoUrl(item().src)
                          ? remoteVideoFallbackText(item().src, item().caption)
                          : null,
                      );
                      return (
                        <Show
                          when={!hostId() || !isLocalVideoUrl(item().src)}
                          fallback={
                            <Show when={fallback()}>
                              {(text) => (
                                <Markdown
                                  segment
                                  compact
                                  text={text()}
                                  hostId={hostId()}
                                  readFile={content()?.readFile ?? null}
                                  connected={content()?.connected}
                                />
                              )}
                            </Show>
                          }
                        >
                          <StandaloneVideo src={item().src} caption={item().caption} />
                        </Show>
                      );
                    }}
                  </Match>
                  <Match when={markdown()}>
                    {(item) => (
                      <Markdown
                        segment
                        compact
                        listCode={(block) => <CodeBlock lang={block.lang} code={block.code} />}
                        text={item().text}
                        hostId={hostId()}
                        readFile={content()?.readFile ?? null}
                        connected={content()?.connected}
                      />
                    )}
                  </Match>
                </Switch>
              );
            }}
          </Keyed>
        </div>
      </MessageCard>
      <TurnFooter text={bodyText()} align="right" timestamp={props.timestamp} />
    </div>
  );
}
