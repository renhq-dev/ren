import type { WorkflowCall, WorkflowRun } from "@ren/protocol/ren/workflows";
import { t } from "../i18n/runtime";

export const workflowWakeId = (id?: string) => /^workflow:([^:\s]+):terminal$/.exec(id ?? "")?.[1];

export function isWorkflowWake(item: { type: string; messageId?: string }) {
  return item.type === "user_message" && Boolean(workflowWakeId(item.messageId));
}

export function workflowStatus(status: WorkflowRun["status"] | "pending") {
  return t(`timeline.workflow.${status}`);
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

export function workflowProgress(run: WorkflowRun) {
  const index = run.phases.findIndex((phase) => phase.status === run.status);
  const title = run.phases[index]?.title || run.phase;
  const matches = (label: string) => label.trim().toLowerCase() === title?.trim().toLowerCase();
  const redundant =
    (run.phases.length <= 1 && matches(run.name)) ||
    run.calls.some((call) => call.status === run.status && matches(workerLabel(call)));
  return {
    title: redundant ? undefined : title,
    step: run.phases.length > 1 && index >= 0 ? `${index + 1}/${run.phases.length}` : undefined,
  };
}

export function workflowVerdict(label: string | undefined, status: WorkflowRun["status"]) {
  return (
    label?.replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase()) || workflowStatus(status)
  );
}
