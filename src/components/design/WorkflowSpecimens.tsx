import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { createMemo, createSignal, For } from "solid-js";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed } from "../../lib/keyed";
import WorkflowSection from "../rightSidebar/WorkflowSection";
import { TimelineRow } from "../timeline/TimelineRow";
import WorkflowRow from "../timeline/WorkflowRow";
import { Caption, Specimen, useCopy, WidthFrame } from "./Specimen";
import styles from "./PrWatchSpecimens.module.css";

const thread = "buildbox:origin";
const offline = "mini:origin";
const actions = "buildbox:actions";
const long = "review-long-running-distributed-cache-invalidation-" + "performance".repeat(7);

export function WorkflowSpecimens() {
  const copy = useCopy();
  const start = new Date(Date.now() - 374000).toISOString();
  const finish = new Date().toISOString();
  const runs = createMemo(() => {
    const base: WorkflowRun = {
      id: "build",
      name: copy("build", long),
      originAgentId: "origin",
      description: "Verify cache invalidation",
      status: "running",
      phase: "Fix",
      phases: ["Build", "Review", "Fix", "Verify"].map((title, i) => ({
        title: i === 2 ? copy(title, long) : title,
        status: i < 2 ? "succeeded" : i === 2 ? "running" : "pending",
      })),
      startedAt: start,
      totalCalls: 2,
      completedCalls: 1,
      cachedCallCount: 0,
      calls: ["Build", "Fix"].map((label, i) => ({
        id: label,
        childThreadId: label,
        callIndex: i,
        provider: "codex",
        model: "gpt-5",
        label: copy(label, long),
        startedAt: start,
        status: i ? "running" : "succeeded",
        summaryBadge: i ? undefined : { label: "Committed", tone: "ok" },
      })),
    };
    function settled(
      id: string,
      status: WorkflowRun["status"],
      extra: Partial<WorkflowRun>,
    ): WorkflowRun {
      return {
        ...base,
        id,
        status,
        finishedAt: finish,
        completedCalls: status === "succeeded" ? 2 : 1,
        calls: base.calls.map((c) =>
          c.status === "running" ? { ...c, status, finishedAt: finish } : c,
        ),
        phases: base.phases.map((p) => (p.status === "running" ? { ...p, status } : p)),
        ...extra,
      };
    }
    return [
      base,
      {
        ...base,
        id: "armed",
        name: "review",
        phase: "Review",
        phases: [{ title: "Review", status: "running" as const }],
        calls: [
          { ...base.calls[1]!, id: "logic", label: "Astra" },
          {
            ...base.calls[1]!,
            id: "visual",
            label: "Neon",
            provider: "antigravity",
            model: "gemini-3-pro",
          },
        ],
      },
      settled("ready", "succeeded", {
        display: {
          verdict: { label: "Ready", tone: "ok" },
          summary: copy("One fix round, no findings remaining", long),
          badge: { text: copy("a2179d3", long), copy: "a2179d3eb7a1", mono: true },
        },
      }),
      settled("review", "succeeded", {
        name: "review",
        description: "Review cache changes",
        display: {
          verdict: { label: "2 findings", tone: "warn" },
          summary: "Review found two issues with isolated fixtures",
          badge: { text: "a2179d3", mono: true },
          items: [
            {
              tag: { label: "P1", tone: "danger" },
              title: copy("server/launcher.ts:53", long),
              titleMono: true,
              meta: "Neon",
              detail: "The login shell prepends Homebrew paths to isolated fixtures.",
            },
            {
              tag: { label: "P2", tone: "warn" },
              title: "scripts/backend.ts:9",
              titleMono: true,
              detail: "Appending the host path leaks local tools into the test catalog.",
            },
          ],
        },
      }),
      settled("audit", "succeeded", {
        name: "audit-imports",
        phase: "Scan src/lib",
        phases: [],
        result: { checked: 14, cycles: 0, unused: [copy("src/lib/legacy.ts", long)] },
      }),
      settled("failed", "failed", {
        errorSummary: "One finding remains after two fix rounds.",
        error: "Error: Review blocked at c891e04. The cache still serves stale entries.",
      }),
      settled("interrupted", "interrupted", {
        cachedCallCount: 1,
        errorSummary: "The server restarted during Fix.",
      }),
      settled("stopped", "stopped", { phase: "Stopped during Fix" }),
    ];
  });
  const [target, setTarget] = createSignal<{ thread: string; id: string } | null>(null);
  const store = {
    runsFor: (key: string | null) => {
      const all = runs();
      if (key === offline)
        return all.filter((run) => run.id === "interrupted" || run.id === "build");
      if (key === actions)
        return all.filter((run) => ["armed", "interrupted", "failed"].includes(run.id));
      return all;
    },
    available: (host: string | null) => host !== "mini",
    result: async () => null,
    stop: async () => runs()[0]!,
    resume: async () => ({ ...runs()[0]!, status: "running" as const, runId: "build" }),
  };
  const context = {
    store: () => store,
    reveal: (owner: string, id: string) => setTarget({ thread: owner, id }),
    target,
    clear: () => setTarget(null),
  };
  return (
    <WorkflowContext.Provider value={context}>
      <Specimen title="Workflows" source="WorkflowRow.tsx MessageCard.tsx" wide>
        <WidthFrame>
          <div class={styles.thread} data-host-id={hostIdFromKey(thread) ?? ""}>
            <TimelineRow
              item={{
                key: "workflow-user",
                type: "user_message",
                text: "Review cache invalidation and check reconnects.",
              }}
              isTurnStart
            />
            <WorkflowRow
              thread={thread}
              id="review"
              itemKey="launch"
              launch={{
                runId: "review",
                name: "review",
                description: "Review cache changes",
                resumeRunId: "",
              }}
            />
            <TimelineRow
              item={{
                key: "workflow-reply",
                type: "assistant_message",
                text: "I started the review. I’ll follow up when the checks finish.",
                timestamp: start,
              }}
              isTurnEnd
            />
            <WorkflowRow thread={thread} id="review" itemKey="end" timestamp={finish} />
            <For each={[false, true]}>
              {(open) => (
                <>
                  <Caption>{open ? "Expanded" : "Closed"}</Caption>
                  <Keyed each={runs().slice(2)} by={(run) => run.id}>
                    {(run) => (
                      <WorkflowRow
                        thread={thread}
                        id={run().id}
                        itemKey={run().id + String(open)}
                        initialOpen={open}
                        timestamp={finish}
                      />
                    )}
                  </Keyed>
                </>
              )}
            </For>
          </div>
        </WidthFrame>
      </Specimen>
      <Specimen title="Workflows in the right sidebar" source="WorkflowSection.tsx">
        <div class={styles.pane} data-host-id={hostIdFromKey(thread) ?? ""}>
          <WorkflowSection thread={thread} armedId="armed" />
        </div>
      </Specimen>
      <Specimen title="Workflow actions" source="WorkflowSection.tsx">
        <div class={styles.pane} data-host-id={hostIdFromKey(actions) ?? ""}>
          <WorkflowSection thread={actions} armedId="armed" initialOpenId="failed" />
        </div>
      </Specimen>
      <Specimen title="Workflows offline" source="WorkflowSection.tsx">
        <div class={styles.pane} data-host-id={hostIdFromKey(offline) ?? ""}>
          <WorkflowSection thread={offline} />
        </div>
      </Specimen>
    </WorkflowContext.Provider>
  );
}
