import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PARENT_AGENT_ID_LABEL } from "@ren/protocol/agent-labels";
import { WorkflowSnapshotSchema, type WorkflowSnapshot } from "@ren/protocol/ren/workflows";
import { parseInstructionsFile } from "@ren/protocol/ren/instructions";
import { prWatchWorkId } from "@ren/protocol/ren/pr-watch";
import type {
  AgentClient,
  AgentLaunchContext,
  AgentSession,
  AgentStreamEvent,
} from "../agent/agent-sdk-types.js";
import { Session } from "../session.js";
import { readAllHomeAgentRecords } from "../test-utils/agent-storage.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { callMcp } from "../test-utils/ren/mcp.js";
import { createTestRenDaemon, type TestRenDaemon } from "../test-utils/ren-daemon.js";
import { THREAD_LINK_NUDGE } from "./instructions/thread-links.js";
import { VISUAL_NUDGE } from "./visuals/guide.js";

const SIDEBAR_TOOLS = ["get_sidebar", "manage_folder", "organize_thread"];
const VISUAL_TOOLS = ["render_visual", "visual_guide"];
const PR_WATCH_TOOLS = [
  "list_pull_request_watches",
  "stop_pull_request_watch",
  "watch_pull_request",
];
const WORKFLOW_TOOLS = [
  "run_workflow",
  "list_workflows",
  "stop_workflow",
  "workflow_history",
  "workflow_status",
];
const SWARM_TOOLS = ["start_swarm", "swarm_status", "swarm_summary", "stop_swarm"];
const REN_TOOLS = [
  ...SWARM_TOOLS,
  ...WORKFLOW_TOOLS,
  ...SIDEBAR_TOOLS,
  ...VISUAL_TOOLS,
  ...PR_WATCH_TOOLS,
].sort();
const PR_URL = "https://github.com/acme/app/pull/7";
const API_KEY = "test-key-00001234";

const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const gate = path.join(process.env.REN_STATE_DIR, "gh-gate");
const gated = fs.existsSync(gate);
if (gated) fs.writeFileSync(gate + "-reached", "");
const reply = () => process.stdout.write(JSON.stringify({ data: { repository: { pullRequest: {
  number: 7, title: "Fix queue edit", url: "${PR_URL}", state: "OPEN", isDraft: false,
  mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", headRefOid: "aaaaaaa1111",
  headRefName: "fix", baseRefName: "main", author: { login: "author" },
} } } }));
if (process.argv[2] !== "api") setInterval(() => undefined, 1000);
else if (!gated) reply();
else {
  const timer = setInterval(() => {
    if (fs.existsSync(gate)) return;
    clearInterval(timer);
    reply();
  }, 10);
}
`;

function echoPrompts(session: AgentSession): AgentSession {
  const listeners = new Set<(event: AgentStreamEvent) => void>();
  const subscribe = session.subscribe.bind(session);
  const startTurn = session.startTurn.bind(session);
  session.subscribe = (listener) => {
    listeners.add(listener);
    const stop = subscribe(listener);
    return () => {
      listeners.delete(listener);
      stop();
    };
  };
  session.startTurn = async (prompt, options) => {
    const turn = await startTurn(prompt, options);
    const text =
      typeof prompt === "string"
        ? prompt
        : prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
    const item = { type: "user_message" as const, text };
    for (const listener of listeners) {
      listener({ type: "timeline", provider: "claude", turnId: turn.turnId, item });
    }
    return turn;
  };
  return session;
}

function recordingClient(provider: string, opens: Map<string, AgentLaunchContext>): AgentClient {
  const client = createTestAgentClient(provider, { supportsMcpServers: true });
  const createSession = client.createSession.bind(client);
  client.createSession = async (config, context, options) => {
    if (context?.agentId) opens.set(context.agentId, context);
    return echoPrompts(await createSession(config, context, options));
  };
  return client;
}

async function renToolNames(daemon: TestRenDaemon, agentId: string): Promise<string[]> {
  const { tools } = (await callMcp(daemon, agentId, "tools/list")) as { tools: { name: string }[] };
  return tools
    .map(({ name }) => name)
    .filter((name) => REN_TOOLS.includes(name))
    .sort();
}

describe("native ren features", () => {
  let stateDir = "";
  let cwd = "";
  let daemon: TestRenDaemon;
  let client: DaemonClient;
  let opens: Map<string, AgentLaunchContext>;

  beforeEach(async () => {
    stateDir = await mkdtemp(path.join(tmpdir(), "ren-features-"));
    cwd = await mkdtemp(path.join(tmpdir(), "ren-features-cwd-"));
    vi.stubEnv("REN_STATE_DIR", stateDir);
    vi.stubEnv("HOME", path.join(stateDir, "home"));
    await mkdir(path.join(stateDir, "bin"));
    await mkdir(path.join(stateDir, "home"));
    await writeFile(path.join(stateDir, "bin", "gh"), FAKE_GH, { mode: 0o755 });
    vi.stubEnv("PATH", `${path.join(stateDir, "bin")}${path.delimiter}${process.env.PATH}`);
    opens = new Map();
    daemon = await createTestRenDaemon({
      renFeatures: true,
      pluginsEnabled: false,
      agentClients: {
        claude: recordingClient("claude", opens),
        codex: recordingClient("codex", opens),
      },
    });
    client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.21.4" });
    await client.connect();
  });

  afterEach(async () => {
    await client.close();
    await daemon.close();
    vi.unstubAllEnvs();
    await rm(stateDir, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  });

  it("reports idle work and fences new turns", async () => {
    const thread = await client.createAgent({ provider: "claude", cwd });
    const status = () => client.invokePluginRpc("ren-host-update", "work", {});
    expect(await status()).toEqual({
      activeAgents: 0,
      activeWorkflows: 0,
      activeSwarms: 0,
      activeSchedules: 0,
      incompatibleTerminals: 0,
      blocking: false,
    });
    await expect(
      client.invokePluginRpc("ren-host-update", "work", { fence: true }),
    ).rejects.toThrow(/fence|invalid|input/i);
    const file = path.join(daemon.renHome, "host-update.fence");
    await writeFile(file, "");
    expect(() => daemon.daemon.agentManager.streamAgent(thread.id, "new work")).toThrow(
      "Host update",
    );
    await rm(file);
    await expect(client.createAgent({ provider: "claude", cwd })).resolves.toHaveProperty("id");
  });

  it("rejects non-admin and tool clients even when a tool holds owner permissions", async () => {
    const url = `ws://127.0.0.1:${daemon.port}/ws`;
    const readers = [
      new DaemonClient({ url, sessionPermissions: ["daemon.read"] }),
      new DaemonClient({ url, clientType: "mcp" }),
      new DaemonClient({ url, clientInfo: { name: "Agent", platform: "linux", appKind: "agent" } }),
    ];
    for (const reader of readers) {
      try {
        await reader.connect();
        for (const method of ["status", "work", "apply-now", "when-idle", "cancel"]) {
          await expect(reader.invokePluginRpc("ren-host-update", method, {})).rejects.toMatchObject(
            {
              code: "access_denied",
            },
          );
        }
      } finally {
        await reader.close();
      }
    }
  });

  it("rejects untrusted release input before contacting the coordinator and refuses checkout updates", async () => {
    const invoke = (method: string, input: unknown) =>
      client.invokePluginRpc("ren-host-update", method, input);
    await writeFile(
      path.join(daemon.renHome, "..", "owner.json"),
      JSON.stringify({
        kind: "checkout",
        version: "1.0.0",
        serviceUrl: "https://other.test",
      }),
    );
    expect(await invoke("status", {})).toMatchObject({
      ownerKind: "checkout",
      currentVersion: "1.0.0",
      canSelfUpdate: false,
      pending: null,
    });
    for (const input of [
      {},
      { targetVersion: "https://other.test/ren" },
      { targetVersion: "1.0.1; echo bad" },
      { targetVersion: "01.0.1" },
      { targetVersion: "latest", command: "update" },
      { targetVersion: "1.0.1", url: "https://other.test" },
    ])
      await expect(invoke("apply-now", input)).rejects.toMatchObject({ code: "handler_error" });
    await expect(invoke("cancel", { targetVersion: "latest" })).rejects.toMatchObject({
      code: "handler_error",
    });
    for (const [method, input] of [
      ["apply-now", { targetVersion: "latest" }],
      ["when-idle", { targetVersion: "1.0.1" }],
      ["cancel", {}],
    ] as const)
      await expect(invoke(method, input)).rejects.toMatchObject({ code: "UPDATE_UNSUPPORTED" });
  });

  it("stores instructions over RPC and appends them when a thread opens", async () => {
    expect(await client.listPlugins()).toEqual([]);
    expect(await client.getPluginLogs("ren-instructions")).toEqual([]);
    expect(await client.invokePluginRpc("ren-instructions", "get", {})).toEqual({
      harnesses: {},
      families: {},
      models: {},
    });
    const change = { scope: "harness", key: "claude", text: "Prefer small diffs." };
    expect(await client.invokePluginRpc("ren-instructions", "update", change)).toMatchObject({
      harnesses: { claude: { text: "Prefer small diffs." } },
    });
    await expect(
      client.invokePluginRpc("ren-instructions", "update", { scope: "profile", key: "x" }),
    ).rejects.toThrow("Invalid instructions change");

    const thread = await client.createAgent({ provider: "claude", cwd });
    expect(opens.get(thread.id)?.appendSystemPrompt).toEqual([
      "Prefer small diffs.",
      THREAD_LINK_NUDGE,
      VISUAL_NUDGE,
    ]);
    expect(
      await client.invokePluginRpc("ren-instructions", "applied", { threadId: thread.id }),
    ).toMatchObject({ provider: "claude" });
    expect(
      await client.invokePluginRpc("ren-instructions", "applied", { threadId: "missing" }),
    ).toBeNull();
  }, 60_000);

  it("serves the tools to threads, runs them, and keeps them from background threads", async () => {
    const thread = await client.createAgent({ provider: "claude", cwd });
    const helper = await client.createAgent({ provider: "claude", cwd, background: true });
    expect(await renToolNames(daemon, thread.id)).toEqual(REN_TOOLS);
    expect(await renToolNames(daemon, helper.id)).toEqual([]);
    expect(opens.get(helper.id)?.appendSystemPrompt ?? []).toEqual([]);

    const created = await callMcp(daemon, thread.id, "tools/call", {
      name: "manage_folder",
      arguments: { action: "create", name: "Work" },
    });
    expect(created.isError).not.toBe(true);
    const organized = await callMcp(daemon, thread.id, "tools/call", {
      name: "organize_thread",
      arguments: { folder: "Work", pinned: true },
    });
    expect(organized.structuredContent).toMatchObject({
      threadId: thread.id,
      folder: { name: "Work" },
      pinned: true,
    });
    const saved = JSON.parse(await readFile(path.join(stateDir, "sidebar.json"), "utf8"));
    expect(saved.pinnedIds).toEqual([thread.id]);

    const visual = await callMcp(daemon, thread.id, "tools/call", {
      name: "render_visual",
      arguments: { title: "Queue", html: "<p>depth</p>" },
    });
    expect((visual.structuredContent as { path: string }).path).toContain(
      path.join(path.basename(stateDir), "visuals", "homes"),
    );
  }, 60_000);

  it("saves the sidebar over the connection, refuses a stale save, and tells every client about changes", async () => {
    const revs: number[] = [];
    const subscription = client.observePluginRpc("ren-sidebar", "state", {});
    const unsubscribe = subscription.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "plugin.rpc.event") {
          revs.push((message.payload.event as { rev: number }).rev);
        }
      },
    });
    await subscription.ready;
    await expect.poll(() => revs.length).toBe(1);
    const rev = revs.at(0)!;
    const save = (state: unknown) => client.invokePluginRpc("ren-sidebar", "save", state);
    const next = { rev, folders: [{ id: "f1", name: "Work" }], pinnedIds: ["a1"] };
    expect(await save(next)).toMatchObject({ saved: true, state: { ...next, rev: rev + 1 } });
    expect(await save({ rev, pinnedIds: [] })).toMatchObject({
      saved: false,
      state: { ...next, rev: rev + 1 },
    });
    await expect(save(null)).rejects.toThrow(/object|rev|invalid/i);

    const thread = await client.createAgent({ provider: "claude", cwd });
    await callMcp(daemon, thread.id, "tools/call", {
      name: "organize_thread",
      arguments: { folder: "Work" },
    });
    await expect.poll(() => revs).toEqual([rev, rev + 1, rev + 2]);
    unsubscribe();
    await subscription.release();
  }, 60_000);

  it("broadcasts instruction updates over ren-instructions state subscription to connected clients", async () => {
    const seen: Array<string | undefined> = [];
    const subscription = client.observePluginRpc("ren-instructions", "state", {});
    const unsubscribe = subscription.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "plugin.rpc.event") {
          seen.push(parseInstructionsFile(message.payload.event).harnesses.claude?.text);
        }
      },
    });
    await subscription.ready;
    await expect.poll(() => seen.length).toBe(1);

    await client.invokePluginRpc("ren-instructions", "update", {
      scope: "harness",
      key: "claude",
      text: "Updated from another device.",
    });
    await expect.poll(() => seen).toEqual([undefined, "Updated from another device."]);
    unsubscribe();
    await subscription.release();
  }, 60_000);

  it.each(["local", "managed"])(
    "runs a linked user template on one worker in a separate %s workspace through MCP",
    async (isolation) => {
      await client.patchDaemonConfig({
        ren: { threadTitles: { enabled: false }, promptPredictions: { enabled: false } },
      });
      const origin = await client.createAgent({ provider: "claude", cwd });
      const target = await callMcp(daemon, origin.id, "tools/call", {
        name: "create_workspace",
        arguments: isolation === "local" ? { isolation, path: daemon.workDir } : { isolation },
      });
      const manager = daemon.daemon.agentManager;
      const { workspaceId } = target.structuredContent as { workspaceId: string };
      expect(workspaceId).toBeTruthy();
      expect(workspaceId).not.toBe(manager.getAgent(origin.id)?.workspaceId);
      const user = path.join(stateDir, "home/.config/ren/workflows");
      const file = path.join(stateDir, "build.js");
      await mkdir(user, { recursive: true });
      await writeFile(
        file,
        `export const meta={name:"build",description:"Build"};
      const opts={session:"builder"};
      const first=await agent("Respond with exactly: built",opts);
      return agent("Respond with exactly: "+first+" and fixed",opts);`,
      );
      await symlink(file, path.join(user, "build.js"));
      const call = async (name: string, args: object) =>
        (await callMcp(daemon, origin.id, "tools/call", { name, arguments: args }))
          .structuredContent;
      expect(await call("list_workflows", { includeTemplates: true })).toMatchObject({
        templates: [{ name: "build", scope: "user" }],
      });
      const { runId } = (await call("run_workflow", { name: "build", workspaceId })) as {
        runId: string;
      };
      await expect
        .poll(() => call("workflow_status", { runId }), { timeout: 8000 })
        .toMatchObject({
          status: "succeeded",
          result: "built and fixed",
        });
      const { calls } = (await call("workflow_status", { runId })) as {
        calls: { childThreadId: string }[];
      };
      const child = calls.at(0)?.childThreadId;
      if (!child) throw new Error("Missing builder");
      expect(calls.map((c) => c.childThreadId)).toEqual([child, child]);
      await expect.poll(() => manager.getAgent(child)).toBeNull();
      const archivedChild = await daemon.daemon.agentStorage.get(child);
      expect(archivedChild).toMatchObject({
        workspaceId,
        archivedAt: expect.any(String),
        labels: expect.objectContaining({ [PARENT_AGENT_ID_LABEL]: origin.id }),
      });

      const observer = await client.createAgent({ provider: "claude", cwd });
      const observe = (name: string, args: object) =>
        callMcp(daemon, observer.id, "tools/call", { name, arguments: args });
      expect((await observe("workflow_status", { runId })).isError).toBe(true);
      expect(
        (await observe("workflow_status", { runId, agentId: origin.id })).structuredContent,
      ).toMatchObject({
        id: runId,
        status: "succeeded",
        result: "built and fixed",
      });
      expect(
        (await observe("workflow_history", { runId, agentId: origin.id })).structuredContent,
      ).toMatchObject({
        entries: [
          { kind: "call", status: "succeeded" },
          { kind: "call", status: "succeeded" },
          { kind: "result" },
        ],
      });
      expect((await observe("stop_workflow", { runId })).isError).toBe(true);
    },
    30000,
  );

  it("launches a workflow, subscribes, pages the ledger and replays successful workers", async () => {
    await client.patchDaemonConfig({
      ren: { threadTitles: { enabled: false }, promptPredictions: { enabled: false } },
    });
    const thread = await client.createAgent({ provider: "claude", cwd });
    const states: WorkflowSnapshot[] = [];
    const subscription = client.observePluginRpc("ren-workflows", "state", { agentId: thread.id });
    const unsubscribe = subscription.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "plugin.rpc.event")
          states.push(WorkflowSnapshotSchema.parse(message.payload.event));
      },
    });
    await subscription.ready;
    const script = `export const meta={name:"review",description:"Check",phases:[{title:"Review"}]};
      phase("Review"); log("begin");
      const a=await agent("hi",{label:"first",summarize:()=>({label:"done",tone:"ok"})});
      await agent("wait until interrupted",{provider:"codex",model:"test",modeId:"full-access",schema:{type:"string"}});
      return a;`;
    const start = await callMcp(daemon, thread.id, "tools/call", {
      name: "run_workflow",
      arguments: { script, title: "  Cache keys  " },
    });
    expect(start.structuredContent).toMatchObject({
      name: "review",
      title: "Cache keys",
      status: "running",
    });
    const { runId } = start.structuredContent as { runId: string };
    const latest = () => states.at(-1)?.runs[0];
    await expect.poll(() => latest()?.totalCalls, { timeout: 8000 }).toBe(2);
    if (latest()?.error) throw new Error(latest()?.error);
    expect(latest()).toMatchObject({
      id: runId,
      title: "Cache keys",
      phase: "Review",
      completedCalls: 1,
      totalCalls: 2,
      phases: [{ status: "running" }],
      calls: [{ summaryBadge: { label: "done" } }, { status: "running" }],
    });
    const child = latest()?.calls.at(1)?.childThreadId;
    if (!child) throw new Error("Missing child");
    await expect.poll(() => latest()?.error ?? opens.has(child)).toBe(true);
    expect(await client.invokePluginRpc("ren-host-update", "work", {})).toMatchObject({
      activeWorkflows: 1,
      blocking: true,
    });
    const worker = daemon.daemon.agentManager.getAgent(child)!;
    expect(worker.config).toMatchObject({
      provider: "codex",
      modeId: "full-access",
      toolPolicy: {
        unmatched: "ask",
        preapproved: [{ kind: "mcp", server: "ren", tool: "submit_workflow_result" }],
      },
    });
    expect(worker.background).toBe(true);
    expect(worker.labels[PARENT_AGENT_ID_LABEL]).toBe(thread.id);
    expect(worker.workspaceId).toBe(daemon.daemon.agentManager.getAgent(thread.id)?.workspaceId);
    expect((await callMcp(daemon, child, "tools/list")).tools).toEqual([
      expect.objectContaining({ name: "submit_workflow_result" }),
    ]);
    const submit = (result: unknown) =>
      callMcp(daemon, child, "tools/call", {
        name: "submit_workflow_result",
        arguments: { result },
      });
    expect((await submit(123)).isError).toBe(true);
    expect((await submit("done")).isError).not.toBe(true);
    expect(await client.listAgentBackgroundWork(thread.id)).toMatchObject([
      { id: `daemon:workflow:${runId}` },
    ]);
    const stopped = await callMcp(daemon, thread.id, "tools/call", {
      name: "stop_workflow",
      arguments: { runId },
    });
    expect(stopped.structuredContent).toMatchObject({ status: "stopped" });
    await expect
      .poll(() => daemon.daemon.agentManager.getAgent(child)?.lifecycle)
      .not.toBe("running");
    const page = (await client.invokePluginRpc("ren-workflows", "get-history", {
      runId,
      limit: 1,
    })) as { nextCursor: number };
    expect(page).toMatchObject({ entries: [{ kind: "log", message: "begin" }] });
    const compactCalls = (await client.invokePluginRpc("ren-workflows", "get-history", {
      runId,
      cursor: page.nextCursor,
    })) as { entries: Record<string, unknown>[] };
    expect(compactCalls).toMatchObject({
      entries: [{ status: "succeeded" }, { status: "stopped" }],
    });
    expect(compactCalls.entries[0]).not.toHaveProperty("prompt");
    expect(compactCalls.entries[0]).not.toHaveProperty("options");
    expect(
      await client.invokePluginRpc("ren-workflows", "get-history", {
        runId,
        cursor: page.nextCursor,
        includePrompts: true,
      }),
    ).toMatchObject({ entries: [{ prompt: "hi", status: "succeeded" }, { status: "stopped" }] });
    const resumed = (await client.invokePluginRpc("ren-workflows", "resume", { runId })) as {
      runId: string;
    };
    await expect
      .poll(() => latest(), { timeout: 8000 })
      .toMatchObject({ id: resumed.runId, cachedCallCount: 1, totalCalls: 2 });
    await client.archiveAgent(thread.id);
    await expect.poll(() => latest()?.status).toBe("stopped");
    await client.deleteAgent(thread.id);
    await expect.poll(() => states.at(-1)?.runs).toEqual([]);
    unsubscribe();
    await subscription.release();
  }, 30000);

  it("watches a pull request as the thread's own background work", async () => {
    const thread = await client.createAgent({ provider: "claude", cwd });
    const states: unknown[] = [];
    const subscription = client.observePluginRpc("ren-pr-watch", "state", { agentId: thread.id });
    const unsubscribe = subscription.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "plugin.rpc.event") states.push(message.payload.event);
      },
    });
    await subscription.ready;
    const watched = await callMcp(daemon, thread.id, "tools/call", {
      name: "watch_pull_request",
      arguments: { prs: ["acme/app#7"], wakeOn: ["check_failed"] },
    });
    expect(watched.structuredContent).toMatchObject({ prs: [PR_URL], status: "active" });
    const { watchId } = watched.structuredContent as { watchId: string };

    const work = async () =>
      (await client.fetchAgent({ agentId: thread.id }))?.agent.backgroundWork;
    const workId = `daemon:change-request-watch:${prWatchWorkId(watchId, PR_URL)}`;
    await expect.poll(work).toEqual({ count: 1 });
    const items = await client.listAgentBackgroundWork(thread.id);
    expect(items.map(({ id }) => id)).toEqual([workId]);
    expect(await client.invokePluginRpc("ren-host-update", "work", {})).toMatchObject({
      blocking: false,
    });
    expect(states.at(-1)).toMatchObject({ watches: [{ id: watchId, status: "active" }] });

    await client.invokePluginRpc("ren-pr-watch", "stop", { watchId, pr: PR_URL });
    await expect.poll(work).toBeUndefined();
    await expect
      .poll(() => states.at(-1))
      .toMatchObject({ watches: [{ id: watchId, status: "ended", endReason: "stopped" }] });
    unsubscribe();
    await subscription.release();
  }, 60_000);

  it.each(["archive", "delete"] as const)(
    "leaves no pull request watch on %s, whether it was active or still being created",
    async (mode) => {
      const tracked = vi.spyOn(daemon.daemon.agentManager, "setDaemonBackgroundWork");
      const removed = vi.spyOn(daemon.daemon.agentManager, "removeDaemonBackgroundWork");
      const thread = await client.createAgent({ provider: "claude", cwd });
      const watch = () =>
        callMcp(daemon, thread.id, "tools/call", {
          name: "watch_pull_request",
          arguments: { prs: ["acme/app#7"], wakeOn: ["check_failed"] },
        });
      expect((await watch()).structuredContent).toMatchObject({ status: "active" });
      await expect.poll(() => tracked.mock.calls.length).toBe(1);
      const gate = path.join(stateDir, "gh-gate");
      await writeFile(gate, "");
      const creating = watch().catch(() => null);
      await expect
        .poll(() =>
          access(`${gate}-reached`).then(
            () => true,
            () => false,
          ),
        )
        .toBe(true);
      if (mode === "archive") await client.archiveAgent(thread.id);
      else await client.deleteAgent(thread.id);
      await rm(gate);
      await creating;

      const expected = mode === "archive" ? [["ended", "archived"]] : [];
      const states = (watches: { status: string; endReason: string | null }[]) =>
        watches.map(({ status, endReason }) => [status, endReason]);
      const persisted = async () =>
        states(JSON.parse(await readFile(path.join(stateDir, "pr-watch.json"), "utf8")).watches);
      await expect.poll(persisted).toEqual(expected);
      await expect
        .poll(() => removed.mock.calls.map(([{ agentId }]) => agentId))
        .toEqual([thread.id]);
      expect(tracked).toHaveBeenCalledOnce();
    },
    60_000,
  );

  it("tells clients about a closed child thread and its old parent's workspace on detach", async () => {
    const childCwd = await mkdtemp(path.join(tmpdir(), "ren-features-child-"));
    try {
      const parent = await client.createAgent({ provider: "claude", cwd });
      const child = await client.createAgent({
        provider: "claude",
        cwd: childCwd,
        labels: { [PARENT_AGENT_ID_LABEL]: parent.id },
      });
      const { agentManager } = daemon.daemon;
      const parentWorkspace = agentManager.getAgent(parent.id)?.workspaceId;
      const childWorkspace = agentManager.getAgent(child.id)?.workspaceId;
      expect(parentWorkspace).toBeTruthy();
      expect(childWorkspace).not.toBe(parentWorkspace);
      await agentManager.closeAgent(child.id);

      const published = vi.spyOn(Session.prototype, "emitWorkspaceUpdatesForExternalWorkspaceIds");
      const agents = await client.fetchAgents({ subscribe: {} });
      const updates: { id: string; labels: Record<string, string> }[] = [];
      const unsubscribe = client.on("agent_update", (message) => {
        if (message.type === "agent_update" && message.payload.kind === "upsert")
          updates.push(message.payload.agent);
      });
      const detached = await callMcp(daemon, parent.id, "tools/call", {
        name: "organize_thread",
        arguments: { threadId: child.id, detach: true },
      });
      expect(detached.isError).not.toBe(true);
      await expect
        .poll(() => updates.filter(({ id }) => id === child.id).map(({ labels }) => labels))
        .toEqual([{}]);
      const byName = (a: string, b: string) => a.localeCompare(b);
      expect(published.mock.calls.map(([ids]) => [...ids].sort(byName))).toContainEqual(
        [parentWorkspace ?? "", childWorkspace ?? ""].sort(byName),
      );
      unsubscribe();
      await agents.subscription.release();
    } finally {
      vi.restoreAllMocks();
      await rm(childCwd, { recursive: true, force: true });
    }
  }, 60_000);

  it("signs threads in with the saved key, and nothing else", async () => {
    const credentials = (method: string, input: object) =>
      client.invokePluginRpc("ren-credentials", method, input);
    await mkdir(path.join(stateDir, "claude"));
    await writeFile(path.join(stateDir, "claude", "key"), API_KEY, { mode: 0o600 });
    expect(await credentials("view", { harness: "claude" })).toEqual({
      hasKey: true,
      hint: "…1234",
      mode: "subscription",
      keySince: null,
    });
    await expect(credentials("mode", { harness: "codex", mode: "key" })).rejects.toThrow(
      /invalid|codex|harness/i,
    );
    await expect(credentials("mode", { harness: "antigravity", mode: "key" })).rejects.toThrow(
      "Save an API key first.",
    );
    expect(await credentials("mode", { harness: "claude", mode: "key" })).toMatchObject({
      mode: "key",
      changed: true,
    });

    const thread = await client.createAgent({ provider: "claude", cwd });
    const helper = await client.createAgent({ provider: "claude", cwd, background: true });
    const codex = await client.createAgent({ provider: "codex", cwd });
    expect(opens.get(thread.id)?.env?.ANTHROPIC_API_KEY).toBe(API_KEY);
    expect(opens.get(thread.id)?.resumeArgs).toEqual(["--allow-account-switch"]);
    for (const { id } of [helper, codex]) {
      expect(opens.get(id)?.env).not.toHaveProperty("ANTHROPIC_API_KEY");
      expect(opens.get(id)?.resumeArgs).toBeUndefined();
    }

    expect(await credentials("remove", { harness: "claude" })).toMatchObject({
      hasKey: false,
      mode: "subscription",
      changed: true,
    });
    const later = await client.createAgent({ provider: "claude", cwd });
    expect(opens.get(later.id)?.env).not.toHaveProperty("ANTHROPIC_API_KEY");
  }, 60_000);

  it("turns visuals off and on live", async () => {
    await client.patchDaemonConfig({ ren: { visuals: { enabled: false } } });
    const thread = await client.createAgent({ provider: "claude", cwd });
    expect(opens.get(thread.id)?.appendSystemPrompt).toEqual([THREAD_LINK_NUDGE]);
    expect(await renToolNames(daemon, thread.id)).toEqual(
      REN_TOOLS.filter((name) => !VISUAL_TOOLS.includes(name)),
    );

    const { config } = await client.patchDaemonConfig({ ren: { visuals: { enabled: true } } });
    expect(config.ren).toEqual({
      threadTitles: { enabled: true },
      visuals: { enabled: true },
      promptPredictions: { enabled: true },
      mainCheckoutAutoUpdate: { enabled: true },
    });
    expect(await renToolNames(daemon, thread.id)).toEqual(REN_TOOLS);
  }, 60_000);

  it("titles a thread in process and deletes the helper it used", async () => {
    expect(await client.invokePluginRpc("ren-auto-model", "auto", {})).toMatchObject({
      kind: "model",
      provider: "codex",
    });
    await client.patchDaemonConfig({
      ren: { threadTitles: { enabled: true, instructions: "Prefer Linear keys." } },
    });
    const thread = await client.createAgent({
      provider: "claude",
      cwd,
      initialPrompt: 'Respond with exactly: {"title":"Sidebar ETA"}',
    });
    await expect
      .poll(async () => (await daemon.daemon.agentStorage.get(thread.id))?.title, {
        timeout: 20_000,
      })
      .toBe("sidebar eta");

    const helpers = async () =>
      (await readAllHomeAgentRecords(daemon.renHome)).filter(
        (record) => record.metadata?.["ren.helper"] === "thread-titles",
      );
    expect(await helpers()).toHaveLength(1);
    await client.patchDaemonConfig({ ren: { threadTitles: { enabled: false } } });
    await expect.poll(helpers, { timeout: 20_000 }).toEqual([]);
    expect(await client.invokePluginRpc("ren-auto-model", "auto", {})).toMatchObject({
      kind: "model",
      provider: "codex",
    });
    await client.patchDaemonConfig({ ren: { threadTitles: { enabled: true } } });
    expect(await client.invokePluginRpc("ren-auto-model", "auto", {})).toHaveProperty("kind");
  }, 60_000);
});
