import type { JSX } from "@solidjs/web";
import type { HostedWorkflow } from "../../lib/workflows/workflowStore";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import Check from "@lucide/solid/icons/check";
import ListTree from "@lucide/solid/icons/list-tree";
import { createMemo, createUniqueId, For, Show, useContext } from "solid-js";
import { relativeHost, toHostKey } from "../../lib/daemon/hostRef";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { daemonErrorText } from "../../lib/daemon/daemonRpc";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import {
  activeWorkflows,
  createWorkflowActionState,
  visibleWorkflowPhases,
  workerLabel,
  workflowPillTone,
  workflowTitle,
  workflowVerdict,
  type WorkflowActionState,
} from "../../lib/workflows/workflow";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { Pill } from "../ui/Pill";
import { SectionHeader } from "../ui/SectionHeader";
import { Shimmer } from "../ui/Shimmer";
import { StateGlyph } from "../shared/StateGlyph";
import { StopButton } from "../ui/StopButton";
import sidebar from "./RightSidebar.module.css";
import styles from "./Workflow.module.css";

export interface WorkflowProps {
  run: HostedWorkflow;
  thread: string;
}

export function WorkflowTitle(props: { run: Pick<WorkflowRun, "name" | "title"> }) {
  return (
    <Show when={workflowTitle(props.run)}>
      {(title) => (
        <span class={styles.title} translate="no">
          <bdi>{title()}</bdi>
        </span>
      )}
    </Show>
  );
}

export function WorkflowHeading(props: {
  hostTag?: JSX.Element;
  titled?: boolean;
  name: string;
  label: string | undefined;
  tone?: string | undefined;
  elapsed?: number | undefined;
}) {
  const pillTone = createMemo(() =>
    props.tone === "neutral" ? "neutral" : workflowPillTone(props.tone),
  );
  const isSuccess = createMemo(() => pillTone() === "success");
  return (
    <span class={styles.heading} data-tone={props.tone}>
      <ListTree size={14} strokeWidth={1.85} aria-hidden="true" />
      <span
        class={styles.name}
        data-muted={props.titled || undefined}
        translate="no"
        data-tooltip={props.name}
        data-tooltip-overflow="true"
      >
        <bdi>{props.name}</bdi>
      </span>
      {props.hostTag}
      <Show when={props.label}>
        {(label) => (
          <Show
            when={pillTone()}
            fallback={
              <span class={styles.status} data-tooltip={label()} data-tooltip-overflow="true">
                {label()}
              </span>
            }
          >
            {(tone) => (
              <Pill size="xs" tone={tone()} class={styles.verdict}>
                <Show when={isSuccess()}>
                  <Check size={11} strokeWidth={2} aria-hidden="true" />
                </Show>
                <span
                  class={styles.verdictLabel}
                  data-tooltip={label()}
                  data-tooltip-overflow="true"
                >
                  {label()}
                </span>
              </Pill>
            )}
          </Show>
        )}
      </Show>
      <Show when={Number.isFinite(props.elapsed)}>
        <span class={styles.age}>{formatElapsedSeconds(props.elapsed ?? 0)}</span>
      </Show>
    </span>
  );
}

export function RunHeading(props: {
  run: WorkflowRun;
  hostTag?: JSX.Element;
  now?: number | undefined;
  showElapsed?: boolean | undefined;
}) {
  const run = createMemo(() => props.run);
  const elapsed = createMemo(() => {
    if (props.showElapsed === false) return undefined;
    const end = run().finishedAt;
    return (end ? Date.parse(end) : (props.now ?? Number.NaN)) - Date.parse(run().startedAt);
  });
  const verdict = createMemo(() => run().display?.verdict);
  return (
    <WorkflowHeading
      hostTag={props.hostTag}
      name={run().name}
      titled={Boolean(workflowTitle(run()))}
      label={workflowVerdict(verdict()?.label, run().status)}
      tone={verdict()?.tone ?? run().status}
      elapsed={elapsed()}
    />
  );
}

export function WorkflowPhases(props: { run: WorkflowRun; live: boolean }) {
  const headingId = createUniqueId();
  const phases = createMemo(() => visibleWorkflowPhases(props.run));
  const multiple = createMemo(() => phases().length > 1);
  return (
    <Show when={multiple()}>
      <div class={styles.group}>
        <SectionHeader id={headingId} class={styles.groupHeading}>
          {t("timeline.workflow.stages")}
        </SectionHeader>
        <ol class={styles.trail} aria-labelledby={headingId}>
          <For keyed={false} each={phases()}>
            {(phase) => {
              const status = createMemo(() => phase().status);
              const statusLabel = createMemo(() =>
                t(`timeline.workflow.statusSentence.${status()}`),
              );
              const current = createMemo(
                () => status() === "running" || status() === "interrupted" || status() === "failed",
              );
              return (
                <li
                  class={styles.phase}
                  tabindex={0}
                  aria-label={[phase().title, statusLabel()].join(" ")}
                  data-tone={status()}
                  data-tooltip={statusLabel()}
                  data-tooltip-overflow-text={phase().title}
                  data-tooltip-no-warm="true"
                  aria-current={current() ? "step" : undefined}
                  translate="no"
                >
                  <Shimmer active={props.live && status() === "running"}>
                    {() => <span>{phase().title}</span>}
                  </Shimmer>
                </li>
              );
            }}
          </For>
        </ol>
      </div>
    </Show>
  );
}

export function WorkflowWorkers(props: WorkflowProps & { live?: boolean }) {
  const headingId = createUniqueId();
  const host = createMemo(() => props.run.hostId);
  return (
    <Show when={props.run.calls.length}>
      <div
        class={styles.workers}
        data-host-id={host() ?? ""}
        role="group"
        aria-labelledby={headingId}
      >
        <SectionHeader id={headingId} class={styles.groupHeading}>
          {t("timeline.workflow.subagents")}
        </SectionHeader>
        <Keyed each={props.run.calls} by={(call) => call.id}>
          {(call) => {
            const child = createMemo(() => call().childThreadId);
            const tone = createMemo(() => call().summaryBadge?.tone ?? call().status);
            const label = createMemo(() => workerLabel(call()));
            const badge = createMemo(() =>
              call().status === "running"
                ? t("threads.status.working")
                : workflowVerdict(call().summaryBadge?.label, call().status),
            );
            return (
              <BaseButton
                class={`${sidebar.navRow} ${styles.worker}`}
                disabled={!child()}
                data-host-id={host() ?? ""}
                data-thread-key=""
                data-thread-id={child() ? toHostKey(host(), child() ?? "") : undefined}
                data-tone={tone()}
              >
                <StateGlyph
                  kind={
                    props.live && call().status === "running"
                      ? "working"
                      : call().status === "failed"
                        ? "failed"
                        : "idle"
                  }
                  model={call().model}
                  harness={call().provider}
                />
                <span
                  class={styles.label}
                  translate="no"
                  data-tooltip={label()}
                  data-tooltip-overflow="true"
                >
                  <bdi>{label()}</bdi>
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

export function WorkflowAction(
  props: WorkflowProps & {
    initialArmed?: boolean;
    stopClass?: string | undefined;
    actionState?: WorkflowActionState | undefined;
    onError?: ((message: string) => void) | undefined;
    resumeOnly?: boolean;
  },
) {
  const context = useContext(PluginFeaturesContext).workflows;
  const { primaryHostId } = useContext(HostRuntimeContext);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => props.run.hostId);
  const run = createMemo(() => props.run);
  const originHost = createMemo(() => {
    const origin = run().originServerId;
    return origin ? relativeHost(origin, primaryHostId()) : host();
  });
  const key = createMemo(() => toHostKey(host(), run().id));
  const onError = createMemo(() => props.onError);
  const fallbackState = createWorkflowActionState();
  const state = createMemo(() => props.actionState ?? fallbackState);
  const pending = createMemo(() => state().pending());
  const error = createMemo(() => state().error());
  const blocked = useBlockedAction(host, () => context.store()?.available(host()));
  const originBlocked = useBlockedAction(originHost, () =>
    context.store()?.available(originHost()),
  );
  const resumeBlocked = createMemo(() =>
    run().originServerId ? (blocked() ?? originBlocked()) : blocked(),
  );
  const reportError = (targetState: WorkflowActionState, message: string) => {
    targetState.setError(message);
    onError()?.(message);
  };
  const perform = async () => {
    const store = context.store();
    const currentState = state();
    const status = run().status;
    const guard = status === "interrupted" ? resumeBlocked() : blocked();
    if (!store || currentState.pending() || guard) return;
    const owner = thread();
    const id = run().id;
    const hostId = host();
    reportError(currentState, "");
    currentState.setPending(true);
    try {
      if (status === "running") await store.stop(hostId, id);
      else if (status === "interrupted") {
        const launch = await store.resume(hostId, id);
        context.reveal(owner, toHostKey(hostId, launch.runId));
      }
    } catch (e) {
      reportError(currentState, daemonErrorText(e));
    } finally {
      currentState.setPending(false);
    }
  };
  const confirm = createArmConfirm({
    targetKey: () => (blocked() ? null : key()),
    onConfirm: perform,
  });
  const armed = createMemo(() => confirm.isArmed() || props.initialArmed === true);
  const target = createMemo(() => workflowTitle(run()) ?? run().name);
  const interrupted = createMemo(() => run().status === "interrupted");
  const resumable = createMemo(() =>
    activeWorkflows(context.store()?.runsFor(thread()) ?? []).some(
      (active) => active.id === run().id && active.hostId === host(),
    ),
  );
  return (
    <>
      <Show when={run().status === "running"}>
        <StopButton
          armed={armed()}
          stopping={pending()}
          class={
            props.stopClass ??
            `${sidebar.bgStop} ${armed() || pending() ? sidebar.bgStopArmed : ""}`
          }
          aria-label={
            pending()
              ? t("rightSidebar.activity.stopping", { label: target() })
              : armed()
                ? t("timeline.waiting.stopConfirm", { label: target() })
                : t("rightSidebar.activity.stopTarget", { label: target() })
          }
          data-tooltip={blocked() ?? (armed() ? undefined : t("ui.actions.stop"))}
          aria-disabled={blocked() ? "true" : "false"}
          data-arm={key()}
          onClick={() => confirm.press()}
          onBlur={confirm.blur}
        />
      </Show>
      <Show when={interrupted()}>
        <Show when={!props.resumeOnly}>
          <span class={styles.cached}>
            {t("timeline.workflow.saved", {
              saved: run().cachedCallCount,
              count: run().totalCalls,
            })}
          </span>
        </Show>
        <Show when={resumable()}>
          <Button
            variant="secondary"
            size="sm"
            data-tooltip={resumeBlocked()}
            aria-disabled={resumeBlocked() || pending() ? "true" : "false"}
            pending={pending()}
            onKeyDown={blockRepeatedEnter}
            onClick={() => void perform()}
          >
            {t("timeline.workflow.resume")}
          </Button>
        </Show>
      </Show>
      <Show when={!props.resumeOnly && !onError() && error()}>
        <span class={styles.error} role="alert">
          {error()}
        </span>
      </Show>
    </>
  );
}
