import { createHash } from "node:crypto";
import fsSync from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DaemonClient } from "@ren/client/internal/daemon-client";
import {
  BuiltinPluginLoader,
  SqliteTimelineBackend,
  buildVisualHtml,
  createRenDaemon,
  createRootLogger,
  openDaemonDatabase,
  reapTerminalWorkers,
  timelineSchema,
  type AgentTimelineItem,
  type RenDaemon,
  type StoredAgentRecord,
} from "@ren/server/sandbox";
import { isRecord } from "@ren/protocol/ren/records";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { createSandboxAgentClients, installedProvidersForMode } from "./fake-providers.ts";
import { seedSwarms } from "./swarm.ts";
import { setupSandboxRepos } from "./git-fixtures.ts";
import { visualPlaceholder } from "./presets.ts";
import type { HostSeedConfig, SeededThreadSpec } from "./types.ts";

interface DaemonHostInput {
  hostRoot: string;
  stateDir: string;
  renHome: string;
  homeDir: string;
  config: HostSeedConfig;
}

interface DaemonHostReadyPayload {
  type: "ready";
  port: number;
  serverId: string;
  daemonUrl: string;
  stateDir: string;
  threads: Record<string, string>;
  workspaces: Record<string, string>;
}

function substituteVisuals(text: string, visualPaths: Record<string, string>): string {
  let out = text;
  for (const [key, fullPath] of Object.entries(visualPaths)) {
    out = out.replaceAll(visualPlaceholder(key), fullPath);
  }
  return out;
}

function hydrateTimelineItem(
  item: AgentTimelineItem,
  visualPaths: Record<string, string>,
): AgentTimelineItem {
  if (
    item.type === "assistant_message" ||
    item.type === "user_message" ||
    item.type === "reasoning"
  ) {
    return { ...item, text: substituteVisuals(item.text, visualPaths) };
  }
  return item;
}

async function createSeededDaemon(
  renHome: string,
  providerMode: HostSeedConfig["providerMode"],
): Promise<{ daemon: RenDaemon; port: number }> {
  const logger = createRootLogger({ level: "error" });
  const daemon = await createRenDaemon(
    {
      listen: "127.0.0.1:0",
      renHome,
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      mcpDebug: false,
      agentClients: createSandboxAgentClients(providerMode),
      ...(providerMode === "disabled" && {
        providerOverrides: Object.fromEntries(
          installedProvidersForMode(providerMode).map((provider) => [provider, { enabled: false }]),
        ),
      }),
      agentStoragePath: path.join(renHome, "agents"),
      pluginsEnabled: false,
    },
    logger,
    {
      builtinPlugins: new BuiltinPluginLoader(undefined, []),
      renFeatures: true,
      lazyTerminalWorker: true,
    },
  );
  await daemon.start();
  const listenTarget = daemon.getListenTarget();
  if (listenTarget?.type !== "tcp") {
    await daemon.stop().catch(() => undefined);
    throw new Error("Sandbox daemon failed to bind TCP listen target");
  }
  return { daemon, port: listenTarget.port };
}

async function pollUntil(predicate: () => Promise<boolean>, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
}

type LiveAgent = NonNullable<Awaited<ReturnType<DaemonClient["fetchAgent"]>>>["agent"];

const LIVE_SCENARIOS: Record<
  NonNullable<SeededThreadSpec["liveScenario"]>,
  {
    prompt: string;
    ready: (agent: LiveAgent, client: DaemonClient) => boolean | Promise<boolean>;
    followUp?: string;
  }
> = {
  "swarm-permission": {
    prompt: "Run the WebKit checks for the stream cache.",
    ready: (agent) => agent.pendingPermissions.length > 0,
  },
  "swarm-work": {
    prompt: "Verify the stream cache changes.",
    ready: (agent) => agent.status === "running",
  },
  streaming: {
    prompt: "Profile token stream coalescing across 120 Hz frames.",
    ready: (agent) => agent.status === "running",
  },
  permission: {
    prompt: "Push feat/stream-cache with lease protection.",
    ready: (agent) => agent.pendingPermissions.length > 0,
  },
  subagent: {
    prompt: "Spawn an Explore subagent to audit scroll anchoring edge cases.",
    ready: (agent) => agent.status === "running" && (agent.backgroundWork?.count ?? 0) > 0,
  },
  queued: {
    prompt: "Run the full regression suite and summarize failures.",
    ready: (agent) => agent.status === "running",
    followUp: "Once tests finish, update the changelog and summarize regressions.",
  },
  error: {
    prompt: "Retry the stalled remote migration check.",
    ready: (agent) => Boolean(agent.lastError),
  },
  workflow: {
    prompt:
      "Workflow review (glass glide review) succeeded. 1 independent review of uncommitted changes. Settle workflow findings.",
    ready: async (agent, client) => {
      if (agent.status !== "running") return false;
      const timeline = await client.fetchAgentTimeline(agent.id, { direction: "tail", limit: 5 });
      return timeline.entries.some((entry) => entry.item.type === "reasoning");
    },
  },
};

async function triggerLiveScenarios(
  port: number,
  liveSpecs: readonly SeededThreadSpec[],
  repoPaths: Partial<Record<string, string>>,
  workspaceIds: Partial<Record<string, string>>,
): Promise<Record<string, string>> {
  const createdIds: Record<string, string> = {};
  if (!liveSpecs.length) return createdIds;

  const client = new DaemonClient({
    url: `ws://127.0.0.1:${port}/ws`,
    clientId: "sandbox-live-seed",
  });
  await client.connect();
  try {
    for (const spec of liveSpecs) {
      let agentId = spec.id;
      if (!spec.timeline?.length) {
        const cwd = repoPaths[spec.repoKey];
        if (!cwd) throw new Error(`Missing sandbox repo path for "${spec.repoKey}"`);
        const workspaceId = workspaceIds[spec.repoKey];
        const created = await client.createAgent({
          provider: spec.provider,
          background: spec.background,
          cwd,
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          title: spec.title,
          model: spec.model,
          ...(spec.modeId !== undefined ? { modeId: spec.modeId } : {}),
          ...(spec.thinkingOptionId != null ? { thinkingOptionId: spec.thinkingOptionId } : {}),
          ...(spec.liveScenario ? { systemPrompt: `sandbox:${spec.liveScenario}` } : {}),
          ...(spec.labels !== undefined ? { labels: spec.labels } : {}),
        });
        agentId = created.id;
      }
      createdIds[spec.alias] = agentId;

      if (!spec.liveScenario) continue;
      const { prompt, ready, followUp } = LIVE_SCENARIOS[spec.liveScenario];
      await client.sendMessage(
        agentId,
        prompt,
        spec.liveWakeMessageId ? { messageId: spec.liveWakeMessageId } : undefined,
      );
      await pollUntil(async () => {
        const snap = await client.fetchAgent(agentId);
        return Boolean(snap && (await ready(snap.agent, client)));
      });
      if (followUp) await client.sendMessage(agentId, followUp, { activeTurnBehavior: "queue" });
    }
  } finally {
    await client.close();
  }
  return createdIds;
}

function hasPipeStdin(): boolean {
  try {
    const stdinStat = fsSync.fstatSync(0);
    return stdinStat.isFIFO() || stdinStat.isSocket();
  } catch {
    return false;
  }
}

async function runHost(input: DaemonHostInput): Promise<void> {
  const { hostRoot, stateDir, renHome, homeDir, config } = input;
  const visualsDir = path.join(stateDir, "visuals");
  const schedulesDir = path.join(renHome, "schedules");

  let activeDaemon: RenDaemon | null = null;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    const daemon = activeDaemon;
    activeDaemon = null;
    if (daemon) {
      await daemon.stop().catch(() => undefined);
    }
    await reapTerminalWorkers({ renHome, gracefulMs: 500, confirmMs: 1_500 }).catch(
      () => undefined,
    );
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  if (hasPipeStdin()) {
    process.stdin.resume();
    process.stdin.once("end", () => void shutdown());
    process.stdin.once("close", () => void shutdown());
  }

  const envLifetimeRaw = process.env.REN_SANDBOX_MAX_LIFETIME_MS?.trim();
  if (envLifetimeRaw) {
    const parsedLifetime = Number(envLifetimeRaw);
    if (Number.isFinite(parsedLifetime) && parsedLifetime > 0) {
      const guardTimer = setTimeout(
        () => {
          void shutdown();
        },
        Math.min(Math.floor(parsedLifetime) + 5_000, 2_147_483_647),
      );
      guardTimer.unref();
    }
  }

  await fsp.mkdir(homeDir, { recursive: true });
  await fsp.mkdir(visualsDir, { recursive: true });
  await fsp.mkdir(schedulesDir, { recursive: true });

  const repoPaths = await setupSandboxRepos(path.join(hostRoot, "repos"), homeDir, config.repos);

  const visualPaths: Record<string, string> = {};
  for (const vis of config.visuals) {
    const fullPath = path.join(visualsDir, vis.filename);
    await fsp.writeFile(fullPath, await buildVisualHtml(vis.html, vis.mode), "utf8");
    visualPaths[vis.key] = fullPath;
  }

  const staticSpecs = config.threads.filter((t) => !t.liveScenario || Boolean(t.timeline?.length));
  const liveSpecs = config.threads.filter((t) => Boolean(t.liveScenario));
  const threadIds: Record<string, string> = {};
  const now = Date.now();
  const isoAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const isoAgoSec = (seconds: number) => new Date(now - seconds * 1_000).toISOString();

  const workspaceIds: Record<string, string> = {};
  if (config.repos.length > 0) {
    const seedDaemon = await createSeededDaemon(renHome, config.providerMode);
    activeDaemon = seedDaemon.daemon;
    try {
      const client = new DaemonClient({
        url: `ws://127.0.0.1:${seedDaemon.port}/ws`,
        clientId: "sandbox-ws-seed",
      });
      await client.connect();
      try {
        for (const repo of config.repos) {
          const repoPath = repoPaths[repo.key];
          if (!repoPath) throw new Error(`Missing sandbox repo path for "${repo.key}"`);
          const res = await client.createWorkspace({
            source: { kind: "directory", path: repoPath },
          });
          if (!res.workspace) {
            throw new Error(`Failed to create workspace for repo "${repo.key}"`);
          }
          workspaceIds[repo.key] = res.workspace.id;
        }
      } finally {
        await client.close();
      }
      await seedStaticAgents(seedDaemon.daemon);
    } finally {
      if (activeDaemon === seedDaemon.daemon) activeDaemon = null;
      await seedDaemon.daemon.stop();
    }
  }

  async function seedStaticAgents(daemon: RenDaemon) {
    for (const spec of staticSpecs) {
      const cwd = repoPaths[spec.repoKey];
      if (!cwd) throw new Error(`Missing sandbox repo path for "${spec.repoKey}"`);
      threadIds[spec.alias] = spec.id;
      const record: StoredAgentRecord = {
        id: spec.id,
        background: spec.background,
        provider: spec.provider,
        cwd,
        workspaceId: workspaceIds[spec.repoKey],
        createdAt: isoAgo(spec.createdAgoMin),
        updatedAt: isoAgo(spec.updatedAgoMin),
        lastActivityAt: isoAgo(spec.updatedAgoMin),
        lastUserMessageAt: isoAgo(spec.updatedAgoMin + 1),
        title: spec.title,
        labels: spec.labels ?? {},
        metadata: {},
        lastStatus: "idle",
        lastModeId: spec.modeId ?? "acceptEdits",
        config: {
          modeId: spec.modeId ?? "acceptEdits",
          model: spec.model,
          thinkingOptionId: spec.thinkingOptionId ?? "high",
          ...(spec.liveScenario ? { systemPrompt: `sandbox:${spec.liveScenario}` } : {}),
        },
        runtimeInfo: {
          provider: spec.provider,
          sessionId: `sandbox-${spec.id.slice(0, 8)}`,
          model: spec.model,
          thinkingOptionId: spec.thinkingOptionId ?? "high",
          modeId: spec.modeId ?? "acceptEdits",
        },
        persistence: { provider: spec.provider, sessionId: `sandbox-${spec.id.slice(0, 8)}` },
        lastError: null,
        requiresAttention: Boolean(spec.attention),
        attentionReason: spec.attention ?? null,
        attentionTimestamp: spec.attention ? isoAgo(spec.updatedAgoMin) : null,
        archivedAt: null,
      };
      await daemon.agentStorage.upsert(record);
    }
  }

  if (staticSpecs.some((spec) => spec.timeline && spec.timeline.length > 0)) {
    const db = openDaemonDatabase({
      path: path.join(renHome, "ren.db"),
      modules: [timelineSchema],
      logger: createRootLogger({ level: "error" }),
    });
    try {
      const backend = new SqliteTimelineBackend(db);
      for (const spec of staticSpecs) {
        if (!spec.timeline?.length) continue;
        backend.create({ agentId: spec.id }, { epoch: `e-${spec.id.slice(0, 6)}` });
        backend.append(
          { agentId: spec.id },
          spec.timeline.map((item) => ({
            provider: spec.provider,
            item: hydrateTimelineItem(item, visualPaths),
          })),
        );
      }
    } finally {
      db.close();
    }
  }

  for (const sched of config.schedules ?? []) {
    const cwd = repoPaths[sched.repoKey];
    const nextRun = sched.status === "active" ? new Date(now + 6 * 3_600_000).toISOString() : null;
    const lastRun = isoAgo(180);
    const storedSchedule = {
      id: sched.id,
      name: sched.name,
      prompt: sched.prompt,
      cadence: { type: "cron", expression: sched.cronExpression, timezone: sched.timezone },
      target: {
        type: "new-agent",
        config: {
          provider: sched.provider,
          cwd,
          model: sched.model,
          archiveOnFinish: true,
        },
      },
      status: sched.status,
      createdAt: isoAgo(1440),
      updatedAt: isoAgo(180),
      nextRunAt: nextRun,
      lastRunAt: lastRun,
      pausedAt: sched.status === "paused" ? isoAgo(120) : null,
      expiresAt: null,
      maxRuns: null,
      runs: sched.lastRunStatus
        ? [
            {
              id: `run-${sched.id}-1`,
              scheduledFor: lastRun,
              startedAt: lastRun,
              endedAt: isoAgo(179),
              status: sched.lastRunStatus,
              agentId: null,
              workspaceId: workspaceIds[sched.repoKey] ?? null,
              output: sched.lastRunOutput ?? null,
              error: sched.lastRunError ?? null,
            },
          ]
        : [],
    };
    await fsp.writeFile(
      path.join(schedulesDir, `${sched.id}.json`),
      JSON.stringify(storedSchedule, null, 2),
      "utf8",
    );
  }

  if (config.swarms?.length) {
    const worktree = repoPaths.horizon;
    const workspaceId = workspaceIds.horizon;
    if (!worktree || !workspaceId) throw new Error("Missing horizon workspace");
    await seedSwarms(config.swarms, stateDir, workspaceId, worktree, isoAgoSec);
  }

  if (config.workflows?.length) {
    const { WorkflowStore } =
      await import("../../packages/daemon/packages/server/dist/server/server/ren/workflows/store.js");
    const store = new WorkflowStore(path.join(stateDir, "workflows"));
    try {
      for (const workflow of config.workflows) {
        const startedAt = isoAgoSec(workflow.startedAgoSec);
        const finishedAt =
          workflow.finishedAgoSec !== undefined ? isoAgoSec(workflow.finishedAgoSec) : undefined;
        const script = workflow.script ?? "";
        store.create(
          {
            id: workflow.id,
            originAgentId: workflow.originAgentId,
            name: workflow.name,
            ...(workflow.title !== undefined ? { title: workflow.title } : {}),
            description: workflow.description,
            status: workflow.status,
            startedAt,
            ...(finishedAt !== undefined ? { finishedAt } : {}),
            ...(workflow.phase !== undefined ? { phase: workflow.phase } : {}),
            phases: workflow.phases,
            ...(workflow.errorSummary !== undefined ? { errorSummary: workflow.errorSummary } : {}),
            completedCalls: workflow.completedCalls,
            totalCalls: workflow.totalCalls,
            cachedCallCount: 0,
            calls: workflow.calls.map((call) => ({
              ...call,
              startedAt,
              ...(finishedAt !== undefined ? { finishedAt } : {}),
            })),
            ...(workflow.display !== undefined ? { display: workflow.display } : {}),
            ...(workflow.result !== undefined ? { result: workflow.result } : {}),
          },
          {
            script,
            hash: script ? createHash("sha256").update(script).digest("hex") : "",
            args: {},
          },
        );
      }
    } finally {
      store.close();
    }
  }
  if (config.prWatches?.length) {
    const watches = config.prWatches.map((w) => {
      const agentId = threadIds[w.threadAlias] ?? w.threadAlias;
      const finishedChecksCursor = [
        w.headSha,
        ...Array.from({ length: w.checksTotal }, (_, idx) => `run:${1000 + idx}`).sort(),
      ].join(" ");
      return {
        id: w.id,
        agentId,
        prs: [w.url],
        wakeOn: ["check_failed", "checks_finished", "review_or_comment", "ready_to_merge"],
        workflow: null,
        ignore: [],
        startedAt: isoAgo(20),
        status: "active",
        endReason: null,
        endedAt: null,
        endDetail: null,
        seq: 1,
        cursors: {
          [w.url]: {
            baselined: true,
            head: w.headSha,
            failedKeys: [],
            finishedChecks: finishedChecksCursor,
            seenActivity: [],
            ready: w.mergeStateStatus === "CLEAN",
            conflicting: false,
            state: "open",
            mergeCommitSha: null,
            mergedAt: null,
            workflowRunId: null,
            afterMerge: null,
            afterMergeBase: null,
            done: false,
          },
        },
        statuses: {
          [w.url]: {
            url: w.url,
            repo: w.repo,
            number: w.number,
            title: w.title,
            state: "open",
            isDraft: false,
            headSha: w.headSha,
            checks: {
              total: w.checksTotal,
              passed: w.checksPassed,
              pending: w.checksTotal - w.checksPassed,
              failed: [],
              other: 0,
              ignored: 0,
            },
            reviewDecision: w.reviewDecision,
            comments: 2,
            mergeStateStatus: w.mergeStateStatus,
            mergeable: "MERGEABLE",
            autoMerge: false,
            inMergeQueue: false,
            workflowRun: null,
            fetchedAt: isoAgo(1),
            error: null,
          },
        },
        pending: null,
        wakes: [],
      };
    });
    await fsp.writeFile(
      path.join(stateDir, "pr-watch.json"),
      JSON.stringify({ version: 1, watches }, null, 2),
      "utf8",
    );
  }

  const sidebar: SidebarState = {
    ...DEFAULT_SIDEBAR_STATE,
    ...config.sidebar,
    version: 1,
    rev: 1,
  };
  await fsp.writeFile(
    path.join(stateDir, "sidebar.json"),
    JSON.stringify(sidebar, null, 2),
    "utf8",
  );

  const running = await createSeededDaemon(renHome, config.providerMode);
  activeDaemon = running.daemon;
  const liveIds = await triggerLiveScenarios(running.port, liveSpecs, repoPaths, workspaceIds);
  Object.assign(threadIds, liveIds);

  if (liveSpecs.length > 0 && liveIds.streaming) {
    const liveSidebar: SidebarState = {
      ...sidebar,
      rev: 2,
      pinnedIds: [liveIds.streaming],
      agentFolders: Object.fromEntries(
        Object.values(liveIds)
          .filter((id) => id !== liveIds.streaming)
          .map((id) => [id, "fld-live"]),
      ),
    };
    await fsp.writeFile(
      path.join(stateDir, "sidebar.json"),
      JSON.stringify(liveSidebar, null, 2),
      "utf8",
    );
  }

  const ready: DaemonHostReadyPayload = {
    type: "ready",
    port: running.port,
    serverId: running.daemon.getServerId(),
    daemonUrl: `ws://127.0.0.1:${running.port}`,
    stateDir,
    threads: threadIds,
    workspaces: workspaceIds,
  };

  process.stdout.write(`${JSON.stringify(ready)}\n`);
}

function isHostSeedConfig(value: unknown): value is HostSeedConfig {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    (value.providerMode === "empty" ||
      value.providerMode === "disabled" ||
      value.providerMode === "single" ||
      value.providerMode === "standard") &&
    Array.isArray(value.repos) &&
    Array.isArray(value.visuals) &&
    Array.isArray(value.threads) &&
    isRecord(value.sidebar)
  );
}

function parseDaemonHostInput(raw: string): DaemonHostInput {
  const parsed: unknown = JSON.parse(raw);
  if (
    !isRecord(parsed) ||
    typeof parsed.hostRoot !== "string" ||
    typeof parsed.stateDir !== "string" ||
    typeof parsed.renHome !== "string" ||
    typeof parsed.homeDir !== "string" ||
    !isHostSeedConfig(parsed.config)
  ) {
    throw new Error("daemon-host: invalid seed spec payload");
  }
  return {
    hostRoot: parsed.hostRoot,
    stateDir: parsed.stateDir,
    renHome: parsed.renHome,
    homeDir: parsed.homeDir,
    config: parsed.config,
  };
}

async function main(): Promise<void> {
  const specPath = process.argv[2];
  if (!specPath) {
    throw new Error("daemon-host: missing spec file path");
  }
  const raw = await fsp.readFile(specPath, "utf8");
  const input = parseDaemonHostInput(raw);
  await runHost(input);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
