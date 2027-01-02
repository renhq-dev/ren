import { defaultHostRuntime, HostRuntimeContext } from "../../lib/hostRuntime";
import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import type { SwarmRun } from "@ren/protocol/ren/swarm";
import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { createMemo, createSignal, For } from "solid-js";
import { asHostId, hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed } from "../../lib/keyed";
import type { SwarmStore } from "../../lib/swarm/swarmStore";
import SwarmSection from "../rightSidebar/SwarmSection";
import WorkflowSection from "../rightSidebar/WorkflowSection";
import SwarmRow from "../timeline/SwarmRow";
import { TimelineRow } from "../timeline/TimelineRow";
import WorkflowRow from "../timeline/WorkflowRow";
import { Caption, Specimen, useCopy, WidthFrame } from "./Specimen";
import styles from "./PrWatchSpecimens.module.css";

const thread = "buildbox:origin";
const offline = "mini:origin";
const implement = "buildbox:implement";
const verify = "buildbox:verify";
const long = "review-long-running-distributed-cache-invalidation-" + "performance".repeat(7);

export function WorkflowSpecimens() {
  const copy = useCopy();
  const start = new Date(Date.now() - 374000).toISOString();
  const finish = new Date().toISOString();
  const runs = createMemo(() => {
    const base: WorkflowRun = {
      id: "build",
      name: copy("build", long),
      title: copy("Cache invalidation", "invalidation".repeat(10)),
      originAgentId: "origin",
      description: "Verify cache invalidation",
      status: "running",
      phase: "Fix",
      phases: ["Implement", "Review", "Fix", "Verify"].map((title, i) => ({
        title: i === 2 ? copy(title, long) : title,
        status: i < 2 ? "succeeded" : i === 2 ? "running" : "pending",
      })),
      startedAt: start,
      totalCalls: 3,
      completedCalls: 2,
      cachedCallCount: 0,
      calls: ["astra", "neon", "astra"].map((label, i) => ({
        id: String(i),
        childThreadId: label + i,
        callIndex: i,
        provider: i === 1 ? "antigravity" : "codex",
        model: i === 1 ? "gemini-3-pro" : "gpt-5",
        label: copy(label, long),
        startedAt: start,
        status: i === 2 ? "running" : "succeeded",
        summaryBadge:
          i === 2
            ? undefined
            : i
              ? { label: "2 findings", tone: "warn" }
              : { label: "committed", tone: "ok" },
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
        completedCalls: status === "succeeded" ? 3 : 2,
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
        title: copy("Reconnect handling", long),
        totalCalls: 2,
        completedCalls: 1,
        phase: "Review",
        phases: [{ title: "Review", status: "running" as const }],
        calls: [
          {
            ...base.calls[1]!,
            id: "logic",
            label: "neon (logic)",
            summaryBadge: { label: "passed", tone: "ok" as const },
          },
          {
            ...base.calls[2]!,
            id: "visual",
            childThreadId: "opus",
            label: "opus (visual)",
            provider: "claude",
            model: "claude-opus-4-6",
          },
        ],
      },
      {
        ...base,
        id: "parallel",
        title: "Workflow shimmer",
        calls: [base.calls[2]!],
        totalCalls: 1,
        completedCalls: 0,
      },
      {
        ...base,
        id: "untitled",
        title: undefined,
        name: "audit-imports",
        phases: [],
        phase: undefined,
        calls: [],
        totalCalls: 0,
        completedCalls: 0,
      },
      settled("ready", "succeeded", {
        display: {
          verdict: { label: "ready", tone: "ok" },
          summary: copy("One fix round, no findings remaining", long),
          items: [
            { title: "Stream cache", detail: "No stale entries after reconnect.", meta: "Astra" },
          ],
          badge: { text: copy("a2179d3", long), copy: "a2179d3eb7a1", mono: true },
        },
        result: { status: "READY", finalCommit: "a2179d3eb7a1", checks: ["Vitest passed"] },
      }),
      settled("review-pass", "succeeded", {
        name: "review",
        title: "Delivery fix re-review",
        phase: "Review",
        phases: [],
        description: "Review delivery fixes",
        calls: [
          {
            ...base.calls[0]!,
            label: "Astra",
            status: "succeeded",
            summaryBadge: { label: "passed", tone: "ok" },
          },
        ],
        display: {
          verdict: { label: "passed", tone: "ok" },
          summary: "Both scoped P2 findings are resolved across 3 files.",
          badge: { text: "7820471..e3e8873", copy: "7820471..e3e8873", mono: true },
          items: [
            {
              title: "Notes",
              meta: "Astra",
              detail:
                "Failed unacknowledged direct sends remain retryable. Service steers respect Stop-held provider switches.",
            },
            {
              title: "Unverified",
              meta: "Astra",
              detail: "Read-only source review without rerunning suites.",
            },
          ],
        },
        result: {
          verdict: "PASS",
          seatCount: 1,
          findings: [],
          notes: ["Astra: Both scoped P2 findings are resolved."],
          unverified: ["Astra: Read-only source review without rerunning suites."],
        },
      }),
      settled("review", "succeeded", {
        name: "review",
        title: "Isolate the login shell",
        phase: "Review",
        phases: [{ title: "Review", status: "succeeded" }],
        description: "Review cache changes",
        calls: ["Neon", "Astra"].map((name, i) => ({
          ...base.calls[i]!,
          label: name + " review",
          provider: i ? "codex" : "antigravity",
          model: i ? "gpt-5" : "gemini-3-pro",
          summaryBadge: { label: "1 finding", tone: "warn" },
        })),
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
              meta: "Astra",
              titleMono: true,
              detail: "Appending the host path leaks local tools into the test catalog.",
            },
          ],
        },
      }),
      settled("audit", "succeeded", {
        name: "audit-imports",
        title: undefined,
        phase: "Scan src/lib",
        calls: [{ ...base.calls[0]!, label: "Scan imports", summaryBadge: undefined }],
        phases: [],
        result: { checked: 14, cycles: 0, unused: [copy("src/lib/legacy.ts", long)] },
      }),
      settled("failed", "failed", {
        errorSummary: "One finding remains after two fix rounds.",
        error: "Error: Review blocked at c891e04. The cache still serves stale entries.",
      }),
      settled("interrupted", "interrupted", {
        title: "Stream reconnects",
        cachedCallCount: 2,
        errorSummary: "The host restarted during Fix.",
      }),
      settled("stopped", "stopped", { errorSummary: "Stopped during Fix." }),
    ];
  });
  const [target, setTarget] = createSignal<{ thread: string; id: string } | null>(null);
  const store = {
    runsFor: (key: string | null) => {
      const all = runs().map((run) => ({ ...run, hostId: hostIdFromKey(key) }));
      if (key === offline)
        return all.filter((run) => run.id === "interrupted" || run.id === "build");
      if (key === implement)
        return [
          {
            ...all[0]!,
            phase: "Implement",
            phases: all[0]!.phases.map((phase, i) => ({
              ...phase,
              status: i === 0 ? ("running" as const) : ("pending" as const),
            })),
            calls: [{ ...all[0]!.calls[2]!, callIndex: 0 }],
            totalCalls: 1,
            completedCalls: 0,
          },
        ];
      if (key === verify) {
        const parallelRun = {
          ...all[1]!,
          completedCalls: 0,
          calls: all[1]!.calls.map((call) => ({
            ...call,
            status: "running" as const,
            summaryBadge: undefined,
          })),
          name: "build",
          phase: "Verify",
          phases: all[0]!.phases.map((phase, i) => ({
            ...phase,
            status: i === 3 ? ("running" as const) : ("succeeded" as const),
          })),
        };
        return [
          parallelRun,
          {
            ...parallelRun,
            id: "remote-verify",
            hostId: asHostId("mbp"),
            originServerId: "buildbox",
            title: copy("Remote verification", long),
          },
        ];
      }
      return all;
    },
    pending: () => false,
    available: (host?: string | null) => host !== "mini",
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
  const hostRuntime = {
    ...defaultHostRuntime,
    hostLabel: (id: string | null | undefined) =>
      id === "mbp" ? "mbp" : id === "buildbox" ? "Buildbox" : id === "mini" ? "Mini" : null,
  };
  return (
    <HostRuntimeContext value={hostRuntime}>
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, workflows: context }}>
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
                  title: "Isolate the login shell",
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
              <Caption>Running</Caption>
              <WorkflowRow
                thread={thread}
                id="build"
                itemKey="live"
                launch={{
                  runId: "build",
                  name: copy("build", long),
                  title: copy("Cache invalidation", "invalidation".repeat(10)),
                  description: "Verify cache invalidation",
                  resumeRunId: "",
                }}
              />
              <WorkflowRow
                thread={thread}
                id="armed"
                itemKey="live-review"
                launch={{
                  runId: "armed",
                  name: "review",
                  title: copy("Reconnect handling", long),
                  description: copy("Check reconnects", long),
                  resumeRunId: "previous",
                }}
              />
              <For each={[false, true]}>
                {(open) => (
                  <>
                    <Caption>{open ? "Expanded" : "Closed"}</Caption>
                    <Keyed
                      each={runs().filter((run) => run.status !== "running")}
                      by={(run) => run.id}
                    >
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
        <Specimen title="First stage" source="WorkflowSection.tsx">
          <div class={styles.pane} data-host-id={hostIdFromKey(implement) ?? ""}>
            <WorkflowSection thread={implement} initialOpenIds={["build"]} />
          </div>
        </Specimen>
        <Specimen title="Parallel verification" source="WorkflowSection.tsx">
          <div class={styles.pane} data-host-id={hostIdFromKey(verify) ?? ""}>
            <WorkflowSection thread={verify} initialOpenIds={["armed"]} />
          </div>
        </Specimen>
        <Specimen
          title="Workflows offline"
          source="WorkflowSection.tsx"
          note="Elapsed time and progress stay in place. Focus Stop or Resume for the reason."
        >
          <div class={styles.pane} data-host-id={hostIdFromKey(offline) ?? ""}>
            <WorkflowSection thread={offline} initialOpenIds={["interrupted"]} offlineDelayMs={0} />
          </div>
        </Specimen>
      </PluginFeaturesContext>
    </HostRuntimeContext>
  );
}

export function SwarmSpecimens() {
  const copy = useCopy();
  const start = new Date(Date.now() - 480_000).toISOString();
  const finish = new Date().toISOString();
  const runs = createMemo<SwarmRun[]>(() => {
    const peers: SwarmRun["peers"] = [
      {
        agentId: "peer-1",
        name: "neon",
        provider: "antigravity",
        model: "gemini-3-pro",
        status: "signed_off",
        activity: "idle",
        lastReadId: 4,
        lastReadAt: finish,
        unreadCount: 0,
        commitCount: 1,
      },
      {
        agentId: "peer-2",
        name: "astra",
        provider: "codex",
        model: "gpt-5",
        status: "signed_off",
        activity: "idle",
        lastReadId: 4,
        lastReadAt: finish,
        unreadCount: 0,
        commitCount: 1,
      },
    ];
    const livePeers: SwarmRun["peers"] = [
      {
        agentId: "peer-live-1",
        name: "neon",
        provider: "antigravity",
        model: "gemini-3-pro",
        status: "active",
        activity: "working",
        lastReadId: 3,
        lastReadAt: finish,
        unreadCount: 0,
        commitCount: 1,
      },
      {
        agentId: "peer-live-2",
        name: "astra",
        provider: "codex",
        model: "gpt-5",
        status: "active",
        activity: "working",
        lastReadId: 3,
        lastReadAt: finish,
        unreadCount: 0,
        commitCount: 1,
      },
      {
        agentId: "peer-live-3",
        name: "opus",
        provider: "claude",
        model: "claude-opus-4-6",
        status: "signed_off",
        activity: "idle",
        lastReadId: 4,
        lastReadAt: finish,
        unreadCount: 0,
        commitCount: 1,
      },
    ];
    return [
      {
        id: "swarm-live",
        originAgentId: "origin",
        workspaceId: "ws-swarm-live",
        name: copy("timeline-audit", long),
        worktree: "/Users/sam/.local/state/ren/daemon/worktrees/ren/timeline-audit",
        branch: copy("w257-timeline-audit", `dev/${long}`),
        baseCommit: "f97968c6150274acc066b90390e33f55284b4c6c",
        status: "active",
        startedAt: start,
        peers: livePeers,
        signedOffCount: 1,
        claims: [],
        messageCount: 3,
        commitCount: 0,
        recentCommits: [],
      },
      {
        id: "swarm-finished",
        originAgentId: "origin",
        workspaceId: "ws-swarm-finished",
        name: copy("timeline-design-cards", long),
        worktree: "/Users/sam/.local/state/ren/daemon/worktrees/ren/timeline-design-cards",
        branch: copy("w243-timeline-cards", `dev/${long}`),
        baseCommit: "f97968c6150274acc066b90390e33f55284b4c6c",
        status: "finished",
        startedAt: start,
        finishedAt: finish,
        peers,
        signedOffCount: 2,
        claims: [],
        messageCount: 6,
        commitCount: 2,
        recentCommits: [
          {
            sha: "0bcd22134020dce08a6b204f00a19e9e76da3c16",
            shortSha: "0bcd221",
            subject: copy(
              "fix(timeline): unify cards, notices, and phone chapter switches",
              `fix(timeline): unify cards, notices, and phone chapter switches across ${long}`,
            ),
            files: ["src/components/timeline/TimelineMarkers.tsx"],
          },
          {
            sha: "546a4db2d47635e99f95f34914c2375019f8c2bc",
            shortSha: "546a4db",
            subject: "fix(timeline): preserve forced-color borders on search matches",
            files: ["src/components/timeline/TimelineRow.module.css"],
          },
        ],
      },
      {
        id: "swarm-stopped",
        originAgentId: "origin",
        workspaceId: "ws-swarm-stopped",
        name: copy("dialog-contrast-sweep", long),
        worktree: "/Users/sam/.local/state/ren/daemon/worktrees/ren/dialog-contrast-sweep",
        branch: "w245-dialog-contrast",
        baseCommit: "f97968c6150274acc066b90390e33f55284b4c6c",
        status: "stopped",
        startedAt: start,
        finishedAt: finish,
        worktreeAvailable: false,
        peers,
        signedOffCount: 1,
        claims: [],
        messageCount: 4,
        commitCount: 1,
        recentCommits: [
          {
            sha: "c5ef1b2da8c8552ee79bfd2c8f7bda2397438bba",
            shortSha: "c5ef1b2",
            subject: "fix(timeline): align dialogs and entities with design system",
            files: ["src/components/timeline/FilePreviewView.module.css"],
          },
        ],
      },
    ];
  });
  const [target, setTarget] = createSignal<ReturnType<SwarmStore["target"]>>(null);
  const [gitTarget, setGitTarget] = createSignal<ReturnType<SwarmStore["gitTarget"]>>(null);
  const swarmStore: SwarmStore = {
    threads: () => [],
    gitTarget,
    setGitTarget,
    runsFor: (key) =>
      key === thread ? runs().map((run) => ({ ...run, hostId: hostIdFromKey(key) })) : [],
    peerActivity: () => undefined,
    lookup: (_host, id) => runs().find((run) => run.id === id),
    pending: () => false,
    available: () => true,
    stop: async () => runs()[0]!,
    postNote: async (_host, _runId, body) => ({
      id: 1,
      kind: "user",
      sender: "user",
      createdAt: finish,
      body,
    }),
    getMessages: async () => ({ messages: [], nextCursor: 0 }),
    cachedGoal: () => null,
    getGoal: async (_host, id) => ({
      goal: "Verify swarm receipts",
      worktreeAvailable: id !== "swarm-stopped",
    }),
    target,
    open: (hostId, runId, byKeyboard = false, trigger = null) =>
      setTarget({ hostId, runId, byKeyboard, trigger }),
    close: () => setTarget(null),
  };
  return (
    <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms: swarmStore }}>
      <Specimen
        title="Swarms"
        source="SwarmRow.tsx MessageCard.tsx"
        note="Swarm launch receipts, finished and stopped terminal cards (collapsed and expanded), and the unavailable fallback share MessageCard framing with WorkflowRow."
        wide
      >
        <WidthFrame>
          <div class={styles.thread} data-host-id={hostIdFromKey(thread) ?? ""}>
            <Caption>Launch receipt</Caption>
            <SwarmRow
              thread={thread}
              id="swarm-live"
              itemKey="design-swarm-launch"
              launch={{ runId: "swarm-live", name: copy("timeline-audit", long) }}
            />
            <Caption>Closed</Caption>
            <SwarmRow
              thread={thread}
              id="swarm-finished"
              itemKey="design-swarm-finished-closed"
              timestamp={finish}
            />
            <SwarmRow
              thread={thread}
              id="swarm-stopped"
              itemKey="design-swarm-stopped-closed"
              timestamp={finish}
            />
            <Caption>Expanded</Caption>
            <SwarmRow
              thread={thread}
              id="swarm-finished"
              itemKey="design-swarm-finished-open"
              initialOpen
              timestamp={finish}
            />
            <SwarmRow
              thread={thread}
              id="swarm-stopped"
              itemKey="design-swarm-stopped-open"
              initialOpen
              timestamp={finish}
            />
            <Caption>Unavailable</Caption>
            <SwarmRow thread={thread} id="swarm-missing" itemKey="design-swarm-unavailable" />
          </div>
        </WidthFrame>
      </Specimen>
      <Specimen title="Swarm in the right sidebar" source="SwarmSection.tsx">
        <div class={styles.pane} data-host-id={hostIdFromKey(thread) ?? ""}>
          <SwarmSection thread={thread} frozen={false} resetKey={thread} />
        </div>
      </Specimen>
    </PluginFeaturesContext>
  );
}
