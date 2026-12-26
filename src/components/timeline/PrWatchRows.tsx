import { createMemo, Show, useContext, type JSX } from "solid-js";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { prWakeCards, type PrWakeCard } from "../../lib/prWatch/prWakeCards";
import { parseWakeMessageId } from "@ren/protocol/ren/pr-watch";
import { prNumberFromUrl } from "../../lib/prWatch/prWatch";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { PrGlyphIcon } from "../ui/PrGlyphIcon";
import { MessageCard } from "./MessageCard";
import { TurnFooter } from "./TurnFooter";
import inlineLink from "../ui/InlineLink.module.css";
import row from "./TimelineRow.module.css";
import styles from "./PrWatchRows.module.css";

function PrSender(props: { number: number; title: string; url: string | null }) {
  const label = () => (props.title ? `#${props.number} ${props.title}` : `#${props.number}`);
  const content = () => (
    <>
      <span class={row.threadMessagePrNumber}>{`#${props.number}`}</span>
      <Show when={props.title}>{` ${props.title}`}</Show>
    </>
  );
  return (
    <Show
      when={props.url}
      fallback={
        <span class={row.threadMessageSender} data-tooltip={label()} data-tooltip-overflow="true">
          {content()}
        </span>
      }
    >
      {(url) => (
        <a
          class={`${row.threadMessageSenderLink} ${row.threadMessagePrLink}`}
          href={url()}
          target="_blank"
          rel="noopener noreferrer"
          data-tooltip={label()}
          data-tooltip-overflow="true"
        >
          <span class={row.threadMessagePrLabel}>{content()}</span>
        </a>
      )}
    </Show>
  );
}

function CardHead(props: {
  card: Pick<PrWakeCard, "glyph" | "number" | "title" | "url" | "verb" | "danger">;
}) {
  return (
    <>
      <span class={row.threadMessageModel} aria-hidden="true">
        <PrGlyphIcon glyph={props.card.glyph} />
      </span>
      <PrSender number={props.card.number} title={props.card.title} url={props.card.url} />
      <span
        class={`${row.threadMessageVerb} ${props.card.danger ? row.threadMessageVerbDanger : ""}`}
      >
        {props.card.verb}
      </span>
    </>
  );
}

function CardBody(props: { card: PrWakeCard }) {
  const body = createMemo(() => props.card.body);
  return (
    <Show when={body()}>
      {(current) => (
        <div class={styles.body}>
          <Show when={current().summary}>
            {(summary) => <p class={styles.summary}>{summary()}</p>}
          </Show>
          <Show when={current().text}>
            {(text) => (
              <p class={styles.text} data-selectable="true">
                <Show when={current().author}>
                  {(author) => <span class={styles.author}>{`${author()}: `}</span>}
                </Show>
                {text()}
              </p>
            )}
          </Show>
          <Show when={current().where}>
            {(where) => <span class={styles.where}>{where()}</span>}
          </Show>
          <Show when={current().links.length > 0}>
            <span class={styles.links}>
              <Keyed each={current().links} by={(link) => link.url}>
                {(link) => (
                  <a
                    class={`${inlineLink.link} ${styles.link}`}
                    href={link().url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {link().label}
                  </a>
                )}
              </Keyed>
            </span>
          </Show>
        </div>
      )}
    </Show>
  );
}

function PrWakeCardView(props: {
  card: PrWakeCard;
  bodyId: string;
  arrival?: ArrivalMotion | null | undefined;
  holdPosition?: ((apply: () => void) => void) | undefined;
  initialOpen?: boolean | undefined;
}) {
  const label = () =>
    props.card.title ? `#${props.card.number} ${props.card.title}` : `#${props.card.number}`;
  return (
    <MessageCard
      bodyId={props.bodyId}
      expandable={props.card.body !== null}
      toggleLabel={(open) =>
        open
          ? t("timeline.prWatch.hideDetails", { pr: label() })
          : t("timeline.prWatch.showDetails", { pr: label() })
      }
      preview={props.card.preview}
      arrival={props.arrival}
      holdPosition={props.holdPosition}
      initialOpen={props.initialOpen}
      head={<CardHead card={props.card} />}
    >
      <CardBody card={props.card} />
    </MessageCard>
  );
}

export function PrWakeCards(props: {
  itemKey: string;
  cards: readonly PrWakeCard[];
  fallback?: JSX.Element | undefined;
  timestamp?: string | undefined;
  isTurnStart?: boolean | undefined;
  searchActive?: boolean | undefined;
  arrival?: ArrivalMotion | null | undefined;
  holdPosition?: ((apply: () => void) => void) | undefined;
  openKeys?: readonly string[] | undefined;
}) {
  const bodyId = (card: PrWakeCard) =>
    `pr-wake-${`${props.itemKey}-${card.key}`.replace(/[^\w-]/g, "_")}`;
  return (
    <div
      class={`${row.threadMessageBlock} ${props.isTurnStart ? row.turnStart : ""}`}
      data-timeline-key={props.itemKey}
      data-search-match={props.searchActive ? "active" : undefined}
    >
      <Show when={props.cards.length > 0} fallback={props.fallback}>
        <Keyed each={props.cards} by={(card) => card.key}>
          {(card) => (
            <PrWakeCardView
              card={card()}
              bodyId={bodyId(card())}
              arrival={props.arrival}
              holdPosition={props.holdPosition}
              initialOpen={props.openKeys?.includes(card().key)}
            />
          )}
        </Keyed>
      </Show>
      <TurnFooter text="" align="right" timestamp={props.timestamp} />
    </div>
  );
}

function fallbackNumber(text: string | undefined, pr: string | undefined): number | null {
  const fromText = /#(\d+)/.exec(text ?? "")?.[1];
  return prNumberFromUrl(pr) ?? (fromText ? Number(fromText) : null);
}

export default function PrTimelineRow(props: {
  item: TimelineItem;
  hostId: string | null | undefined;
  isTurnStart?: boolean | undefined;
  searchActive?: boolean | undefined;
  arrival?: ArrivalMotion | null | undefined;
  holdPosition?: ((apply: () => void) => void) | undefined;
}) {
  const store = useContext(PrWatchContext);
  const cards = createMemo(() => {
    const current = store();
    const wake = current?.wakeFor(props.hostId, props.item.messageId);
    return wake
      ? prWakeCards(wake, (repo, number) => current?.statusFor(props.hostId, repo, number) ?? null)
      : [];
  });
  const fallback = createMemo<PrWakeCard>(() => {
    const watchId = parseWakeMessageId(props.item.messageId)?.watchId;
    const pr = store()?.watchById(props.hostId, watchId)?.prs[0];
    const number = fallbackNumber(props.item.text, pr) ?? 0;
    return {
      key: "fallback",
      repo: "",
      number,
      title: "",
      url: pr ?? "",
      glyph: "open",
      verb: number ? t("timeline.prWatch.updateLower") : t("timeline.prWatch.update"),
      danger: false,
      preview: "",
      body: null,
    };
  });
  return (
    <PrWakeCards
      itemKey={props.item.key}
      cards={cards()}
      timestamp={props.item.timestamp}
      isTurnStart={props.isTurnStart}
      searchActive={props.searchActive}
      arrival={props.arrival}
      holdPosition={props.holdPosition}
      fallback={
        <MessageCard
          bodyId={`pr-wake-${props.item.key.replace(/[^\w-]/g, "_")}`}
          expandable={false}
          toggleLabel={() => ""}
          arrival={props.arrival}
          head={
            <>
              <span class={row.threadMessageModel} aria-hidden="true">
                <PrGlyphIcon glyph="open" />
              </span>
              <Show when={fallback().number > 0}>
                <PrSender number={fallback().number} title="" url={fallback().url || null} />
              </Show>
              <span class={row.threadMessageVerb}>{fallback().verb}</span>
            </>
          }
        />
      }
    />
  );
}

export function QueuedPrWake(props: { messageId: string; hostId: string | null | undefined }) {
  const store = useContext(PrWatchContext);
  const cards = createMemo(() => {
    const current = store();
    const wake = current?.wakeFor(props.hostId, props.messageId);
    return wake
      ? prWakeCards(wake, (repo, number) => current?.statusFor(props.hostId, repo, number) ?? null)
      : [];
  });
  const first = createMemo(() => cards().at(0) ?? null);
  return (
    <span class={styles.queued}>
      <span class={styles.queuedIcon} aria-hidden="true">
        <PrGlyphIcon glyph={first()?.glyph ?? "open"} />
      </span>
      <span class={styles.queuedContent}>
        <Show
          when={first()}
          fallback={<span class={styles.queuedVerb}>{t("timeline.prWatch.update")}</span>}
        >
          {(card) => (
            <>
              <span
                class={styles.queuedTitle}
                data-tooltip={
                  card().title ? `#${card().number} ${card().title}` : `#${card().number}`
                }
                data-tooltip-overflow="true"
              >
                <span class={styles.number}>{`#${card().number}`}</span>
                <Show when={card().title}>{` ${card().title}`}</Show>
              </span>
              <span class={styles.queuedMeta}>
                <span class={card().danger ? styles.queuedDanger : undefined}>{card().verb}</span>
                <Show when={cards().length > 1}>
                  {` ${t("timeline.prWatch.andMore", { count: cards().length - 1 })}`}
                </Show>
              </span>
            </>
          )}
        </Show>
      </span>
    </span>
  );
}
