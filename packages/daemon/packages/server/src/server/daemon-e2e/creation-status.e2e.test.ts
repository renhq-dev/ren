import { expect, test } from "vitest";
import { createDaemonTestContext } from "../test-utils/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import type { AgentSnapshotPayload } from "../messages.js";

test("creation never regresses a running subscription to the pre-prompt idle snapshot", async () => {
  const holdTurn = Promise.withResolvers<void>();
  const ctx = await createDaemonTestContext({
    agentClients: createTestAgentClients({
      beforeTurnComplete: async () => {
        await holdTurn.promise;
      },
    }),
    mcpEnabled: false,
  });
  try {
    const workspace = await ctx.client.createWorkspace({
      source: { kind: "directory", path: ctx.daemon.workDir },
    });
    if (!workspace.workspace) throw new Error(workspace.error ?? "Missing workspace");
    const observations: {
      list: string;
      kind: string;
      agent?: AgentSnapshotPayload;
      agentId?: string;
    }[] = [];
    for (const [list, statuses] of [
      ["running", ["running", "initializing", "error"]],
      ["done", ["idle", "closed"]],
    ] as const) {
      const result = await ctx.client.fetchAgents({
        filter: { statuses: [...statuses] },
        subscribe: {},
      });
      result.subscription.subscribe({
        snapshot() {},
        update(message) {
          observations.push({ list, ...message.payload });
        },
      });
    }
    const agent = await ctx.client.createAgent({
      workspaceId: workspace.workspace.id,
      provider: "codex",
      cwd: ctx.daemon.workDir,
      initialPrompt: "Work on this task",
    });
    await expect
      .poll(() => observations.filter((row) => row.agent?.id === agent.id).length)
      .toBeGreaterThan(1);
    // Fetching provides a round trip after creation so its queued update reaches the client.
    expect((await ctx.client.fetchAgent({ agentId: agent.id }))?.agent.status).toBe("running");
    const relevant = observations.filter(
      (row) => row.agent?.id === agent.id || row.agentId === agent.id,
    );
    const firstRunning = relevant.findIndex((row) => row.agent?.status === "running");
    expect(firstRunning).toBeGreaterThanOrEqual(0);
    expect(
      relevant.slice(firstRunning).filter((row) => row.list === "done" && row.kind === "upsert"),
    ).toEqual([]);
    const timestamps = relevant.flatMap((row) =>
      row.agent ? [Date.parse(row.agent.updatedAt)] : [],
    );
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
  } finally {
    holdTurn.resolve();
    await ctx.cleanup();
  }
}, 60_000);
