import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import { createMemo, createSignal, Show, useContext } from "solid-js";
import ExternalLink from "@lucide/solid/icons/external-link";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { t } from "../../lib/i18n/runtime";
import { createRowTooltip } from "../../lib/threads/rightSidebarView";
import { truncateText } from "../../lib/timeFormat";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed } from "../../lib/keyed";
import type { PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import { PrGlyphIcon } from "../shared/EntityTags";
import { ErrorBanner } from "../ui/Notice";
import { StopButton } from "../ui/StopButton";
import styles from "./RightSidebar.module.css";

function rowLabel(row: Pick<PrWatchRow, "number" | "title">): string {
  return row.title ? `#${row.number} ${row.title}` : `#${row.number}`;
}

function confirmLabel(raw: string): string {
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
  const key = createMemo(() => props.row.key);
  const renderNumber = () => <span class={styles.bgPrNumber}>{`#${props.row.number}`}</span>;
  const label = createMemo(() => rowLabel(props.row));
  const ended = createMemo(() => Boolean(props.ended));
  const armed = createMemo(() => !ended() && props.armed);
  const stopping = createMemo(() => !ended() && props.stopping);
  const confirming = () => armed() || stopping();
  const stopLabel = createMemo(() =>
    props.stopping
      ? t("rightSidebar.prWatch.stopping", { label: label() })
      : props.armed
        ? confirmLabel(label())
        : t("rightSidebar.prWatch.stopWatchingTarget", { label: label() }),
  );
  const onStop = createMemo(() => props.onStop);
  const onBlur = createMemo(() => props.onBlur);
  let labelEl: HTMLSpanElement | undefined;
  const rules = createMemo(() => {
    if (ended()) return undefined;
    const lines = props.row.summary;
    const first = lines[0];
    if (!first) return undefined;
    const last = lines.at(-1);
    const shown = lines.length > 1 && last ? [first, last] : [first];
    return shown.map((line) => truncateText(line, 80)).join("\n");
  });
  const tooltip = createRowTooltip(
    () => [labelEl],
    (clipped) => ({
      text: clipped
        ? truncateText(label(), 120)
        : ended()
          ? undefined
          : t("rightSidebar.prWatch.openTooltip"),
      detail: rules(),
    }),
  );
  return (
    <div class={`${styles.bgCard} ${styles.bgPrCard}`} data-pr-watch-row={props.row.key}>
      <a
        ref={tooltip.ref}
        data-tooltip-no-warm="true"
        data-tooltip={tooltip.content().text}
        data-tooltip-detail={tooltip.content().detail}
        class={styles.bgPrLink}
        href={props.row.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t("rightSidebar.prWatch.openOnGitHub", { label: label() })}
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
          <Show when={props.row.title} fallback={renderNumber()}>
            {props.row.title}
          </Show>
        </span>
        <StopButton
          class={`${styles.bgStop} ${styles.bgPrStop} ${confirming() ? styles.bgStopArmed : ""}`}
          data-arm={key()}
          disabled={ended()}
          aria-disabled={props.blocked ? "true" : undefined}
          armed={armed()}
          stopping={stopping()}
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
        <Show when={props.row.title}>{renderNumber()}</Show>
        <span
          class={`${styles.bgDetail} ${!ended() && props.row.danger ? styles.bgDetailDanger : ""}`}
        >
          {ended() ? t("rightSidebar.subagents.completed") : props.row.word}
        </span>
        <ExternalLink
          size={13}
          strokeWidth={1.85}
          class={`${styles.navArrow} ${styles.bgPrArrow}`}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

function ThreadRows(props: {
  threadKey: string;
  rows: readonly PrWatchRow[];
  endedKeys?: ReadonlySet<string> | undefined;
}) {
  const store = useContext(PluginFeaturesContext).prWatch;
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

  const findStop = (key: string) =>
    isEnded(key) ? undefined : rows().find((row) => row.key === key);
  const confirm = createArmConfirm({
    isValid: (key) => !blocked() && Boolean(findStop(key)),
    onConfirm: (key) => {
      const row = findStop(key);
      if (row) void stop(row);
    },
  });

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
