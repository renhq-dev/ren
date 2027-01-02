import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { createRenApi, type RenApi, type RenAgentCreateOptions } from "@ren/client";
import { getAgentProviderDefinition } from "@ren/protocol/provider-manifest";
import { parseWakeMessageId, wakeMessageId, type WorkflowRun } from "@ren/protocol/ren/workflows";
import { afterEach, expect, it, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { resolveAndValidateCreateAgentMode } from "../../agent/create-agent-mode.js";
import { CodexAppServerAgentSession } from "../../agent/providers/codex-app-server-agent.js";
import { resolveBundledSkillsDir } from "../../orchestration-skills/internal/paths.js";
import { readBundledSkills } from "../skills/catalog.js";
import { createService } from "./service.js";
import { WorkflowStore } from "./store.js";
import { templates, source } from "./scripts.js";
import { compact, display } from "./view.js";
import { createWorkers, resolveWorker, validator } from "./workers.js";
import type { AgentSelectionHost } from "../run-host.js";

const dirs: string[] = [];
const services: ReturnType<typeof createService>[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "test-workflows-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});
const origin = { cwd: "/repo", config: { provider: "claude", model: "test" }, denyTools: false };
const host: AgentSelectionHost = {
  runOrigin: async () => origin,
  runWorkspace: async () => null,
  profiles: () => [
    {
      id: "fast",
      name: "Fast",
      provider: "codex",
      model: "test",
      options: { service_tier: "priority" },
      modeId: "full-access",
      thinkingOptionId: "high",
      systemPrompt: "priority worker",
    },
  ],
  runProvider: async (provider) => ({
    provider,
    status: "ready",
    enabled: provider !== "absent",
  }),
  canUseTools: () => true,
};
const header = 'export const meta={name:"check",description:"goal"};';

it("passes agent creation mode validation when tools are denied", async () => {
  const codex = new CodexAppServerAgentSession(
    { provider: "codex", cwd: origin.cwd },
    null,
    createTestLogger(),
    vi.fn(),
  );
  const modes = {
    codex: (await codex.getAvailableModes()).map((mode) => mode.id),
    claude: getAgentProviderDefinition("claude").modes.map((mode) => mode.id),
    antigravity: ["default", "accept-edits", "auto", "plan", "full-access"],
  };
  for (const [provider, availableModes] of Object.entries(modes)) {
    const { config } = await resolveWorker(host, origin, {
      provider,
      model: "test",
      tools: "deny",
    });
    expect(
      resolveAndValidateCreateAgentMode({
        requestedMode: config.modeId,
        targetProvider: provider,
        parent: null,
        unattended: false,
        availableModes,
        targetUnattendedMode: undefined,
      }),
    ).toBeDefined();
  }
});

it("preserves profile permissions and preapproves submission for schema workers", async () => {
  const worker = await resolveWorker(host, origin, {
    profileId: "fast",
    schema: { type: "integer" },
  });
  expect(worker.config).toEqual({
    provider: "codex/test",
    options: { service_tier: "priority" },
    modeId: "full-access",
    thinkingOptionId: "high",
    systemPrompt: "priority worker",
    toolPolicy: {
      unmatched: "ask",
      preapproved: [{ kind: "mcp", server: "ren", tool: "submit_workflow_result" }],
    },
  });
});

it("rejects unavailable worker selections and unsupported schemas", async () => {
  await expect(resolveWorker(host, origin, { profileId: "unknown" })).rejects.toThrow(
    "UNKNOWN_PROFILE",
  );
  await expect(resolveWorker(host, origin, { provider: "absent", model: "x" })).rejects.toThrow(
    "PROVIDER_UNAVAILABLE",
  );
  expect(() => validator({ type: "string", pattern: "abc" })).toThrow("Unsupported");
});

it.each([true, false])(
  "validates submissions and allows two repairs, succeeds=%s",
  async (success) => {
    const workers = createWorkers();
    const signal = new AbortController().signal;
    let turns = 0;
    const turn = async () => {
      const tool = workers.tools("child")?.at(0);
      if (!tool) throw new Error("missing tool");
      const result = await tool.execute(
        { result: success && turns === 2 ? 3 : "invalid" },
        { agentId: "child", signal },
      );
      turns++;
      expect(Boolean(result.isError)).toBe(turns < 3 || !success);
      return { status: "idle" };
    };
    const ren = {
      agents: { create: async () => ({ waitForFinish: turn, run: turn }) },
    } as unknown as RenApi;
    const spec = await resolveWorker(host, origin, { schema: { type: "integer" } });
    const output = workers.run(ren, "child", "prompt", spec, signal);
    expect(
      await output.catch((error: unknown) =>
        error instanceof Error ? error.message : String(error),
      ),
    ).toEqual(success ? 3 : "Invalid workflow result: data must be integer");
    expect(turns).toBe(3);
    expect(workers.tools("child")).toBeUndefined();
  },
);

it("uses native structured output with tools denied", async () => {
  const workers = createWorkers();
  const schema = { type: "integer" };
  const run = vi.fn(async () => ({ status: "idle", lastMessage: "42" }));
  const create = vi.fn(async () => {
    expect(workers.tools("child")).toEqual([]);
    return { waitForFinish: async () => ({ status: "idle", lastMessage: "invalid" }), run };
  });
  const ren = { agents: { create } } as unknown as RenApi;
  const spec = await resolveWorker(host, origin, { schema, tools: "deny" });
  expect(await workers.run(ren, "child", "prompt", spec, new AbortController().signal)).toBe(42);
  expect(run).toHaveBeenCalledWith(
    expect.stringContaining(JSON.stringify(schema)),
    expect.anything(),
  );
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: expect.stringContaining(JSON.stringify(schema)),
      outputSchema: schema,
      config: expect.objectContaining({ toolPolicy: { preapproved: [], unmatched: "deny" } }),
    }),
  );
});

it("discovers literal templates in both locations without executing them", async () => {
  const home = temp(),
    cwd = temp();
  const link = join(temp(), "home");
  symlinkSync(home, link, "dir");
  vi.stubEnv("HOME", link);

  for (const root of [join(home, ".config/ren/workflows"), join(cwd, ".ren/workflows")]) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "valid.js"), header + "throw 1");
    writeFileSync(join(root, "invalid.js"), "not valid");
  }
  const listed = await templates(cwd);
  expect(await source({ scriptPath: listed.at(1)?.scriptPath }, cwd)).toBe(header + "throw 1");
  expect(listed).toMatchObject([
    { name: "check", scope: "repo" },
    { name: "check", scope: "user" },
  ]);
});

it("keeps raw results separate from bounded plain text display and caps UTF-8 status", () => {
  const result = {
    display: {
      summary: "<b>text</b>",
      verdict: { label: "danger", tone: "red" },
      items: [{ title: "a".repeat(500), css: "red" }],
    },
  };
  expect(display(result)).toMatchObject({ summary: "text", items: [{ title: "a".repeat(240) }] });
  expect(display(result)?.items?.[0]).not.toHaveProperty("css");
  expect(display(result)?.verdict).toBeUndefined();
  expect(result.display.summary).toContain("<b>");
  expect(display({ plain: true })).toBeUndefined();
  const view = compact({
    result: "😀".repeat(4096),
    calls: [],
    phases: [],
  } as unknown as WorkflowRun);
  expect(view.resultOmitted).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(8192);
});

it("recovers stale calls, sends a stable terminal wake and resumes only matching successes", async () => {
  const dir = temp();
  const send = vi.fn();
  const create = vi.fn(async ({ prompt }: RenAgentCreateOptions) => ({
    waitForFinish: async () => ({ status: "idle", lastMessage: prompt }),
  }));
  const ren = {
    agents: { create, ref: () => ({ send, archive: vi.fn(async () => undefined) }) },
  } as unknown as RenApi;
  const deps = {
    ...host,
    isThreadActive: async () => true,
    onThreadDeleted: () => vi.fn(),
    setBackgroundWork: vi.fn(),
    removeBackgroundWork: vi.fn(),
  };
  const service = createService(deps, ren, dir);
  await expect(
    service.launch("a", {
      script: header + 'await agent("x",{profileId:"bad"})',
      validateOnly: true,
    }),
  ).rejects.toThrow("UNKNOWN_PROFILE");
  const script = header + 'await agent("one");return await agent("two");';
  const started = await service.launch("a", { script, title: "Cache invalidation" });
  if (!("runId" in started)) throw new Error("Expected launch");
  const id = started.runId;
  await vi.waitFor(() => expect(service.status(id, "a").status).toBe("succeeded"));
  service.dispose();
  const disk = new WorkflowStore(dir);
  const stale = disk.get(id);
  stale.status = "running";
  const second = stale.calls.at(1);
  if (!second) throw new Error("Missing call");
  second.status = "running";
  stale.completedCalls = 1;
  delete stale.result;
  disk.save(stale, { ...second, kind: "call", prompt: "two", options: {} });
  disk.close();
  create.mockClear();
  send.mockClear();
  const restored = createService(deps, ren, dir);
  try {
    expect(restored.status(id, "a")).toMatchObject({
      title: "Cache invalidation",
      status: "interrupted",
      cachedCallCount: 1,
      resumeFromCallIndex: 1,
      calls: [{ status: "succeeded" }, { status: "interrupted" }],
    });
    await expect(restored.launch("a", { resumeRunId: id, script: script + ";" })).rejects.toThrow(
      "RESUME_MISMATCH",
    );
    const resumed = await restored.resume(id);
    expect(resumed.title).toBe("Cache invalidation");
    await vi.waitFor(() =>
      expect(restored.status(resumed.runId, "a")).toMatchObject({
        status: "succeeded",
        cachedCallCount: 1,
        result: "two",
      }),
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.stringContaining("Cache invalidation) interrupted"), {
      activeTurnBehavior: "steer",
      messageId: wakeMessageId(id),
    });
    expect(parseWakeMessageId(wakeMessageId(id))).toEqual({ runId: id });
  } finally {
    restored.dispose();
  }
});

it("overrides permissive modes on explicit and inherited denial, independently of result-tool availability", async () => {
  const codex = await resolveWorker(host, origin, { profileId: "fast", tools: "deny" });
  expect(codex.config).toMatchObject({
    modeId: "auto",
    options: {
      service_tier: "priority",
      approval_policy: "never",
      sandbox_mode: "read-only",
      web_search: "disabled",
      features: { multi_agent_v2: false },
    },
    toolPolicy: { unmatched: "deny", preapproved: [] },
  });
  const restrictive = { ...origin, denyTools: true };
  const claude = await resolveWorker(host, restrictive, {
    provider: "claude",
    model: "test",
    modeId: "bypassPermissions",
    tools: "allow",
    schema: { type: "string" },
    options: { allowedTools: ["Bash"], settings: { permissions: { allow: ["Edit"] } } },
  });
  expect(claude.submit).toBe(false);
  expect(claude.config).toMatchObject({
    toolPolicy: { unmatched: "deny", preapproved: [] },
    modeId: "plan",
    options: {
      allowedTools: [],
      settings: { permissions: { allow: [] } },
      disallowedTools: expect.arrayContaining(["Bash", "Edit", "Read"]),
    },
  });
  const agy = await resolveWorker(host, restrictive, {
    provider: "antigravity",
    model: "test",
    modeId: "auto",
  });
  expect(agy.config).toMatchObject({ modeId: "plan", toolPolicy: { unmatched: "deny" } });
  await expect(
    resolveWorker(host, restrictive, { provider: "other", model: "test", tools: "allow" }),
  ).rejects.toMatchObject({ code: "TOOLS_DENY_UNSUPPORTED" });
  const disabled = { ...host, canUseTools: () => false };
  expect((await resolveWorker(disabled, origin, {})).config.toolPolicy).toBeUndefined();
  const fallback = await resolveWorker(disabled, origin, { schema: { type: "string" } });
  expect(fallback.submit).toBe(false);
  expect(fallback.config.toolPolicy).toBeUndefined();
});

it("replays a successful branch before a blocked retry and records unique delivery indices", async () => {
  let retry = false;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const create = vi.fn(async ({ prompt }: RenAgentCreateOptions) => ({
    async waitForFinish() {
      if (prompt === "a") {
        if (!retry) throw new Error("failed a");
        await blocked;
      }
      return { status: "idle", lastMessage: prompt };
    },
  }));
  const ren = {
    agents: { create, ref: () => ({ send: vi.fn(), archive: vi.fn(async () => undefined) }) },
  } as unknown as RenApi;
  const service = createService(
    {
      ...host,
      isThreadActive: async () => true,
      onThreadDeleted: () => vi.fn(),
      setBackgroundWork: vi.fn(),
      removeBackgroundWork: vi.fn(),
    },
    ren,
    temp(),
  );
  try {
    const script =
      header +
      `
      const replies=await parallel(["a","b"].map(x=>async()=>agent((await agent(x))+"!")));
      if(replies.includes(null)) throw new Error("missing");
      return replies;
    `;
    const first = await service.launch("a", { script });
    if (!("runId" in first)) throw new Error("Missing run");
    await vi.waitFor(() => expect(service.status(first.runId, "a").status).toBe("failed"));
    retry = true;
    create.mockClear();
    const { runId } = await service.resume(first.runId);
    await vi.waitFor(() => expect(service.status(runId, "a").cachedCallCount).toBe(2));
    release();
    await vi.waitFor(() => expect(service.status(runId, "a").status).toBe("succeeded"));
    expect(create.mock.calls.map(([request]) => request.prompt)).toEqual(["a", "a!"]);
    expect(service.status(runId, "a").calls.map((c) => c.completionIndex)).toEqual([2, 0, 1, 3]);
  } finally {
    release();
    service.dispose();
  }
});

function fixture() {
  const roots = new Map(["main", "nested", "other", "archived"].map((id) => [id, temp()]));
  const deps = {
    ...host,
    runOrigin: async () => ({ ...origin, workspaceId: "main", cwd: roots.get("main")! }),
    runWorkspace: async (id: string) => {
      const cwd = roots.get(id);
      return cwd
        ? {
            cwd,
            title: id === "nested" ? "Nested work" : null,
            displayName: id === "other" ? "" : id,
            archivedAt: id === "archived" ? "yesterday" : null,
          }
        : null;
    },
    runProvider: vi.fn(host.runProvider),
    isThreadActive: vi.fn(async (_id: string) => true),
    onThreadDeleted: () => vi.fn(),
    setBackgroundWork: vi.fn(),
    removeBackgroundWork: vi.fn(),
  };
  const client = {
    getLastServerInfoMessage: () => ({ serverId: "execution" }),
    findWorkspace: async (id: string) => ({ id, workspaceDirectory: roots.get(id) }),
    createAgent: vi.fn(async ({ agentId }: { agentId: string; initialPrompt?: string }) => ({
      id: agentId,
    })),
    updateAgent: vi.fn(async () => undefined),
    sendAgentMessage: vi.fn(async (_id: string, _message: string) => undefined),
    waitForFinish: vi.fn(async (_id: string) => ({ status: "idle", lastMessage: "done" })),
    cancelAgentRun: vi.fn(async (_id: string) => ({})),
    archiveAgent: vi.fn(),
  };
  const ren = createRenApi(client as unknown as Parameters<typeof createRenApi>[0]);
  const service = createService(deps, ren, temp());
  services.push(service);
  async function start(input: Parameters<typeof service.launch>[1]) {
    const launch = await service.launch("caller", input);
    if (!("runId" in launch)) throw new Error("Missing run");
    return launch.runId;
  }
  async function finish(id: string) {
    return vi.waitFor(
      () => {
        const run = service.status(id, "caller");
        expect(run.status).not.toBe("running");
        return run;
      },
      { timeout: 4000 },
    );
  }
  return { service, deps, roots, client, start, finish };
}

it("names only cross-workspace runs automatically and lets a resume override the saved title", async () => {
  const { service, deps, roots, start, finish } = fixture();
  const script = header + 'throw new Error("retry");';
  expect((await finish(await start({ script }))).title).toBeUndefined();
  expect(deps.setBackgroundWork).toHaveBeenLastCalledWith(
    expect.objectContaining({ description: "check" }),
  );
  const id = await start({ script, workspaceId: "nested" });
  expect(deps.setBackgroundWork).toHaveBeenLastCalledWith(
    expect.objectContaining({ id, description: "Nested work" }),
  );
  expect((await finish(id)).title).toBe("Nested work");
  const resumed = await service.resume(id);
  expect(resumed.title).toBe("Nested work");
  await finish(resumed.runId);
  const override = await start({ resumeRunId: resumed.runId, title: "Retry fixes" });
  expect(deps.setBackgroundWork).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: override, description: "Retry fixes" }),
  );
  expect((await finish(override)).title).toBe("Retry fixes");
  const unnamed = await start({ script, workspaceId: "other" });
  expect((await finish(unnamed)).title).toBe(basename(roots.get("other")!));
});

it("runs the bundled ren-workflow example and fails closed on a missing reply", async () => {
  const skills = await readBundledSkills(resolveBundledSkillsDir());
  const skill = skills.get("ren-workflow");
  expect(skill?.userInvocable).toBe(true);
  const script = skill?.body.match(/```js\r?\n([\s\S]*?)\r?\n```/)?.[1];
  if (!script) throw new Error("Missing workflow example");
  const { client, start, finish } = fixture();
  const input = { script, args: { text: "Open the project and run the tests." } };
  client.waitForFinish.mockResolvedValue({ status: "idle", lastMessage: '{"issue":""}' });
  expect(await finish(await start(input))).toMatchObject({
    status: "succeeded",
    display: { verdict: { tone: "ok" } },
    calls: [{ summaryBadge: { tone: "ok" } }, { summaryBadge: { tone: "ok" } }],
  });
  client.waitForFinish.mockRejectedValueOnce(new Error("Worker stopped"));
  expect(await finish(await start(input))).toMatchObject({ status: "failed" });
});

it("uses the target's repo template, checks providers there and places overrides independently", async () => {
  const { roots, service, client, deps, start, finish } = fixture();
  const repo = join(roots.get("nested")!, ".ren/workflows");
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    join(repo, "build.js"),
    header +
      `
    await agent("build", {profileId:"fast"});
    await agent("review", {provider:"claude", model:"test", workspaceId:"other"});
  `,
  );
  const input = { workspaceId: "nested", name: "check" };
  await expect(service.launch("caller", { ...input, validateOnly: true })).resolves.toMatchObject({
    valid: true,
  });
  expect(deps.runProvider.mock.calls).toEqual([
    ["codex", roots.get("nested")],
    ["claude", roots.get("other")],
  ]);
  expect(client.createAgent).not.toHaveBeenCalled();
  expect(await finish(await start(input))).toMatchObject({ status: "succeeded" });
  expect(client.createAgent.mock.calls).toMatchObject([
    [{ workspaceId: "nested", config: { cwd: roots.get("nested") } }],
    [{ workspaceId: "other", config: { cwd: roots.get("other") } }],
  ]);
  expect(deps.runProvider.mock.calls.slice(-2)).toEqual(deps.runProvider.mock.calls.slice(0, 2));
});

it.each(["archived", "remote:unknown"])(
  "rejects %s targets before launch or at dynamic dispatch",
  async (workspaceId) => {
    const { service, client, start, finish } = fixture();
    await expect(
      service.launch("caller", { workspaceId, script: header, validateOnly: true }),
    ).rejects.toThrow("UNKNOWN_WORKSPACE");
    await expect(start({ workspaceId, script: header })).rejects.toThrow("UNKNOWN_WORKSPACE");
    await expect(
      service.launch("caller", {
        script: header + `await agent("x", { workspaceId:"${workspaceId}" })`,
        validateOnly: true,
      }),
    ).rejects.toThrow("UNKNOWN_WORKSPACE");
    const id = await start({
      script: header + 'await agent("x", {workspaceId:args.id})',
      args: { id: workspaceId },
    });
    expect((await finish(id)).error).toContain("UNKNOWN_WORKSPACE");
    expect(client.createAgent).not.toHaveBeenCalled();
  },
);

it("discovers and runs symlinked user templates, skipping broken, oversized and escaping repo links", async () => {
  const { roots, service, start, finish } = fixture();
  const home = temp(),
    synced = temp(),
    cwd = roots.get("main")!;
  vi.stubEnv("HOME", home);
  const user = join(home, ".config/ren/workflows"),
    repo = join(cwd, ".ren/workflows");
  mkdirSync(user, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const file = join(synced, "build.js"),
    scriptPath = join(user, "build.js");
  writeFileSync(file, header + "return 42");
  symlinkSync(file, scriptPath);
  symlinkSync(file, join(repo, "escape.js"));
  symlinkSync(synced, join(user, "dir.js"));
  symlinkSync(join(synced, "missing.js"), join(user, "missing.js"));
  writeFileSync(join(synced, "large.js"), header + " ".repeat(128 * 1024));
  symlinkSync(join(synced, "large.js"), join(user, "large.js"));
  expect(await service.templates("caller")).toMatchObject([
    { name: "check", scope: "user", scriptPath },
  ]);
  for (const input of [{ name: "check" }, { scriptPath }]) {
    expect(await finish(await start(input))).toMatchObject({ status: "succeeded", result: 42 });
  }
  await expect(start({ scriptPath: ".ren/workflows/escape.js" })).rejects.toThrow("Workflow path");
  await expect(start({ scriptPath: relative(cwd, file) })).rejects.toThrow("Workflow path");
});

it("routes retained result tools to the current schema and resets the repair budget per turn", async () => {
  const { service, client, start, finish } = fixture();
  let tool: NonNullable<ReturnType<typeof service.workerTools>>[number] | undefined;
  const submissions = ["bad", "bad", 7, 7, 7, "fixed"];
  client.waitForFinish.mockImplementation(async (agentId) => {
    tool ??= service.workerTools(agentId)?.[0];
    const result = submissions.shift();
    const reply = await tool?.execute(
      { result },
      { agentId, signal: new AbortController().signal },
    );
    expect(reply?.isError ?? false).toBe(submissions.length % 3 !== 0);
    return { status: "idle", lastMessage: "ignored" };
  });
  const id = await start({
    script:
      header +
      `
    const build = await agent("build",{session:"builder", schema:{type:"integer"}});
    return [build,await agent("fix "+build,{session:" builder ", schema:{type:"string"}})];
  `,
  });
  const run = await finish(id);
  expect(run).toMatchObject({ status: "succeeded", result: [7, "fixed"] });
  const thread = run.calls.at(0)?.childThreadId;
  if (!thread) throw new Error("Missing builder");
  expect(run.calls.map((c) => c.childThreadId)).toEqual([thread, thread]);
  expect(client.createAgent).toHaveBeenCalledTimes(1);
  expect(client.createAgent.mock.calls[0]?.[0]).toMatchObject({
    workspaceId: "main",
    agentId: thread,
  });
  const messages = client.sendAgentMessage.mock.calls.filter(([id]) => id === thread);
  expect(messages).toHaveLength(5);
  expect(messages[2]?.[1]).toMatch(/^Call submit_workflow_result.*"string".*\nfix 7/);
  expect(service.workerTools(thread)).toBeUndefined();
});

it("validates follow-up JSON and repairs on the same thread with tools denied", async () => {
  const { client, start, finish } = fixture();
  for (const lastMessage of ["first", "bad", "42"])
    client.waitForFinish.mockResolvedValueOnce({ status: "idle", lastMessage });
  const run = await finish(
    await start({
      script:
        header +
        `
    const opts = {session:"b",tools:"deny"};
    await agent("build",opts);
    return agent("fix",{...opts,schema:{type:"integer"}});
  `,
    }),
  );
  expect(run).toMatchObject({ status: "succeeded", result: 42 });
  const id = run.calls[0]?.childThreadId;
  expect(client.sendAgentMessage.mock.calls.slice(0, 2)).toMatchObject([
    [id, expect.stringMatching(/Do not use tools.*\nReturn only JSON.*\nfix/), expect.anything()],
    [id, expect.stringContaining("Correct your workflow result"), expect.anything()],
  ]);
});

it("rejects overlapping session calls even if the first finishes before delivery", async () => {
  const { client, start, finish } = fixture();
  const run = await finish(
    await start({
      script:
        header +
        `
    const opts={session:"builder"};
    const pair = await parallel([
      ()=>agent("build",opts),
      ()=>agent("overlap",opts).catch(e=>String(e))
    ]);
    return [...pair,await agent("fix",opts)];
  `,
    }),
  );
  expect(run.result).toEqual(["done", expect.stringContaining("SESSION_BUSY"), "done"]);
  expect(client.createAgent).toHaveBeenCalledTimes(1);
  expect(client.sendAgentMessage.mock.calls[0]?.[1]).toBe("fix");
});

it("rejects workspace, provider, model, permission and settings drift without replacing the session", async () => {
  const { client, start, finish } = fixture();
  const run = await finish(
    await start({
      script:
        header +
        `
    const opts={session:"builder",provider:"claude",model:"test"};
    await agent("build",opts);
    const errors=[];
    for (const changes of [{workspaceId:"other"},{provider:"codex"},{model:"other"},{tools:"deny"},{modeId:"plan"},{options:{x:true}},{thinkingOptionId:"high"}]) {
      errors.push(await agent("fix",{...opts,...changes}).catch(e=>String(e)));
    }
    return errors;
  `,
    }),
  );
  expect(run.result).toEqual(Array(7).fill(expect.stringContaining("SESSION_MISMATCH")));
  expect(client.createAgent).toHaveBeenCalledTimes(1);
  expect(client.sendAgentMessage.mock.calls.every(([id]) => id === "caller")).toBe(true);
});

it("replays cached session turns in the saved workspace and refuses an unavailable builder", async () => {
  const { service, client, deps, start, finish, roots } = fixture();
  const script =
    header +
    `
    const opts={session:"builder"};
    await agent("build",opts);
    await agent("edit",opts);
    const review = await agent("review");
    return agent("fix "+review,opts);
  `;
  client.waitForFinish
    .mockResolvedValueOnce({ status: "idle", lastMessage: "built" })
    .mockResolvedValueOnce({ status: "idle", lastMessage: "edited" })
    .mockRejectedValueOnce(new Error("review failed"));
  const first = await finish(await start({ workspaceId: "nested", script }));
  expect(first.error).toContain("review failed");
  const builder = first.calls.at(0)?.childThreadId;
  if (!builder) throw new Error("Missing builder");
  await expect(start({ resumeRunId: first.id, workspaceId: "main" })).rejects.toThrow(
    "RESUME_MISMATCH",
  );
  client.createAgent.mockClear();
  deps.runProvider.mockClear();
  const resumed = await finish((await service.resume(first.id)).runId);
  expect(resumed).toMatchObject({
    status: "succeeded",
    cachedCallCount: 2,
    calls: [
      { cached: true, childThreadId: builder },
      { cached: true, childThreadId: builder },
      { status: "succeeded" },
      { childThreadId: builder },
    ],
  });
  expect(client.createAgent.mock.calls).toMatchObject([
    [{ workspaceId: "nested", initialPrompt: "review" }],
  ]);
  expect(deps.runProvider.mock.calls.map(([, cwd]) => cwd)).toEqual(
    Array(4).fill(roots.get("nested")),
  );
  expect(
    client.sendAgentMessage.mock.calls.filter(([id]) => id === builder).map(([, text]) => text),
  ).toEqual(["edit", "fix done"]);
  deps.isThreadActive.mockImplementation(async (id) => id !== builder);
  const unavailable = await finish(await start({ resumeRunId: first.id }));
  expect(unavailable.error).toContain("SESSION_UNAVAILABLE");
  expect(unavailable.calls[3]).toMatchObject({ status: "failed", childThreadId: builder });
  expect(client.waitForFinish.mock.calls.filter(([id]) => id === builder)).toHaveLength(3);
});

it("cancels an in-flight fix and keeps the cached builder available for resume", async () => {
  const { service, client, start, finish } = fixture();
  client.waitForFinish
    .mockResolvedValueOnce({ status: "idle", lastMessage: "built" })
    .mockImplementationOnce(() => new Promise(() => {}));
  const id = await start({
    script: header + 'await agent("build",{session:"b"});return agent("fix",{session:"b"})',
  });
  await vi.waitFor(() => expect(client.waitForFinish).toHaveBeenCalledTimes(2));
  const thread = service.stop(id).calls.at(0)?.childThreadId;
  if (!thread) throw new Error("Missing builder");
  expect(client.cancelAgentRun.mock.calls[0]?.[0]).toBe(thread);
  await vi.waitFor(() => expect(service.workerTools(thread)).toBeUndefined());
  expect(client.archiveAgent).not.toHaveBeenCalled();
  const replay = await finish((await service.resume(id)).runId);
  expect(replay).toMatchObject({ status: "succeeded", cachedCallCount: 1, result: "done" });
  expect(replay.calls[1]?.childThreadId).toBe(thread);
});

it("retries a failed creation and keeps the real session after a failed turn", async () => {
  const { client, deps, start, finish } = fixture();
  client.createAgent.mockRejectedValueOnce(new Error("creation failed"));
  client.waitForFinish.mockRejectedValueOnce(new Error("turn failed"));
  deps.isThreadActive.mockImplementation(
    async (id) => id !== client.createAgent.mock.calls[0]?.[0].agentId,
  );
  const run = await finish(
    await start({
      script:
        header +
        `
    const opts = {session:"builder"};
    const first = await agent("build", opts).catch(e=>String(e));
    const second = await agent("retry", opts).catch(e=>String(e));
    return [first, second, await agent("continue", opts)];
  `,
    }),
  );
  expect(run.result).toEqual([
    expect.stringContaining("creation failed"),
    expect.stringContaining("turn failed"),
    "done",
  ]);
  expect(client.createAgent).toHaveBeenCalledTimes(2);
  const [failed, created, continued] = run.calls;
  expect(created?.childThreadId).not.toBe(failed?.childThreadId);
  expect(continued?.childThreadId).toBe(created?.childThreadId);
  expect(client.sendAgentMessage.mock.calls[0]?.slice(0, 2)).toEqual([
    created?.childThreadId,
    "continue",
  ]);
});

it("omits worker prompts and options from history unless includePrompts is set", async () => {
  const { service, start, finish } = fixture();
  const id = await start({
    script: header + 'return await agent("secret prompt", { label: "worker", tools: "deny" });',
  });
  await finish(id);
  const compactHistory = service.history({ runId: id }, "caller");
  expect(compactHistory.entries).toHaveLength(2);
  expect(compactHistory.entries[0]).toMatchObject({
    kind: "call",
    label: "worker",
    status: "succeeded",
    result: "done",
  });
  expect(compactHistory.entries[0]).not.toHaveProperty("prompt");
  expect(compactHistory.entries[0]).not.toHaveProperty("options");
  const fullHistory = service.history({ runId: id, includePrompts: true }, "caller");
  expect(fullHistory.entries[0]).toMatchObject({
    kind: "call",
    prompt: "secret prompt",
    options: { label: "worker", tools: "deny" },
    result: "done",
  });
});

it("deduplicates matching schemas on reused sessions and still includes full schema on retry", async () => {
  const { service, client, start, finish } = fixture();
  let tool: NonNullable<ReturnType<typeof service.workerTools>>[number] | undefined;
  const submissions = [1, "bad", 2, "text"];
  client.waitForFinish.mockImplementation(async (agentId) => {
    tool ??= service.workerTools(agentId)?.[0];
    await tool?.execute(
      { result: submissions.shift() },
      { agentId, signal: new AbortController().signal },
    );
    return { status: "idle", lastMessage: "ignored" };
  });
  const run = await finish(
    await start({
      script:
        header +
        `
    const intSchema = { type: "integer" };
    const a = await agent("first", { session: "builder", schema: intSchema });
    const b = await agent("second", { session: "builder", schema: intSchema });
    const c = await agent("third", { session: "builder", schema: { type: "string" } });
    return [a, b, c];
  `,
    }),
  );
  expect(run).toMatchObject({ status: "succeeded", result: [1, 2, "text"] });
  const thread = run.calls[0]?.childThreadId;
  if (!thread) throw new Error("Missing builder");
  expect(client.createAgent.mock.calls).toMatchObject([
    [{ initialPrompt: expect.stringContaining('{"type":"integer"}') }],
  ]);
  const followUps = client.sendAgentMessage.mock.calls
    .filter(([id]) => id === thread)
    .map(([, text]) => text);
  expect(followUps).toHaveLength(3);
  expect(followUps[0]).toContain("matching the same JSON Schema as your previous turn");
  expect(followUps[0]).not.toContain('{"type":"integer"}');
  expect(followUps[1]).toContain("Correct your workflow result");
  expect(followUps[1]).toContain('{"type":"integer"}');
  expect(followUps[2]).toContain('{"type":"string"}');
});

it("includes full schema on first in-turn tool retry, after caught failures, and after cached resume", async () => {
  const { service, client, start, finish } = fixture();
  let tool: NonNullable<ReturnType<typeof service.workerTools>>[number] | undefined;
  const toolErrors: string[] = [];
  let turn = 0;
  client.waitForFinish.mockImplementation(async (agentId) => {
    tool ??= service.workerTools(agentId)?.[0];
    const call = async (result: unknown) =>
      tool?.execute({ result }, { agentId, signal: new AbortController().signal });
    turn++;
    if (turn === 1) {
      await call(1);
    } else if (turn === 2) {
      const firstErr = await call("bad1");
      const secondErr = await call("bad2");
      if (firstErr?.text) toolErrors.push(firstErr.text);
      if (secondErr?.text) toolErrors.push(secondErr.text);
      await call(2);
    } else if (turn >= 3 && turn <= 5) {
      await call(999);
    } else if (turn === 6) {
      await call(3);
    }
    return { status: "idle", lastMessage: "ignored" };
  });
  const id = await start({
    script:
      header +
      `
    const intSchema = { type: "integer" };
    const a = await agent("one", { session: "builder", schema: intSchema });
    const b = await agent("two", { session: "builder", schema: intSchema });
    const failed = await agent("bad", { session: "builder", schema: { type: "string" } }).catch(() => "caught");
    const c = await agent("three", { session: "builder", schema: intSchema });
    return [a, b, failed, c];
  `,
  });
  const run = await finish(id);
  expect(run).toMatchObject({ status: "succeeded", result: [1, 2, "caught", 3] });
  expect(toolErrors[0]).toContain('Expected JSON Schema: {"type":"integer"}');
  expect(toolErrors[1]).not.toContain("Expected JSON Schema:");
  const thread = run.calls[0]?.childThreadId;
  if (!thread) throw new Error("Missing builder");
  const prompts = client.sendAgentMessage.mock.calls
    .filter(([target]) => target === thread)
    .map(([, text]) => text);
  expect(prompts.at(-1)).toContain('{"type":"integer"}');
  expect(prompts.at(-1)).not.toContain("same JSON Schema as your previous turn");

  let reviewFail = true;
  const resumeClient = fixture();
  let resumeTool:
    | NonNullable<ReturnType<typeof resumeClient.service.workerTools>>[number]
    | undefined;
  let resumeStep = 0;
  resumeClient.client.waitForFinish.mockImplementation(async (agentId) => {
    const activeTool = resumeClient.service.workerTools(agentId)?.[0];
    if (activeTool) {
      resumeTool = activeTool;
      resumeStep++;
      await resumeTool.execute(
        { result: resumeStep === 2 ? "fallback" : resumeStep },
        { agentId, signal: new AbortController().signal },
      );
      return { status: "idle", lastMessage: "ok" };
    }
    if (reviewFail) {
      reviewFail = false;
      throw new Error("review failed");
    }
    return { status: "idle", lastMessage: "passed" };
  });
  const resumeScript =
    header +
    `
    const intSchema = { type: "integer" };
    const first = await agent("init", { session: "builder", schema: intSchema });
    const reviewed = await agent("review").catch(() => null);
    if (!reviewed) {
      await agent("fallback", { session: "builder", schema: { type: "string" } });
      throw new Error("retry later");
    }
    return [first, await agent("next", { session: "builder", schema: intSchema })];
  `;
  const failedRun = await resumeClient.finish(await resumeClient.start({ script: resumeScript }));
  expect(failedRun.status).toBe("failed");
  const resumedBuilder = failedRun.calls[0]?.childThreadId;
  if (!resumedBuilder) throw new Error("Missing builder");
  resumeClient.client.sendAgentMessage.mockClear();
  const resumed = await resumeClient.finish(
    (await resumeClient.service.resume(failedRun.id)).runId,
  );
  expect(resumed).toMatchObject({ status: "succeeded", cachedCallCount: 1 });
  const resumedFollowUp = resumeClient.client.sendAgentMessage.mock.calls.find(
    ([target]) => target === resumedBuilder,
  )?.[1];
  expect(resumedFollowUp).toContain('{"type":"integer"}');
  expect(resumedFollowUp).not.toContain("same JSON Schema as your previous turn");

  const deniedFixture = fixture();
  for (const lastMessage of ["1", "false", "2"])
    deniedFixture.client.waitForFinish.mockResolvedValueOnce({ status: "idle", lastMessage });
  const deniedRun = await deniedFixture.finish(
    await deniedFixture.start({
      script:
        header +
        `
    const opts = { session: "b", tools: "deny", schema: { type: "integer" } };
    return [await agent("first", opts), await agent("second", opts)];
  `,
    }),
  );
  expect(deniedRun).toMatchObject({ status: "succeeded", result: [1, 2] });
  const deniedThread = deniedRun.calls[0]?.childThreadId;
  const deniedMessages = deniedFixture.client.sendAgentMessage.mock.calls
    .filter(([target]) => target === deniedThread)
    .map(([, text]) => text);
  expect(deniedMessages[0]).toContain("matching the same JSON Schema as your previous turn");
  expect(deniedMessages[1]?.split('{"type":"integer"}')).toHaveLength(2);

  const missingFixture = fixture();
  let missingTool:
    | NonNullable<ReturnType<typeof missingFixture.service.workerTools>>[number]
    | undefined;
  let missingTurn = 0;
  let secondTurnError = "";
  missingFixture.client.waitForFinish.mockImplementation(async (agentId) => {
    missingTool ??= missingFixture.service.workerTools(agentId)?.[0];
    missingTurn++;
    if (missingTurn === 1) {
      await missingTool?.execute({ result: 1 }, { agentId, signal: new AbortController().signal });
    } else if (missingTurn === 3) {
      const err = await missingTool?.execute(
        { result: "bad" },
        { agentId, signal: new AbortController().signal },
      );
      secondTurnError = err?.text ?? "";
      await missingTool?.execute({ result: 2 }, { agentId, signal: new AbortController().signal });
    }
    return { status: "idle", lastMessage: "ignored" };
  });
  const missingRun = await missingFixture.finish(
    await missingFixture.start({
      script:
        header +
        `
    const opts = { session: "b", schema: { type: "integer" } };
    return [await agent("first", opts), await agent("second", opts)];
  `,
    }),
  );
  expect(missingRun).toMatchObject({ status: "succeeded", result: [1, 2] });
  expect(secondTurnError).not.toContain("Expected JSON Schema:");
});

it("resets downstream phases when looping back to an earlier stage", async () => {
  const { service, start, finish } = fixture();
  const snapshots: { phase: string | undefined; statuses: string[] }[] = [];
  const off = service.subscribe(() => {
    const current = service.list("caller")[0];
    if (!current) return;
    const entry = {
      phase: current.phase,
      statuses: current.phases.map((p) => p.status),
    };
    const prev = snapshots.at(-1);
    if (!prev || prev.phase !== entry.phase || prev.statuses.join(",") !== entry.statuses.join(","))
      snapshots.push(entry);
  });
  try {
    const run = await finish(
      await start({
        script: `export const meta={name:"build",description:"Loop",phases:[{title:"Implement"},{title:"Review"},{title:"Fix"},{title:"Verify"}]};
          phase("Implement"); await agent("b1");
          phase("Review"); await agent("r1");
          phase("Fix"); await agent("f1");
          phase("Review"); await agent("r1b");
          phase("Implement"); await agent("b2");
          phase("Review"); await agent("r2");
          return "ok";`,
      }),
    );
    expect(run.status).toBe("succeeded");
    expect(snapshots).toEqual([
      { phase: undefined, statuses: ["pending", "pending", "pending", "pending"] },
      { phase: "Implement", statuses: ["running", "pending", "pending", "pending"] },
      { phase: "Review", statuses: ["succeeded", "running", "pending", "pending"] },
      { phase: "Fix", statuses: ["succeeded", "succeeded", "running", "pending"] },
      { phase: "Review", statuses: ["succeeded", "running", "pending", "pending"] },
      { phase: "Implement", statuses: ["running", "pending", "pending", "pending"] },
      { phase: "Review", statuses: ["succeeded", "running", "pending", "pending"] },
      { phase: "Review", statuses: ["succeeded", "succeeded", "succeeded", "pending"] },
    ]);
  } finally {
    off();
  }
});

it("updates a reused worker thread title only when the call label changes", async () => {
  const { client, start, finish } = fixture();
  const run = await finish(
    await start({
      script:
        header +
        `
      await agent("b1", { session: "builder", label: "astra (Batch 1)" });
      await agent("f1", { session: "builder", label: "astra (Batch 1)" });
      await agent("b2", { session: "builder", label: "astra (Batch 2)" });
      await agent("v", { session: "builder" });
      return "done";
    `,
    }),
  );
  expect(run.status).toBe("succeeded");
  const child = run.calls[0]?.childThreadId;
  expect(client.updateAgent).toHaveBeenCalledTimes(1);
  expect(client.updateAgent).toHaveBeenCalledWith(
    child,
    { name: "astra (Batch 2)", labels: undefined },
    expect.anything(),
  );
});

it("cancels timed-out workers before failing and preserves reused sessions for resume", async () => {
  const first = fixture();
  first.client.waitForFinish.mockResolvedValueOnce({ status: "timeout", lastMessage: "" });
  const initialRun = await first.finish(
    await first.start({ script: header + 'return await agent("slow", { label: "worker" });' }),
  );
  const initialChild = initialRun.calls[0]?.childThreadId;
  expect(initialRun).toMatchObject({ status: "failed", error: expect.stringContaining("timeout") });
  expect(first.client.cancelAgentRun).toHaveBeenCalledWith(initialChild, expect.anything());
  expect(first.client.archiveAgent).toHaveBeenCalledWith(initialChild);

  const reused = fixture();
  reused.client.waitForFinish
    .mockResolvedValueOnce({ status: "idle", lastMessage: "built" })
    .mockResolvedValueOnce({ status: "timeout", lastMessage: "" });
  const followUpRun = await reused.finish(
    await reused.start({
      script:
        header +
        'await agent("b1", { session: "builder" }); return await agent("b2", { session: "builder" });',
    }),
  );
  const builder = followUpRun.calls[0]?.childThreadId;
  expect(followUpRun).toMatchObject({
    status: "failed",
    error: expect.stringContaining("timeout"),
  });
  expect(reused.client.cancelAgentRun).toHaveBeenCalledWith(builder, expect.anything());
  expect(reused.client.archiveAgent).not.toHaveBeenCalled();

  reused.client.waitForFinish.mockResolvedValueOnce({ status: "idle", lastMessage: "recovered" });
  const resumed = await reused.finish((await reused.service.resume(followUpRun.id)).runId);
  expect(resumed).toMatchObject({ status: "succeeded", cachedCallCount: 1, result: "recovered" });
  expect(resumed.calls[1]?.childThreadId).toBe(builder);
});

it("does not start a follow-up turn if stopped while updating a reused worker title", async () => {
  const { service, client, start, finish } = fixture();
  let releaseUpdate!: () => void;
  let updateStarted!: () => void;
  const updating = new Promise<void>((resolve) => {
    updateStarted = resolve;
  });
  client.updateAgent.mockImplementationOnce(
    () =>
      new Promise<undefined>((resolve) => {
        updateStarted();
        releaseUpdate = () => resolve(undefined);
      }),
  );
  const id = await start({
    script:
      header +
      'await agent("b1", { session: "builder", label: "Batch 1" }); return await agent("b2", { session: "builder", label: "Batch 2" });',
  });
  await updating;
  service.stop(id);
  releaseUpdate();
  const stopped = await finish(id);
  expect(stopped.status).toBe("stopped");
  const child = stopped.calls[0]?.childThreadId;
  expect(client.sendAgentMessage.mock.calls.filter(([target]) => target === child)).toEqual([]);
});

it("expires remote sessions only after the last replay using the worker", async () => {
  const { service, client } = fixture();
  const owner = { ...origin, originAgentId: "caller", originServerId: "remote" };
  const first = await service.launch(owner, {
    workspaceId: "nested",
    script: header + 'await agent("build", {session:"builder"}); throw new Error("retry");',
  });
  if (!("runId" in first)) throw new Error("Missing launch");
  const failed = async (id: string) => {
    await expect.poll(() => service.status(id, owner).status).toBe("failed");
    return service.status(id, owner);
  };
  const previous = await failed(first.runId);
  const builder = previous.calls[0]?.childThreadId;
  if (!builder || !previous.finishedAt) throw new Error("Missing failed session");
  expect(previous.errorSummary).toContain("retry");
  service.delete("caller");
  expect(client.archiveAgent).not.toHaveBeenCalledWith(builder);
  const resume = () => service.resume(first.runId, { origin: owner });
  const second = await resume();
  const expire = (remoteCutoffMs: number) =>
    service.pruneHistory(() => new Set(), { remoteCutoffMs });
  const cutoff = Date.parse(previous.finishedAt);
  expect(expire(cutoff)?.prunedRuns).toBe(0);
  const retry = await failed(second.runId);
  expect(retry.calls[0]).toMatchObject({ cached: true, childThreadId: builder });
  expect(expire(cutoff)?.prunedRuns).toBe(1);
  expect(client.archiveAgent).not.toHaveBeenCalledWith(builder);
  await expect(resume()).rejects.toThrow(/NOT_RESUMABLE/);
  const pending = service.resume(second.runId, { origin: owner });
  expect(expire(Date.now())?.prunedRuns).toBe(1);
  await expect(pending).rejects.toThrow(/NOT_RESUMABLE/);
  expect(client.archiveAgent).toHaveBeenCalledWith(builder);
  expect(expire(Date.now())?.prunedRuns).toBe(0);
});

it("links worker parent, auto-archives succeeded and superseded workers, and archives resumable workers on origin archive", async () => {
  const { service, client, start, finish } = fixture();
  let failReview = true;
  client.waitForFinish.mockImplementation(async (agentId) => {
    const call = client.createAgent.mock.calls.find(([req]) => req.agentId === agentId)?.[0];
    if (call?.initialPrompt === "review" && failReview) {
      failReview = false;
      throw new Error("review failed");
    }
    return { status: "idle", lastMessage: "ok" };
  });
  const script =
    header +
    `
    await agent("build", { session: "builder", label: "builder" });
    await agent("review", { label: "reviewer" });
    return await agent("verify", { session: "builder", label: "builder" });
  `;
  const failed = await finish(await start({ script }));
  expect(failed.status).toBe("failed");
  const builderId = failed.calls[0]?.childThreadId;
  const failedReviewId = failed.calls[1]?.childThreadId;
  expect(builderId).toBeTruthy();
  expect(failedReviewId).toBeTruthy();
  expect(client.createAgent.mock.calls[0]?.[0]).toMatchObject({ callerAgentId: "caller" });
  expect(client.createAgent.mock.calls[1]?.[0]).toMatchObject({ callerAgentId: "caller" });
  expect(client.archiveAgent).toHaveBeenCalledWith(failedReviewId);
  expect(client.archiveAgent).not.toHaveBeenCalledWith(builderId);

  client.archiveAgent.mockClear();
  const resumed = await finish((await service.resume(failed.id)).runId);
  expect(resumed.status).toBe("succeeded");
  const secondReviewId = resumed.calls[1]?.childThreadId;
  expect(client.archiveAgent).toHaveBeenCalledWith(builderId);
  expect(client.archiveAgent).toHaveBeenCalledWith(secondReviewId);

  const originFixture = fixture();
  originFixture.client.waitForFinish
    .mockResolvedValueOnce({ status: "idle", lastMessage: "built" })
    .mockRejectedValueOnce(new Error("boom"));
  const stuck = await originFixture.finish(
    await originFixture.start({
      script:
        header +
        `
      await agent("build", { session: "builder" });
      await agent("fail", { session: "builder" });
    `,
    }),
  );
  const stuckBuilder = stuck.calls[0]?.childThreadId;
  expect(originFixture.client.archiveAgent).not.toHaveBeenCalledWith(stuckBuilder);
  await originFixture.service.archiveFor("caller");
  expect(originFixture.client.archiveAgent).toHaveBeenCalledWith(stuckBuilder);
});

it("preserves Fix phase as succeeded after looping back to Review in a single-batch build", async () => {
  const { start, finish } = fixture();
  const run = await finish(
    await start({
      script: `export const meta={name:"build",description:"Single",phases:[{title:"Implement"},{title:"Review"},{title:"Fix"},{title:"Verify"}]};
        phase("Implement"); await agent("b1");
        phase("Review"); await agent("r1");
        phase("Fix"); await agent("f1");
        phase("Review"); await agent("r2");
        return "ok";`,
    }),
  );
  expect(run.status).toBe("succeeded");
  expect(run.phases).toEqual([
    { title: "Implement", status: "succeeded" },
    { title: "Review", status: "succeeded" },
    { title: "Fix", status: "succeeded" },
    { title: "Verify", status: "pending" },
  ]);
});

it("surfaces masked parallel worker errors in error and errorSummary without duplicating explicit errors", async () => {
  const { client, start, finish } = fixture();
  client.waitForFinish
    .mockRejectedValueOnce(new Error("You've hit your usage limit"))
    .mockResolvedValueOnce({ status: "idle", lastMessage: "ok" });
  const masked = await finish(
    await start({
      script:
        header +
        `
      const replies = await parallel([
        () => agent("one", { label: "astra" }),
        () => agent("two", { label: "neon" }),
      ]);
      if (replies.includes(null)) throw new Error("Mandatory review failed or git status unverified");
      return replies;
    `,
    }),
  );
  expect(masked.status).toBe("failed");
  expect(masked.error).toContain("astra: You've hit your usage limit");
  expect(masked.errorSummary).toContain("Mandatory review failed or git status unverified");
  expect(masked.errorSummary).toContain("astra: You've hit your usage limit");

  client.waitForFinish.mockRejectedValueOnce(new Error("quota exceeded"));
  const explicit = await finish(
    await start({
      script:
        header +
        `
      const settled = await parallelSettled([() => agent("one", { label: "astra" })]);
      if (settled[0].status === "rejected") throw new Error("Seat failed: " + settled[0].reason);
      return settled;
    `,
    }),
  );
  expect(explicit.status).toBe("failed");
  expect(explicit.error).toBe("Error: Seat failed: quota exceeded");
  expect(explicit.errorSummary).toBe("Seat failed: quota exceeded");
});

it("clears wake=1 when origin thread is inactive so restarts do not retry wake delivery", async () => {
  const dir = temp();
  let originActive = true;
  const send = vi.fn();
  let releaseWorker!: () => void;
  const workerGate = new Promise<void>((resolve) => {
    releaseWorker = resolve;
  });
  const create = vi.fn(async () => ({
    waitForFinish: async () => {
      await workerGate;
      return { status: "idle", lastMessage: "done" };
    },
  }));
  const ren = {
    agents: {
      create,
      ref: () => ({
        send,
        cancel: vi.fn(async () => undefined),
        archive: vi.fn(async () => undefined),
      }),
    },
  } as unknown as RenApi;
  const deps = {
    ...host,
    isThreadActive: async () => originActive,
    onThreadDeleted: () => vi.fn(),
    setBackgroundWork: vi.fn(),
    removeBackgroundWork: vi.fn(),
  };
  const service = createService(deps, ren, dir);
  const launched = await service.launch("origin-1", {
    script: header + 'return await agent("work");',
  });
  if (!("runId" in launched)) throw new Error("Expected launch");
  originActive = false;
  await service.archiveFor("origin-1");
  releaseWorker();
  await vi.waitFor(() => {
    const check = new WorkflowStore(dir);
    try {
      expect(check.list(undefined, "wake=1")).toEqual([]);
    } finally {
      check.close();
    }
  });
  expect(send).not.toHaveBeenCalled();
  service.dispose();

  originActive = true;
  const restarted = createService(deps, ren, dir);
  try {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(send).not.toHaveBeenCalled();
  } finally {
    restarted.dispose();
  }
});

it("strips extracted display from run.result and compact snapshots, and deduplicates stored scripts", async () => {
  const dir = temp();
  const ren = {
    agents: {
      create: vi.fn(async () => ({
        waitForFinish: async () => ({ status: "idle", lastMessage: "ok" }),
      })),
      ref: () => ({ send: vi.fn(), archive: vi.fn(async () => undefined) }),
    },
  } as unknown as RenApi;
  const deps = {
    ...host,
    isThreadActive: async () => true,
    onThreadDeleted: () => vi.fn(),
    setBackgroundWork: vi.fn(),
    removeBackgroundWork: vi.fn(),
  };
  const service = createService(deps, ren, dir);
  services.push(service);
  const pad = "x".repeat(2500);
  const script =
    header +
    `
    return {
      verdict: "PASS",
      notes: [${JSON.stringify(pad)}],
      display: {
        verdict: { label: "passed", tone: "ok" },
        summary: "All good",
        items: [
          { title: "item-1", detail: ${JSON.stringify("y".repeat(1100))} },
          { title: "item-2", detail: ${JSON.stringify("z".repeat(1100))} }
        ]
      }
    };
  `;
  const first = await service.launch("caller", { script });
  if (!("runId" in first)) throw new Error("Expected launch");
  await vi.waitFor(() => expect(service.status(first.runId, "caller").status).toBe("succeeded"));
  const status = service.status(first.runId, "caller");
  expect(status.display).toMatchObject({
    verdict: { label: "passed", tone: "ok" },
    summary: "All good",
  });
  expect(status.result).toEqual({ verdict: "PASS", notes: [pad] });
  expect(status.resultOmitted).toBeUndefined();

  const displayOnly = await service.launch("caller", {
    script: header + 'return { display: { summary: "Only summary" } };',
  });
  if (!("runId" in displayOnly)) throw new Error("Expected launch");
  await vi.waitFor(() =>
    expect(service.status(displayOnly.runId, "caller").status).toBe("succeeded"),
  );
  const onlyStatus = service.status(displayOnly.runId, "caller");
  expect(onlyStatus.display).toEqual({ summary: "Only summary" });
  expect(onlyStatus.result).toBeUndefined();

  const legacyView = compact({
    id: "legacy",
    name: "review",
    description: "desc",
    originAgentId: "caller",
    status: "succeeded",
    startedAt: new Date().toISOString(),
    completedCalls: 0,
    totalCalls: 0,
    cachedCallCount: 0,
    phases: [],
    calls: [],
    display: {
      summary: "done",
      items: [
        { title: "a", detail: "d".repeat(1100) },
        { title: "b", detail: "e".repeat(1100) },
      ],
    },
    result: {
      verdict: "PASS",
      notes: ["n".repeat(2500)],
      display: {
        summary: "done",
        items: [
          { title: "a", detail: "d".repeat(1100) },
          { title: "b", detail: "e".repeat(1100) },
        ],
      },
    },
  });
  expect(legacyView.result).toEqual({ verdict: "PASS", notes: ["n".repeat(2500)] });
  expect(legacyView.resultOmitted).toBeUndefined();

  const second = await service.launch("caller", { script });
  if (!("runId" in second)) throw new Error("Expected launch");
  await vi.waitFor(() => expect(service.status(second.runId, "caller").status).toBe("succeeded"));
  const store = new WorkflowStore(dir);
  try {
    expect(store.program(first.runId).script).toBe(script);
    expect(store.program(second.runId).script).toBe(script);
  } finally {
    store.close();
  }
});

it("resolves unique 8+ char runId prefixes per origin, rejects ambiguous prefixes, and hints list_workflows", async () => {
  const dir = temp();
  const store = new WorkflowStore(dir);
  const baseRun = (id: string, originAgentId: string): WorkflowRun => ({
    id,
    name: "check",
    description: "goal",
    originAgentId,
    status: "succeeded",
    startedAt: new Date().toISOString(),
    completedCalls: 0,
    totalCalls: 0,
    cachedCallCount: 0,
    phases: [],
    calls: [],
  });
  const prog = { script: header + "return 1;", hash: "h1", args: {} };
  store.create(baseRun("a4b7eb2a-1111-4000-8000-000000000001", "origin-a"), prog);
  store.create(baseRun("a4b7eb2a-2222-4000-8000-000000000002", "origin-b"), prog);
  store.create(baseRun("deadbeef-1111-4000-8000-000000000001", "origin-a"), prog);
  store.create(baseRun("deadbeef-2222-4000-8000-000000000002", "origin-a"), prog);
  try {
    expect(store.get("a4b7eb2a", "origin-a").id).toBe("a4b7eb2a-1111-4000-8000-000000000001");
    expect(store.get("a4b7eb2a", "origin-b").id).toBe("a4b7eb2a-2222-4000-8000-000000000002");
    expect(() => store.get("a4b7eb2", "origin-a")).toThrow(/UNKNOWN_RUN.*list_workflows/);
    expect(() => store.get("a4b7eb2%", "origin-a")).toThrow(/UNKNOWN_RUN.*list_workflows/);
    expect(() => store.get("________", "origin-a")).toThrow(/UNKNOWN_RUN.*list_workflows/);
    expect(() => store.get("deadbeef", "origin-a")).toThrow(/AMBIGUOUS_RUN.*list_workflows/);
    expect(store.get("deadbeef-1", "origin-a").id).toBe("deadbeef-1111-4000-8000-000000000001");
  } finally {
    store.close();
  }

  const { service, client, start, finish } = fixture();
  client.waitForFinish.mockImplementationOnce(() => new Promise(() => {}));
  const id = await start({ script: header + 'return await agent("wait");' });
  const prefix = id.slice(0, 8);
  expect(service.status(prefix, "caller").id).toBe(id);
  expect(service.history({ runId: prefix }, "caller").entries).toBeDefined();
  const stopped = service.stop(prefix, "caller");
  expect(stopped.id).toBe(id);
  expect(stopped.status).toBe("stopped");
  expect((await finish(id)).status).toBe("stopped");
});

it("archives superseded ancestor workers on failed cache-miss retries while preserving reused sessions on failed retries", async () => {
  const miss = fixture();
  let model = "model-a";
  miss.deps.runOrigin = async () => ({
    ...origin,
    workspaceId: "main",
    cwd: miss.roots.get("main")!,
    config: { provider: "claude", model },
  });
  miss.client.waitForFinish.mockImplementation(async (agentId) => {
    const call = miss.client.createAgent.mock.calls.find(([req]) => req.agentId === agentId)?.[0];
    if (call?.initialPrompt === "review") throw new Error("review failed");
    return { status: "idle", lastMessage: "built" };
  });
  const script =
    header +
    `
    await agent("build", { session: "builder" });
    await agent("review");
    return "ok";
  `;
  const first = await miss.finish(await miss.start({ script }));
  expect(first.status).toBe("failed");
  const firstBuilder = first.calls[0]?.childThreadId;
  expect(firstBuilder).toBeTruthy();
  expect(miss.client.archiveAgent).not.toHaveBeenCalledWith(firstBuilder);

  miss.client.archiveAgent.mockClear();
  model = "model-b";
  const retryMiss = await miss.finish((await miss.service.resume(first.id)).runId);
  expect(retryMiss.status).toBe("failed");
  const secondBuilder = retryMiss.calls[0]?.childThreadId;
  expect(secondBuilder).toBeTruthy();
  expect(secondBuilder).not.toBe(firstBuilder);
  expect(miss.client.archiveAgent).toHaveBeenCalledWith(firstBuilder);
  expect(miss.client.archiveAgent).not.toHaveBeenCalledWith(secondBuilder);

  const reuse = fixture();
  let failReviewCount = 2;
  reuse.client.waitForFinish.mockImplementation(async (agentId) => {
    const call = reuse.client.createAgent.mock.calls.find(([req]) => req.agentId === agentId)?.[0];
    if (call?.initialPrompt === "review" && failReviewCount > 0) {
      failReviewCount--;
      throw new Error("review failed");
    }
    return { status: "idle", lastMessage: "built" };
  });
  const run1 = await reuse.finish(await reuse.start({ script }));
  const reusedBuilder = run1.calls[0]?.childThreadId;
  expect(reusedBuilder).toBeTruthy();
  reuse.client.archiveAgent.mockClear();

  const run2 = await reuse.finish((await reuse.service.resume(run1.id)).runId);
  expect(run2.status).toBe("failed");
  expect(run2.calls[0]).toMatchObject({ cached: true, childThreadId: reusedBuilder });
  expect(reuse.client.archiveAgent).not.toHaveBeenCalledWith(reusedBuilder);

  const run3 = await reuse.finish((await reuse.service.resume(run2.id)).runId);
  expect(run3.status).toBe("succeeded");
  expect(run3.calls[0]).toMatchObject({ cached: true, childThreadId: reusedBuilder });
  expect(reuse.client.archiveAgent).toHaveBeenCalledWith(reusedBuilder);
});

it("surfaces pre-call parallel agent rejections such as dynamically selected missing profiles without losing null slots", async () => {
  const { client, start, finish } = fixture();
  const missingProfile = await finish(
    await start({
      script:
        header +
        `
      const replies = await parallel([
        () => agent("x", { profileId: args.id }),
      ]);
      if (replies.length !== 1 || replies[0] !== null) throw new Error("Expected null slot");
      throw new Error("Mandatory review failed");
    `,
      args: { id: "missing" },
    }),
  );
  expect(missingProfile.status).toBe("failed");
  expect(missingProfile.calls).toEqual([]);
  expect(missingProfile.error).toContain("UNKNOWN_PROFILE: missing");
  expect(missingProfile.errorSummary).toContain("Mandatory review failed");
  expect(missingProfile.errorSummary).toContain("UNKNOWN_PROFILE: missing");

  client.waitForFinish.mockRejectedValueOnce(new Error("You've hit your usage limit"));
  const mixed = await finish(
    await start({
      script:
        header +
        `
      const replies = await parallel([
        () => agent("one", { label: "astra" }),
        () => agent("two", { profileId: args.id }),
      ]);
      if (replies.includes(null)) throw new Error("Mandatory review failed");
      return replies;
    `,
      args: { id: "missing" },
    }),
  );
  expect(mixed.status).toBe("failed");
  expect(mixed.error).toContain("astra: You've hit your usage limit");
  expect(mixed.error).toContain("UNKNOWN_PROFILE: missing");
  expect(mixed.errorSummary).toContain("astra: You've hit your usage limit");
  expect(mixed.errorSummary).toContain("UNKNOWN_PROFILE: missing");
});

it("saves the original script result in workflow_history so compacted display items remain recoverable", async () => {
  const { service, start, finish } = fixture();
  const items = Array.from({ length: 9 }, (_, i) => ({
    title: `Item ${i + 1}`,
    detail: `d${i}-` + "x".repeat(1090),
  }));
  const displayOnlyId = await start({
    script:
      header +
      `
      return {
        display: {
          summary: "Nine detailed items",
          items: ${JSON.stringify(items)},
        },
      };
    `,
  });
  const displayOnly = await finish(displayOnlyId);
  expect(displayOnly.status).toBe("succeeded");
  expect(displayOnly.result).toBeUndefined();
  expect(displayOnly.display?.summary).toBe("Nine detailed items");
  expect(displayOnly.display?.items).toBeUndefined();

  const history = service.history({ runId: displayOnlyId }, "caller");
  const resultEntry = history.entries.find((entry) => entry.kind === "result");
  expect(resultEntry).toEqual({
    kind: "result",
    result: {
      display: {
        summary: "Nine detailed items",
        items,
      },
    },
  });

  const mixedId = await start({
    script:
      header +
      `
      return {
        verdict: "PASS",
        display: {
          summary: "Mixed",
          items: [{ title: "Note", detail: "kept in history" }],
        },
      };
    `,
  });
  const mixed = await finish(mixedId);
  expect(mixed.result).toEqual({ verdict: "PASS" });
  expect(mixed.display).toEqual({
    summary: "Mixed",
    items: [{ title: "Note", titleMono: false, detail: "kept in history" }],
  });
  const mixedHistory = service.history({ runId: mixedId }, "caller");
  expect(mixedHistory.entries.find((entry) => entry.kind === "result")).toEqual({
    kind: "result",
    result: {
      verdict: "PASS",
      display: {
        summary: "Mixed",
        items: [{ title: "Note", detail: "kept in history" }],
      },
    },
  });
});

it("does not archive a shared builder when stopping a duplicate overlapping resume", async () => {
  const { service, client, start, finish } = fixture();
  let releaseFix!: () => void;
  let fixStarted!: () => void;
  const fixRunning = new Promise<void>((resolve) => {
    fixStarted = resolve;
  });
  const fixGate = new Promise<{ status: string; lastMessage: string }>((resolve) => {
    releaseFix = () => resolve({ status: "idle", lastMessage: "fixed" });
  });
  client.waitForFinish
    .mockResolvedValueOnce({ status: "idle", lastMessage: "built" })
    .mockRejectedValueOnce(new Error("fix failed"))
    .mockImplementationOnce(() => {
      fixStarted();
      return fixGate;
    });
  const script =
    header +
    `
    await agent("build", { session: "builder" });
    return await agent("fix", { session: "builder" });
  `;
  const first = await finish(await start({ script }));
  expect(first.status).toBe("failed");
  const builderId = first.calls[0]?.childThreadId;
  expect(builderId).toBeTruthy();

  client.archiveAgent.mockClear();
  const retry1 = await service.resume(first.id);
  await fixRunning;

  const duplicate = await service.resume(first.id);
  const stoppedDup = service.stop(duplicate.runId, "caller");
  expect(stoppedDup.status).toBe("stopped");
  expect(client.archiveAgent).not.toHaveBeenCalledWith(builderId);
  expect(service.status(retry1.runId, "caller").status).toBe("running");

  releaseFix();
  const completed = await finish(retry1.runId);
  expect(completed.status).toBe("succeeded");
  expect(completed.result).toBe("fixed");
  expect(client.archiveAgent).toHaveBeenCalledWith(builderId);
});

it("preserves field path and cause for invalid dynamic worker options in parallel", async () => {
  const { start, finish } = fixture();
  const badSchema = await finish(
    await start({
      script:
        header +
        `
      const replies = await parallel([() => agent("x", args)]);
      if (replies.includes(null)) throw new Error("Mandatory review failed");
      return replies;
    `,
      args: { schema: [] },
    }),
  );
  expect(badSchema.status).toBe("failed");
  expect(badSchema.calls).toEqual([]);
  expect(badSchema.error).toContain("INVALID_WORKER_OPTIONS");
  expect(badSchema.error).toContain("schema:");
  expect(badSchema.errorSummary).toContain("Mandatory review failed");
  expect(badSchema.errorSummary).toContain("schema:");
  expect(badSchema.errorSummary).not.toContain("([)");

  const longLabel = await finish(
    await start({
      script:
        header +
        `
      const replies = await parallel([() => agent("x", args)]);
      if (replies.includes(null)) throw new Error("Mandatory review failed");
      return replies;
    `,
      args: { label: "a".repeat(121) },
    }),
  );
  expect(longLabel.status).toBe("failed");
  expect(longLabel.calls).toEqual([]);
  expect(longLabel.error).toContain("INVALID_WORKER_OPTIONS");
  expect(longLabel.error).toContain("label:");
  expect(longLabel.error).toContain("120");
  expect(longLabel.errorSummary).toContain("label:");
  expect(longLabel.errorSummary).toContain("120");
});
