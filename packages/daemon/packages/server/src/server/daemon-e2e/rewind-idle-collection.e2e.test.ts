import { randomUUID } from "node:crypto";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createTestRenDaemon, type TestRenDaemon } from "../test-utils/ren-daemon.js";
import { createIdleRuntimeSweep } from "../test-utils/idle-runtime-sweep.js";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";

function userMessageIdForToken(items: AgentTimelineItem[], token: string): string {
  const item = items.find(
    (candidate) => candidate.type === "user_message" && candidate.text.includes(token),
  );
  if (!item?.messageId) {
    throw new Error(`Timeline did not contain a user message id for ${token}`);
  }
  return item.messageId;
}

async function fetchTimelineItems(
  client: DaemonClient,
  agentId: string,
): Promise<AgentTimelineItem[]> {
  const timeline = await client.fetchAgentTimeline(agentId, {
    direction: "tail",
    limit: 0,
    projection: "canonical",
  });
  return timeline.entries.map((entry) => entry.item);
}

const REWIND_CAPABILITIES = { supportsRewindConversation: true };

describe("daemon E2E - rewind after idle runtime collection", () => {
  let daemon: TestRenDaemon;
  let client: DaemonClient;

  beforeAll(async () => {
    // The fake provider echoes each prompt back as its own user_message, as real
    // providers do, so the submitted prompt gains a provider message id for rewind.
    let activeSession: { emit: (event: unknown) => void } | undefined;
    daemon = await createTestRenDaemon({
      agentClients: {
        claude: createTestAgentClient("claude", {
          capabilities: REWIND_CAPABILITIES,
          onSession: (session) => {
            activeSession = session;
          },
          onStartTurn: (prompt) => {
            const text = typeof prompt === "string" ? prompt : "";
            const clientMessageId = text.startsWith("A.") ? "qa-A" : "qa-B";
            activeSession?.emit({
              type: "timeline",
              provider: "claude",
              item: {
                type: "user_message",
                text,
                messageId: `provider-${clientMessageId}`,
                clientMessageId,
              },
            });
          },
        }),
      },
      logger: pino({ level: "silent" }),
    });
    client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.1.70" });
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
  }, 30_000);

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    await daemon?.close().catch(() => undefined);
  });

  /**
   * The daemon's idle runtime cleanup, wired as bootstrap does it except `isProtected`: no
   * pending agent messages exist in this suite to protect. The sweep advances the idle clock
   * past the collection hour.
   */
  async function collectIdleRuntime(): Promise<void> {
    const sweep = createIdleRuntimeSweep(daemon.daemon.agentManager, pino({ level: "silent" }));
    const swept = await sweep.sweep();
    await sweep.close();
    expect(swept.failures).toEqual([]);
  }

  test("rewinds an idle-collected agent over the wire and history reads stay asleep", async () => {
    const cwd = await createTempDir("ren-rewind-idle-qa-", { cleanup: "manual" });
    const agent = await client.createAgent({ cwd, title: "rewind-idle-qa", provider: "claude" });
    try {
      await client.sendMessage(agent.id, "A. Respond with exactly: A_DONE", {
        messageId: "qa-A",
      });
      const first = await client.waitForFinish(agent.id, 30_000);
      expect(first.status).toBe("idle");
      await client.sendMessage(agent.id, "B. Respond with exactly: B_DONE", {
        messageId: "qa-B",
      });
      const second = await client.waitForFinish(agent.id, 30_000);
      expect(second.status).toBe("idle");

      const before = await fetchTimelineItems(client, agent.id);
      const messageIdB = userMessageIdForToken(before, "B. Respond with exactly");

      await collectIdleRuntime();
      expect(daemon.daemon.agentManager.getAgent(agent.id)).toBeNull();

      // Reading the stored history alone does not wake the runtime.
      expect(await fetchTimelineItems(client, agent.id)).toEqual(before);
      expect(daemon.daemon.agentManager.getAgent(agent.id)).toBeNull();

      const rewind = await client.rewindAgent(agent.id, messageIdB, "conversation");
      expect(rewind.ok).toBe(true);

      const after = await fetchTimelineItems(client, agent.id);
      expect(after.filter((item) => item.type === "user_message").map((item) => item.text)).toEqual(
        ["A. Respond with exactly: A_DONE"],
      );
      expect(daemon.daemon.agentManager.getAgent(agent.id)).not.toBeNull();
    } finally {
      await removeTempDir(cwd);
    }
  }, 120_000);

  test("rewinding an agent that does not exist reports Unknown agent over the wire", async () => {
    const missing = randomUUID();
    await expect(client.rewindAgent(missing, "message-1", "conversation")).rejects.toThrow(
      `Unknown agent '${missing}'`,
    );
  }, 30_000);
});
