import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  SwarmGoalSchema,
  SwarmRunSchema,
  SwarmStateEventSchema,
  type SwarmRun,
  type SwarmStateEvent,
} from "@ren/protocol/ren/swarm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PARENT_AGENT_ID_LABEL } from "@ren/protocol/agent-labels";
import { resolveBundledSkillsDir } from "../../orchestration-skills/internal/paths.js";
import { DaemonClient, waitForAgentState } from "../../test-utils/daemon-client.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { createTestRenDaemon, type TestRenDaemon } from "../../test-utils/ren-daemon.js";
import { callMcp } from "../../test-utils/ren/mcp.js";
import { readBundledSkills } from "../skills/catalog.js";

let cwd: string;
let stateDir: string;
let daemon: TestRenDaemon;
let client: DaemonClient;

async function open() {
  daemon = await createTestRenDaemon({
    renHomeRoot: stateDir,
    workDir: cwd,
    cleanup: false,
    renFeatures: true,
    pluginsEnabled: false,
    agentClients: { claude: createTestAgentClient("claude", { supportsMcpServers: true }) },
  });
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.21.4" });
  await client.connect();
  await client.patchDaemonConfig({
    ren: { threadTitles: { enabled: false }, promptPredictions: { enabled: false } },
  });
}
async function close() {
  await client.close();
  await daemon.close();
}
afterEach(async () => {
  await close();
  vi.unstubAllEnvs();
  await rm(stateDir, { recursive: true, force: true });
  await rm(cwd, { recursive: true, force: true });
});
const names = async (id: string) =>
  ((await callMcp(daemon, id, "tools/list")).tools as { name: string }[]).map((t) => t.name);

async function start() {
  stateDir = await mkdtemp(join(tmpdir(), "ren-swarm-state-"));
  cwd = await mkdtemp(join(tmpdir(), "ren-swarm-cwd-"));
  vi.stubEnv("REN_STATE_DIR", stateDir);
  vi.stubEnv("HOME", stateDir);
  await open();
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-b", "swarm-test");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "base",
  );
  const thread = await client.createAgent({ provider: "claude", cwd });
  const tool = async (id: string, name: string, args: object = {}) =>
    callMcp(daemon, id, "tools/call", { name, arguments: args });
  expect(await names(thread.id)).not.toContain("swarm_read");
  const result = await tool(thread.id, "start_swarm", {
    name: "test",
    goal: "Coordinate changes",
    peers: [{ name: "one" }, { name: "two" }],
  });
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  expect(result.structuredContent).not.toHaveProperty("goal");
  const run = SwarmRunSchema.parse(result.structuredContent);
  expect(await client.invokePluginRpc("ren-host-update", "work", {})).toMatchObject({
    activeSwarms: 1,
    blocking: true,
  });
  return { thread, run, tool };
}

it("bundles a user-invocable ren-swarm skill covering the live coordinator and peer tools", async () => {
  const { thread, run } = await start();
  const skills = await readBundledSkills(resolveBundledSkillsDir());
  const skill = skills.get("ren-swarm");
  expect(skill?.userInvocable).toBe(true);
  const tools = [...(await names(thread.id)), ...(await names(run.peers.at(0)!.agentId))];
  const swarmTools = tools.filter((name) => name.startsWith("swarm_") || name.endsWith("_swarm"));
  expect(new Set(skill?.body.match(/\b(?:swarm_\w+|\w+_swarm)\b/g))).toEqual(new Set(swarmTools));
});

it("keeps blocked coordinators first in discovery and visible to local tools after unloading", async () => {
  const { thread, run, tool } = await start();
  const peer = run.peers.at(0)!.agentId;
  await client.waitForFinish(peer, 10000);
  await client.sendMessage(peer, "Run echo hello");
  await waitForAgentState(client, peer, (agent) => !!agent.pendingPermissions.length, 5000);
  const caller = await client.createAgent({ provider: "claude", cwd });
  const attention = { requiresAttention: true, attentionReason: "permission" };
  const checkTools = async () => {
    const call = async (name: string, args: object) =>
      (await tool(caller.id, name, args)).structuredContent;
    expect(await call("get_agent_status", { agentId: thread.id })).toMatchObject({
      snapshot: { id: thread.id, ...attention },
    });
    expect(await call("list_agents", { limit: 1 })).toMatchObject({
      agents: [{ agentId: thread.id, ...attention }],
      totalCount: 2,
    });
    expect(await call("inspect_workspace", { workspaceId: run.workspaceId })).toMatchObject({
      status: "needs_input",
    });
  };
  await checkTools();
  await daemon.daemon.agentManager.closeAgent(thread.id);
  expect(daemon.daemon.agentManager.getAgent(thread.id)).toBeNull();
  await checkTools();
  for (const requiresAttention of [true, false]) {
    const result = await client.fetchAgents({ filter: { requiresAttention } });
    expect(result.entries.map(({ agent }) => agent.id)).toEqual([
      requiresAttention ? thread.id : caller.id,
    ]);
    expect(result.pageInfo.totalCount).toBe(1);
  }
  const first = await client.fetchAgents({ order: "attention", page: { limit: 1 } });
  expect(first.entries.map(({ agent }) => agent.id)).toEqual([thread.id]);
  const cursor = first.pageInfo.nextCursor;
  if (!cursor) throw new Error("Missing next page");
  const next = await client.fetchAgents({ order: "attention", page: { limit: 1, cursor } });
  expect(next.entries.map(({ agent }) => agent.id)).toEqual([caller.id]);
  expect(next.pageInfo.hasMore).toBe(false);
});

it("keeps background peers addressable, rolls up attention after restart and tears down on archive and delete", async () => {
  const { thread, run, tool } = await start();
  const runId = run.id;
  const manager = daemon.daemon.agentManager;
  const visible = async () => (await client.fetchAgents()).entries.map(({ agent }) => agent);
  expect((await visible()).map((agent) => agent.id)).toEqual([thread.id]);
  expect(run.workspaceId).toBe(manager.getAgent(thread.id)?.workspaceId);
  for (const peer of run.peers) {
    const child = manager.getAgent(peer.agentId)!;
    expect(child.workspaceId).toBe(run.workspaceId);
    expect(child.labels?.[PARENT_AGENT_ID_LABEL]).toBe(thread.id);
    expect(child.background).toBe(true);
    expect(child.launchEnv?.REN_SWARM_SCRATCH).toBe(join(stateDir, "swarms", runId, "scratch"));
    const tools = await names(peer.agentId);
    expect(tools).toEqual(
      expect.arrayContaining([
        "swarm_post",
        "swarm_read",
        "swarm_wait",
        "swarm_claim",
        "swarm_release",
        "swarm_commit",
        "swarm_done",
      ]),
    );
    expect(tools).not.toContain("start_swarm");
  }
  expect(await client.listAgentBackgroundWork(thread.id)).toMatchObject([
    { id: "daemon:swarm:" + runId },
  ]);
  expect((await tool(thread.id, "swarm_status", { runId })).structuredContent).not.toHaveProperty(
    "goal",
  );
  expect((await tool(thread.id, "swarm_summary", { runId })).structuredContent).not.toHaveProperty(
    "goal",
  );
  const id = run.peers.at(0)!.agentId;
  expect((await tool(id, "swarm_post", { body: "hello", sender: "user" })).isError).toBe(true);
  await client.invokePluginRpc("ren-swarm", "post-note", { runId, body: "note" });
  const second = run.peers.at(1)!.agentId;
  await client.waitForFinish(second, 10000);
  await client.sendMessage(second, "Emit a turn failure");
  await expect
    .poll(visible)
    .toMatchObject([{ id: thread.id, requiresAttention: true, attentionReason: "error" }]);
  await close();
  await open();
  expect(await client.listAgentBackgroundWork(thread.id)).toMatchObject([
    { id: "daemon:swarm:" + runId },
  ]);
  await client.sendMessage(id, "Resume peer");
  await client.waitForFinish(id, 10000);
  const events: SwarmStateEvent[] = [];
  const states: SwarmRun[][] = [];
  const subscription = client.observePluginRpc("ren-swarm", "state", { agentId: thread.id });
  const unsubscribe = subscription.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (message.type !== "plugin.rpc.event") return;
      const parsed = SwarmStateEventSchema.parse(message.payload.event);
      events.push(parsed);
      const prev = states.at(-1) ?? [];
      if ("runs" in parsed) {
        states.push(parsed.runs);
      } else if (parsed.type === "upsert") {
        const index = prev.findIndex((item) => item.id === parsed.run.id);
        states.push(
          index === -1
            ? [parsed.run, ...prev]
            : prev.map((item, idx) => (idx === index ? parsed.run : item)),
        );
      } else {
        const removed = new Set(parsed.runIds);
        states.push(prev.filter((item) => !removed.has(item.id)));
      }
    },
  });
  await subscription.ready;
  expect(events[0]).toMatchObject({ runs: [expect.objectContaining({ id: runId })] });
  expect(
    SwarmGoalSchema.parse(await client.invokePluginRpc("ren-swarm", "get-goal", { runId })),
  ).toEqual({
    goal: "Coordinate changes",
    worktreeAvailable: true,
  });
  const agents = await client.fetchAgents({ subscribe: {} });
  const updates: (typeof agents.entries)[number]["agent"][] = [];
  const off = client.on("agent_update", (message) => {
    if (message.type === "agent_update" && message.payload.kind === "upsert")
      updates.push(message.payload.agent);
  });
  const activity = () => states.at(-1)?.[0]?.peers.map((peer) => peer.activity);
  await expect.poll(activity).toEqual(["idle", "failed"]);
  expect(await visible()).toMatchObject([
    { id: thread.id, requiresAttention: true, attentionReason: "error" },
  ]);
  await client.sendMessage(id, "Run echo hello");
  const blocked = await waitForAgentState(
    client,
    id,
    (agent) => !!agent.pendingPermissions.length,
    5000,
  );
  expect(blocked.background).toBe(true);
  await expect.poll(activity).toEqual(["needs_input", "failed"]);
  await expect
    .poll(() => updates.at(-1))
    .toMatchObject({
      id: thread.id,
      requiresAttention: true,
      attentionReason: "permission",
      pendingPermissions: [],
    });
  await client.respondToPermission(id, blocked.pendingPermissions.at(0)!.id, { behavior: "allow" });
  await client.waitForFinish(id, 10000);
  await expect.poll(activity).toEqual(["idle", "failed"]);
  expect(await visible()).toMatchObject([{ id: thread.id, attentionReason: "error" }]);
  await client.sendMessage(second, "Resume peer");
  await client.waitForFinish(second, 10000);
  await expect.poll(activity).toEqual(["idle", "idle"]);
  off();
  await agents.subscription.release();
  expect(states.some((runs) => runs[0]?.peers[0]?.activity === "working")).toBe(true);
  expect(events.slice(1).every((event) => !("runs" in event))).toBe(true);

  const tooLongPost = await tool(id, "swarm_post", { body: "x".repeat(8200) });
  expect(tooLongPost.isError).toBe(true);
  expect(JSON.stringify(tooLongPost.content)).toContain("received 8200 chars, max 8192");

  const tooLongDone = await tool(id, "swarm_done", { summary: "s".repeat(4100) });
  expect(tooLongDone.isError).toBe(true);
  expect(JSON.stringify(tooLongDone.content)).toContain("received 4100 chars, max 4096");

  const tooLongWait = await tool(id, "swarm_wait", { timeoutSec: 180 });
  expect(tooLongWait.isError).toBe(true);

  expect(
    (await tool(id, "swarm_done", { summary: "a".repeat(3000) })).structuredContent,
  ).toMatchObject({
    ok: false,
    blocked: true,
    unreadMessages: [{ sender: "user", kind: "user", body: "note" }],
  });
  expect((await tool(id, "swarm_wait")).structuredContent).toMatchObject({
    messages: [{ sender: "user", kind: "user", body: "note" }],
  });
  expect(
    (await tool(id, "swarm_done", { summary: "a".repeat(3000) })).structuredContent,
  ).toMatchObject({
    ok: true,
    blocked: false,
  });
  expect(await names(id)).not.toContain("swarm_post");
  expect(
    await client.invokePluginRpc("ren-swarm", "get-messages", { runId, cursor: 1 }),
  ).toMatchObject({ messages: [{ kind: "done", sender: "one" }] });
  await client.archiveAgent(thread.id);
  await expect.poll(() => states.at(-1)?.[0]?.status).toBe("stopped");
  await client.deleteAgent(thread.id);
  await expect.poll(() => states.at(-1)).toEqual([]);
  expect(events.at(-1)).toEqual({ type: "delete", runIds: [runId] });
  unsubscribe();
  await subscription.release();
}, 30000);

it("auto-archives background peer threads after all peers sign off", async () => {
  const { run, tool } = await start();
  const [first, second] = run.peers.map((peer) => peer.agentId);
  if (!first || !second) throw new Error("Missing peers");
  expect(
    (await tool(first, "swarm_done", { summary: "first done" })).structuredContent,
  ).toMatchObject({
    ok: true,
    status: "active",
  });
  expect(
    (await tool(second, "swarm_done", { summary: "second done" })).structuredContent,
  ).toMatchObject({
    ok: true,
    status: "finished",
  });
  await expect
    .poll(async () => {
      const storage = daemon.daemon.agentStorage;
      const records = await Promise.all([storage.get(first), storage.get(second)]);
      return records.every((record) => Boolean(record?.archivedAt));
    })
    .toBe(true);
}, 30000);

it("preserves coordinator error attention across restart with completed idle nudge receipt", async () => {
  const { thread, run, tool } = await start();
  const [first, second] = run.peers.map((peer) => peer.agentId);
  if (!first || !second) throw new Error("Missing peers");

  const visible = async () => (await client.fetchAgents()).entries.map(({ agent }) => agent);
  await expect
    .poll(visible, { timeout: 10000 })
    .toMatchObject([{ id: thread.id, requiresAttention: true, attentionReason: "error" }]);
  const beforeRestart = await tool(thread.id, "swarm_status", { runId: run.id });
  expect(beforeRestart.structuredContent).toMatchObject({
    peers: [
      { agentId: first, activity: "idle", idleNudgedAt: expect.any(String) },
      { agentId: second, activity: "idle", idleNudgedAt: expect.any(String) },
    ],
  });
  const countUserMessages = async (agentId: string) =>
    (await client.fetchAgentTimeline(agentId)).entries.filter(
      (entry) => entry.item.type === "user_message",
    ).length;
  const firstMessagesBefore = await countUserMessages(first);
  expect(firstMessagesBefore).toBe(1);

  await close();
  await open();
  expect(await visible()).toMatchObject([
    { id: thread.id, requiresAttention: true, attentionReason: "error" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(await countUserMessages(first)).toBe(firstMessagesBefore);
  expect(await visible()).toMatchObject([
    { id: thread.id, requiresAttention: true, attentionReason: "error" },
  ]);
}, 30000);

it("does not auto-nudge a peer cancelled via cancel_agent before its first nudge", async () => {
  const { thread, run, tool } = await start();
  await client.invokePluginRpc("ren-swarm", "stop", { runId: run.id });

  const held = await tool(thread.id, "start_swarm", {
    name: "cancel-test",
    goal: "Wait until interrupted",
    peers: [{ name: "alpha" }, { name: "beta" }],
  });
  expect(held.isError, JSON.stringify(held.content)).not.toBe(true);
  const heldRun = SwarmRunSchema.parse(held.structuredContent);
  const [alpha] = heldRun.peers.map((peer) => peer.agentId);
  if (!alpha) throw new Error("Missing peer");

  const visible = async () => (await client.fetchAgents()).entries.map(({ agent }) => agent);
  const countUserMessages = async (agentId: string) =>
    (await client.fetchAgentTimeline(agentId)).entries.filter(
      (entry) => entry.item.type === "user_message",
    ).length;

  await waitForAgentState(client, alpha, (agent) => agent.status === "running", 5000);
  const alphaMessagesBefore = await countUserMessages(alpha);
  await tool(thread.id, "cancel_agent", { agentId: alpha });
  await waitForAgentState(client, alpha, (agent) => agent.status === "idle", 5000);

  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(await countUserMessages(alpha)).toBe(alphaMessagesBefore);
  expect(
    (await tool(thread.id, "swarm_status", { runId: heldRun.id })).structuredContent,
  ).toMatchObject({
    peers: [{ agentId: alpha, activity: "idle", cancelledAt: expect.any(String) }, {}],
  });
  expect(await visible()).toMatchObject([
    { id: thread.id, requiresAttention: true, attentionReason: "error" },
  ]);
}, 30000);

it("updates subscribed coordinator worktreeAvailable after real child worktree archive and restore", async () => {
  stateDir = await mkdtemp(join(tmpdir(), "ren-swarm-state-"));
  cwd = await mkdtemp(join(tmpdir(), "ren-swarm-cwd-"));
  vi.stubEnv("REN_STATE_DIR", stateDir);
  vi.stubEnv("HOME", stateDir);
  await open();
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "base",
  );
  const thread = await client.createAgent({ provider: "claude", cwd });
  const created = await client.createWorkspace({
    source: { kind: "worktree", cwd, worktreeSlug: "swarm-child", baseBranch: "main" },
  });
  const childWorkspace = created.workspace;
  if (!childWorkspace?.workspaceDirectory) {
    throw new Error(created.error ?? "Missing child worktree workspace");
  }
  const tool = async (id: string, name: string, args: object = {}) =>
    callMcp(daemon, id, "tools/call", { name, arguments: args });

  const events: SwarmStateEvent[] = [];
  const states: SwarmRun[][] = [];
  const subscription = client.observePluginRpc("ren-swarm", "state", { agentId: thread.id });
  const unsubscribe = subscription.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (message.type !== "plugin.rpc.event") return;
      const parsed = SwarmStateEventSchema.parse(message.payload.event);
      events.push(parsed);
      const prev = states.at(-1) ?? [];
      if ("runs" in parsed) {
        states.push(parsed.runs);
      } else if (parsed.type === "upsert") {
        const index = prev.findIndex((item) => item.id === parsed.run.id);
        states.push(
          index === -1
            ? [parsed.run, ...prev]
            : prev.map((item, idx) => (idx === index ? parsed.run : item)),
        );
      } else {
        const removed = new Set(parsed.runIds);
        states.push(prev.filter((item) => !removed.has(item.id)));
      }
    },
  });
  await subscription.ready;

  const started = await tool(thread.id, "start_swarm", {
    name: "child-worktree",
    goal: "Check archive and restore",
    workspaceId: childWorkspace.id,
    peers: [{ name: "one" }, { name: "two" }],
  });
  expect(started.isError, JSON.stringify(started.content)).not.toBe(true);
  const run = SwarmRunSchema.parse(started.structuredContent);
  const [first, second] = run.peers.map((peer) => peer.agentId);
  if (!first || !second) throw new Error("Missing peers");
  await tool(first, "swarm_done", { summary: "done one" });
  await tool(second, "swarm_done", { summary: "done two" });
  await expect
    .poll(() => states.at(-1)?.find((entry) => entry.id === run.id))
    .toMatchObject({ status: "finished", worktreeAvailable: true });
  await expect
    .poll(async () => {
      const storage = daemon.daemon.agentStorage;
      const records = await Promise.all([storage.get(first), storage.get(second)]);
      return records.every((record) => Boolean(record?.archivedAt));
    })
    .toBe(true);

  const archived = await client.archiveWorkspace(childWorkspace.id);
  expect(archived.error).toBeNull();
  expect(existsSync(childWorkspace.workspaceDirectory)).toBe(false);
  await expect
    .poll(() => states.at(-1)?.find((entry) => entry.id === run.id)?.worktreeAvailable)
    .toBe(false);
  expect(
    SwarmGoalSchema.parse(await client.invokePluginRpc("ren-swarm", "get-goal", { runId: run.id })),
  ).toEqual({
    goal: "Check archive and restore",
    worktreeAvailable: false,
  });

  await client.restoreWorkspace(childWorkspace.id);
  expect(existsSync(childWorkspace.workspaceDirectory)).toBe(true);
  await expect
    .poll(() => states.at(-1)?.find((entry) => entry.id === run.id)?.worktreeAvailable)
    .toBe(true);
  expect(
    SwarmGoalSchema.parse(await client.invokePluginRpc("ren-swarm", "get-goal", { runId: run.id })),
  ).toEqual({
    goal: "Check archive and restore",
    worktreeAvailable: true,
  });

  await rm(childWorkspace.workspaceDirectory, { recursive: true, force: true });
  expect(existsSync(childWorkspace.workspaceDirectory)).toBe(false);
  const summaryAfterRemoval = await tool(thread.id, "swarm_summary", { runId: run.id });
  expect(summaryAfterRemoval.isError, JSON.stringify(summaryAfterRemoval.content)).not.toBe(true);
  expect(SwarmRunSchema.parse(summaryAfterRemoval.structuredContent).worktreeAvailable).toBe(false);

  const secondStates: SwarmRun[][] = [];
  const secondSubscription = client.observePluginRpc("ren-swarm", "state", { agentId: thread.id });
  const unsubscribeSecond = secondSubscription.subscribe({
    snapshot: () => undefined,
    update: (message) => {
      if (message.type !== "plugin.rpc.event") return;
      const parsed = SwarmStateEventSchema.parse(message.payload.event);
      if ("runs" in parsed) {
        secondStates.push(parsed.runs);
      }
    },
  });
  await secondSubscription.ready;
  await expect
    .poll(() => secondStates.at(-1)?.find((entry) => entry.id === run.id)?.worktreeAvailable)
    .toBe(false);

  await daemon.daemon.reconcileWorkspaces();
  await expect
    .poll(() => states.at(-1)?.find((entry) => entry.id === run.id)?.worktreeAvailable)
    .toBe(false);

  unsubscribeSecond();
  await secondSubscription.release();
  unsubscribe();
  await subscription.release();
}, 30000);
