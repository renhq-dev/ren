import type { WorkflowCall, WorkflowRun } from "@ren/protocol/ren/workflows";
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
