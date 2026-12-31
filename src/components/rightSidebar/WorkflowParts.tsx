import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import GitFork from "lucide-solid/icons/git-fork";
import { createMemo, createSignal, onCleanup, Show, useContext, type JSX } from "solid-js";
import { hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { daemonErrorText } from "../../lib/daemon/daemonRpc";
import { resolveModelBrand } from "../../lib/harnesses/models";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import { workflowStatus } from "../../lib/workflows/workflow";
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
  children?: JSX.Element;
}) {
  return (
    <span class={styles.heading} data-tone={props.tone}>
      <GitFork size={14} strokeWidth={1.85} aria-hidden="true" />
      {props.children ?? (
        <span
          class={styles.name}
          translate="no"
          data-tooltip={props.name}
          data-tooltip-overflow="true"
        >
          {props.name}
        </span>
      )}
      <span class={styles.status} data-tooltip={props.label} data-tooltip-overflow="true">
        {props.label}
      </span>
      <Show when={Number.isFinite(props.elapsed)}>
        <span class={styles.age}>{formatElapsedSeconds(props.elapsed ?? 0)}</span>
      </Show>
    </span>
  );
}

export function RunHeading(props: {
  run: WorkflowRun;
  now?: number | undefined;
  children?: JSX.Element;
}) {
  const run = createMemo(() => props.run);
  const elapsed = createMemo(() => {
    const end = run().finishedAt;
    return (end ? Date.parse(end) : (props.now ?? Number.NaN)) - Date.parse(run().startedAt);
  });
  const verdict = createMemo(() => run().display?.verdict);
  return (
    <WorkflowHeading
      name={run().name}
      label={verdict()?.label ?? workflowStatus(run().status)}
      tone={verdict()?.tone ?? run().status}
      elapsed={elapsed()}
    >
      {props.children}
    </WorkflowHeading>
  );
}

export function WorkflowPhases(props: { run: WorkflowRun }) {
  const phases = createMemo(() => props.run.phases);
  return (
    <Show when={phases().length}>
      <div class={styles.rail}>
        <Keyed each={phases()} by={(phase) => phase.title}>
          {(phase) => (
            <span
              class={styles.phase}
              data-tone={phase().status}
              data-tooltip={phase().detail ?? phase().title}
              data-tooltip-overflow="true"
              aria-current={phase().status === "running" ? "step" : undefined}
            >
              <span translate="no">{phase().title}</span>
              <span class={sidebar.srOnly}>{workflowStatus(phase().status)}</span>
            </span>
          )}
        </Keyed>
      </div>
    </Show>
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
            const label = createMemo(
              () =>
                call().label || call().phase || call().profileId || call().model || call().provider,
            );
            const badge = createMemo(
              () => call().summaryBadge?.label ?? workflowStatus(call().status),
            );
            return (
              <BaseButton
                class={styles.worker}
                disabled={!child()}
                data-host-id={host() ?? ""}
                data-thread-key=""
                data-thread-id={child() ? toHostKey(host(), child() ?? "") : undefined}
                data-tooltip={label()}
                data-tooltip-overflow="true"
                data-tone={call().summaryBadge?.tone ?? call().status}
              >
                <ModelIcon
                  brand={resolveModelBrand(call().model, call().provider)}
                  label={call().model || call().provider}
                  size={14}
                  monochrome
                />
                <span class={styles.label} translate="no">
                  {label()}
                </span>
                <span class={styles.status}>{badge()}</span>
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
        if (active) context.reveal(owner, launch.runId);
      }
    } catch (e) {
      setError(daemonErrorText(e));
    } finally {
      setPending(false);
    }
  };
  let active = true;
  onCleanup(() => {
    active = false;
  });
  const confirm = createArmConfirm({ targetKey: key, onConfirm: perform });
  const armed = createMemo(() => confirm.isArmed() || props.initialArmed === true);
  const interrupted = createMemo(() => run().status === "interrupted");
  const resumed = createMemo(() =>
    context
      .store()
      ?.runsFor(thread())
      .some((next) => next.resumeRunId === run().id),
  );
  return (
    <>
      <Show when={run().status === "running"}>
        <StopButton
          armed={armed()}
          stopping={pending()}
          aria-label={t("ui.actions.stop")}
          aria-description={
            armed() ? t("timeline.waiting.stopConfirm", { label: run().name }) : run().name
          }
          data-tooltip={armed() ? undefined : t("ui.actions.stop")}
          disabled={!available()}
          data-arm={key()}
          onClick={() => confirm.press()}
          onBlur={confirm.blur}
        />
      </Show>
      <Show when={interrupted()}>
        <span class={styles.cached}>
          {t("timeline.workflow.cached")} {[run().cachedCallCount, run().totalCalls].join("/")}
        </span>
        <Show when={!resumed()}>
          <Button
            variant="secondary"
            size="sm"
            disabled={!available()}
            aria-disabled={pending()}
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
