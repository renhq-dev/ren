import { ownedRef } from "../../lib/ownedRef";
import { createEffect, createMemo, createSignal, Show, useContext } from "solid-js";
import ExternalLink from "@lucide/solid/icons/external-link";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { t } from "../../lib/i18n/runtime";
import { isElementOverflowing } from "../../lib/interaction/tooltip";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed } from "../../lib/keyed";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import type { PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import { PrGlyphIcon } from "../ui/PrGlyphIcon";
import { ErrorBanner } from "../ui/States";
import { StopButton } from "../ui/StopButton";
import styles from "./RightSidebar.module.css";

function rowLabel(row: Pick<PrWatchRow, "number" | "title">): string {
  return row.title ? `#${row.number} ${row.title}` : `#${row.number}`;
}

function confirmLabel(row: PrWatchRow): string {
  const raw = rowLabel(row);
  const short = raw.length > 22 ? `${raw.slice(0, 21).trimEnd()}…` : raw;
  return t("rightSidebar.prWatch.stopConfirm", { label: short });
}

export function PrWatchRowCard(props: {
  row: PrWatchRow;
  ended?: boolean | undefined;
  blocked?: string | undefined;
  armed: boolean;
  stopping: boolean;
  onStop: () => void;
  onBlur?: () => void;
}) {
  const label = () => rowLabel(props.row);
  const ended = () => Boolean(props.ended);
  const confirming = () => !ended() && (props.armed || props.stopping);
  const stopLabel = () =>
    props.stopping
      ? t("rightSidebar.prWatch.stopping", { label: label() })
      : props.armed
        ? confirmLabel(props.row)
        : t("rightSidebar.prWatch.stopWatchingTarget", { label: label() });
  const onStop = createMemo(() => props.onStop);
  const onBlur = createMemo(() => props.onBlur);
  let labelEl: HTMLSpanElement | undefined;
  const [labelOverflows, setLabelOverflows] = createSignal(false);
  const checkOverflow = () => setLabelOverflows(Boolean(labelEl && isElementOverflowing(labelEl)));
  const tooltip = () => (labelOverflows() ? label() : props.row.summary[0] || undefined);
  const tooltipDetail = () => {
    if (labelOverflows()) return props.row.summary.join("\n") || undefined;
    return props.row.summary.slice(1).join("\n") || undefined;
  };
  return (
    <div class={`${styles.bgCard} ${styles.bgPrCard}`} data-pr-watch-row={props.row.key}>
      <a
        ref={ownedRef<HTMLAnchorElement>((el) => {
          el.addEventListener("pointerover", checkOverflow);
          el.addEventListener("focusin", checkOverflow);
          return () => {
            el.removeEventListener("pointerover", checkOverflow);
            el.removeEventListener("focusin", checkOverflow);
          };
        })}
        class={styles.bgPrLink}
        href={props.row.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t("rightSidebar.prWatch.openOnGitHub", { label: label() })}
        data-tooltip={tooltip()}
        data-tooltip-detail={tooltipDetail()}
      />
      <span class={styles.bgIcon} aria-hidden="true">
        <PrGlyphIcon glyph={props.row.glyph} />
      </span>
      <div class={styles.bgTop}>
        <span
          ref={(el) => {
            labelEl = el;
          }}
          class={styles.bgLabel}
        >
          <span class={styles.bgPrNumber}>{`#${props.row.number}`}</span>
          <Show when={props.row.title}>{` ${props.row.title}`}</Show>
        </span>
        <ExternalLink
          size={13}
          strokeWidth={1.85}
          class={`${styles.navArrow} ${styles.bgPrArrow}`}
          aria-hidden="true"
        />
        <StopButton
          class={`${styles.bgStop} ${styles.bgPrStop} ${confirming() ? styles.bgStopArmed : ""}`}
          data-arm={props.row.key}
          disabled={ended()}
          aria-disabled={props.blocked ? "true" : undefined}
          armed={!ended() && props.armed}
          stopping={!ended() && props.stopping}
          aria-label={stopLabel()}
          data-tooltip={
            ended()
              ? undefined
              : (props.blocked ??
                (confirming() ? undefined : t("rightSidebar.prWatch.stopWatching")))
          }
          onClick={() => {
            if (!ended()) onStop()();
          }}
          onBlur={() => onBlur()?.()}
        />
      </div>
      <div class={styles.bgMeta}>
        <span
          class={`${styles.bgDetail} ${!ended() && props.row.danger ? styles.bgDetailDanger : ""}`}
        >
          {ended() ? t("rightSidebar.subagents.completed") : props.row.word}
        </span>
      </div>
    </div>
  );
}

function ThreadRows(props: {
  threadKey: string;
  rows: readonly PrWatchRow[];
  endedKeys?: ReadonlySet<string> | undefined;
}) {
  const store = useContext(PrWatchContext);
  const threadKey = createMemo(() => props.threadKey);
  const host = createMemo(() => hostIdFromKey(threadKey()));
  const blocked = useBlockedAction(host, () => store()?.available(host()));
  const rows = createMemo(() => props.rows);
  const isEnded = (key: string) => Boolean(props.endedKeys?.has(key));
  const pending = new Set<string>();
  const [stopping, setStopping] = createSignal(new Set(pending));
  const [errorNumber, setErrorNumber] = createSignal<number | null>(null);
  const error = createMemo(() => {
    const number = errorNumber();
    return number !== null
      ? t("rightSidebar.prWatch.stopFailed", { number: String(number) })
      : null;
  });

  const stop = async (row: PrWatchRow) => {
    const current = store();
    if (!current || blocked() || isEnded(row.key) || pending.has(row.key)) return;
    setErrorNumber(null);
    pending.add(row.key);
    setStopping(new Set(pending));
    try {
      await current.stop(host(), row.watchId, row.pr);
    } catch {
      setErrorNumber(row.number);
    } finally {
      pending.delete(row.key);
      setStopping(new Set(pending));
    }
  };

  const confirm = createArmConfirm({
    onConfirm: (key) => {
      if (isEnded(key)) return;
      const row = rows().find((entry) => entry.key === key);
      if (row) void stop(row);
    },
  });

  createEffect(
    () => {
      const key = confirm.armedKey();
      return key && (blocked() || isEnded(key) || !rows().some((row) => row.key === key));
    },
    (missing) => {
      if (missing) confirm.disarm();
    },
  );

  return (
    <>
      <ErrorBanner class={styles.notice} message={error()} onDismiss={() => setErrorNumber(null)} />
      <Keyed each={props.rows} by={(row) => row.key}>
        {(row) => (
          <PrWatchRowCard
            row={row()}
            blocked={blocked()}
            ended={isEnded(row().key)}
            armed={confirm.isArmed(row().key)}
            stopping={stopping().has(row().key)}
            onStop={() => {
              if (!isEnded(row().key)) confirm.press(row().key);
            }}
            onBlur={() => confirm.blur()}
          />
        )}
      </Keyed>
    </>
  );
}

export default function PrWatchBackgroundRows(props: {
  threadKey: string;
  rows: readonly PrWatchRow[];
  endedKeys?: ReadonlySet<string> | undefined;
}) {
  return (
    <Show when={props.threadKey} keyed>
      {(threadKey) => (
        <ThreadRows threadKey={threadKey} rows={props.rows} endedKeys={props.endedKeys} />
      )}
    </Show>
  );
}
