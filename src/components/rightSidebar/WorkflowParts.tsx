import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import ListTree from "lucide-solid/icons/list-tree";
import { createMemo, createSignal, Show, useContext, Index } from "solid-js";
import { hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { daemonErrorText } from "../../lib/daemon/daemonRpc";
import { resolveModelBrand } from "../../lib/harnesses/models";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import {
  activeWorkflows,
  workerLabel,
  workflowProgress,
  workflowStatus,
  workflowVerdict,
} from "../../lib/workflows/workflow";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { ModelIcon } from "../ui/ModelIcon";
import { StopButton } from "../ui/StopButton";
import sidebar from "./RightSidebar.module.css";
import styles from "./Workflow.module.css";

export interface WorkflowProps {
  run: WorkflowRun;
  thread: string;
}

export function WorkflowHeading(props: {
  name: string;
  label: string;
  tone?: string | undefined;
  elapsed?: number | undefined;
}) {
  return (
    <span class={styles.heading} data-tone={props.tone}>
      <ListTree size={14} strokeWidth={1.85} aria-hidden="true" />
      <span
        class={styles.name}
        translate="no"
        data-tooltip={props.name}
        data-tooltip-overflow="true"
      >
        {props.name}
      </span>
      <span class={styles.status} data-tooltip={props.label} data-tooltip-overflow="true">
        {props.label}
      </span>
      <Show when={Number.isFinite(props.elapsed)}>
        <span class={styles.age}>{formatElapsedSeconds(props.elapsed ?? 0)}</span>
      </Show>
    </span>
  );
}

export function RunHeading(props: { run: WorkflowRun; now?: number | undefined }) {
  const run = createMemo(() => props.run);
  const elapsed = createMemo(() => {
    const end = run().finishedAt;
    return (end ? Date.parse(end) : (props.now ?? Number.NaN)) - Date.parse(run().startedAt);
  });
  const verdict = createMemo(() => run().display?.verdict);
  return (
    <WorkflowHeading
      name={run().name}
      label={workflowVerdict(verdict()?.label, run().status)}
      tone={verdict()?.tone ?? run().status}
      elapsed={elapsed()}
    />
  );
}

export function WorkflowPhases(props: { run: WorkflowRun }) {
  const phases = createMemo(() => props.run.phases);
  const progress = createMemo(() => workflowProgress(props.run));
  return (
    <>
      <Show when={phases().length}>
        <div class={styles.line}>
          <div class={styles.rail}>
            <Index each={phases()}>
              {(phase) => (
                <span
                  class={styles.phase}
                  role="img"
                  tabIndex={0}
                  aria-label={[phase().title, workflowStatus(phase().status)].join(" ")}
                  data-tone={phase().status}
                  data-tooltip={phase().title}
                  data-tooltip-detail={phase().detail || workflowStatus(phase().status)}
                  aria-current={phase().status === "running" ? "step" : undefined}
                />
              )}
            </Index>
          </div>
          <Show when={progress().step}>
            <span class={styles.age}>{progress().step}</span>
          </Show>
        </div>
      </Show>
      <Show when={progress().title}>
        {(title) => (
          <span class={styles.reason} translate="no">
            {title()}
          </span>
        )}
      </Show>
    </>
  );
}

export function WorkflowWorkers(props: WorkflowProps) {
  const host = createMemo(() => hostIdFromKey(props.thread));
  return (
    <Show when={props.run.calls.length}>
      <div class={styles.workers} data-host-id={host() ?? ""}>
        <Keyed each={props.run.calls} by={(call) => call.id}>
          {(call) => {
            const child = createMemo(() => call().childThreadId);
            const label = createMemo(() => workerLabel(call()));
            const badge = createMemo(() =>
              workflowVerdict(call().summaryBadge?.label, call().status),
            );
            return (
              <BaseButton
                class={`${sidebar.navRow} ${styles.worker}`}
                disabled={!child()}
                data-host-id={host() ?? ""}
                data-thread-key=""
                data-thread-id={child() ? toHostKey(host(), child() ?? "") : undefined}
                data-tone={call().summaryBadge?.tone ?? call().status}
              >
                <span class={sidebar.metaIcon}>
                  <ModelIcon
                    brand={resolveModelBrand(call().model, call().provider)}
                    label={call().model || call().provider}
                    size={14}
                    monochrome
                  />
                </span>
                <span
                  class={styles.label}
                  translate="no"
                  data-tooltip={label()}
                  data-tooltip-overflow="true"
                >
                  {label()}
                </span>
                <span class={styles.status} data-tooltip={badge()} data-tooltip-overflow="true">
                  {badge()}
                </span>
              </BaseButton>
            );
          }}
        </Keyed>
      </div>
    </Show>
  );
}

export function WorkflowAction(props: WorkflowProps & { initialArmed?: boolean }) {
  const context = useContext(WorkflowContext);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const run = createMemo(() => props.run);
  const key = createMemo(() => toHostKey(host(), run().id));
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal("");
  const available = createMemo(() => context.store()?.available(host()));
  const perform = async () => {
    const store = context.store();
    if (!store || pending() || !available()) return;
    const owner = thread();
    const id = run().id;
    setError("");
    setPending(true);
    try {
      if (run().status === "running") await store.stop(host(), id);
      else if (run().status === "interrupted") {
        const launch = await store.resume(host(), id);
        context.reveal(owner, launch.runId);
      }
    } catch (e) {
      setError(daemonErrorText(e));
    } finally {
      setPending(false);
    }
  };
  const confirm = createArmConfirm({ targetKey: key, onConfirm: perform });
  const armed = createMemo(() => confirm.isArmed() || props.initialArmed === true);
  const interrupted = createMemo(() => run().status === "interrupted");
  const resumable = createMemo(() =>
    activeWorkflows(context.store()?.runsFor(thread()) ?? []).some(
      (active) => active.id === run().id,
    ),
  );
  return (
    <>
      <Show when={run().status === "running"}>
        <StopButton
          armed={armed()}
          stopping={pending()}
          class={`${sidebar.bgStop} ${armed() || pending() ? sidebar.bgStopArmed : ""}`}
          aria-label={
            armed()
              ? t("timeline.waiting.stopConfirm", { label: run().name })
              : t("rightSidebar.activity.stopTarget", { label: run().name })
          }
          data-tooltip={
            !available()
              ? t("timeline.workflow.offline")
              : armed()
                ? undefined
                : t("ui.actions.stop")
          }
          aria-disabled={!available()}
          data-arm={key()}
          onClick={() => confirm.press()}
          onBlur={confirm.blur}
        />
      </Show>
      <Show when={interrupted()}>
        <span class={styles.cached}>
          {t("timeline.workflow.saved", { saved: run().cachedCallCount, count: run().totalCalls })}
        </span>
        <Show when={resumable()}>
          <Button
            variant="secondary"
            size="sm"
            data-tooltip={!available() ? t("timeline.workflow.offline") : undefined}
            aria-disabled={!available() || pending()}
            pending={pending()}
            onKeyDown={blockRepeatedEnter}
            onClick={() => void perform()}
          >
            {t("timeline.workflow.resume")}
          </Button>
        </Show>
      </Show>
      <Show when={error()}>
        <span class={styles.error} role="status">
          {error()}
        </span>
      </Show>
    </>
  );
}
