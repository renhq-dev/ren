import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRenApi } from "@ren/client";
import { SwarmRunSchema } from "@ren/protocol/ren/swarm";
import { WorkflowLaunchSchema, WorkflowRunSchema } from "@ren/protocol/ren/workflows";
import { afterEach, expect, it, vi } from "vitest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createTestRenDaemon, type TestRenDaemon } from "../test-utils/ren-daemon.js";
import { callMcp } from "../test-utils/ren/mcp.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

async function pair() {
  const root = await mkdtemp(join(tmpdir(), "run-routing-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  vi.stubEnv("HOME", root);
  const gate = Promise.withResolvers<void>();
  const prompts = { a: new Array<string>(), b: new Array<string>() };
  async function open(side: "a" | "b", listenPort = 0) {
    const state = join(root, side);
    const cwd = join(state, "repo");
    await mkdir(cwd, { recursive: true });
    vi.stubEnv("REN_STATE_DIR", state);
    const daemon = await createTestRenDaemon({
      renHomeRoot: state,
      listenPort,
      workDir: cwd,
      cleanup: false,
      renFeatures: true,
      pluginsEnabled: false,
      agentClients: {
        claude: createTestAgentClient("claude", {
          supportsMcpServers: true,
          onStartTurn: (prompt) =>
            prompts[side].push(typeof prompt === "string" ? prompt : JSON.stringify(prompt)),
          beforeTurnComplete: async (prompt) => {
            if (typeof prompt === "string" && prompt.includes("wait for gate")) await gate.promise;
          },
        }),
      },
    });
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    await client.connect();
    const ren = createRenApi(client);
    const close = async () => {
      await ren.dispose();
      await client.close();
      await daemon.close();
    };
    cleanup.push(close);
    await client.patchDaemonConfig({
      ren: { threadTitles: { enabled: false }, promptPredictions: { enabled: false } },
    });
    return { daemon, client, ren, cwd, state, close };
  }
  const b = await open("b");
  const a = await open("a");
  cleanup.push(async () => gate.resolve());
  const saved = await a.ren.hosts.add({ connection: `127.0.0.1:${b.daemon.port}` });
  const serverId = b.daemon.daemon.getServerId();
  const online = async (origin: typeof a) => {
    await expect
      .poll(async () => (await origin.ren.hosts.list()).hosts[0]?.status, { timeout: 15000 })
      .toBe("online");
  };
  await online(a);
  const thread = await a.client.createAgent({ provider: "claude", cwd: a.cwd });
  const twin = await b.client.createAgent({ provider: "claude", cwd: b.cwd, agentId: thread.id });
  const workspaceId = twin.workspaceId;
  const owner = { originAgentId: thread.id, originServerId: a.daemon.daemon.getServerId() };
  const file = join(a.cwd, "brief.md");
  await writeFile(file, "verbatim");
  const call = (name: string, args: object) =>
    tool(a.daemon, thread.id, name, { serverId, ...args });
  const launch = { workspaceId, files: [file] };
  const wake = async (id: string) => {
    await expect
      .poll(() => prompts.a.filter((p) => p.includes(id)), { timeout: 15000 })
      .toEqual([expect.stringContaining(serverId)]);
    expect(prompts.b.some((p) => p.includes("runId " + id))).toBe(false);
  };
  return {
    a,
    b,
    call,
    thread,
    owner,
    launch,
    file,
    gate,
    prompts,
    wake,
    online,
    registration: saved.registrationId,
    open,
  };
}

async function tool(daemon: TestRenDaemon, agentId: string, name: string, args: object) {
  const result = await callMcp(daemon, agentId, "tools/call", { name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  return result.structuredContent;
}

const meta = 'export const meta={name:"remote",description:"test"};';
it("allows execution-host workflow controls but requires the remote caller to resume", async () => {
  const { a, b, call, launch, wake, thread, owner, gate } = await pair();
  const { runId } = WorkflowLaunchSchema.parse(
    await call("run_workflow", {
      ...launch,
      script: meta + 'log("started"); await agent("wait for gate");',
    }),
  );
  await expect
    .poll(() =>
      b.client.invokePluginRpc("ren-workflows", "get-history", { runId: runId.slice(0, 8) }),
    )
    .toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ message: "started" })]),
    });
  expect(await b.client.invokePluginRpc("ren-workflows", "stop", { runId })).toMatchObject({
    status: "stopped",
  });
  await wake(runId);
  await expect(b.client.invokePluginRpc("ren-workflows", "resume", { runId })).rejects.toThrow(
    /originating thread/,
  );
  await a.client.waitForFinish(thread.id, 10000);
  const resumed = WorkflowLaunchSchema.parse(
    await a.client.invokePluginRpc("ren-workflows", "resume-remote", {
      runId,
      serverId: b.daemon.daemon.getServerId(),
      agentId: thread.id,
    }),
  );
  expect(resumed).toMatchObject(owner);
  expect(await a.client.listAgentBackgroundWork(thread.id)).toMatchObject([
    { id: "daemon:workflow:" + resumed.runId },
  ]);
  gate.resolve();
  await wake(resumed.runId);
});

it("restores the origin watch and archive cascade after execution-host interruption", async () => {
  const { a, b, call, launch, wake, thread, owner, prompts, registration, online, open } =
    await pair();
  const first = WorkflowLaunchSchema.parse(
    await call("run_workflow", {
      ...launch,
      script:
        meta +
        'await agent("wait for gate"); await agent("wait for gate again"); return meta.files;',
    }),
  );
  await expect.poll(() => prompts.b).toContainEqual(expect.stringContaining("wait for gate"));
  await a.ren.hosts.update(registration, { enabled: false });
  await b.close();
  const restarted = await open("b", b.daemon.port);
  await a.ren.hosts.update(registration, { enabled: true });
  await online(a);
  await wake(first.runId);
  expect(await call("workflow_status", { runId: first.runId })).toMatchObject({
    status: "interrupted",
  });
  await a.client.waitForFinish(thread.id, 10000);
  const serverId = restarted.daemon.daemon.getServerId();
  const resume = () =>
    a.client.invokePluginRpc("ren-workflows", "resume-remote", {
      runId: first.runId,
      serverId,
      agentId: thread.id,
    });
  const resumed = WorkflowLaunchSchema.parse(await resume());
  expect(resumed).toMatchObject({ ...owner, files: first.files });
  await expect
    .poll(() => prompts.b.filter((p) => p.includes("wait for gate")), { timeout: 5000 })
    .toHaveLength(2);
  expect(await a.client.listAgentBackgroundWork(thread.id)).toMatchObject([
    { id: "daemon:workflow:" + resumed.runId },
  ]);
  await call("stop_workflow", { runId: resumed.runId });
  await wake(resumed.runId);
  await a.client.waitForFinish(thread.id, 10000);
  const successor = WorkflowLaunchSchema.parse(await resume());
  await a.client.archiveAgent(thread.id);
  await expect
    .poll(() =>
      restarted.client.invokePluginRpc("ren-workflows", "status", {
        runId: successor.runId,
        owner,
      }),
    )
    .toMatchObject({ status: "stopped" });
  expect(prompts.a.some((p) => p.includes(successor.runId))).toBe(false);
  await expect(resume()).rejects.toThrow(/Invalid remote coordinator/);
}, 60000);

it("routes workflows with saved files and recovers one wake after a caller restart offline", async () => {
  const { a, b, call, thread, owner, launch, gate, prompts, wake, online, registration, open } =
    await pair();
  const script = meta + 'log(meta.files[0].path); await agent("wait for gate"); return meta.files;';
  await expect(call("run_workflow", { script })).rejects.toThrow(/workspaceId/);
  const first = WorkflowLaunchSchema.parse(await call("run_workflow", { ...launch, script }));
  expect(first).toMatchObject(owner);
  const file = first.files?.[0];
  if (!file) throw new Error("Missing upload");
  expect(file.path.startsWith(join(b.daemon.renHome, "uploads"))).toBe(true);
  expect(await readFile(file.path, "utf8")).toBe("verbatim");
  const runId = first.runId;
  await expect.poll(() => prompts.b).toContainEqual(expect.stringContaining("wait for gate"));
  expect(await call("workflow_status", { runId })).toMatchObject({ status: "running", ...owner });
  expect(await call("workflow_history", { runId })).toMatchObject({
    entries: expect.arrayContaining([expect.objectContaining({ message: file.path })]),
  });
  expect(
    await call("list_workflows", { workspaceId: launch.workspaceId, includeTemplates: true }),
  ).toMatchObject({ runs: [{ id: runId }], templates: [] });
  expect((await a.client.fetchAgent(thread.id))?.agent.waitingOn).toBe(1);
  expect(await b.client.listAgentBackgroundWork(thread.id)).toEqual([]);
  await expect(tool(b.daemon, thread.id, "stop_workflow", { runId })).rejects.toThrow(
    /UNKNOWN_RUN/,
  );
  await expect(
    b.client.invokePluginRpc("ren-workflows", "get-history", {
      runId,
      owner: { ...owner, originServerId: "wrong" },
    }),
  ).rejects.toThrow(/UNKNOWN_RUN/);
  expect(await call("stop_workflow", { runId })).toMatchObject({ status: "stopped" });
  await wake(runId);
  await a.client.waitForFinish(thread.id, 10000);
  const resumed = WorkflowLaunchSchema.parse(
    await call("run_workflow", { workspaceId: launch.workspaceId, resumeRunId: runId }),
  );
  expect(resumed.files).toEqual(first.files);
  await expect.poll(() => prompts.b.filter((p) => p.includes("wait for gate"))).toHaveLength(2);
  await a.ren.hosts.update(registration, { enabled: false });
  await a.close();
  const restarted = await open("a");
  expect(await restarted.client.listAgentBackgroundWork(thread.id)).toMatchObject([
    { id: "daemon:workflow:" + resumed.runId },
  ]);
  gate.resolve();
  const result = async () =>
    WorkflowRunSchema.parse(
      await b.client.invokePluginRpc("ren-workflows", "status", { owner, runId: resumed.runId }),
    );
  await expect
    .poll(result, { timeout: 10000 })
    .toMatchObject({ status: "succeeded", result: first.files });
  expect(prompts.a.some((p) => p.includes(resumed.runId))).toBe(false);
  await restarted.ren.hosts.update(registration, { enabled: true });
  await online(restarted);
  await wake(resumed.runId);
  await expect.poll(() => restarted.client.listAgentBackgroundWork(thread.id)).toEqual([]);
  expect(prompts.a.filter((p) => p.includes(resumed.runId))).toHaveLength(1);
}, 60000);

it("routes swarm peers, attention, summary, stop and archive cleanup across hosts", async () => {
  const { a, b, call, thread, owner, launch, prompts, wake, registration, online } = await pair();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: b.cwd });
  git("init", "-b", "remote");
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
  const swarm = { name: "test", goal: "Share findings", peers: [{ name: "ash" }, { name: "elm" }] };
  await expect(call("start_swarm", swarm)).rejects.toThrow(/workspaceId/);
  const start = async () =>
    SwarmRunSchema.parse(await call("start_swarm", { ...launch, ...swarm }));
  const run = await start();
  const runId = run.id;
  const file = run.files?.[0];
  const peer = run.peers[0];
  if (!file || !peer) throw new Error("Missing peer or file");
  expect(await readFile(file.path, "utf8")).toBe("verbatim");
  await expect.poll(() => prompts.b.filter((p) => p.includes(file.path))).toHaveLength(2);
  expect(await call("swarm_status", { runId })).toMatchObject({ ...owner, status: "active" });
  expect(await b.client.listAgentBackgroundWork(thread.id)).toEqual([]);
  expect((await b.client.fetchAgent(peer.agentId))?.agent.labels).toMatchObject({
    "ren.parent-server-id": owner.originServerId,
    "ren.parent-agent-id": thread.id,
  });
  await expect(tool(b.daemon, thread.id, "stop_swarm", { runId })).rejects.toThrow(/Unknown swarm/);
  await expect(
    b.client.invokePluginRpc("ren-swarm", "summary", {
      runId,
      owner: { ...owner, originAgentId: "other" },
    }),
  ).rejects.toThrow(/Unknown swarm/);
  await b.client.waitForFinish(peer.agentId, 10000);
  await b.client.sendMessage(peer.agentId, "Run echo hello");
  await expect
    .poll(async () => (await a.client.fetchAgent(thread.id))?.agent)
    .toMatchObject({ waitingOn: 1, attentionReason: "permission" });
  expect(await call("stop_swarm", { runId })).toMatchObject({ status: "stopped" });
  await wake(runId);
  expect(await call("swarm_summary", { runId })).toMatchObject({
    status: "stopped",
    elapsedSec: expect.any(Number),
  });
  const managed = await start();
  const input = { runId: managed.id };
  expect(await b.client.invokePluginRpc("ren-swarm", "get-goal", input)).toMatchObject({
    goal: swarm.goal,
  });
  await b.client.invokePluginRpc("ren-swarm", "post-note", { ...input, body: "Review the brief" });
  expect(await b.client.invokePluginRpc("ren-swarm", "get-messages", input)).toMatchObject({
    messages: [{ kind: "user", body: "Review the brief" }],
  });
  expect(await b.client.invokePluginRpc("ren-swarm", "stop", input)).toMatchObject({
    status: "stopped",
  });
  await wake(managed.id);
  const finished = await start();
  await a.ren.hosts.update(registration, { enabled: false });
  for (const member of finished.peers) {
    await tool(b.daemon, member.agentId, "swarm_done", { summary: member.name });
  }
  await a.ren.hosts.update(registration, { enabled: true });
  await online(a);
  await wake(finished.id);
  expect(await call("swarm_summary", { runId: finished.id })).toMatchObject({
    status: "finished",
    signedOffCount: 2,
  });
  const second = await start();
  await a.client.archiveAgent(thread.id);
  await expect
    .poll(() => b.client.invokePluginRpc("ren-swarm", "status", { runId: second.id, owner }), {
      timeout: 10000,
    })
    .toMatchObject({ status: "stopped" });
  expect(prompts.a.some((p) => p.includes(second.id))).toBe(false);
}, 60000);

it("stops from the waiting menu and retries a deleted caller's cleanup offline", async () => {
  const { a, b, call, thread, owner, launch, wake, registration, online } = await pair();
  const start = async () =>
    WorkflowLaunchSchema.parse(
      await call("run_workflow", { ...launch, script: meta + 'await agent("wait for gate");' }),
    );
  const first = await start();
  const item = (await a.client.listAgentBackgroundWork(thread.id)).find(
    (value) => value.id === "daemon:workflow:" + first.runId,
  );
  if (!item) throw new Error("Missing remote monitor");
  await a.client.stopAgentBackgroundWork(thread.id, item);
  await wake(first.runId);
  await a.client.waitForFinish(thread.id, 10000);
  const second = await start();
  await a.ren.hosts.update(registration, { enabled: false });
  await a.client.deleteAgent(thread.id);
  await a.ren.hosts.update(registration, { enabled: true });
  await online(a);
  await expect
    .poll(
      () => b.client.invokePluginRpc("ren-workflows", "status", { runId: second.runId, owner }),
      { timeout: 10000 },
    )
    .toMatchObject({ status: "stopped" });
}, 30000);

function watchDb(state: string, plugin: string) {
  return new DatabaseSync(join(state, "remote", plugin, "runs.sqlite"));
}

it("clears persisted active and stopping watches when a registered host is removed", async () => {
  const { a, b, thread, launch, registration, wake, prompts, open } = await pair();
  const other = await a.client.createAgent({ provider: "claude", cwd: a.cwd });
  const start = async (id: string) =>
    WorkflowLaunchSchema.parse(
      await tool(a.daemon, id, "run_workflow", {
        ...launch,
        serverId: b.daemon.daemon.getServerId(),
        script: meta + 'await agent("wait for gate");',
      }),
    );
  const active = await start(thread.id);
  const stopping = await start(other.id);
  await a.ren.hosts.update(registration, { enabled: false });
  await a.client.archiveAgent(other.id);
  const db = watchDb(a.state, "ren-workflows");
  try {
    const rows = () =>
      db
        .prepare(
          "SELECT id, json_extract(watch,'$.stopping') AS stopping FROM runs ORDER BY stopping",
        )
        .all();
    await expect.poll(rows).toEqual([
      { id: active.runId, stopping: 0 },
      { id: stopping.runId, stopping: 1 },
    ]);
    await a.ren.hosts.remove(registration);
    await expect.poll(rows, { timeout: 5000 }).toEqual([]);
  } finally {
    db.close();
  }
  await wake(active.runId);
  expect(prompts.a.find((p) => p.includes(active.runId))).toMatch(/host was removed/i);
  expect(prompts.a.some((p) => p.includes(stopping.runId))).toBe(false);
  expect(await a.client.listAgentBackgroundWork(thread.id)).toEqual([]);
  expect((await a.client.fetchAgent(thread.id))?.agent.waitingOn).toBe(0);
  await a.client.waitForFinish(thread.id, 10000);
  await a.close();
  const restarted = await open("a");
  expect(await restarted.client.listAgentBackgroundWork(thread.id)).toEqual([]);
  expect(prompts.a.filter((p) => p.includes(active.runId))).toHaveLength(1);
});

it.each(["ren-workflows", "ren-swarm"])(
  "retires restored %s watches for missing runs",
  async (plugin) => {
    const { a, b, thread, open, wake, prompts } = await pair();
    await a.close();
    const db = watchDb(a.state, plugin);
    try {
      for (const stopping of [false, true]) {
        const id = stopping ? "missing-stop" : "missing-active";
        const watch = {
          id,
          agentId: thread.id,
          serverId: b.daemon.daemon.getServerId(),
          description: "lost",
          startedAt: new Date().toISOString(),
          stopping,
        };
        db.prepare("INSERT INTO runs (id,origin,watch) VALUES (?,?,?)").run(
          id,
          thread.id,
          JSON.stringify(watch),
        );
      }
      const restarted = await open("a");
      await expect
        .poll(() => db.prepare("SELECT id FROM runs").all(), { timeout: 5000 })
        .toEqual([]);
      await wake("missing-active");
      expect(prompts.a.find((p) => p.includes("missing-active"))).toMatch(/run is gone/i);
      expect(prompts.a.some((p) => p.includes("missing-stop"))).toBe(false);
      expect(await restarted.client.listAgentBackgroundWork(thread.id)).toEqual([]);
    } finally {
      db.close();
    }
  },
);

it("keeps explicit self local, cleans rejected launches and blocks daemon state", async () => {
  const { a, call, file, thread } = await pair();
  const serverId = a.daemon.daemon.getServerId();
  const uploads = join(a.daemon.renHome, "uploads");
  await expect(
    call("run_workflow", { serverId, script: "invalid", files: [file] }),
  ).rejects.toThrow(/meta/);
  expect(await readdir(uploads)).toEqual([]);
  await expect(
    call("run_workflow", { serverId, script: meta, files: [join(a.daemon.renHome, "ren.db")] }),
  ).rejects.toThrow(/daemon state/);
  const local = WorkflowLaunchSchema.parse(
    await call("run_workflow", { serverId, script: meta + "return meta.files;", files: [file] }),
  );
  expect(local.originServerId).toBeUndefined();
  await expect
    .poll(() => tool(a.daemon, thread.id, "workflow_status", { runId: local.runId }))
    .toMatchObject({ status: "succeeded", result: local.files });
});
