import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { AgentPromptsRequestSchema } from "@ren/protocol/messages";
import { TIMELINE_CONTRACT_BACKENDS } from "../../agent/timeline/testing.js";
import { SessionAuthorization } from "../../authorization/index.js";
import { createDaemonTestContext } from "../../test-utils/daemon-test-context.js";
import { answerAgentPrompts } from "./fetch-agent-prompts.js";

const request = {
  type: "agent.timeline.prompts.request",
  agentId: "agent",
  requestId: "req",
} as const;

it("prompt pages require workspace.read in both directions and bounded cursors", async () => {
  const response = await answerAgentPrompts(request, async () => {
    throw new Error("Missing history");
  });
  expect(response.payload).toEqual({ requestId: "req", page: null, error: "Missing history" });
  const reader = new SessionAuthorization(["workspace.read"]);
  const denied = new SessionAuthorization(["daemon.read"]);
  expect(reader.allowsInbound(request)).toBe(true);
  expect(reader.allowsOutbound(response)).toBe(true);
  expect(denied.allowsInbound(request)).toBe(false);
  expect(denied.allowsOutbound(response)).toBe(false);
  for (const invalid of [{ limit: 0 }, { limit: 101 }, { beforeSeq: -1 }, { beforeSeq: 1.2 }]) {
    expect(AgentPromptsRequestSchema.safeParse({ ...request, ...invalid }).success).toBe(false);
  }
});

describe.each(TIMELINE_CONTRACT_BACKENDS)("$name prompt pages", ({ create }) => {
  it("continues across a long gap between prompts without counting reply rows", async () => {
    const backend = create();
    const scope = { agentId: "sparse" };
    await backend.create(scope, {
      epoch: "ep",
      entries: [
        { item: { type: "user_message", text: "first" } },
        ...Array.from({ length: 400 }, () => ({
          item: { type: "notification" as const, level: "info" as const, message: "ping" },
        })),
        { item: { type: "user_message", text: "last" } },
      ],
    });
    const first = await backend.promptPage(scope, 403, 1);
    expect(first.nextBeforeSeq).toBe(402);
    const second = await backend.promptPage(scope, first.nextBeforeSeq!, 1);
    expect(second.prompts).toEqual([{ seqStart: 1, text: "first" }]);
    expect(second.hasOlder).toBe(false);
  });

  it("walks active user rows by exclusive cursor and advances across a large paste", async () => {
    const backend = create();
    const scope = { agentId: "agent" };
    const paste = "界".repeat(180_000);
    await backend.create(scope, {
      epoch: "ep",
      entries: [
        { item: { type: "user_message", text: "old" } },
        { item: { type: "assistant_message", text: "skip" } },
        { item: { type: "user_message", text: paste } },
        { item: { type: "user_message", text: "next", messageId: "m" } },
        { item: { type: "user_message", text: "last" } },
      ],
    });
    const first = await backend.promptPage(scope, 6, 1);
    expect(first).toEqual({
      epoch: "ep",
      prompts: [{ seqStart: 5, text: "last" }],
      hasOlder: true,
      nextBeforeSeq: 5,
    });
    const second = await backend.promptPage(scope, first.nextBeforeSeq!, 50);
    expect(second.prompts).toEqual([{ seqStart: 4, text: "next", messageId: "m" }]);
    const large = await backend.promptPage(scope, second.nextBeforeSeq!, 50);
    expect(large.prompts).toEqual([{ seqStart: 3, text: paste }]);
    expect(large.nextBeforeSeq).toBe(3);
    await backend.retire(scope, { retireFromSeq: 3, selectChildren: () => [] });
    expect(await backend.promptPage(scope, 6, 50)).toEqual({
      epoch: "ep",
      prompts: [{ seqStart: 1, text: "old" }],
      hasOlder: false,
      nextBeforeSeq: null,
    });
    expect((await backend.promptPage(scope, 0, 50)).prompts).toEqual([]);
  });
});

it("recalls stored prompts over the wire without opening the provider", async () => {
  const ctx = await createDaemonTestContext();
  try {
    const { id } = await ctx.client.createAgent({ provider: "codex", cwd: tmpdir() });
    await ctx.client.sendMessage(id, "stored prompt");
    await ctx.client.waitForFinish(id, 15000);
    const manager = ctx.daemon.daemon.agentManager;
    await manager.closeAgent(id);
    const page = await ctx.client.fetchAgentPrompts({ agentId: id, limit: 1 });
    expect(page.prompts).toMatchObject([{ text: "stored prompt" }]);
    expect(page.hasOlder).toBe(false);
    expect(manager.getAgent(id)).toBeNull();
  } finally {
    await ctx.cleanup();
  }
}, 30000);
