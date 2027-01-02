import { HostRuntimeContext } from "../../lib/hostRuntime";
import { createMemo, Show, useContext } from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import { crossHostLabel, senderOrigin, toHostKey } from "../../lib/daemon/hostRef";
import {
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import type { RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import { Keyed } from "../../lib/keyed";
import { createSenderModel } from "../../lib/threads/senderLookup";
import { parseMessageSegments } from "../../lib/timeline/segments";
import { formatThreadMessageText, type ThreadMessage } from "../../lib/timeline/timeline";
import { t } from "../../lib/i18n/runtime";
import {
  formatThreadMessageVerb,
  threadMessagePreview,
  threadSenderName,
} from "../../lib/timeline/turnCards";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import { HostTag, ThreadLink } from "../shared/EntityTags";
import { ModelIcon } from "../shared/BrandIcons";
import styles from "./TimelineRow.module.css";
import { TurnFooter } from "./TurnFooter";
import { MessageSegmentView } from "./MessageSegmentView";

const THREAD_MESSAGE_TONES: Partial<Record<ThreadMessage["event"], string | undefined>> = {
  errored: styles.threadMessageVerbDanger,
  needs_input: styles.threadMessageVerbWarn,
};

interface ThreadMessageCardProps extends MessageCardRowProps {
  message: ThreadMessage;
  hostId?: string | null | undefined;
  draftThreadId?: string | null | undefined;
  connected?: boolean | undefined;
  client?: RoutedRenDaemonClient | null | undefined;
  threads?: readonly Thread[] | undefined;
  catalog: readonly HarnessCatalogEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  searchActive?: boolean | undefined;
}

export function ThreadMessageCard(props: ThreadMessageCardProps) {
  const hostLabelFor = useContext(HostRuntimeContext).hostLabel;
  const primaryHostId = useContext(HostRuntimeContext).primaryHostId;
  const readerForHost = useContext(HostRuntimeContext).fileReader;
  const hostId = createMemo(() => senderOrigin(props.message, props.hostId, primaryHostId()));
  const receiverKey = createMemo(() => toHostKey(props.hostId, "recipient"));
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
      data-search-match={props.searchActive ? "active" : undefined}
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
        timestamp={props.timestamp}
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
                  <bdi>{senderName()}</bdi>
                </span>
              }
            >
              {(id) => (
                <>
                  <ThreadLink
                    threadId={id()}
                    hostId={hostId()}
                    label={senderName()}
                    truncate
                    class={styles.threadMessageSenderLink}
                  />
                  <HostTag
                    size="compact"
                    hostId={hostId()}
                    label={crossHostLabel(id(), receiverKey(), hostLabelFor)}
                  />
                </>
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
            {(seg) => (
              <MessageSegmentView
                segment={seg()}
                hostId={hostId()}
                cwd={sender()?.cwd}
                draftThreadId={props.draftThreadId}
                readFile={content()?.readFile ?? null}
                connected={content()?.connected}
                compact
              />
            )}
          </Keyed>
        </div>
      </MessageCard>
      <Show when={bodyText().trim()}>
        <TurnFooter text={bodyText()} align="right" />
      </Show>
    </div>
  );
}
