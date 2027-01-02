import { RunHostTag } from "../shared/EntityTags";
import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import ListTree from "@lucide/solid/icons/list-tree";
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
  useContext,
} from "solid-js";
import { hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { bindObserver } from "../../lib/interaction/reactive";
import { createStableOrder } from "../../lib/interaction/stableOrder";
import { createRowTooltip } from "../../lib/threads/rightSidebarView";
import { Keyed } from "../../lib/keyed";
import { useActivityFreeze } from "../../lib/daemon/hostConnectivity";
import { createInterval } from "../../lib/platform/clock";
import { formatBgWorkAge } from "../../lib/threads/activeWork";
import { formatFullTimestamp } from "../../lib/timeFormat";
import {
  activeWorkflows,
  createWorkflowActionState,
  createWorkflowOpenState,
  MAX_WORKFLOW_SEGMENTS,
  workflowHasSidebarDetails,
  workflowKey,
  workflowPreview,
  workflowRunningWorkerCount,
  workflowStageProgress,
  workflowSummaryStage,
  workflowTitle,
  workflowVerdict,
} from "../../lib/workflows/workflow";
import { BaseButton } from "../ui/BaseButton";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { SectionHeader } from "../ui/SectionHeader";
import { AlertGlyph, GlyphSlot } from "../shared/StateGlyph";
import {
  WorkflowAction,
  WorkflowPhases,
  WorkflowWorkers,
  type WorkflowProps,
} from "./WorkflowParts";
import sidebar from "./RightSidebar.module.css";
import styles from "./Workflow.module.css";

function Run(
  props: WorkflowProps & {
    initialArmed?: boolean;
    offlineDelayMs?: number | undefined;
    open: boolean;
    onToggle: () => void;
    onExpand: () => void;
  },
) {
  const ctx = useContext(PluginFeaturesContext).workflows;
  const bodyId = createUniqueId();
  const thread = createMemo(() => props.thread);
  const run = createMemo(() => props.run);
  const id = createMemo(() => run().id);
  const running = createMemo(() => run().status === "running");
  const host = createMemo(() => run().hostId);
  const offline = useActivityFreeze(
    host,
    () => !ctx.store()?.available(host()),
    () => props.offlineDelayMs,
  );
  const live = createMemo(() => !offline() && running());
  const [now, setNow] = createSignal(Date.now());
  createInterval(() => setNow(Date.now()), 1000, { when: live, immediate: true });
  const notRunning = createMemo(() => !running());
  const interrupted = createMemo(() => run().status === "interrupted");
  const expandable = createMemo(() => workflowHasSidebarDetails(run()));
  const open = createMemo(() => expandable() && props.open);
  const onToggle = createMemo(() => props.onToggle);
  const onExpand = createMemo(() => props.onExpand);
  const primaryTitle = createMemo(() => workflowTitle(run()) ?? run().name);
  const summaryStage = createMemo(() => workflowSummaryStage(run()));
  const stagePrefix = createMemo(() => {
    const current = summaryStage();
    return current.kind === "fallback" ? undefined : current.prefix;
  });
  const stageName = createMemo(() => {
    const current = summaryStage();
    return current.kind === "stage" ? current.stage : undefined;
  });
  const stageTone = createMemo(() => {
    const current = summaryStage();
    return current.kind === "stage" ? current.tone : undefined;
  });
  const stageFallback = createMemo(() => {
    const current = summaryStage();
    return current.kind === "fallback" ? current.fallback : undefined;
  });
  const stageText = createMemo(() => {
    const current = summaryStage();
    switch (current.kind) {
      case "stage":
        return current.prefix
          ? t("timeline.workflow.stageTrail", { name: current.prefix, stage: current.stage })
          : current.stage;
      case "prefix":
        return current.prefix;
      case "fallback":
        return current.fallback;
    }
  });
  const isRemote = createMemo(() => host() !== hostIdFromKey(thread()));
  const parallelRunning = createMemo(() => workflowRunningWorkerCount(run()));
  const showParallelCount = createMemo(() => running() && parallelRunning() > 1);
  const workingCountText = createMemo(() =>
    showParallelCount()
      ? t("timeline.workflow.workingCount", { count: parallelRunning() })
      : undefined,
  );
  const workingCountCompact = createMemo(() =>
    showParallelCount()
      ? t("timeline.workflow.workingCountCompact", { count: parallelRunning() })
      : undefined,
  );
  const preferCompactCount = createMemo(() => {
    const working = workingCountText();
    return Boolean(working && (isRemote() || working.length > 10));
  });
  const showSegments = createMemo(
    () => run().phases.length > 1 && run().phases.length <= MAX_WORKFLOW_SEGMENTS,
  );
  const showStageCount = createMemo(() => run().phases.length > MAX_WORKFLOW_SEGMENTS);
  const stageCountText = createMemo(() => workflowStageProgress(run()));
  const preview = createMemo(() => workflowPreview(run()));
  const resumeActionState = createWorkflowActionState();
  const started = createMemo(() => formatFullTimestamp(run().startedAt));
  const age = createMemo(() => {
    const current = run();
    const end = current.finishedAt;
    const endMs = end ? Date.parse(end) : Number.NaN;
    return formatBgWorkAge(current.startedAt, Number.isFinite(endMs) ? endMs : now());
  });
  const verdict = createMemo(() => run().display?.verdict);
  const statusLabel = createMemo(() => workflowVerdict(verdict()?.label, run().status));
  const tone = createMemo(() => verdict()?.tone ?? run().status);
  const toggleLabel = createMemo(() =>
    [primaryTitle(), stageText() || (!running() ? statusLabel() : ""), workingCountText()]
      .filter(Boolean)
      .join(" "),
  );
  const [stopError, setStopError] = createSignal("");
  let root: HTMLDivElement;
  let titleEl: HTMLSpanElement | undefined;
  let stageEl: HTMLSpanElement | undefined;
  let stagePrefixEl: HTMLSpanElement | undefined;
  let stageCurrentEl: HTMLSpanElement | undefined;
  let workingCountEl: HTMLSpanElement | undefined;
  let workingCountCompactEl: HTMLSpanElement | undefined;

  const tooltip = createRowTooltip(
    () => [titleEl, stageEl, stagePrefixEl, stageCurrentEl, workingCountEl],
    (clipped) => {
      const time = running() ? started() : undefined;
      const startedLine = time ? [t("rightSidebar.activity.started"), time].join(" ") : undefined;
      const working = workingCountText();
      const compactWorking = Boolean(
        working &&
        (preferCompactCount() ||
          (workingCountCompactEl && workingCountCompactEl.getClientRects().length > 0)),
      );
      if (clipped) {
        const meta = [stageText(), working].filter(Boolean).join(", ");
        return {
          text: primaryTitle(),
          detail: [meta, startedLine].filter(Boolean).join("\n") || undefined,
        };
      }
      if (compactWorking) {
        return {
          text: working,
          detail: [stageText(), startedLine].filter(Boolean).join("\n") || undefined,
        };
      }
      return {
        text: time ? t("rightSidebar.activity.started") : undefined,
        detail: time,
      };
    },
  );

  onCleanup(() => {
    if (root.contains(document.activeElement)) {
      root.closest<HTMLElement>('[role="dialog"],aside')?.focus({ preventScroll: true });
    }
  });

  bindObserver(ctx.target, (target) => {
    if (target.thread !== thread() || target.id !== workflowKey(run())) return undefined;
    if (expandable()) onExpand()();
    const frame = requestAnimationFrame(() => {
      root.focus({ preventScroll: true });
      root.scrollIntoView({ block: "nearest" });
      ctx.clear();
    });
    return () => cancelAnimationFrame(frame);
  });

  return (
    <div
      ref={(el) => {
        root = el;
      }}
      class={`${sidebar.bgCard} ${styles.run}`}
      tabindex={-1}
      data-host-id={host() ?? ""}
      data-offline={offline() || undefined}
      data-workflow-id={id()}
      data-expandable={expandable() ? "true" : undefined}
      data-open={open() ? "true" : undefined}
    >
      <div class={styles.summary}>
        <Show when={expandable()}>
          <BaseButton
            ref={tooltip.ref}
            data-tooltip-no-warm="true"
            data-tooltip={tooltip.content().text}
            data-tooltip-detail={tooltip.content().detail}
            class={styles.summaryToggle}
            aria-expanded={open() ? "true" : "false"}
            aria-controls={open() ? bodyId : undefined}
            aria-label={toggleLabel()}
            onClick={() => onToggle()()}
          />
        </Show>
        <span class={styles.summaryIcon} aria-hidden="true">
          <Show
            when={interrupted()}
            fallback={
              <GlyphSlot kind={live() ? "working" : "idle"}>
                <ListTree size={15} strokeWidth={1.85} aria-hidden="true" />
              </GlyphSlot>
            }
          >
            <AlertGlyph size={14} />
          </Show>
        </span>
        <div class={styles.summaryTop}>
          <span
            ref={(el) => {
              titleEl = el;
            }}
            class={styles.summaryTitle}
            tabindex={expandable() ? undefined : 0}
            translate="no"
            data-tooltip={!expandable() ? primaryTitle() : undefined}
            data-tooltip-overflow={!expandable() ? "true" : undefined}
          >
            {primaryTitle()}
          </span>
          <Show
            when={running()}
            fallback={
              <span class={styles.status} data-tone={tone()}>
                {statusLabel()}
              </span>
            }
          >
            <span class={styles.summaryAction}>
              <WorkflowAction
                {...props}
                stopClass={styles.summaryStop}
                onError={(message) => setStopError(message)}
              />
            </span>
          </Show>
          <Show when={expandable()}>
            <DisclosureChevron down open={open()} class={styles.summaryChevron} />
          </Show>
        </div>
        <div
          class={styles.summaryMeta}
          data-remote={isRemote() ? "true" : undefined}
          data-parallel={showParallelCount() ? "true" : undefined}
          data-compact-count={preferCompactCount() ? "true" : undefined}
        >
          <RunHostTag hostId={host()} thread={thread()} />
          <span
            ref={(el) => {
              stageEl = el;
            }}
            class={styles.summaryStage}
            tabindex={!expandable() && stageText() ? 0 : undefined}
            data-tone={stageTone()}
            translate={stageFallback() ? undefined : "no"}
            data-tooltip={!expandable() && stageText() ? stageText() : undefined}
            data-tooltip-overflow={!expandable() && stageText() ? "true" : undefined}
          >
            <Show when={stagePrefix() && stageName()}>
              <span class={styles.summaryPrefix}>
                <span
                  ref={(el) => {
                    stagePrefixEl = el;
                  }}
                  class={styles.summaryPrefixText}
                >
                  {stagePrefix()}
                </span>
              </span>
            </Show>
            <Show when={stagePrefix() && !stageName()}>
              {(prefix) => <span class={styles.summaryPrefixText}>{prefix()}</span>}
            </Show>
            <Show when={stageName()}>
              {(stage) => (
                <span
                  ref={(el) => {
                    stageCurrentEl = el;
                  }}
                  class={styles.summaryCurrent}
                >
                  {stage()}
                </span>
              )}
            </Show>
            <Show when={stageFallback()}>
              {(fallback) => <span class={styles.summaryPrefixText}>{fallback()}</span>}
            </Show>
          </span>
          <Show
            when={showParallelCount()}
            fallback={
              <Show when={showStageCount()}>
                <span class={styles.stageCount} translate="no">
                  {stageCountText()}
                </span>
              </Show>
            }
          >
            <span
              ref={(el) => {
                workingCountEl = el;
              }}
              class={styles.workingCount}
              data-tone="running"
            >
              <span class={styles.srOnly}>{workingCountText()}</span>
              <span class={styles.workingCountFull} aria-hidden="true">
                {workingCountText()}
              </span>
              <span
                ref={(el) => {
                  workingCountCompactEl = el;
                }}
                class={styles.workingCountCompact}
                aria-hidden="true"
              >
                {workingCountCompact()}
              </span>
            </span>
          </Show>
          <Show when={running() && age()}>
            {(text) => (
              <Show
                when={!expandable() && started()}
                fallback={<span class={styles.age}>{text()}</span>}
              >
                {(time) => (
                  <span
                    class={styles.age}
                    tabindex={0}
                    data-tooltip={t("rightSidebar.activity.started")}
                    data-tooltip-detail={time()}
                  >
                    {text()}
                  </span>
                )}
              </Show>
            )}
          </Show>
        </div>
        <Show when={showSegments()}>
          <span class={styles.segments} aria-hidden="true">
            <For keyed={false} each={run().phases}>
              {(phase) => <span class={styles.segment} data-tone={phase().status} />}
            </For>
          </span>
        </Show>
      </div>
      <Show when={stopError()}>
        <div class={styles.stopError} role="status">
          {stopError()}
        </div>
      </Show>
      <Show when={expandable()}>
        <Disclosure id={bodyId} open={open()} class={styles.details}>
          <WorkflowPhases run={run()} live={live()} />
          <Show when={notRunning()}>
            <div class={styles.group}>
              <Show when={preview()}>
                {(reason) => <div class={styles.reason}>{reason()}</div>}
              </Show>
              <div class={styles.line}>
                <WorkflowAction {...props} actionState={resumeActionState} />
              </div>
            </div>
          </Show>
          <WorkflowWorkers {...props} live={live()} />
        </Disclosure>
      </Show>
    </div>
  );
}

export default function WorkflowSection(props: {
  thread: string | null;
  armedId?: string;
  initialOpenIds?: readonly string[];
  offlineDelayMs?: number;
  frozen?: boolean;
  resetKey?: string;
}) {
  const ctx = useContext(PluginFeaturesContext).workflows;
  const thread = createMemo(() => props.thread);
  const scopeKey = createMemo(() => props.resetKey ?? thread() ?? "");
  const active = createStableOrder({
    items: () => activeWorkflows(ctx.store()?.runsFor(thread()) ?? []),
    key: workflowKey,
    when: () => Boolean(props.frozen),
    resetKey: () => props.resetKey ?? thread(),
    onAdd: "append",
  });
  const openState = createWorkflowOpenState({
    scopeKey,
    initialOpenIds: () => props.initialOpenIds?.map((id) => toHostKey(hostIdFromKey(thread()), id)),
  });

  return (
    <Show when={active().length}>
      <section class={sidebar.section} aria-label={t("timeline.workflow.title")}>
        <SectionHeader>{t("timeline.workflow.title")}</SectionHeader>
        <Keyed each={active()} by={workflowKey}>
          {(run) => {
            const open = createMemo(() => openState.isOpen(run()));
            return (
              <Run
                thread={thread() ?? ""}
                run={run()}
                initialArmed={run().id === props.armedId}
                offlineDelayMs={props.offlineDelayMs}
                open={open()}
                onToggle={() => openState.setOpen(run(), !open())}
                onExpand={() => openState.setOpen(run(), true)}
              />
            );
          }}
        </Keyed>
      </section>
    </Show>
  );
}
