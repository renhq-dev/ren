import { wakeMessageId } from "@ren/protocol/ren/swarm";
import type { AgentTimelineItem } from "@ren/server/sandbox";
import type {
  HostSeedConfig,
  OnboardingState,
  PresetName,
  ProviderFixtureMode,
  SeededThreadSpec,
  SeededVisualSpec,
  SeededWorkflowSpec,
} from "./types.ts";

const LATENCY_VISUAL_HTML = `<style>
  .chart { font-family: var(--font-sans); color: var(--ink); display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 12px; }
  .panel { background: var(--surface-subtle); border: 1px solid var(--hairline); border-radius: 8px; padding: 12px; display: grid; gap: 8px; }
  .head { display: flex; justify-content: space-between; font-size: 12px; font-weight: 600; }
  .kpis { display: grid; gap: 8px; }
  .kpi { background: var(--surface-subtle); border: 1px solid var(--hairline); border-radius: 8px; padding: 10px 12px; display: grid; gap: 2px; }
  .kpi-lbl { font-size: 10.5px; color: var(--muted); }
  .kpi-val { font-family: var(--font-mono); font-size: 16px; font-weight: 600; }
  .kpi-sub { font-family: var(--font-mono); font-size: 10px; color: var(--accent); }
  svg { width: 100%; height: auto; display: block; }
  .ax { fill: var(--muted); font-family: var(--font-mono); font-size: 10px; }
</style>
<div class="chart">
  <div class="panel">
    <div class="head"><span>Frame commit latency (ms)</span><span>p99 vs p50</span></div>
    <svg viewBox="0 0 320 130" role="img" aria-label="Frame commit latency before and after fix">
      <line x1="24" y1="20" x2="310" y2="20" stroke="var(--hairline)" />
      <line x1="24" y1="68" x2="310" y2="68" stroke="var(--hairline)" />
      <line x1="24" y1="112" x2="310" y2="112" stroke="var(--hairline)" />
      <path d="M 24 30 L 148 26 L 164 96 L 310 98" fill="none" stroke="var(--warn)" stroke-width="2" />
      <path d="M 24 76 L 148 74 L 164 106 L 310 107" fill="none" stroke="var(--accent)" stroke-width="2" />
      <text x="18" y="24" text-anchor="end" class="ax">42</text>
      <text x="18" y="72" text-anchor="end" class="ax">20</text>
      <text x="18" y="115" text-anchor="end" class="ax">0</text>
    </svg>
  </div>
  <div class="kpis">
    <div class="kpi"><span class="kpi-lbl">p99 commit</span><span class="kpi-val">6.4 ms</span><span class="kpi-sub">-84% vs baseline</span></div>
    <div class="kpi"><span class="kpi-lbl">Dropped frames</span><span class="kpi-val">0 / 7,200</span><span class="kpi-sub">120 Hz steady</span></div>
  </div>
</div>`;

const SPRING_PLAYGROUND_HTML = `<style>
  body { margin: 0; padding: 20px; background: var(--bg); color: var(--ink); font-family: var(--font-sans); }
  .wrap { max-width: 560px; margin: 0 auto; display: grid; gap: 14px; }
  .bar { display: flex; justify-content: space-between; font-size: 13px; }
  .val { font-family: var(--font-mono); color: var(--accent); }
  .box { background: var(--surface); border: 1px solid var(--hairline); border-radius: 8px; padding: 14px; display: grid; gap: 10px; }
  button { background: var(--accent); color: #0e1218; border: 0; border-radius: 6px; padding: 7px 12px; font-weight: 600; cursor: pointer; }
</style>
<div class="wrap">
  <div class="bar"><span>Interactive WAAPI spring check</span><span class="val" id="out">zeta = 1.00</span></div>
  <div class="box">
    <label>Damping ratio <input id="slider" type="range" min="0.6" max="1.2" step="0.05" value="1.0" /></label>
    <div><button id="reset" type="button">Reset critically damped</button></div>
  </div>
</div>
<script>
  const out = document.getElementById("out");
  const slider = document.getElementById("slider");
  const reset = document.getElementById("reset");
  const render = () => { out.textContent = "zeta = " + Number(slider.value).toFixed(2); };
  slider.addEventListener("input", render);
  reset.addEventListener("click", () => { slider.value = "1.0"; render(); });
  render();
</script>`;

const REMOTE_VISUAL_HTML = `<style>
  .card { font-family: var(--font-sans); color: var(--ink); background: var(--surface-subtle); border: 1px solid var(--hairline); border-radius: 8px; padding: 12px; display: grid; gap: 6px; }
  .title { font-size: 12px; font-weight: 600; }
  .row { display: flex; justify-content: space-between; font-family: var(--font-mono); font-size: 11px; color: var(--muted); }
</style>
<div class="card">
  <div class="title">Remote buildbox queue telemetry</div>
  <div class="row"><span>p95 backoff</span><span>1.42 s</span></div>
  <div class="row"><span>retry jitter</span><span>15%</span></div>
</div>`;

function uuid(group: number, index: number): string {
  const g = String(group).padStart(4, "0");
  const n = String(index).padStart(12, "0");
  return `${g}0000-0000-4000-8000-${n}`;
}

const user = (text: string): AgentTimelineItem => ({ type: "user_message", text });
const say = (text: string): AgentTimelineItem => ({ type: "assistant_message", text });
const tool = (
  callId: string,
  name: string,
  detail: Extract<AgentTimelineItem, { type: "tool_call" }>["detail"],
): AgentTimelineItem => ({
  type: "tool_call",
  callId,
  name,
  status: "completed",
  detail,
  error: null,
});

export function visualPlaceholder(key: string): string {
  return `__VISUAL_PATH:${key}__`;
}

const REVIEW_WORKFLOW_DESCRIPTION =
  "Review a commit range or uncommitted changes with independent read-only reviewers.";
const REVIEW_WORKER_LABEL = "astra (Glass header, ghost back button, and GPU sidebar glide)";

function buildReviewFindingsCase(ids: {
  runId: string;
  originId: string;
  workerId: string;
  keyPrefix: string;
}): {
  preWakeTimeline: AgentTimelineItem[];
  wakeItem: AgentTimelineItem;
  workerThread: SeededThreadSpec;
  workflow: SeededWorkflowSpec;
} {
  const display = {
    verdict: { label: "2 findings", tone: "warn" as const },
    summary: "1 independent review of uncommitted changes",
    items: [
      {
        tag: { label: "P2", tone: "warn" as const },
        title: "src/components/topBar/TopBar.tsx:120-136",
        titleMono: true,
        meta: REVIEW_WORKER_LABEL,
        detail:
          "Collapsing the right sidebar on a subagent with a parent return inserts Back immediately inside the stationary start wrapper. In the built WebKit subagent-review fixture the wrapper stayed at x=269, but the visible title trigger jumped from x=269 to x=303 on the first glide frame. The supplied probe only measures the wrapper, so it misses the 34px jump.",
      },
      {
        tag: { label: "P2", tone: "warn" as const },
        title: "src/lib/shell/paneResize.ts:313-331",
        titleMono: true,
        meta: REVIEW_WORKER_LABEL,
        detail:
          "The glide compensates for the title's left edge while its grid track still uses the full undocked width. At 820px with a long thread title, opening the 260px left sidebar pushed the trigger's right edge from x=712 to x=889, behind the Terminals capsule at x=728 and beyond the viewport. It snapped back to x=712 at settle. The trigger's left edge also snapped 50px as the project prefix shrank.",
      },
    ],
  };

  return {
    preWakeTimeline: [
      user(
        "Apply the frosted glass stage header, switch Back to a ghost button, wire GPU sidebar glide layers, and run an independent review.",
      ),
      say(
        "Applied the always-on frosted glass stage header, switched the back button to a ghost button, and wired GPU `barEdgePose` glide layers into `paneGlide.ts`. Running the built a11y sweep and WebKit glide-trajectory, glass, and touch probes now.",
      ),
      tool(`${ids.keyPrefix}-r1`, "Read", {
        type: "read",
        filePath: "src/components/topBar/TopBar.tsx",
      }),
      tool(`${ids.keyPrefix}-r2`, "Read", {
        type: "read",
        filePath: "src/lib/shell/paneResize.ts",
      }),
      tool(`${ids.keyPrefix}-b1`, "Bash", {
        type: "shell",
        command:
          "pnpm run qa:webkit -- --preset default --built --viewports desktop,ipad-portrait,narrow",
        exitCode: 0,
        output: "WebKit glide-trajectory and 360px touch probes passed.",
      }),
      tool(`${ids.keyPrefix}-b2`, "Bash", {
        type: "shell",
        command: "pnpm run a11y -- --built",
        exitCode: 0,
        output: "108/108 runs passed.",
      }),
      tool(`${ids.keyPrefix}-launch`, "mcp__ren__run_workflow", {
        type: "unknown",
        input: { name: "review", title: "glass glide review" },
        output: {
          structuredContent: {
            runId: ids.runId,
            name: "review",
            title: "glass glide review",
            description: REVIEW_WORKFLOW_DESCRIPTION,
            status: "running",
          },
        },
      }),
      say(
        "a11y (108/108 runs), WebKit glide-trajectory & 360px touch probes, and Chrome real-blur captures are all green. Launched the contrasting `astra` review (`glass glide review`) and will settle any findings before wrapping up.",
      ),
    ],
    wakeItem: {
      type: "user_message",
      text: "Workflow review (glass glide review) succeeded. 1 independent review of uncommitted changes",
      messageId: `workflow:${ids.runId}:terminal`,
    },
    workerThread: {
      alias: `${ids.keyPrefix}-worker`,
      id: ids.workerId,
      provider: "codex",
      model: "gpt-5.4",
      thinkingOptionId: "high",
      modeId: "auto",
      title: REVIEW_WORKER_LABEL,
      repoKey: "horizon",
      createdAgoMin: 5,
      updatedAgoMin: 2,
      labels: { "ren.parent-agent-id": ids.originId },
      attention: "finished",
      timeline: [
        user(
          "Review uncommitted changes for Glass header, ghost back button, and GPU sidebar glide.",
        ),
        say(
          "Found 2 P2 layout issues during sidebar glides: a 34px title trigger jump in `src/components/topBar/TopBar.tsx:120-136` and a width overflow behind the Terminals capsule at 820px in `src/lib/shell/paneResize.ts:313-331`.",
        ),
      ],
    },
    workflow: {
      id: ids.runId,
      originAgentId: ids.originId,
      name: "review",
      title: "glass glide review",
      description: REVIEW_WORKFLOW_DESCRIPTION,
      status: "succeeded",
      startedAgoSec: 287,
      finishedAgoSec: 120,
      phases: [{ title: "Review", status: "succeeded" }],
      completedCalls: 1,
      totalCalls: 1,
      calls: [
        {
          id: `${ids.keyPrefix}-call-0`,
          provider: "codex",
          model: "gpt-5.4",
          label: REVIEW_WORKER_LABEL,
          callIndex: 0,
          childThreadId: ids.workerId,
          status: "succeeded",
          summaryBadge: { label: "2 findings", tone: "warn" },
        },
      ],
      display,
      result: { display },
    },
  };
}

const ONBOARDING_PROVIDER_MODES: Record<OnboardingState, ProviderFixtureMode> = {
  "no-cli": "empty",
  "cli-off": "disabled",
  "no-project": "single",
  ready: "single",
  "daemon-down": "single",
};

export function buildPresetHostPlans(
  preset: PresetName,
  options: { state?: OnboardingState; peerServerId?: string } = {},
): {
  primary: HostSeedConfig;
  peer?: HostSeedConfig;
  offlinePeers?: Array<{ alias: string; label: string; connection: string }>;
} {
  if (preset === "empty") {
    const state = options.state ?? "no-cli";
    return {
      primary: {
        name: "primary",
        providerMode: ONBOARDING_PROVIDER_MODES[state],
        repos: state === "ready" ? [{ key: "horizon", kind: "horizon" }] : [],
        visuals: [],
        threads: [],
        sidebar: {
          folders: [],
          agentFolders: {},
          pinnedIds: [],
          unreadIds: [],
          sortMode: "attention",
        },
      },
    };
  }

  if (preset === "swarm") {
    const originAgentId = uuid(4, 1);
    const peers = ["astra-1", "neon-1", "astra-2", "neon-2", "ember", "opal"].map(
      (name, index): SeededThreadSpec => ({
        alias: name,
        id: uuid(4, index + 2),
        title: name,
        repoKey: "horizon",
        createdAgoMin: 42,
        updatedAgoMin: 4 + index,
        provider: index % 2 ? "claude" : "codex",
        model: index % 2 ? "claude-sonnet-4-6" : "gpt-5.4",
        background: true,
        ...(index < 3 ? { liveScenario: index === 1 ? "swarm-permission" : "swarm-work" } : {}),
        timeline: [
          user("Check the stream cache on the shared branch."),
          say(
            index === 1
              ? "Waiting for permission to run WebKit."
              : "I posted my findings to the board.",
          ),
        ],
      }),
    );
    const finished = {
      id: uuid(5, 1),
      originAgentId,
      name: "cache-baseline",
      goal: "Establish a baseline for stream caching.",
      finished: true,
      peers: peers.slice(4),
    };
    const active = {
      id: uuid(5, 2),
      originAgentId,
      name: "stream-cache",
      goal: "Verify cache invalidation and frame latency on the shared branch.",
      finished: false,
      peers: peers.slice(0, 4),
    };
    const launch = (run: typeof active) =>
      tool(run.id, "mcp__ren__start_swarm", {
        type: "unknown",
        input: { name: run.name, goal: run.goal, peers: run.peers.map((p) => ({ name: p.title })) },
        output: { structuredContent: { runId: run.id, name: run.name, status: "active" } },
      });
    const owner: SeededThreadSpec = {
      alias: "swarm",
      id: originAgentId,
      title: "Stream cache rollout",
      provider: "codex",
      model: "gpt-5.4",
      repoKey: "horizon",
      createdAgoMin: 50,
      updatedAgoMin: 1,
      timeline: [
        user(finished.goal),
        launch(finished),
        {
          type: "user_message",
          messageId: wakeMessageId(finished.id),
          text: "Swarm cache-baseline finished.",
        },
        say("Both peers signed off on the baseline."),
        user(active.goal),
        launch(active),
        say("Four peers are checking the stream cache. I’ll follow up when they sign off."),
      ],
    };
    return {
      primary: {
        name: "primary",
        providerMode: "standard",
        repos: [{ key: "horizon", kind: "horizon" }],
        visuals: [],
        threads: [owner, ...peers],
        swarms: [finished, active],
        sidebar: { pinnedIds: [originAgentId], sortMode: "attention" },
      },
    };
  }

  if (preset === "default") {
    const tPrimary = uuid(1, 1);
    const tOrch = uuid(1, 2);
    const reviewId = uuid(2, 1);
    const interruptedId = uuid(2, 2);
    const findingsReviewId = uuid(2, 3);
    const buildThread = uuid(1, 9);
    const tFindings = uuid(1, 10);
    const tSubFindings = uuid(1, 11);
    const tVisual = uuid(1, 3);
    const tPerm = uuid(1, 4);
    const tAtlas = uuid(1, 5);
    const tCli = uuid(1, 6);
    const tSub1 = uuid(1, 7);
    const tSub2 = uuid(1, 8);
    const findingsCase = buildReviewFindingsCase({
      runId: findingsReviewId,
      originId: tFindings,
      workerId: tSubFindings,
      keyPrefix: "subagent-findings",
    });
    const readyDisplay = {
      verdict: { label: "ready", tone: "ok" as const },
      summary: "Cache invalidation verified",
      badge: { text: "a2179d3", mono: true },
      items: [{ title: "Stream cache", detail: "No stale entries after reconnect." }],
    };

    const visuals: SeededVisualSpec[] = [
      {
        key: "latency",
        filename: "frame-latency-1111111111111111.html",
        mode: "static",
        html: LATENCY_VISUAL_HTML,
      },
      {
        key: "spring",
        filename: "spring-playground-2222222222222222.html",
        mode: "interactive",
        html: SPRING_PLAYGROUND_HTML,
      },
    ];

    const threads: SeededThreadSpec[] = [
      {
        alias: "primary",
        id: tPrimary,
        provider: "claude",
        model: "claude-opus-4-6",
        thinkingOptionId: "high",
        modeId: "acceptEdits",
        title: "Stream cache latency",
        repoKey: "horizon",
        createdAgoMin: 35,
        updatedAgoMin: 1,
        attention: "finished",
        timeline: [
          user(
            "Profile the token stream coalescer on feat/stream-cache and bring p99 frame commit inside the 120 Hz budget.",
          ),
          {
            type: "tool_call",
            callId: "d-c4",
            name: "agent_message",
            status: "completed",
            detail: { type: "unknown", input: null, output: null },
            error: null,
            agentMessage: { event: "message", sender: { id: tSub1 }, text: "Checks passed." },
          },
          tool("d-c1", "Read", { type: "read", filePath: "src/stream/coalescer.ts" }),
          tool("d-c2", "Edit", {
            type: "edit",
            filePath: "src/stream/coalescer.ts",
            oldString:
              'export function flushChunks(chunks: string[]) {\n  return [...chunks].join("");\n}',
            newString:
              'export function flushChunks(buckets: Map<string, string[]>, id: string) {\n  const list = buckets.get(id);\n  buckets.delete(id);\n  return list ? list.join("") : "";\n}',
          }),
          tool("d-c2b", "Edit", {
            type: "edit",
            filePath: "src/stream/coalescer.ts",
            oldString: "const FRAME_BUDGET_MS = 16;",
            newString: "const FRAME_BUDGET_MS = 8;",
          }),
          tool("d-c2c", "Write", {
            type: "write",
            filePath: "src/cache/lru.ts",
            content:
              "export interface CacheStats {\n  hits: number;\n  misses: number;\n}\n\nexport function hitRate(stats: CacheStats): number {\n  const total = stats.hits + stats.misses;\n  return total === 0 ? 0 : stats.hits / total;\n}\n",
          }),
          tool("d-c3", "Bash", {
            type: "shell",
            command: "pnpm vitest run src/stream/coalescer.test.ts",
            exitCode: 0,
            output: "2 passed (2)",
          }),
          say(
            [
              "Replaced the per-token array copy in `StreamCoalescer` with per-message chunk buckets flushed once per frame:",
              "",
              `[Frame commit latency](file://${visualPlaceholder("latency")} "visual")`,
              "",
              `- Verified against [@cache review](thread://${tSub1}) and [@bench runner](thread://${tSub2}).`,
              "- Updated `LruCache` hit/miss counters in `src/cache/lru.ts`.",
              `- Sent the results to [@release sync](thread://${tOrch}).`,
            ].join("\n"),
          ),
        ],
      },
      {
        alias: "orchestrator",
        id: tOrch,
        provider: "claude",
        model: "claude-opus-4-6",
        thinkingOptionId: "high",
        modeId: "acceptEdits",
        title: "Release v0.2 sync",
        repoKey: "horizon",
        createdAgoMin: 48,
        updatedAgoMin: 3,
        attention: "finished",
        timeline: [
          user("Watch PR #142 and coordinate the final review checks."),
          tool("review-cache", "mcp__ren__run_workflow", {
            type: "unknown",
            input: { name: "review" },
            output: {
              structuredContent: {
                runId: reviewId,
                name: "review",
                description: "Review cache changes",
                status: "running",
              },
            },
          }),
          say("I started the cache review. I’ll follow up when the checks finish."),
          {
            type: "user_message",
            text: "Workflow review succeeded. Cache invalidation verified.",
            messageId: `workflow:${reviewId}:terminal`,
          },
          say(
            `Watching \`acme/horizon#142\`. Both subagent reviews ([@cache review](thread://${tSub1}), [@bench runner](thread://${tSub2})) are green and all 6 checks passed.`,
          ),
        ],
      },
      {
        alias: "workflow",
        id: buildThread,
        provider: "codex",
        model: "gpt-5.4",
        title: "Verify cache build",
        repoKey: "horizon",
        createdAgoMin: 12,
        updatedAgoMin: 3,
        timeline: [
          user("Build the cache and verify the changes."),
          tool("cache-build", "mcp__ren__run_workflow", {
            input: { name: "build" },
            type: "unknown",
            output: {
              structuredContent: {
                runId: interruptedId,
                name: "build",
                description: "Verify cache changes",
              },
            },
          }),
          say("I started the build."),
          {
            type: "user_message",
            text: "Workflow build interrupted.",
            messageId: `workflow:${interruptedId}:terminal`,
          },
        ],
      },
      {
        alias: "review-findings",
        id: tFindings,
        provider: "claude",
        model: "claude-opus-4-6",
        thinkingOptionId: "high",
        modeId: "acceptEdits",
        title: "Glass header glide",
        repoKey: "horizon",
        createdAgoMin: 18,
        updatedAgoMin: 2,
        attention: "finished",
        timeline: [
          ...findingsCase.preWakeTimeline,
          findingsCase.wakeItem,
          tool("rf-r3", "Read", {
            type: "read",
            filePath: "src/components/topBar/TopBar.tsx",
          }),
          {
            type: "reasoning",
            text: "Checking the Back button insertion inside the start wrapper and the 820px title grid track width during sidebar glides.",
          },
          say(
            "Settled both P2 findings by stabilizing the Back slot during collapse and constraining the title grid track during sidebar glides.",
          ),
        ],
      },
      findingsCase.workerThread,
      {
        alias: "visual",
        id: tVisual,
        provider: "claude",
        model: "claude-opus-4-6",
        thinkingOptionId: "high",
        modeId: "acceptEdits",
        title: "Spring physics playground",
        repoKey: "atlas",
        createdAgoMin: 75,
        updatedAgoMin: 6,
        attention: "finished",
        timeline: [
          user("Build an interactive playground for tuning the drawer spring damping ratio."),
          say(
            [
              "Here is a sandboxed interactive spring tuning envelope:",
              "",
              `[Interactive spring playground](file://${visualPlaceholder("spring")} "visual")`,
            ].join("\n"),
          ),
        ],
      },
      {
        alias: "triage",
        id: tPerm,
        provider: "codex",
        model: "gpt-5.4",
        thinkingOptionId: "high",
        modeId: "auto",
        title: "PR #142 review triage",
        repoKey: "horizon",
        createdAgoMin: 95,
        updatedAgoMin: 9,
        attention: "permission",
        timeline: [
          user("Check the remaining review comments on PR #142."),
          say(
            "One suggestion remains in `src/cache/lru.ts`: add an empty-key guard before setting entries.",
          ),
        ],
      },
      {
        alias: "atlas",
        id: tAtlas,
        provider: "claude",
        model: "claude-sonnet-4-6",
        thinkingOptionId: "medium",
        modeId: "acceptEdits",
        title: "iPad swipe physics",
        repoKey: "atlas",
        createdAgoMin: 160,
        updatedAgoMin: 22,
        timeline: [
          user("Tighten the iPad drawer release curve to eliminate overshoot."),
          say("Switched to `dampingRatio: 1.0`, `stiffness: 420` in `src/lib/spring.ts`."),
        ],
      },
      {
        alias: "cli",
        id: tCli,
        provider: "opencode",
        model: "opencode-default",
        thinkingOptionId: "medium",
        modeId: "default",
        title: "CLI flag autocomplete",
        repoKey: "horizon",
        createdAgoMin: 240,
        updatedAgoMin: 44,
        timeline: [
          user("Draft zsh completion flags for the sandbox subcommand."),
          say("Added completion specs for `--preset`, `--built`, and `--state`."),
        ],
      },
      {
        alias: "subagent-review",
        id: tSub1,
        provider: "claude",
        model: "claude-sonnet-4-6",
        thinkingOptionId: "high",
        modeId: "acceptEdits",
        title: "cache review",
        repoKey: "horizon",
        createdAgoMin: 16,
        updatedAgoMin: 2,
        labels: { "ren.parent-agent-id": tPrimary },
        attention: "finished",
        timeline: [
          user("Review StreamCoalescer and LruCache for edge cases."),
          say("No correctness regressions found; eviction ordering preserves O(1) updates."),
        ],
      },
      {
        alias: "subagent-bench",
        id: tSub2,
        provider: "codex",
        model: "gpt-5.4-mini",
        thinkingOptionId: "medium",
        modeId: "auto",
        title: "bench runner",
        repoKey: "horizon",
        createdAgoMin: 12,
        updatedAgoMin: 1,
        labels: { "ren.parent-agent-id": tPrimary },
        attention: "finished",
        timeline: [
          user("Run the 7,200-frame benchmark on feat/stream-cache."),
          say("p50 2.1 ms, p95 4.8 ms, p99 6.4 ms, 0 dropped frames."),
        ],
      },
    ];

    return {
      primary: {
        name: "primary",
        providerMode: "standard",
        repos: [
          { key: "horizon", kind: "horizon" },
          { key: "atlas", kind: "atlas" },
        ],
        visuals,
        threads,
        sidebar: {
          folders: [
            { id: "fld-active", name: "Active" },
            { id: "fld-reviews", name: "Reviews" },
          ],
          agentFolders: {
            [tOrch]: "fld-active",
            [buildThread]: "fld-active",
            [tVisual]: "fld-active",
            [tFindings]: "fld-reviews",
            [tPerm]: "fld-reviews",
            [tAtlas]: "fld-reviews",
          },
          pinnedIds: [tPrimary],
          unreadIds: [tOrch, tPerm],
          sortMode: "attention",
          lastProvider: "claude",
        },
        schedules: [
          {
            id: "sched-nightly",
            name: "Nightly bench audit",
            prompt: "Run the frame commit benchmark and summarize any regressions.",
            cronExpression: "0 2 * * *",
            timezone: "UTC",
            provider: "claude",
            model: "claude-sonnet-4-6",
            repoKey: "horizon",
            status: "active",
            lastRunStatus: "succeeded",
            lastRunOutput: "All 120 Hz budgets passed (p99 6.4 ms).",
          },
          {
            id: "sched-deps",
            name: "Weekly dependency check",
            prompt: "Inspect outdated packages and open a summary.",
            cronExpression: "0 9 * * 1",
            timezone: "UTC",
            provider: "codex",
            model: "gpt-5.4-mini",
            repoKey: "atlas",
            status: "paused",
            lastRunStatus: "failed",
            lastRunError: "Registry check skipped while offline.",
          },
        ],
        workflows: [
          {
            id: reviewId,
            originAgentId: tOrch,
            name: "review",
            description: "Review cache changes",
            status: "succeeded",
            startedAgoSec: 7 * 60,
            finishedAgoSec: 3 * 60,
            phases: ["Review", "Verify"].map((title) => ({ title, status: "succeeded" as const })),
            completedCalls: 1,
            totalCalls: 1,
            calls: [
              {
                id: "review",
                provider: "codex",
                label: "Cache review",
                callIndex: 0,
                childThreadId: tSub1,
                status: "succeeded",
              },
            ],
            display: readyDisplay,
            result: { display: readyDisplay },
          },
          {
            id: interruptedId,
            originAgentId: buildThread,
            name: "build",
            description: "Verify cache changes",
            status: "interrupted",
            startedAgoSec: 7 * 60,
            finishedAgoSec: 3 * 60,
            errorSummary: "The host restarted during Implement.",
            phase: "Implement",
            phases: [
              { title: "Implement", status: "interrupted" },
              { title: "Verify", status: "pending" },
            ],
            completedCalls: 0,
            totalCalls: 1,
            calls: [
              {
                id: "build",
                label: "astra",
                provider: "codex",
                callIndex: 0,
                status: "interrupted",
              },
            ],
            script: `export const meta = ${JSON.stringify({
              name: "build",
              description: "Verify cache changes",
              phases: [{ title: "Implement" }, { title: "Verify" }],
            })};
phase("Implement");
await agent("Hold queue turn for the cache build", {provider:"codex", model:"gpt-5.4",label:"astra"});
phase("Verify");
return {display:{summary:"Build verified"}};`,
          },
          findingsCase.workflow,
        ],
        prWatches: [
          {
            id: "pw-default-1",
            threadAlias: "orchestrator",
            url: "https://github.com/acme/horizon/pull/142",
            repo: "acme/horizon",
            number: 142,
            title: "Stream coalescer buckets",
            headSha: "c32eb84",
            checksTotal: 6,
            checksPassed: 6,
            reviewDecision: "APPROVED",
            mergeStateStatus: "CLEAN",
          },
        ],
      },
    };
  }

  if (preset === "stress") {
    const heavyId = uuid(2, 1);
    const overflowId = uuid(2, 2);
    const intlId = uuid(2, 3);
    const heavyTimeline: AgentTimelineItem[] = [];

    for (let turn = 1; turn <= 56; turn += 1) {
      heavyTimeline.push(
        user(
          `Turn ${turn}: verify scroll anchor stability and syntax highlighting for chunk batch ${turn} on \`packages/subsystems/rendering/timeline/virtualization/scroll-anchoring/long-segment-name/telemetry-table-with-an-unusually-long-unbroken-filename-for-overflow-checks.ts\`.`,
        ),
      );
      heavyTimeline.push(
        tool(`st-r-${turn}`, "Read", {
          type: "read",
          filePath: `packages/subsystems/rendering/timeline/virtualization/scroll-anchoring/long-segment-name/telemetry-table-with-an-unusually-long-unbroken-filename-for-overflow-checks.ts`,
        }),
      );
      heavyTimeline.push(
        tool(`st-b-${turn}`, "Bash", {
          type: "shell",
          command: `pnpm vitest run src/lib/scrollAnchor.test.ts --shard=${turn}/56`,
          exitCode: 0,
          output: `ok ${turn} - anchor offset delta 0.00px (frame ${turn * 120})`,
        }),
      );
      heavyTimeline.push(
        say(
          [
            `Batch **${turn}/56** verified. Measured height delta \`0px\` after tail commit.`,
            "",
            "```ts",
            `export const batch_${turn} = { offset: ${turn * 24}, token: "sha256:${"a1b2c3d4e5f6".repeat(6)}" };`,
            "```",
          ].join("\n"),
        ),
      );
    }

    const folders = [
      { id: "sf-1", name: "Performance & Scroll Anchoring Audits" },
      {
        id: "sf-2",
        name: "SuperLongUnbrokenFolderNameWithoutSpacesToTestSidebarEllipsisTruncationBehavior",
      },
      { id: "sf-3", name: "日本語のフォルダ名 · العربية · 🚀" },
      { id: "sf-4", name: "Virtualization" },
      { id: "sf-5", name: "Accessibility" },
      { id: "sf-6", name: "Mobile & Narrow 360px" },
      { id: "sf-7", name: "Protocol & Sync" },
      { id: "sf-8", name: "Backlog & Archive Candidates" },
    ];

    const threads: SeededThreadSpec[] = [
      {
        alias: "heavy",
        id: heavyId,
        provider: "claude",
        model: "claude-opus-4-6",
        thinkingOptionId: "high",
        modeId: "acceptEdits",
        title: "Heavy 224-item timeline & 2800-line virtualized diff benchmark",
        repoKey: "stress",
        createdAgoMin: 400,
        updatedAgoMin: 1,
        attention: "finished",
        timeline: heavyTimeline,
      },
      {
        alias: "overflow",
        id: overflowId,
        provider: "codex",
        model: "gpt-5.4",
        thinkingOptionId: "high",
        modeId: "auto",
        title:
          "SuperLongUnbrokenThreadTitleWithoutWhitespacehttps://example.internal/org/repo/pull/999999/files#diff-0123456789abcdef0123456789abcdef",
        repoKey: "stress",
        createdAgoMin: 300,
        updatedAgoMin: 2,
        attention: "permission",
        timeline: [
          user(
            "Check horizontal overflow with https://very-long-unbroken-subdomain.internal.example.com/packages/subsystems/rendering/timeline/virtualization/scroll-anchoring/long-segment-name/telemetry-table-with-an-unusually-long-unbroken-filename-for-overflow-checks.ts?ref=feat/very-long-branch-name-for-truncation-and-horizontal-overflow-testing-on-360px",
          ),
          say(
            "`super_long_unbroken_identifier_for_inline_code_wrapping_checks_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOPQRSTUVWXYZ` should never force viewport horizontal scroll on 360px phones.",
          ),
        ],
      },
      {
        alias: "intl",
        id: intlId,
        provider: "opencode",
        model: "opencode-default",
        thinkingOptionId: "high",
        modeId: "default",
        title: "日本語タイトル · اختبار الاتجاه من اليمين إلى اليسار · 🧪🔥✨",
        repoKey: "stress",
        createdAgoMin: 280,
        updatedAgoMin: 3,
        timeline: [
          user(
            "混在テキストテスト: 日本語 + العربية + English + combining marks e\u0301 + emoji 👨‍👩‍👧‍👦.",
          ),
          say(
            "bidi 文字列と CJK 改行を確認しました。النص العربي مع الكود `scrollAnchor.ts` يظهر بشكل صحيح.",
          ),
        ],
      },
    ];

    const agentFolders: Record<string, string> = {
      [overflowId]: "sf-2",
      [intlId]: "sf-3",
    };
    const unreadIds: string[] = [overflowId];
    const providers = ["claude", "codex", "opencode"] as const;
    const models: Record<(typeof providers)[number], string> = {
      claude: "claude-sonnet-4-6",
      codex: "gpt-5.4-mini",
      opencode: "opencode-default",
    };

    for (let i = 4; i <= 65; i += 1) {
      const id = uuid(2, i);
      const provider = providers.at(i % providers.length) ?? "claude";
      const folder = folders.at(i % folders.length);
      if (!folder) throw new Error("Missing stress folder");
      agentFolders[id] = folder.id;
      if (i % 7 === 0) unreadIds.push(id);
      threads.push({
        alias: `bulk-${i}`,
        id,
        provider,
        model: models[provider],
        thinkingOptionId: "medium",
        title: `Stress thread #${String(i).padStart(2, "0")} — ${folder.name.slice(0, 28)}`,
        repoKey: "stress",
        createdAgoMin: 500 + i * 5,
        updatedAgoMin: 4 + i * 2,
        attention: i % 9 === 0 ? "finished" : null,
        timeline: [user(`Quick check #${i}`), say(`Completed check #${i} without overflow.`)],
      });
    }

    return {
      primary: {
        name: "primary",
        providerMode: "standard",
        repos: [{ key: "stress", kind: "stress" }],
        visuals: [],
        threads,
        sidebar: {
          folders,
          agentFolders,
          pinnedIds: [heavyId],
          unreadIds,
          sortMode: "attention",
          lastProvider: "claude",
        },
      },
    };
  }

  if (preset === "live") {
    const liveWorkflowId = uuid(3, 6);
    const liveWorkflowWorkerId = uuid(3, 7);
    const liveReviewId = uuid(2, 4);
    const liveFindingsCase = buildReviewFindingsCase({
      runId: liveReviewId,
      originId: liveWorkflowId,
      workerId: liveWorkflowWorkerId,
      keyPrefix: "live-workflow",
    });

    return {
      primary: {
        name: "primary",
        providerMode: "standard",
        repos: [{ key: "horizon", kind: "horizon" }],
        visuals: [],
        threads: [
          {
            alias: "streaming",
            id: uuid(3, 1),
            provider: "claude",
            model: "claude-opus-4-6",
            thinkingOptionId: "high",
            modeId: "acceptEdits",
            title: "Live streaming response",
            repoKey: "horizon",
            createdAgoMin: 5,
            updatedAgoMin: 0,
            liveScenario: "streaming",
          },
          {
            alias: "permission",
            id: uuid(3, 2),
            provider: "codex",
            model: "gpt-5.4",
            thinkingOptionId: "high",
            modeId: "auto",
            title: "Pending shell permission",
            repoKey: "horizon",
            createdAgoMin: 8,
            updatedAgoMin: 0,
            liveScenario: "permission",
          },
          {
            alias: "subagent",
            id: uuid(3, 3),
            provider: "claude",
            model: "claude-sonnet-4-6",
            thinkingOptionId: "medium",
            modeId: "acceptEdits",
            title: "Active background subagent",
            repoKey: "horizon",
            createdAgoMin: 12,
            updatedAgoMin: 0,
            liveScenario: "subagent",
          },
          {
            alias: "queued",
            id: uuid(3, 4),
            provider: "opencode",
            model: "opencode-default",
            thinkingOptionId: "high",
            modeId: "default",
            title: "Queued follow-up message",
            repoKey: "horizon",
            createdAgoMin: 15,
            updatedAgoMin: 0,
            liveScenario: "queued",
          },
          {
            alias: "error",
            id: uuid(3, 5),
            provider: "claude",
            model: "claude-opus-4-6",
            thinkingOptionId: "high",
            modeId: "acceptEdits",
            title: "Failed turn error banner",
            repoKey: "horizon",
            createdAgoMin: 20,
            updatedAgoMin: 0,
            liveScenario: "error",
          },
          {
            alias: "workflow",
            id: liveWorkflowId,
            provider: "claude",
            model: "claude-opus-4-6",
            thinkingOptionId: "high",
            modeId: "acceptEdits",
            title: "Workflow review follow-up",
            repoKey: "horizon",
            createdAgoMin: 16,
            updatedAgoMin: 0,
            timeline: liveFindingsCase.preWakeTimeline,
            liveScenario: "workflow",
            liveWakeMessageId: `workflow:${liveReviewId}:terminal`,
          },
          liveFindingsCase.workerThread,
        ],
        sidebar: {
          folders: [{ id: "fld-live", name: "Live states" }],
          agentFolders: {},
          pinnedIds: [],
          unreadIds: [],
          sortMode: "attention",
          lastProvider: "claude",
        },
        workflows: [liveFindingsCase.workflow],
      },
    };
  }

  const pMain = uuid(4, 1);
  const pCross = uuid(4, 2);
  const pLocal = uuid(4, 3);
  const rMain = uuid(5, 1);
  const rVisual = uuid(5, 2);
  const rChild = uuid(5, 3);

  const queueHistory = Array.from({ length: 8 }, (_, index) => [
    user(`Check queue sample ${index + 1}.`),
    say(`Sample ${index + 1} stayed within budget.`),
  ]).flat();
  const peerServerId = options.peerServerId;
  const crossLabels: Record<string, string> = peerServerId
    ? { "ren.parent-server-id": peerServerId, "ren.parent-agent-id": rMain }
    : {};

  return {
    primary: {
      name: "primary",
      providerMode: "standard",
      repos: [{ key: "horizon", kind: "horizon" }],
      visuals: [
        {
          key: "latency",
          filename: "local-latency-3333333333333333.html",
          mode: "static",
          html: LATENCY_VISUAL_HTML,
        },
      ],
      threads: [
        {
          alias: "local-primary",
          id: pMain,
          provider: "claude",
          model: "claude-opus-4-6",
          thinkingOptionId: "high",
          modeId: "acceptEdits",
          title: "Local host coordination",
          repoKey: "horizon",
          createdAgoMin: 25,
          updatedAgoMin: 1,
          attention: "finished",
          timeline: [
            ...queueHistory,
            user("Summarize local stream coalescer status alongside the remote buildbox."),
            tool("queue-review", "mcp__ren__run_workflow", {
              type: "unknown",
              input: { name: "review" },
              output: { structuredContent: { runId: uuid(4, 4), name: "review" } },
            }),
            say(
              [
                "Local worktree changes are ready:",
                "",
                `[Local frame latency](file://${visualPlaceholder("latency")} "visual")`,
              ].join("\n"),
            ),
          ],
        },
        {
          alias: "cross-host-child",
          id: pCross,
          provider: "codex",
          model: "gpt-5.4",
          thinkingOptionId: "high",
          modeId: "auto",
          title: "Local follow-up for buildbox",
          repoKey: "horizon",
          createdAgoMin: 18,
          updatedAgoMin: 2,
          labels: crossLabels,
          timeline: [
            user("Verify client compatibility with the buildbox retry backoff update."),
            say(
              "Local host transport accepts the updated jitter backoff headers." +
                (peerServerId ? ` See [@remote fix](thread://${peerServerId}:${rMain}).` : ""),
            ),
          ],
        },
        {
          alias: "local-notes",
          id: pLocal,
          provider: "opencode",
          model: "opencode-default",
          thinkingOptionId: "medium",
          modeId: "default",
          title: "Local host release checklist",
          repoKey: "horizon",
          createdAgoMin: 60,
          updatedAgoMin: 12,
          timeline: [user("List pre-flight checks."), say("All local checks green.")],
        },
      ],
      sidebar: {
        folders: [{ id: "fld-local", name: "Local" }],
        agentFolders: { [pLocal]: "fld-local" },
        pinnedIds: [pMain],
        unreadIds: [],
        sortMode: "attention",
        lastProvider: "claude",
      },
    },
    peer: {
      name: "buildbox",
      providerMode: "standard",
      repos: [{ key: "worker", kind: "worker" }],
      visuals: [
        {
          key: "remote-card",
          filename: "remote-queue-4444444444444444.html",
          mode: "static",
          html: REMOTE_VISUAL_HTML,
        },
      ],
      threads: [
        {
          alias: "remote-primary",
          id: rMain,
          provider: "claude",
          model: "claude-opus-4-6",
          thinkingOptionId: "high",
          modeId: "acceptEdits",
          title: "Buildbox queue jitter fix",
          repoKey: "worker",
          createdAgoMin: 30,
          updatedAgoMin: 1,
          attention: "finished",
          timeline: [
            user("Add 15% backoff jitter to `src/queue/dispatcher.ts` on buildbox."),
            say(
              "Added jitter support to `nextDelayMs` in `src/queue/dispatcher.ts` on the remote `buildbox` host. " +
                `See [@local follow-up](thread://${pCross}).`,
            ),
          ],
        },
        {
          alias: "remote-visual",
          id: rVisual,
          provider: "codex",
          model: "gpt-5.4",
          thinkingOptionId: "medium",
          modeId: "auto",
          title: "Buildbox telemetry figure",
          repoKey: "worker",
          createdAgoMin: 40,
          updatedAgoMin: 4,
          timeline: [
            ...queueHistory,
            user("Render a summary card for the remote worker queue."),
            say(
              [
                "Remote visual hosted on `buildbox`:",
                "",
                `[Buildbox queue telemetry](file://${visualPlaceholder("remote-card")} "visual")`,
              ].join("\n"),
            ),
          ],
        },
        {
          alias: "remote-child",
          id: rChild,
          provider: "opencode",
          model: "opencode-default",
          thinkingOptionId: "low",
          modeId: "default",
          title: "Buildbox log inspection",
          repoKey: "worker",
          createdAgoMin: 55,
          updatedAgoMin: 10,
          timeline: [
            user("Check worker queue logs."),
            say("Zero dead-letter entries in the last hour."),
          ],
        },
      ],
      sidebar: {
        folders: [],
        agentFolders: {},
        pinnedIds: [],
        unreadIds: [],
        sortMode: "attention",
      },
    },
    offlinePeers: [{ alias: "staging-gpu", label: "staging-gpu", connection: "tcp://127.0.0.1:1" }],
  };
}
