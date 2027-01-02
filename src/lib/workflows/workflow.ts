import { toHostKey, type HostId } from "../daemon/hostRef";
import type { HostedWorkflow } from "./workflowStore";
import type { WorkflowCall, WorkflowRun } from "@ren/protocol/ren/workflows";
import { createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { t } from "../i18n/runtime";

export const workflowWakeId = (id?: string) => /^workflow:([^:\s]+):terminal$/.exec(id ?? "")?.[1];

export function isWorkflowWake(item: { type: string; messageId?: string }) {
  return item.type === "user_message" && Boolean(workflowWakeId(item.messageId));
}

function workflowStatus(status: WorkflowRun["status"] | "pending") {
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

type WorkflowStageTone = WorkflowRun["status"] | WorkflowRun["phases"][number]["status"];

export type WorkflowSummaryStage =
  | {
      kind: "stage";
      prefix?: string | undefined;
      stage: string;
      tone: WorkflowStageTone;
    }
  | { kind: "prefix"; prefix: string }
  | { kind: "fallback"; fallback: string };

export function workflowSummaryStage(run: WorkflowRun): WorkflowSummaryStage {
  const active = workflowActivePhase(run);
  const stageTitle =
    active?.title || run.phase || run.calls.find((call) => call.status === "running")?.phase;
  const titled = Boolean(workflowTitle(run));
  const distinctStage =
    stageTitle && stageTitle.toLowerCase() !== run.name.toLowerCase() ? stageTitle : undefined;
  const tone = active?.status ?? run.status;
  if (titled && distinctStage)
    return { kind: "stage", prefix: run.name, stage: distinctStage, tone };
  if (distinctStage) return { kind: "stage", stage: distinctStage, tone };
  if (titled) return { kind: "prefix", prefix: run.name };
  return { kind: "fallback", fallback: t(`timeline.workflow.statusSentence.${run.status}`) };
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

export function visibleWorkflowPhases(run: WorkflowRun) {
  if (run.status !== "succeeded") return run.phases;
  const succeeded = run.status;
  const executed = new Set(run.calls.map((call) => call.phase).filter(Boolean));
  return run.phases.flatMap((phase) => {
    if (phase.status !== "pending") return [phase];
    return executed.has(phase.title) ? [{ ...phase, status: succeeded }] : [];
  });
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

type WorkflowRef = { id: string; hostId?: HostId | null };

export function workflowKey(run: WorkflowRef) {
  return toHostKey(run.hostId, run.id);
}

export function createWorkflowOpenState(options: {
  scopeKey: Accessor<string>;
  initialOpenIds?: Accessor<readonly string[] | undefined>;
}) {
  const scope = createMemo(options.scopeKey);
  const [openIds, setOpenIds] = createSignal<ReadonlySet<string>>(() => {
    scope();
    return new Set(untrack(() => options.initialOpenIds?.() ?? []));
  });

  const isOpen = (run: WorkflowRef) => openIds().has(workflowKey(run));

  const setOpen = (run: WorkflowRef, nextOpen: boolean) => {
    const key = workflowKey(run);
    setOpenIds((prev) => {
      if (prev.has(key) === nextOpen) return prev;
      const next = new Set(prev);
      if (nextOpen) next.add(key);
      else next.delete(key);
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

export function activeWorkflows(runs: readonly HostedWorkflow[]) {
  const resumed = new Set(
    runs.flatMap((run) => (run.resumeRunId ? [toHostKey(run.hostId, run.resumeRunId)] : [])),
  );
  return runs.filter(
    (run) =>
      run.status === "running" || (run.status === "interrupted" && !resumed.has(workflowKey(run))),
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

type WorkflowPillTone = "success" | "warn" | "danger" | "accent" | "neutral";

const WORKFLOW_PILL_TONES: Readonly<Record<string, WorkflowPillTone>> = {
  ok: "success",
  succeeded: "success",
  warn: "warn",
  interrupted: "warn",
  danger: "danger",
  failed: "danger",
  running: "accent",
  neutral: "neutral",
  stopped: "neutral",
};

export function workflowPillTone(tone: string | undefined): WorkflowPillTone | undefined {
  return tone ? WORKFLOW_PILL_TONES[tone] : undefined;
}

function stripWorkflowDisplay(value: unknown): { value: unknown; hasExtra: boolean } {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const entries = Object.entries(value).filter(([key]) => key !== "display");
    if (entries.length === 0) return { value, hasExtra: false };
    return { value: Object.fromEntries(entries), hasExtra: true };
  }
  return { value, hasExtra: value !== undefined };
}

export function workflowRawResult(run: WorkflowRun): unknown {
  if (run.result === undefined) return undefined;
  if (!run.display) return run.result;
  const stripped = stripWorkflowDisplay(run.result);
  return stripped.hasExtra ? stripped.value : undefined;
}

export function hasWorkflowRawResult(run: WorkflowRun): boolean {
  return workflowRawResult(run) !== undefined || Boolean(run.resultOmitted);
}

export function formatWorkflowRawResult(value: unknown, stripDisplay: boolean): string {
  const target = stripDisplay ? stripWorkflowDisplay(value).value : value;
  return JSON.stringify(target, null, 2);
}
