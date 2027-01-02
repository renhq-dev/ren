import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { TIMELINE_CONTRACT_BACKENDS } from "../../agent/timeline/testing.js";
import type { AgentStreamEvent } from "../../agent/agent-sdk-types.js";
import type { ProviderSubagentDescriptor } from "../../agent/provider-subagents/store.js";
import { SessionAuthorization } from "../../authorization/index.js";
import { createDaemonTestContext } from "../../test-utils/daemon-test-context.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import {
  answerProviderSubagentsBatch,
  answerRunningProviderSubagents,
} from "./list-running-provider-subagents.js";

const request = {
  type: "agent.provider_subagents.list_running.request",
  requestId: "req",
} as const;

const batchRequest = {
  type: "agent.provider_subagents.list_batch.request" as const,
  requestId: "req-batch",
  parentAgentIds: ["a1"],
};

function makeDescriptor(
  parentAgentId: string,
  id: string,
  status: ProviderSubagentDescriptor["status"],
): ProviderSubagentDescriptor {
  return {
    id,
    parentAgentId,
    parentSubagentId: null,
    provider: "claude",
    title: id,
    description: null,
    status,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    toolCallId: null,
    cwd: null,
    model: null,
    subtitle: null,
  };
}

it("requires workspace.read in both directions and formats handler errors", async () => {
  const response = await answerRunningProviderSubagents(request, async () => {
    throw new Error("Database closed");
  });
  expect(response.payload).toEqual({
    requestId: "req",
    running: [],
    error: "Database closed",
  });
  const reader = new SessionAuthorization(["workspace.read"]);
  const denied = new SessionAuthorization(["daemon.read"]);
  expect(reader.allowsInbound(request)).toBe(true);
  expect(reader.allowsOutbound(response)).toBe(true);
  expect(denied.allowsInbound(request)).toBe(false);
  expect(denied.allowsOutbound(response)).toBe(false);

  const batchResponse = await answerProviderSubagentsBatch(batchRequest, async () => {
    throw new Error("Batch failed");
  });
  expect(batchResponse.payload).toEqual({
    requestId: "req-batch",
    byParent: [],
    error: "Batch failed",
  });
  expect(reader.allowsInbound(batchRequest)).toBe(true);
  expect(reader.allowsOutbound(batchResponse)).toBe(true);
  expect(denied.allowsInbound(batchRequest)).toBe(false);
  expect(denied.allowsOutbound(batchResponse)).toBe(false);
});

describe.each(TIMELINE_CONTRACT_BACKENDS)("$name runningChildren", ({ create }) => {
  it("returns only non-retired running child scopes across all agents", async () => {
    const backend = create();
    await backend.create({ agentId: "a1" }, { epoch: "e1" });
    await backend.create({ agentId: "a2" }, { epoch: "e2" });
    await backend.create({ agentId: "a3" }, { epoch: "e3" });

    await backend.setChild(
      { agentId: "a1", subagentId: "s1" },
      makeDescriptor("a1", "s1", "running"),
    );
    await backend.setChild(
      { agentId: "a1", subagentId: "s2" },
      makeDescriptor("a1", "s2", "completed"),
    );
    await backend.setChild(
      { agentId: "a1", subagentId: "s3" },
      makeDescriptor("a1", "s3", "running"),
    );
    await backend.setChild(
      { agentId: "a2", subagentId: "s4" },
      makeDescriptor("a2", "s4", "failed"),
    );
    await backend.setChild(
      { agentId: "a2", subagentId: "s5" },
      makeDescriptor("a2", "s5", "canceled"),
    );
    await backend.setChild(
      { agentId: "a3", subagentId: "s6" },
      makeDescriptor("a3", "s6", "running"),
    );
    await backend.create({ agentId: "a3", subagentId: "no-desc" }, { epoch: "e4" });

    const beforeRetire = await backend.runningChildren();
    expect(new Map([...beforeRetire.entries()].map(([k, v]) => [k, [...v].sort()]))).toEqual(
      new Map([
        ["a1", ["s1", "s3"]],
        ["a3", ["s6"]],
      ]),
    );

    await backend.append({ agentId: "a1" }, [{ item: { type: "user_message", text: "go" } }]);
    await backend.retire({ agentId: "a1" }, { retireFromSeq: 1, selectChildren: () => ["s3"] });

    const afterRetire = await backend.runningChildren();
    expect(new Map([...afterRetire.entries()].map(([k, v]) => [k, [...v].sort()]))).toEqual(
      new Map([
        ["a1", ["s1"]],
        ["a3", ["s6"]],
      ]),
    );

    const batched = await backend.childrenByAgents(["a1", "a2"]);
    expect(
      new Map(
        [...batched.entries()].map(([k, children]) => [
          k,
          children.map((c) => c.subagentId).sort(),
        ]),
      ),
    ).toEqual(
      new Map([
        ["a1", ["s1", "s2"]],
        ["a2", ["s4", "s5"]],
      ]),
    );
  });
});

it("lists visible running provider subagents in one RPC and excludes internal, archived, and closed parents", async () => {
  const emitters: Array<(event: AgentStreamEvent) => void> = [];
  const ctx = await createDaemonTestContext({
    agentClients: createTestAgentClients({
      onSession: (session) => {
        emitters.push((event) => session.emit(event));
      },
    }),
  });
  try {
    expect(ctx.client.supportsRunningProviderSubagents()).toBe(true);
    expect(await ctx.client.listRunningProviderSubagents()).toEqual([]);

    const latestEmitter = () => {
      const emit = emitters.at(-1);
      if (!emit) throw new Error("Missing session emitter");
      return emit;
    };

    const visible = await ctx.client.createAgent({ provider: "codex", cwd: tmpdir() });
    const emitVisible = latestEmitter();
    const closed = await ctx.client.createAgent({ provider: "codex", cwd: tmpdir() });
    const emitClosed = latestEmitter();
    const archived = await ctx.client.createAgent({ provider: "codex", cwd: tmpdir() });
    const emitArchived = latestEmitter();
    const manager = ctx.daemon.daemon.agentManager;
    const internal = await manager.createAgent(
      { provider: "codex", cwd: tmpdir(), internal: true },
      undefined,
      {
        workspaceId: visible.workspaceId,
      },
    );
    const emitInternal = latestEmitter();

    const upsert = (
      id: string,
      status: ProviderSubagentDescriptor["status"],
    ): AgentStreamEvent => ({
      type: "provider_subagent",
      provider: "codex",
      event: { type: "upsert", id, status, title: id },
    });

    emitVisible(upsert("sub-run", "running"));
    emitVisible(upsert("sub-done", "completed"));
    emitClosed(upsert("sub-closed", "running"));
    emitArchived(upsert("sub-arch", "running"));
    emitInternal(upsert("sub-int", "running"));

    await expect
      .poll(async () => (await ctx.client.listProviderSubagents(visible.id)).subagents.length)
      .toBe(2);
    await expect
      .poll(async () => (await ctx.client.listProviderSubagents(closed.id)).subagents.length)
      .toBe(1);
    await expect
      .poll(async () => (await ctx.client.listProviderSubagents(archived.id)).subagents.length)
      .toBe(1);

    await manager.closeAgent(closed.id);
    await ctx.client.archiveAgent(archived.id);

    expect(await ctx.client.listRunningProviderSubagents()).toEqual([
      { parentAgentId: visible.id, subagentIds: ["sub-run"] },
    ]);

    const batch = await ctx.client.listProviderSubagentsBatch([visible.id, closed.id, internal.id]);
    expect(
      batch
        .map((entry) => ({
          parentAgentId: entry.parentAgentId,
          ids: entry.subagents.map((s) => `${s.id}:${s.status}`).sort(),
        }))
        .sort((a, b) => a.parentAgentId.localeCompare(b.parentAgentId)),
    ).toEqual(
      [
        { parentAgentId: visible.id, ids: ["sub-done:completed", "sub-run:running"] },
        { parentAgentId: closed.id, ids: ["sub-closed:canceled"] },
      ].sort((a, b) => a.parentAgentId.localeCompare(b.parentAgentId)),
    );

    emitVisible(upsert("sub-run", "completed"));
    await expect.poll(() => ctx.client.listRunningProviderSubagents()).toEqual([]);
  } finally {
    await ctx.cleanup();
  }
}, 30000);
