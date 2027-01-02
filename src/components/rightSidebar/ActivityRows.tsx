import type { OpenHeartbeat } from "../../lib/threads/heartbeatDialog";
import { createMemo, createSignal, dynamicComponent, Show } from "solid-js";
import type { ThreadBackgroundWorkItem } from "../../lib/daemon/domain";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Network from "@lucide/solid/icons/network";
import ListTree from "@lucide/solid/icons/list-tree";
import Activity from "@lucide/solid/icons/activity";
import BellOff from "@lucide/solid/icons/bell-off";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Clock from "@lucide/solid/icons/clock";
import Terminal from "@lucide/solid/icons/terminal";
import { useBootGate } from "../../lib/bootBarrier";
import { useActivityFreeze, useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { hostIdFromKey, type HostId } from "../../lib/daemon/hostRef";
import { conciseTooltip, createRowTooltip } from "../../lib/threads/rightSidebarView";
import {
  activeHarnessSubagentLabel,
  backgroundWorkIconKind,
  formatBgWorkAge,
  formatBgWorkDetail,
  formatBgWorkLabel,
  formatHeartbeatCountdown,
  heartbeatScheduleId,
  formatStopConfirmLabel,
  harnessSubagentKind,
  stopConfirmKey,
} from "../../lib/threads/activeWork";
import { getDescribeRepeats, loadDescribeRepeats } from "../../lib/settings/scheduleCronLazy";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { bindObserver, snapSelection } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { createInterval } from "../../lib/platform/clock";
import { formatFullTimestamp, truncateText } from "../../lib/timeFormat";
import { Keyed } from "../../lib/keyed";
import type { HarnessSubagentInfo } from "../../lib/daemon/daemon";
import {
  formatCompactSubagentModelLabel,
  formatHarnessSubagentModelLabel,
} from "../../lib/threads/harnessSubagents";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import {
  activeStatusLabel,
  threadDisplayName,
  THREAD_STATUS_INK,
  type ThreadInk,
  type ThreadStatusKind,
} from "../../lib/daemon/threads";
import { HostTag, RunHostTag, SubagentStatusIcon } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import rows from "../ui/MenuRows.module.css";
import { StateGlyph } from "../shared/StateGlyph";
import { ErrorBanner } from "../ui/Notice";
import { StopButton } from "../ui/StopButton";
import styles from "./RightSidebar.module.css";

export const ACTIVITY_ROW_SELECTOR = `.${styles.navRow}:not(:disabled, [aria-disabled="true"]), [data-waiting-menu] .${styles.bgCard}:has(:enabled, a[href])`;

type RowRole = "menuitem" | undefined;

const INK_CLASSES: Record<ThreadInk, string> = {
  primary: styles.navRowStrong ?? "",
  secondary: styles.navRowSecondary ?? "",
  muted: styles.navRowMuted ?? "",
  danger: styles.navRowDanger ?? "",
};

const META_CLASSES: Partial<Record<ThreadStatusKind, string>> = {
  needs_input: styles.navMetaWarn ?? "",
  failed: styles.navMetaDanger ?? "",
};

const inkClass = (kind: ThreadStatusKind) => INK_CLASSES[THREAD_STATUS_INK[kind]];

interface ThreadRowProps {
  node: SidebarNode;
  quiet?: boolean;
  disabled?: boolean | undefined;
  hostLabel?: string | null;
  age?: string | null | undefined;
  settled?: boolean;
  depth?: number;
  active?: boolean;
  role?: RowRole;
  onPick?: (e: MouseEvent) => void;
  onDirectSelect?: ((threadId: string, handOff?: boolean) => void) | undefined;
  onPeek?: ((threadId: string) => void) | undefined;
}

function treeDepth(depth = 0) {
  return depth > 0 ? Math.min(depth, 3) : undefined;
}

export function ThreadRow(props: ThreadRowProps) {
  let rowEl: HTMLButtonElement | undefined;
  const pick = createMemo(() => props.onPick);
  const directSelect = createMemo(() => props.onDirectSelect);
  const peek = createMemo(() => props.onPeek);
  const threadId = createMemo(() => props.node.thread.id);
  const status = createMemo(() => props.node.effectiveStatus);
  const active = createMemo(() => props.active);
  const disabled = createMemo(() => props.disabled);
  const quiet = createMemo(() => props.quiet);
  const settled = createMemo(() => props.settled);
  const label = createMemo(() => threadDisplayName(props.node.thread));
  const ink = createMemo(() => inkClass(status()));
  const offline = useActivityFreeze(() => hostIdFromKey(threadId()));
  const paused = createMemo(() => status() === "working" && offline());
  const age = createMemo<string | null | undefined>((previous) =>
    offline() && previous ? previous : props.age,
  );
  bindObserver(
    () => (active() ? 1 : 0),
    () => snapSelection(rowEl),
    { defer: true },
  );
  return (
    <BaseButton
      ref={(el) => {
        rowEl = el;
      }}
      role={props.role}
      disabled={disabled()}
      class={`${styles.navRow} ${ink()} ${active() ? styles.navRowActive : ""} ${props.hostLabel ? styles.navRowHost : ""}`}
      data-tree-depth={treeDepth(props.depth)}
      aria-current={active() ? "page" : undefined}
      data-settled={settled() ? "true" : undefined}
      data-tooltip={label()}
      data-tooltip-detail={quiet() ? t("rightSidebar.activity.noUpdatesDetail") : undefined}
      data-tooltip-overflow={quiet() ? undefined : "true"}
      data-thread-key=""
      data-thread-id={disabled() || active() || directSelect() ? undefined : threadId()}
      onClick={(e) => {
        if (disabled()) return;
        const select = directSelect();
        if (select) {
          if (!active()) {
            const onPeek = peek();
            if (e.altKey && onPeek) onPeek(threadId());
            else select(threadId(), e.currentTarget === document.activeElement);
          }
        }
        pick()?.(e);
      }}
    >
      <span class={rows.rowLeft}>
        <StateGlyph
          kind={paused() ? "idle" : status()}
          model={props.node.thread.model}
          harness={props.node.thread.provider}
        />
        <bdi class={`${rows.rowLabel} ${styles.navLabel}`}>{label()}</bdi>
        <Show when={quiet()}>
          <span
            class={styles.navQuiet}
            role="img"
            aria-label={t("rightSidebar.activity.noUpdates")}
          >
            <BellOff size={14} strokeWidth={1.85} aria-hidden="true" />
          </span>
        </Show>
      </span>
      <span class={`${rows.rowMeta} ${styles.threadMeta}`}>
        <Show
          when={!settled()}
          fallback={<span class={rows.rowMetaText}>{t("timeline.waiting.status.finished")}</span>}
        >
          <Show
            when={status() !== "needs_input" ? age() : null}
            fallback={
              <Show when={active() && status() === "working" ? null : activeStatusLabel(status())}>
                {(label) => (
                  <span class={`${rows.rowMetaText} ${META_CLASSES[status()] ?? ""}`}>
                    {label()}
                  </span>
                )}
              </Show>
            }
          >
            {(age) => (
              <span class={rows.rowMetaText} data-waiting-age="">
                {age()}
              </span>
            )}
          </Show>
        </Show>
      </span>
      <Show when={props.hostLabel}>
        {(host) => (
          <span class={styles.threadHostLine}>
            <HostTag size="wide" hostId={hostIdFromKey(threadId())} label={host()} />
          </span>
        )}
      </Show>
    </BaseButton>
  );
}

interface HarnessSubagentRowProps {
  subagent: HarnessSubagentInfo;
  parentThreadId?: string | undefined;
  catalog?: readonly HarnessCatalogEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
  age?: string | null;
  settled?: boolean;
  depth?: number;
  role?: RowRole;
  onOpen: (
    subagentId: string,
    row: HTMLElement,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
}

export function HarnessSubagentRow(props: HarnessSubagentRowProps) {
  const open = createMemo(() => props.onOpen);
  const subagentId = createMemo(() => props.subagent.id);
  const parentThreadId = createMemo(() => props.parentThreadId);
  const status = createMemo(() => props.subagent.status);
  const settled = createMemo(() => props.settled);
  const ink = createMemo(() => inkClass(harnessSubagentKind(status(), settled())));
  const offline = useActivityFreeze(() => hostIdFromKey(parentThreadId()));
  const modelLabel = createMemo(() =>
    formatHarnessSubagentModelLabel(
      props.subagent,
      props.catalog ?? primaryHarnessCatalog.getCached(),
      props.parentHarnessByAccountId,
    ),
  );
  const metaTooltip = createMemo(() =>
    settled()
      ? t("timeline.waiting.status.finished")
      : (modelLabel() ?? activeHarnessSubagentLabel(status())),
  );
  const metaLabel = createMemo(() => {
    const model = !settled() && modelLabel();
    return model ? formatCompactSubagentModelLabel(model) : metaTooltip();
  });
  const modelDetail = createMemo(() =>
    metaLabel() !== metaTooltip() ? truncateText(metaTooltip() ?? "", 120) : undefined,
  );
  const title = createMemo(() => truncateText(props.subagent.title, 180));
  const subtitle = createMemo(() => truncateText(props.subagent.subtitle ?? "", 120));
  const rowDetail = createMemo(() => subtitle() || modelDetail());
  return (
    <BaseButton
      role={props.role}
      class={`${styles.navRow} ${ink()}`}
      data-tree-depth={treeDepth(props.depth)}
      data-subagent-row="true"
      data-settled={settled() ? "true" : undefined}
      data-tooltip={rowDetail() || title()}
      data-tooltip-detail={subtitle() ? modelDetail() : undefined}
      data-tooltip-overflow={rowDetail() ? undefined : "true"}
      data-tooltip-overflow-text={rowDetail() ? title() : undefined}
      data-tooltip-no-warm="true"
      onClick={(e) => {
        if (isKeyboardActivation(e)) open()(subagentId(), e.currentTarget, true, parentThreadId());
        else open()(subagentId(), e.currentTarget, false, parentThreadId());
      }}
    >
      <span class={rows.rowLeft}>
        <SubagentStatusIcon status={status()} settled={settled() || offline()} />
        <bdi class={`${rows.rowLabel} ${styles.navLabel}`}>{props.subagent.title}</bdi>
      </span>
      <span class={rows.rowMeta} data-subagent-meta="">
        <Show when={metaLabel()}>
          {(label) => (
            <span
              class={rows.rowMetaText}
              data-tooltip={modelDetail() ?? truncateText(label(), 120)}
              data-tooltip-overflow="true"
              data-tooltip-no-warm="true"
            >
              {label()}
            </span>
          )}
        </Show>
        <Show when={!settled() ? props.age : null}>
          {(age) => (
            <span class={rows.rowMetaText} data-waiting-age="">
              {age()}
            </span>
          )}
        </Show>
      </span>
    </BaseButton>
  );
}

export interface WaitingRun {
  hostId: HostId | null;
  stop: () => Promise<unknown>;
  kind: "workflow" | "swarm";
  title: string;
  detail: string;
  startedAt: string;
  live: boolean;
  blocked?: string | undefined;
  open: (byKeyboard: boolean) => void;
}

interface BackgroundRowsProps {
  items: readonly ThreadBackgroundWorkItem[];
  endedIds?: ReadonlySet<string> | undefined;
  activity: Pick<ThreadActivityStore, "stoppingIds" | "stopWork" | "stopError" | "clearStopError">;
  threadId: string | null;
  role?: RowRole;
  onOpenHeartbeat?: OpenHeartbeat | undefined;
  hideError?: boolean | undefined;
  runs?: ReadonlyMap<string, WaitingRun>;
}

export function BackgroundRows(props: BackgroundRowsProps) {
  const [nowMs, setNowMs] = createSignal(Date.now());
  const endedIds = createMemo(() => props.endedIds);
  const isEnded = (id: string) => Boolean(endedIds()?.has(id));
  const threadId = createMemo(() => props.threadId);
  const host = createMemo(() => hostIdFromKey(threadId()));
  const blocked = useBlockedAction(host);
  const offline = useActivityFreeze(host);
  const hasLiveItems = createMemo(
    () => !offline() && props.items.some((item) => !isEnded(item.id)),
  );
  const items = createMemo(() => props.items);
  const runs = createMemo(() => props.runs);
  const blockedFor = (id: string) => {
    const run = runs()?.get(id);
    return run ? run.blocked : blocked();
  };
  const activity = createMemo(() => props.activity);

  createInterval(() => setNowMs(Date.now()), 1000, { when: hasLiveItems, immediate: true });

  const findStop = (key: string) =>
    items().find(
      (item) =>
        !isEnded(item.id) && item.canStop && stopConfirmKey(item) === key && !blockedFor(item.id),
    );
  const stopConfirm = createArmConfirm({
    targetKey: threadId,
    isValid: (key) => Boolean(findStop(key)),
    onConfirm: (key) => {
      const item = findStop(key);
      const target = threadId();
      if (!item || !target) return;
      const run = runs()?.get(item.id);
      if (run && run.hostId !== host()) void activity().stopWork(target, item, run.stop);
      else void activity().stopWork(target, item);
    },
  });

  return (
    <>
      <Show when={!props.hideError}>
        <ErrorBanner
          class={styles.notice}
          message={props.activity.stopError()}
          onDismiss={() => activity().clearStopError()}
        />
      </Show>

      <Keyed each={props.items} by={(b) => b.id}>
        {(it) => {
          const run = createMemo(() => runs()?.get(it().id));
          const ended = () => isEnded(it().id);
          return (
            <Show
              when={run()}
              fallback={
                <BackgroundRow
                  item={it()}
                  threadId={threadId()}
                  onOpenHeartbeat={props.onOpenHeartbeat}
                  ended={ended()}
                  activity={props.activity}
                  role={props.role}
                  nowMs={nowMs()}
                  blocked={blocked()}
                  confirm={stopConfirm}
                />
              }
            >
              {(current) => (
                <RunWaitingRow
                  thread={threadId()}
                  run={current()}
                  item={it()}
                  ended={ended()}
                  role={props.role}
                  nowMs={nowMs()}
                  blocked={blockedFor(it().id)}
                  confirm={stopConfirm}
                  stopping={props.activity.stoppingIds()[it().id] ?? false}
                />
              )}
            </Show>
          );
        }}
      </Keyed>
    </>
  );
}

function RunWaitingRow(props: {
  thread: string | null;
  run: WaitingRun;
  item: ThreadBackgroundWorkItem;
  ended: boolean;
  role: RowRole;
  nowMs: number;
  blocked: string | undefined;
  confirm: ReturnType<typeof createArmConfirm>;
  stopping: boolean;
}) {
  const run = createMemo(() => props.run);
  const Icon = dynamicComponent(() => BG_ICONS[run().kind]);
  const title = createMemo(() => run().title);
  const detail = createMemo(() => run().detail);
  const live = createMemo(() => !props.ended && run().live);
  const key = createMemo(() => stopConfirmKey(props.item));
  const confirm = createMemo(() => props.confirm);
  const armed = () => confirm().isArmed(key());
  const confirming = () => armed() || props.stopping;
  let labelEl: HTMLSpanElement | undefined;
  let detailEl: HTMLSpanElement | undefined;
  const tooltip = createRowTooltip(
    () => [labelEl, detailEl],
    (clipped) => ({
      text: clipped ? title() : undefined,
      detail: clipped ? detail() : undefined,
    }),
  );
  return (
    <div
      class={`${styles.bgCard} ${styles.bgPrCard}`}
      data-host-id={run().hostId ?? ""}
      role={props.role ? "none" : undefined}
    >
      <Show when={live()}>
        <BaseButton
          ref={tooltip.ref}
          data-tooltip-no-warm="true"
          data-tooltip={tooltip.content().text}
          data-tooltip-detail={tooltip.content().detail}
          class={styles.bgPrLink}
          role={props.role}
          aria-label={title()}
          aria-description={detail()}
          aria-haspopup={run().kind === "swarm" ? "dialog" : undefined}
          onClick={(e) => run().open(isKeyboardActivation(e))}
        />
      </Show>
      <span class={styles.bgIcon} aria-hidden="true">
        <Icon size={14} strokeWidth={1.85} />
      </span>
      <div class={styles.bgTop}>
        <span
          ref={(el) => {
            labelEl = el;
          }}
          class={styles.bgLabel}
          translate="no"
        >
          {title()}
        </span>
        <Show when={live() && props.item.canStop}>
          <StopButton
            class={`${styles.bgStop} ${styles.bgPrStop} ${confirming() ? styles.bgStopArmed : ""}`}
            role={props.role}
            data-arm={key()}
            armed={armed()}
            stopping={props.stopping}
            aria-label={
              props.stopping
                ? t("rightSidebar.activity.stopping", { label: title() })
                : armed()
                  ? t("timeline.waiting.stopConfirm", { label: title() })
                  : t("rightSidebar.activity.stopTarget", { label: title() })
            }
            aria-disabled={props.blocked ? "true" : undefined}
            data-tooltip={
              props.blocked ?? (confirming() ? undefined : t("rightSidebar.activity.stop"))
            }
            onClick={() => confirm().press(key())}
            onBlur={() => confirm().blur()}
          />
        </Show>
        <Show when={live() && !confirming()}>
          <ArrowUpRight
            size={13}
            strokeWidth={1.85}
            class={`${styles.navArrow} ${styles.bgPrArrow}`}
            aria-hidden="true"
          />
        </Show>
      </div>
      <div class={styles.bgMeta}>
        <RunHostTag hostId={run().hostId} thread={props.thread} />
        <Show when={live()} fallback={t("timeline.waiting.status.finished")}>
          <span
            ref={(el) => {
              detailEl = el;
            }}
            class={styles.bgDetail}
            translate="no"
          >
            {detail()}
          </span>
          <span class={styles.bgAge}>{formatBgWorkAge(props.run.startedAt, props.nowMs)}</span>
        </Show>
      </div>
    </div>
  );
}

const BG_ICONS = {
  workflow: ListTree,
  swarm: Network,
  heartbeat: Activity,
  terminal: Terminal,
  wait: Clock,
};

interface BackgroundRowProps {
  threadId: string | null;
  onOpenHeartbeat: OpenHeartbeat | undefined;
  item: ThreadBackgroundWorkItem;
  ended: boolean;
  activity: Pick<ThreadActivityStore, "stoppingIds">;
  role: RowRole;
  nowMs: number;
  blocked: string | undefined;
  confirm: ReturnType<typeof createArmConfirm>;
}

function BackgroundRow(props: BackgroundRowProps) {
  const it = () => props.item;
  const Icon = dynamicComponent(() => BG_ICONS[backgroundWorkIconKind(it())]);
  const ended = () => props.ended;
  const confirm = createMemo(() => props.confirm);
  const label = createMemo(() => formatBgWorkLabel(it()));
  const open = createMemo(() => props.onOpenHeartbeat);
  const threadId = createMemo(() => props.threadId);
  const heartbeat = createMemo(() => (open() && threadId() ? heartbeatScheduleId(it()) : null));
  const clickable = () => heartbeat() && !ended();
  const schedule = createMemo(() => (heartbeat() ? it().schedule : undefined));
  const [cronLoadStatus, setCronLoadStatus] = createSignal<"idle" | "loaded" | "failed">("idle");
  const describeRepeats = createMemo(() => {
    if (!schedule()) return null;
    cronLoadStatus();
    return getDescribeRepeats();
  });
  const cronPending = createMemo(
    () => Boolean(schedule()) && describeRepeats() === null && cronLoadStatus() !== "failed",
  );
  useBootGate("schedule-cron", () => !cronPending());
  bindObserver(cronPending, () => {
    let cancelled = false;
    void loadDescribeRepeats().then(
      () => {
        if (!cancelled) setCronLoadStatus("loaded");
      },
      () => {
        if (!cancelled) setCronLoadStatus("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  });
  const nextRunAt = createMemo(() => {
    const next = schedule()?.nextRunAt;
    return next && Number.isFinite(Date.parse(next)) ? next : null;
  });
  const detail = createMemo(() => {
    const summary = schedule();
    if (!summary) return formatBgWorkDetail(it());
    const fn = describeRepeats();
    if (fn) return fn(summary.cadence).label;
    return cronLoadStatus() === "failed" ? formatBgWorkDetail(it()) : "";
  });
  const stopping = () => !ended() && (props.activity.stoppingIds()[it().id] ?? false);
  const armed = () => !ended() && props.confirm.isArmed(stopConfirmKey(it()));
  const confirming = () => armed() || stopping();
  const timestamp = createMemo(() => formatFullTimestamp(nextRunAt() ?? it().startedAt));
  const timeLabel = () =>
    nextRunAt() ? t("settings.schedules.detail.nextRun") : t("rightSidebar.activity.started");
  let labelEl: HTMLSpanElement | undefined;
  const tooltip = createRowTooltip(
    () => [labelEl],
    (clipped) => {
      const time = timestamp();
      return {
        text: clipped ? truncateText(label(), 180) : time ? timeLabel() : undefined,
        detail: clipped && time ? [timeLabel(), time].join("\n") : time,
      };
    },
  );
  const hasHeartbeatName = () => Boolean(it().description?.trim());
  const stopLabel = () =>
    stopping()
      ? t("rightSidebar.activity.stopping", { label: label() })
      : armed()
        ? heartbeat()
          ? hasHeartbeatName()
            ? t("thread.heartbeat.confirmDeleteTarget", { label: label() })
            : t("thread.heartbeat.confirmDelete")
          : formatStopConfirmLabel(it())
        : heartbeat()
          ? t("thread.heartbeat.deleteTarget", { label: label() })
          : t("rightSidebar.activity.stopTarget", { label: label() });
  const commandTooltip = () => {
    if (heartbeat() || confirming()) return undefined;
    return conciseTooltip(it().command?.trim());
  };
  const commandInDetail = () => Boolean(commandTooltip() && detail());
  const ageText = createMemo(() => {
    const next = nextRunAt();
    return next
      ? formatHeartbeatCountdown(next, props.nowMs)
      : formatBgWorkAge(it().startedAt, props.nowMs);
  });
  const age = () => (
    <Show
      when={!ended()}
      fallback={<span class={styles.bgAge}>{t("rightSidebar.subagents.completed")}</span>}
    >
      <Show
        when={!heartbeat() && timestamp()}
        fallback={<span class={styles.bgAge}>{ageText()}</span>}
      >
        {(time) => (
          <span
            class={styles.bgAge}
            tabindex={0}
            data-tooltip={timeLabel()}
            data-tooltip-detail={time()}
          >
            {ageText()}
          </span>
        )}
      </Show>
    </Show>
  );
  return (
    <div
      class={`${styles.bgCard} ${clickable() ? styles.bgPrCard : ""}`}
      role={props.role ? "none" : undefined}
    >
      <Show when={clickable()}>
        <BaseButton
          class={styles.bgPrLink}
          aria-label={label()}
          aria-haspopup="dialog"
          ref={tooltip.ref}
          data-tooltip-no-warm="true"
          data-tooltip={tooltip.content().text}
          data-tooltip-detail={tooltip.content().detail}
          onClick={(e) => {
            const scheduleId = heartbeat();
            const thread = threadId();
            if (scheduleId && thread && !ended()) {
              open()?.(
                { threadId: thread, scheduleId, title: label() },
                e.currentTarget,
                isKeyboardActivation(e),
              );
            }
          }}
        />
      </Show>
      <span class={styles.bgIcon} aria-hidden="true">
        <Icon size={14} strokeWidth={1.85} />
      </span>
      <div class={styles.bgTop}>
        <span
          ref={(el) => {
            labelEl = el;
          }}
          class={styles.bgLabel}
          data-tooltip={
            heartbeat() || commandInDetail() ? conciseTooltip(label()) : commandTooltip()
          }
          data-tooltip-overflow="true"
        >
          {label()}
        </span>
        <Show when={!detail()}>{age()}</Show>
        <Show when={it().canStop && !ended()}>
          <StopButton
            confirmLabel={heartbeat() ? t("thread.heartbeat.confirmDelete") : undefined}
            class={`${styles.bgStop} ${clickable() ? styles.bgPrStop : ""} ${confirming() ? styles.bgStopArmed : ""}`}
            role={props.role}
            data-arm={stopConfirmKey(it())}
            armed={armed()}
            stopping={stopping()}
            aria-label={stopLabel()}
            aria-disabled={props.blocked ? "true" : undefined}
            data-tooltip={
              props.blocked ??
              (confirming()
                ? undefined
                : heartbeat()
                  ? t("thread.heartbeat.delete")
                  : t("rightSidebar.activity.stop"))
            }
            onClick={() => confirm().press(stopConfirmKey(it()))}
            onBlur={() => confirm().blur()}
          />
        </Show>
        <Show when={clickable() && !confirming()}>
          <ChevronRight
            size={13}
            strokeWidth={1.85}
            class={`${styles.navArrow} ${styles.bgPrArrow}`}
            aria-hidden="true"
          />
        </Show>
      </div>
      <Show when={detail()}>
        <div class={styles.bgMeta}>
          <span
            class={styles.bgDetail}
            data-tooltip={commandInDetail() ? commandTooltip() : undefined}
            data-tooltip-overflow={commandInDetail() ? "true" : undefined}
          >
            {detail()}
          </span>
          {age()}
        </div>
      </Show>
    </div>
  );
}
