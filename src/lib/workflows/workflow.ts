import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { t } from "../i18n/runtime";

export const workflowWakeId = (id?: string) => /^workflow:([^:\s]+):terminal$/.exec(id ?? "")?.[1];

export function isWorkflowWake(item: { type: string; messageId?: string }) {
  return item.type === "user_message" && Boolean(workflowWakeId(item.messageId));
}

export function workflowStatus(status: WorkflowRun["status"] | "pending") {
  return t(`timeline.workflow.${status}`);
}

export function workflowPreview(run: WorkflowRun) {
  const item = run.display?.items?.[0];
  return (
    run.display?.summary ||
    run.errorSummary ||
    item?.detail ||
    item?.title ||
    run.phase ||
    run.description ||
    run.display?.badge?.text
  );
}

export function workflowGroups(runs: readonly WorkflowRun[]) {
  const resumed = new Set(runs.map((run) => run.resumeRunId));
  const active: WorkflowRun[] = [];
  const settled: WorkflowRun[] = [];
  for (const run of runs) {
    if (run.status === "running" || (run.status === "interrupted" && !resumed.has(run.id)))
      active.push(run);
    else settled.push(run);
  }
  return { active, settled };
}
