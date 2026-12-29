import { expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { ClaudeAgentClient } from "../agent/providers/claude/agent.js";
import { FakeClaude } from "../agent/providers/claude/test-utils/fake-claude.js";
import { recordedTurns } from "../agent/providers/claude/test-utils/recorded-turns.js";

it("sends a prompt even when an autonomous Claude result arrives during preparation", async () => {
  const claude = new FakeClaude();
  const session = await new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory: claude.queryFactory,
    resolveBinary: async () => "/test/claude/bin",
  }).createSession({ provider: "claude", cwd: process.cwd() });
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const session_id = "held-prompt";
  const init = {
    type: "system",
    subtype: "init",
    session_id,
    model: "opus",
    permissionMode: "default",
  };
  const success = {
    type: "result",
    subtype: "success",
    session_id,
    total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  try {
    await session.startTurn("first");
    await claude.received("first");
    claude.emit(init, success, init);
    await claude.drained();
    claude.emit(success);
    const { turnId } = await session.startTurn("second");
    await claude.drained();
    expect(recordedTurns(events).get(turnId)?.ends).toEqual([]);
    await claude.received("second");
    claude.emit(init, { type: "assistant", session_id, message: { content: "answer" } }, success);
    await claude.drained();
    expect(recordedTurns(events).get(turnId)).toMatchObject({
      text: "answer",
      ends: ["turn_completed"],
    });
  } finally {
    await session.close();
  }
});
