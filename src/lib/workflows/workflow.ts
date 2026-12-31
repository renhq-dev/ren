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
