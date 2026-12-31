import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RenApi, RenAgentCreateOptions } from "@ren/client";
import { parseWakeMessageId, wakeMessageId, type WorkflowRun } from "@ren/protocol/ren/workflows";
import { afterEach, expect, it, vi } from "vitest";
import { createService } from "./service.js";
import { WorkflowStore } from "./store.js";
import { templates, source } from "./scripts.js";
import { compact, display } from "./view.js";
import { createWorkers, resolveWorker, validator, type WorkerHost } from "./workers.js";

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "test-workflows-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});
const origin = { cwd: "/repo", config: { provider: "claude", model: "test" }, denyTools: false };
const host: WorkerHost = {
  workflowOrigin: async () => origin,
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
  workflowProvider: async (provider) => ({
    provider,
    status: "ready",
    enabled: provider !== "absent",
  }),
  canSubmit: () => true,
};
const header = 'export const meta={name:"check",description:"goal"};';

it("resolves profiles, explicit and inherited settings with provider-level read only enforcement", async () => {
  expect((await resolveWorker(host, origin, { profileId: "fast" })).config).toEqual({
    provider: "codex/test",
    options: { service_tier: "priority" },
    modeId: "full-access",
    thinkingOptionId: "high",
    systemPrompt: "priority worker",
  });
  expect(
    (await resolveWorker(host, origin, { provider: "codex", model: "x", readOnly: true })).config,
  ).toMatchObject({
    provider: "codex/x",
    modeId: "read-only",
    options: { sandbox_mode: "read-only", approval_policy: "never" },
    toolPolicy: { unmatched: "deny" },
  });
  expect((await resolveWorker(host, origin, { readOnly: true })).config).toMatchObject({
    provider: "claude/test",
    modeId: "plan",
    options: { disallowedTools: expect.arrayContaining(["Edit", "Write", "Bash"]) },
  });
  expect(
    (
      await resolveWorker(host, origin, {
        provider: "antigravity",
        model: "review",
        schema: { type: "integer" },
        readOnly: true,
      })
    ).config,
  ).toMatchObject({
    modeId: "plan",
    toolPolicy: {
      unmatched: "deny",
      preapproved: [{ kind: "mcp", server: "ren", tool: "submit_workflow_result" }],
    },
  });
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
    const output = workers.run(ren, origin, "child", "prompt", spec, signal);
    expect(await output.catch((error: Error) => error.message)).toEqual(
      success ? 3 : "Invalid workflow result: data must be integer",
    );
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
  expect(
    await workers.run(ren, origin, "child", "prompt", spec, new AbortController().signal),
  ).toBe(42);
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
  const ren = { agents: { create, ref: () => ({ send }) } } as unknown as RenApi;
  const deps = {
    ...host,
    isThreadActive: async () => true,
    threadCwd: () => origin.cwd,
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
  const started = await service.launch("a", { script });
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
      status: "interrupted",
      cachedCallCount: 1,
      resumeFromCallIndex: 1,
      calls: [{ status: "succeeded" }, { status: "interrupted" }],
    });
    await expect(restored.launch("a", { resumeRunId: id, script: script + ";" })).rejects.toThrow(
      "RESUME_MISMATCH",
    );
    const resumed = await restored.resume(id);
    await vi.waitFor(() =>
      expect(restored.status(resumed.runId, "a")).toMatchObject({
        status: "succeeded",
        cachedCallCount: 1,
        result: "two",
      }),
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.stringContaining("interrupted"), {
      activeTurnBehavior: "queue",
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
    modeId: "read-only",
    options: { service_tier: "priority", approval_policy: "never", sandbox_mode: "read-only" },
    toolPolicy: { unmatched: "deny" },
  });
  const restrictive = { ...origin, denyTools: true };
  const claude = await resolveWorker(host, restrictive, {
    provider: "claude",
    model: "test",
    modeId: "bypassPermissions",
    options: { allowedTools: ["Bash"], settings: { permissions: { allow: ["Edit"] } } },
  });
  expect(claude.config).toMatchObject({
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
  const disabled = { ...host, canSubmit: () => false };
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
  const ren = { agents: { create, ref: () => ({ send: vi.fn() }) } } as unknown as RenApi;
  const service = createService(
    {
      ...host,
      isThreadActive: async () => true,
      threadCwd: () => origin.cwd,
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
