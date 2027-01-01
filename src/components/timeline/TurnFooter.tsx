import { createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import RotateCcw from "@lucide/solid/icons/rotate-ccw";
import Split from "@lucide/solid/icons/split";
import X from "@lucide/solid/icons/x";
import { createDelayedPending } from "../../lib/pending";
import { t } from "../../lib/i18n/runtime";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { createSharedClock } from "../../lib/platform/clock";
import { forkDetail, formatThreadActionError } from "../../lib/threads/threadActions";
import { formatDuration, formatFullTimestamp, formatRelativeTime } from "../../lib/timeFormat";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import styles from "./TurnFooter.module.css";

const useTurnFooterClock = createSharedClock(30_000);

interface TurnFooterProps {
  text: string;
  align?: "left" | "right";
  timestamp?: string | undefined;
  durationMs?: number | undefined;
  onRewind?: (() => void) | undefined;
  rewindBlocked?: string | null | undefined;
  reserveRewind?: boolean;
  onFork?: (() => Promise<void>) | undefined;
  forkDetail?: string | undefined;
  forkBlocked?: string | null | undefined;
  reserveFork?: boolean;
  arrive?: boolean;
  fork?: ForkRun;
}

export function createForkRun() {
  const [forking, setForking] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const run = async (fork: () => Promise<void>) => {
    if (forking()) return;
    setForking(true);
    setError(null);
    try {
      await fork();
    } catch (err) {
      if (!disposed) setError(formatThreadActionError("fork", err));
    } finally {
      if (!disposed) setForking(false);
    }
  };

  return { forking, error, setError, run };
}

type ForkRun = ReturnType<typeof createForkRun>;

function ForkButton(props: {
  detail?: string | undefined;
  blocked?: string | null | undefined;
  run: ForkRun;
  onFork: () => Promise<void>;
  ref?: ((el: HTMLButtonElement) => void) | undefined;
}) {
  const description = createMemo(() => props.blocked || props.detail || forkDetail("turn"));
  const forkSlow = createDelayedPending(() => props.run.forking());

  return (
    <Button
      ref={props.ref}
      icon
      size="xs"
      class={styles.action}
      disabled={Boolean(props.blocked) || props.run.forking()}
      pending={forkSlow()}
      aria-label={t("timeline.footer.forkFromHere")}
      aria-description={description()}
      data-tooltip={t("timeline.footer.forkFromHere")}
      data-tooltip-detail={description()}
      data-tooltip-tone={props.blocked ? "warn" : undefined}
      onClick={() => void props.run.run(props.onFork)}
    >
      <Split size={14} strokeWidth={1.85} />
    </Button>
  );
}

export function TurnFooterReserve() {
  return <div class={styles.reserve} aria-hidden="true" />;
}

export function TurnFooter(props: TurnFooterProps) {
  let footerEl: HTMLDivElement | undefined;
  let forkBtnEl: HTMLButtonElement | undefined;
  const [arriving, setArriving] = createSignal(untrack(() => Boolean(props.arrive)));
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setArriving(false);
  };
  const nowTick = useTurnFooterClock();
  const fork = untrack(() => props.fork) ?? createForkRun();
  const meta = createMemo(() => {
    const rel = formatRelativeTime(props.timestamp, nowTick());
    const dur = formatDuration(props.durationMs);
    if (rel && dur) return t("timeline.footer.metaPair", { relative: rel, duration: dur });
    return rel || dur;
  });

  const dismissForkError = (trigger: HTMLButtonElement) => {
    const owned = trigger === document.activeElement;
    fork.setError(null);
    if (!owned) return;
    queueMicrotask(() => {
      if (!isFocusLost(trigger)) return;
      const scope = footerEl;
      const fallback = scope ? focusablesInScope(scope) : [];
      focusFirstAvailable([forkBtnEl, ...fallback], { reveal: true });
    });
  };

  const renderCopyBtn = () => (
    <Show when={props.text.trim().length > 0}>
      <CopyButton text={props.text} label={t("timeline.footer.copyMessage")} />
    </Show>
  );

  const renderForkBtn = () => (
    <Show
      when={props.onFork}
      fallback={
        <Show when={props.reserveFork}>
          <span class={styles.actionReserve} aria-hidden="true" />
        </Show>
      }
    >
      {(onFork) => (
        <ForkButton
          ref={(el) => {
            forkBtnEl = el;
          }}
          detail={props.forkDetail}
          blocked={props.forkBlocked}
          run={fork}
          onFork={() => onFork()()}
        />
      )}
    </Show>
  );

  const renderMeta = () => (
    <Show
      when={fork.error()}
      fallback={
        <Show when={meta()}>
          {(text) => (
            <span class={styles.meta} data-tooltip={formatFullTimestamp(props.timestamp)}>
              {text()}
            </span>
          )}
        </Show>
      }
    >
      {(message) => (
        <>
          <span
            class={styles.error}
            role="alert"
            data-tooltip={message()}
            data-tooltip-overflow="true"
          >
            {message()}
          </span>
          <Button
            icon
            size="xs"
            class={styles.action}
            aria-label={t("timeline.footer.dismiss")}
            data-tooltip={t("timeline.footer.dismiss")}
            onClick={(e) => dismissForkError(e.currentTarget)}
          >
            <X size={14} strokeWidth={1.85} />
          </Button>
        </>
      )}
    </Show>
  );

  return (
    <div
      ref={(el) => {
        footerEl = el;
      }}
      class={`${styles.footer} ${props.align === "right" ? styles.right : ""}`}
      data-arrive={arriving() ? "" : undefined}
      onAnimationEnd={settle}
      onAnimationCancel={settle}
    >
      <Show
        when={props.align === "right"}
        fallback={
          <>
            {renderCopyBtn()}
            {renderForkBtn()}
            {renderMeta()}
          </>
        }
      >
        {renderMeta()}
        <Show
          when={props.onRewind}
          fallback={
            <Show when={props.reserveRewind}>
              <span class={styles.actionReserve} aria-hidden="true" />
            </Show>
          }
        >
          {(onRewind) => (
            <Button
              icon
              size="xs"
              class={styles.action}
              disabled={Boolean(props.rewindBlocked)}
              aria-label={t("timeline.footer.rewindToHere")}
              aria-description={props.rewindBlocked || undefined}
              data-tooltip={props.rewindBlocked || t("timeline.footer.rewindToHere")}
              onClick={() => onRewind()()}
            >
              <RotateCcw size={14} strokeWidth={1.85} />
            </Button>
          )}
        </Show>
        {renderForkBtn()}
        {renderCopyBtn()}
      </Show>
    </div>
  );
}
