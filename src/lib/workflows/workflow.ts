import type { WorkflowCall, WorkflowRun } from "@ren/protocol/ren/workflows";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { shouldCollapseList } from "../collapsibleList";
import { t } from "../i18n/runtime";

export const workflowWakeId = (id?: string) => /^workflow:([^:\s]+):terminal$/.exec(id ?? "")?.[1];

export function isWorkflowWake(item: { type: string; messageId?: string }) {
  return item.type === "user_message" && Boolean(workflowWakeId(item.messageId));
}

export function workflowStatus(status: WorkflowRun["status"] | "pending") {
  return t(`timeline.workflow.${status}`);
}

export function workflowTitle(run: Pick<WorkflowRun, "title" | "name">) {
  return run.title !== run.name ? run.title : undefined;
}

function workflowActivePhase(run: WorkflowRun) {
  return run.phases.find(
    (phase) =>
      phase.status === "running" || phase.status === "interrupted" || phase.status === "failed",
  );
}

export interface WorkflowSummaryStage {
  prefix?: string | undefined;
  stage?: string | undefined;
  tone?: string | undefined;
  fallback?: string | undefined;
}

export function workflowSummaryStage(run: WorkflowRun): WorkflowSummaryStage {
  const active = workflowActivePhase(run);
  const stageTitle =
    active?.title || run.phase || run.calls.find((call) => call.status === "running")?.phase;
  const titled = Boolean(workflowTitle(run));
  const distinctStage =
    stageTitle && stageTitle.toLowerCase() !== run.name.toLowerCase() ? stageTitle : undefined;
  const tone = active?.status ?? run.status;
  if (titled && distinctStage) return { prefix: run.name, stage: distinctStage, tone };
  if (distinctStage) return { stage: distinctStage, tone };
  if (titled) return { prefix: run.name };
  return { fallback: workflowStatus(run.status) };
}

export function workflowRunningWorkerCount(run: WorkflowRun) {
  return run.calls.filter((call) => call.status === "running").length;
}

export const MAX_WORKFLOW_SEGMENTS = 8;

export function workflowStageProgress(run: WorkflowRun): string {
  const activeIndex = run.phases.findIndex(
    (phase) =>
      phase.status === "running" || phase.status === "interrupted" || phase.status === "failed",
  );
  const step =
    activeIndex >= 0
      ? activeIndex + 1
      : Math.min(
          Math.max(run.phases.filter((phase) => phase.status === "succeeded").length, 1),
          run.phases.length,
        );
  return [step, run.phases.length].join("/");
}

export function workflowHasSidebarDetails(run: WorkflowRun) {
  return run.phases.length > 1 || run.calls.length > 0 || run.status !== "running";
}

export interface WorkflowActionState {
  pending: Accessor<boolean>;
  setPending: (value: boolean) => void;
  error: Accessor<string>;
  setError: (value: string) => void;
}

export function createWorkflowActionState(): WorkflowActionState {
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal("");
  return { pending, setPending, error, setError };
}

interface OpenOverride {
  open: boolean;
  status: WorkflowRun["status"];
}

export function createWorkflowOpenState(options: {
  runs: Accessor<readonly WorkflowRun[]>;
  scopeKey: Accessor<string>;
}) {
  const scope = createMemo(options.scopeKey);
  const [overrides, setOverrides] = createSignal<ReadonlyMap<string, OpenOverride>>(() => {
    scope();
    return new Map();
  });
  const [initialOpen, setInitialOpen] = createSignal<ReadonlyMap<string, boolean>>(() => {
    scope();
    return new Map();
  });

  createEffect(
    () => options.runs().map((run) => ({ id: run.id, status: run.status })),
    (runs) => {
      const prev = untrack(initialOpen);
      const activeIds = new Set(runs.map((run) => run.id));
      let changed = false;
      for (const id of prev.keys()) {
        if (!activeIds.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed && runs.every((run) => prev.has(run.id))) return;
      const next = new Map<string, boolean>();
      const collapse = shouldCollapseList(runs.length);
      for (const run of runs) {
        next.set(run.id, prev.get(run.id) ?? (run.status === "interrupted" || !collapse));
      }
      setInitialOpen(next);
    },
  );

  const isOpen = (run: WorkflowRun) => {
    const override = overrides().get(run.id);
    if (override && (override.status === run.status || run.status !== "interrupted")) {
      return override.open;
    }
    if (run.status === "interrupted") return true;
    const seeded = initialOpen().get(run.id);
    if (seeded !== undefined) return seeded;
    return !shouldCollapseList(options.runs().length);
  };

  const setOpen = (run: WorkflowRun, nextOpen: boolean) => {
    setOverrides((prev) => {
      const next = new Map(prev);
      next.set(run.id, { open: nextOpen, status: run.status });
      return next;
    });
  };

  return { isOpen, setOpen };
}

export function workflowWaitingDetail(run: WorkflowRun) {
  const call = run.calls.find((entry) => entry.status === "running");
  const stage =
    run.phase || run.phases.find((phase) => phase.status === "running")?.title || call?.phase;
  const worker = call && (call.profileId || call.label || call.model || call.provider);
  const template = workflowTitle(run) ? run.name : "";
  const distinctStage = stage?.toLowerCase() !== run.name.toLowerCase() ? stage : "";
  const trail =
    template && distinctStage
      ? t("timeline.workflow.stageTrail", { name: template, stage: distinctStage })
      : template || distinctStage;
  if (!worker || worker === stage) return trail || workflowStatus(run.status);
  return trail ? t("timeline.workflow.withWorker", { trail, worker }) : worker;
}

export function workflowPreview(run: WorkflowRun) {
  return run.display?.summary || run.errorSummary;
}

export function activeWorkflows(runs: readonly WorkflowRun[]) {
  const resumed = new Set(runs.map((run) => run.resumeRunId));
  return runs.filter(
    (run) => run.status === "running" || (run.status === "interrupted" && !resumed.has(run.id)),
  );
}

export function workerLabel(call: WorkflowCall) {
  return call.label || call.phase || call.profileId || call.model || call.provider;
}

export function workflowVerdict(label: string | undefined, status: WorkflowRun["status"]) {
  return (
    label?.replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase()) || workflowStatus(status)
  );
}
