import ListTree from "@lucide/solid/icons/list-tree";
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { bindObserver } from "../../lib/interaction/reactive";
import { createStableOrder } from "../../lib/interaction/stableOrder";
import { isElementOverflowing } from "../../lib/interaction/tooltip";
import { Keyed } from "../../lib/keyed";
import { ownedRef } from "../../lib/ownedRef";
import {
  createDelayedPending,
  PEER_RECONNECT_NOTICE_DELAY_MS,
  PENDING_MIN_VISIBLE_MS,
  RECONNECT_NOTICE_DELAY_MS,
} from "../../lib/pending";
import { createInterval } from "../../lib/platform/clock";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import {
  activeWorkflows,
  createWorkflowActionState,
  createWorkflowOpenState,
  MAX_WORKFLOW_SEGMENTS,
  workflowHasSidebarDetails,
  workflowPreview,
  workflowRunningWorkerCount,
  workflowStageProgress,
  workflowSummaryStage,
  workflowTitle,
  workflowVerdict,
} from "../../lib/workflows/workflow";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { BaseButton } from "../ui/BaseButton";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { HostLabelContext, HostTag } from "../ui/HostTag";
import { SectionHeader } from "../ui/SectionHeader";
import { AlertGlyph, GlyphSlot } from "../ui/StateGlyph";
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
    live: boolean;
    now?: number | undefined;
    open: boolean;
    onToggle: () => void;
    onExpand: () => void;
  },
) {
  const ctx = useContext(WorkflowContext);
  const bodyId = createUniqueId();
  const thread = createMemo(() => props.thread);
  const run = createMemo(() => props.run);
  const id = createMemo(() => run().id);
  const running = createMemo(() => run().status === "running");
  const notRunning = createMemo(() => !running());
  const interrupted = createMemo(() => run().status === "interrupted");
  const expandable = createMemo(() => workflowHasSidebarDetails(run()));
  const open = createMemo(() => expandable() && props.open);
  const onToggle = createMemo(() => props.onToggle);
  const onExpand = createMemo(() => props.onExpand);
  const primaryTitle = createMemo(() => workflowTitle(run()) ?? run().name);
  const summaryStage = createMemo(() => workflowSummaryStage(run()));
  const stagePrefix = createMemo(() => summaryStage().prefix);
  const stageName = createMemo(() => summaryStage().stage);
  const stageFallback = createMemo(() => summaryStage().fallback);
  const stageText = createMemo(() => {
    const prefix = stagePrefix();
    const stage = stageName();
    if (prefix && stage) return t("timeline.workflow.stageTrail", { name: prefix, stage });
    return stage ?? prefix ?? stageFallback() ?? "";
  });
  const parallelRunning = createMemo(() => workflowRunningWorkerCount(run()));
  const showParallelCount = createMemo(() => running() && parallelRunning() > 1);
  const showSegments = createMemo(
    () => run().phases.length > 1 && run().phases.length <= MAX_WORKFLOW_SEGMENTS,
  );
  const showStageCount = createMemo(() => run().phases.length > MAX_WORKFLOW_SEGMENTS);
  const stageCountText = createMemo(() => workflowStageProgress(run()));
  const preview = createMemo(() => workflowPreview(run()));
  const resumeActionState = createWorkflowActionState();
  const elapsed = createMemo(() => {
    const current = run();
    const end = current.finishedAt;
    return (end ? Date.parse(end) : (props.now ?? Number.NaN)) - Date.parse(current.startedAt);
  });
  const hasElapsed = createMemo(() => Number.isFinite(elapsed()));
  const verdict = createMemo(() => run().display?.verdict);
  const statusLabel = createMemo(() => workflowVerdict(verdict()?.label, run().status));
  const tone = createMemo(() => verdict()?.tone ?? run().status);
  const toggleLabel = createMemo(() =>
    [primaryTitle(), stageText() || (!running() ? statusLabel() : "")].filter(Boolean).join(" "),
  );
  const [stopError, setStopError] = createSignal("");
  const [clipped, setClipped] = createSignal(false);
  let root: HTMLDivElement;
  let titleEl: HTMLSpanElement | undefined;
  let stageEl: HTMLSpanElement | undefined;

  const checkOverflow = (el: HTMLButtonElement) => {
    const next = Boolean(
      (titleEl && isElementOverflowing(titleEl)) || (stageEl && isElementOverflowing(stageEl)),
    );
    if (next) {
      el.setAttribute("data-tooltip", untrack(primaryTitle));
      const detail = untrack(stageText);
      if (detail) el.setAttribute("data-tooltip-detail", detail);
      else el.removeAttribute("data-tooltip-detail");
    } else {
      el.removeAttribute("data-tooltip");
      el.removeAttribute("data-tooltip-detail");
    }
    setClipped(next);
  };

  onCleanup(() => {
    if (root.contains(document.activeElement)) {
      root.closest<HTMLElement>('[role="dialog"],aside')?.focus({ preventScroll: true });
    }
  });

  bindObserver(ctx.target, (target) => {
    if (target.thread !== thread() || target.id !== id()) return undefined;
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
      data-host-id={hostIdFromKey(thread()) ?? ""}
      data-workflow-id={id()}
      data-expandable={expandable() ? "true" : undefined}
      data-open={open() ? "true" : undefined}
    >
      <div class={styles.summary}>
        <Show when={expandable()}>
          <BaseButton
            ref={ownedRef((el) => {
              const onCheck = () => checkOverflow(el);
              el.addEventListener("pointerover", onCheck);
              el.addEventListener("focusin", onCheck);
              return () => {
                el.removeEventListener("pointerover", onCheck);
                el.removeEventListener("focusin", onCheck);
              };
            })}
            class={styles.summaryToggle}
            aria-expanded={open() ? "true" : "false"}
            aria-controls={open() ? bodyId : undefined}
            aria-label={toggleLabel()}
            data-tooltip={clipped() ? primaryTitle() : undefined}
            data-tooltip-detail={clipped() && stageText() ? stageText() : undefined}
            onClick={() => onToggle()()}
          />
        </Show>
        <span class={styles.summaryIcon} aria-hidden="true">
          <Show
            when={interrupted()}
            fallback={
              <GlyphSlot kind={props.live ? "working" : "idle"}>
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
            data-tooltip-detail={!expandable() && stageText() ? stageText() : undefined}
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
            <Show when={hasElapsed()}>
              <span class={styles.age}>{formatElapsedSeconds(elapsed())}</span>
            </Show>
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
        <div class={styles.summaryMeta}>
          <span
            ref={(el) => {
              stageEl = el;
            }}
            class={styles.summaryStage}
            tabindex={!expandable() && stageText() ? 0 : undefined}
            data-tone={summaryStage().tone}
            translate={stageFallback() ? undefined : "no"}
            data-tooltip={!expandable() && stageText() ? stageText() : undefined}
            data-tooltip-overflow={!expandable() && stageText() ? "true" : undefined}
          >
            <Show when={stagePrefix()}>
              {(prefix) => <span class={styles.summaryPrefix}>{prefix()}</span>}
            </Show>
            <Show when={stageName()}>
              {(stage) => <span class={styles.summaryCurrent}>{stage()}</span>}
            </Show>
            <Show when={stageFallback()}>
              {(fallback) => <span class={styles.summaryPrefix}>{fallback()}</span>}
            </Show>
          </span>
          <Show
            when={showParallelCount()}
            fallback={
              <Show
                when={showSegments()}
                fallback={
                  <Show when={showStageCount()}>
                    <span class={styles.stageCount} translate="no">
                      {stageCountText()}
                    </span>
                  </Show>
                }
              >
                <span class={styles.segments} aria-hidden="true">
                  <For keyed={false} each={run().phases}>
                    {(phase) => <span class={styles.segment} data-tone={phase().status} />}
                  </For>
                </span>
              </Show>
            }
          >
            <span class={styles.workingCount} data-tone="running">
              {t("timeline.workflow.workingCount", { count: parallelRunning() })}
            </span>
          </Show>
        </div>
      </div>
      <Show when={stopError()}>
        <div class={styles.stopError} role="status">
          {stopError()}
        </div>
      </Show>
      <Show when={expandable()}>
        <Disclosure id={bodyId} open={open()} class={styles.details}>
          <WorkflowPhases run={run()} live={props.live} />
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
          <WorkflowWorkers {...props} live={props.live} />
        </Disclosure>
      </Show>
    </div>
  );
}

export default function WorkflowSection(props: {
  thread: string | null;
  armedId?: string;
  offlineDelayMs?: number;
  frozen?: boolean;
  resetKey?: string;
}) {
  const ctx = useContext(WorkflowContext);
  const hostLabel = useContext(HostLabelContext);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const scopeKey = createMemo(() => props.resetKey ?? thread() ?? "");
  const available = createMemo(() => ctx.store()?.available(host()));
  const active = createStableOrder({
    items: () => activeWorkflows(ctx.store()?.runsFor(thread()) ?? []),
    key: (run) => run.id,
    when: () => Boolean(props.frozen),
    resetKey: () => props.resetKey ?? thread(),
    onAdd: "append",
  });
  const openState = createWorkflowOpenState({ runs: active, scopeKey });

  const notice = createMemo(() =>
    createDelayedPending(
      () => !available() && active().length > 0,
      props.offlineDelayMs ?? (host() ? PEER_RECONNECT_NOTICE_DELAY_MS : RECONNECT_NOTICE_DELAY_MS),
      undefined,
      { minVisibleMs: PENDING_MIN_VISIBLE_MS },
    ),
  );
  const offline = createMemo(() => notice()());
  const [now, setNow] = createSignal(Date.now());
  const live = createMemo(() => !offline() && active().some((r) => r.status === "running"));
  createInterval(() => setNow(Date.now()), 1000, { when: live, immediate: true });
  return (
    <Show when={active().length}>
      <section
        class={sidebar.section}
        aria-label={t("timeline.workflow.title")}
        data-host-id={host() ?? ""}
        data-offline={offline() || undefined}
      >
        <SectionHeader>{t("timeline.workflow.title")}</SectionHeader>
        <Show when={offline()}>
          <div class={styles.offline}>
            {t("timeline.workflow.offline")}
            <Show when={host()}>
              {(peer) => <HostTag compact label={hostLabel(peer()) ?? peer()} />}
            </Show>
          </div>
        </Show>
        <Keyed each={active()} by={(run) => toHostKey(host(), run.id)}>
          {(run) => {
            const open = createMemo(() => openState.isOpen(run()));
            return (
              <Run
                thread={thread() ?? ""}
                run={run()}
                initialArmed={run().id === props.armedId}
                live={live() && run().status === "running"}
                now={offline() ? undefined : now()}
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
