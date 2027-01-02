import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { optionalContentHostAttr, type HostId } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import {
  hasCardSelection,
  shouldToggleThreadMessageButton,
  shouldToggleThreadMessageCard,
  type CardClickPoint,
} from "../../lib/timeline/turnCards";
import { createSharedClock } from "../../lib/platform/clock";
import { formatFullTimestamp, formatRelativeTime } from "../../lib/timeFormat";
import { BaseButton } from "../ui/BaseButton";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import styles from "./TimelineRow.module.css";

const useMessageCardClock = createSharedClock(30_000);

export function createArrival(motion: ArrivalMotion | null | undefined) {
  const [arriving, setArriving] = createSignal(motion ?? null);
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setArriving(null);
  };
  return { motion: () => arriving() ?? undefined, settle };
}

const BODY_CLICK_DELAY_MS = 240;

interface MessageCardPeek {
  threadId: string;
  label: string;
}

export interface MessageCardMotion {
  arrival?: ArrivalMotion | null | undefined;
  holdPosition?: ((apply: () => void) => void) | undefined;
}

export interface MessageCardRowProps extends MessageCardMotion {
  itemKey: string;
  timestamp?: string | undefined;
  isTurnStart?: boolean | undefined;
}

interface MessageCardProps extends MessageCardMotion {
  bodyId: string;
  bodyHostId?: HostId | null | undefined;
  expandable: boolean;
  toggleLabel: (open: boolean) => string;
  head: JSX.Element;
  subhead?: JSX.Element;
  persistentPreview?: boolean;
  preview?: string | null | undefined;
  inlineAction?: JSX.Element | undefined;
  inlineNote?: JSX.Element | undefined;
  timestamp?: string | undefined;
  duration?: string | null | undefined;
  peek?: MessageCardPeek | null | undefined;
  initialOpen?: boolean | undefined;
  children?: JSX.Element | undefined;
}

export function MessageCard(props: MessageCardProps) {
  const [open, setOpen] = createSignal(untrack(() => props.initialOpen ?? false));
  const arrival = createArrival(untrack(() => props.arrival));
  const expandable = createMemo(() => props.expandable);
  const holdPosition = createMemo(() => props.holdPosition);
  const nowTick = useMessageCardClock();
  const relativeTime = createMemo(() =>
    props.timestamp ? formatRelativeTime(props.timestamp, nowTick()) : null,
  );
  const timeLabel = createMemo(() => {
    const rel = relativeTime();
    const dur = props.duration;
    if (rel && dur) return t("timeline.footer.metaPair", { relative: rel, duration: dur });
    return rel || dur || null;
  });
  const fullTime = createMemo(() =>
    props.timestamp ? formatFullTimestamp(props.timestamp) : null,
  );
  const showPreview = () => Boolean((props.persistentPreview || !open()) && props.preview);
  let cardEl: HTMLDivElement | undefined;
  let pressStart: CardClickPoint | null = null;
  let pendingToggle: number | null = null;
  const cancelPendingToggle = () => {
    if (pendingToggle !== null) {
      window.clearTimeout(pendingToggle);
      pendingToggle = null;
    }
  };
  onCleanup(cancelPendingToggle);
  const toggle = () => {
    cancelPendingToggle();
    const apply = () => setOpen((value) => !value);
    const hold = holdPosition();
    if (hold) hold(apply);
    else apply();
  };
  return (
    <div
      ref={(el) => {
        cardEl = el;
      }}
      class={styles.threadMessageCard}
      data-expandable={expandable() ? "true" : undefined}
      data-persistent={props.persistentPreview || undefined}
      data-open={open() ? "true" : undefined}
      data-arrive={arrival.motion()}
      onPointerDown={(e) => {
        cancelPendingToggle();
        pressStart =
          expandable() && e.button === 0
            ? { x: e.clientX, y: e.clientY, pointerType: e.pointerType }
            : null;
      }}
      onPointerCancel={() => {
        pressStart = null;
      }}
      onClick={(e) => {
        const start = pressStart;
        pressStart = null;
        if (
          !shouldToggleThreadMessageCard({
            expandable: expandable(),
            event: e,
            pressStart: start,
            toggleSelector: `.${styles.threadMessageToggle}`,
            cardEl,
            selection: window.getSelection(),
          })
        ) {
          return;
        }
        if (start?.pointerType === "touch") {
          toggle();
          return;
        }
        cancelPendingToggle();
        pendingToggle = window.setTimeout(() => {
          pendingToggle = null;
          if (!open() || hasCardSelection(window.getSelection(), cardEl)) return;
          toggle();
        }, BODY_CLICK_DELAY_MS);
      }}
      onAnimationEnd={arrival.settle}
      onAnimationCancel={arrival.settle}
    >
      <Show when={expandable() || props.peek}>
        <div class={styles.threadMessageToggleWrap}>
          <Switch>
            <Match when={expandable()}>
              <BaseButton
                class={styles.threadMessageToggle}
                aria-expanded={open() ? "true" : "false"}
                aria-controls={props.bodyId}
                aria-label={props.toggleLabel(open())}
                onClick={(e) => {
                  const start = pressStart;
                  pressStart = null;
                  if (
                    shouldToggleThreadMessageButton({
                      event: e,
                      pressStart: start,
                      cardEl,
                      selection: window.getSelection(),
                    })
                  ) {
                    toggle();
                  }
                }}
              />
            </Match>
            <Match when={props.peek}>
              {(peek) => (
                <BaseButton
                  class={styles.threadMessageToggle}
                  data-thread-key=""
                  data-thread-id={peek().threadId}
                  data-thread-card=""
                  data-host-id={optionalContentHostAttr(props.bodyHostId)}
                  aria-label={t("timeline.card.peekTarget", { label: peek().label })}
                  data-tooltip={t("timeline.card.peek")}
                />
              )}
            </Match>
          </Switch>
        </div>
      </Show>
      <div class={styles.threadMessageSummary}>
        <div class={styles.threadMessageMain}>
          <div class={styles.threadMessageHead}>
            {props.head}
            <Show when={timeLabel() || expandable()}>
              <span class={styles.threadMessageHeadEnd}>
                <Show when={timeLabel()}>
                  {(text) => (
                    <Show
                      when={fullTime()}
                      fallback={<span class={styles.threadMessageTime}>{text()}</span>}
                    >
                      {(full) => (
                        <time
                          class={styles.threadMessageTime}
                          datetime={props.timestamp}
                          tabindex={0}
                          data-tooltip={full()}
                        >
                          {text()}
                        </time>
                      )}
                    </Show>
                  )}
                </Show>
                <Show when={expandable()}>
                  <DisclosureChevron down open={open()} class={styles.threadMessageChevron} />
                </Show>
              </span>
            </Show>
          </div>
          {props.subhead}
          <Show when={showPreview() || props.inlineAction}>
            <div class={styles.threadMessagePreviewRow}>
              <Show when={showPreview()}>
                <div class={styles.threadMessagePreview}>{props.preview}</div>
              </Show>
              <Show when={props.inlineAction}>
                {(action) => <div class={styles.threadMessageInlineAction}>{action()}</div>}
              </Show>
            </div>
          </Show>
          {props.inlineNote}
        </div>
      </div>
      <Disclosure open={open() && expandable()} class={styles.threadMessageDisclosure}>
        <div
          class={styles.threadMessageBody}
          id={props.bodyId}
          data-host-id={optionalContentHostAttr(props.bodyHostId)}
        >
          {props.children}
        </div>
      </Disclosure>
    </div>
  );
}
