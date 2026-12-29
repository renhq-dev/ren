import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { TestAgentStorage } from "../test-utils/agent-storage.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager, type AgentManagerOptions } from "./agent-manager.js";
import { toAgentPayload } from "./agent-projections.js";
import type { AgentSessionConfig } from "./agent-sdk-types.js";
interface Host {
  manager: AgentManager;
  cwd: string;
  storage: TestAgentStorage;
  launched: AgentSessionConfig[];
}

function createHost(managerOptions: Partial<AgentManagerOptions>): Host {
  const cwd = createTempDirSync("agent-system-prompt-");
  const logger = createTestLogger();
  const storage = new TestAgentStorage(join(cwd, "agents"), logger);
  const launched: AgentSessionConfig[] = [];
  const manager = new AgentManager({
    clients: {
      codex: createTestAgentClient("codex", {
        supportsMcpServers: true,
        onLaunch: ({ config }) => launched.push(config),
      }),
    },
    registry: storage,
    logger,
    ...managerOptions,
  });
  manager.setMcpBaseUrl("http://127.0.0.1:1/mcp/agents");
  return { manager, cwd, storage, launched };
}

async function launchPrompt(
  host: Host,
  config: Partial<AgentSessionConfig> = {},
): Promise<string | undefined> {
  await host.manager.createAgent({ provider: "codex", cwd: host.cwd, ...config }, undefined, {
    workspaceId: undefined,
  });
  return host.launched.at(-1)?.daemonAppendSystemPrompt;
}

describe("daemon append prompt", () => {
  test("adds the host prompt only at launch", async () => {
    const host = createHost({ appendSystemPrompt: "Host instructions." });
    const agent = await host.manager.createAgent(
      { provider: "codex", cwd: host.cwd, systemPrompt: "Saved instructions." },
      undefined,
      { workspaceId: undefined },
    );
    await host.manager.flush();

    expect(host.launched.at(-1)).toMatchObject({
      systemPrompt: "Saved instructions.",
      daemonAppendSystemPrompt: "Host instructions.",
    });
    const record = await host.storage.get(agent.id);
    expect(record?.config?.systemPrompt).toBe("Saved instructions.");
    for (const saved of [record, toAgentPayload(host.manager.getAgent(agent.id)!)]) {
      expect(JSON.stringify(saved)).not.toContain("Host instructions.");
    }
  });

  test("internal agents receive no host prompt", async () => {
    const host = createHost({ appendSystemPrompt: "Host instructions." });

    expect(await launchPrompt(host, { internal: true })).toBeUndefined();
  });

  test("only the interactive reload after a history open gets the host prompt", async () => {
    const host = createHost({ appendSystemPrompt: "Host instructions." });
    const agent = await host.manager.resumeAgentFromPersistence(
      { provider: "codex", sessionId: "history-session" },
      { cwd: host.cwd },
      undefined,
      undefined,
      { purpose: "history" },
    );

    expect(host.launched.at(-1)?.daemonAppendSystemPrompt).toBeUndefined();

    await host.manager.ensureInteractiveSession(agent.id);

    expect(host.launched.at(-1)?.daemonAppendSystemPrompt).toBe(
      "Host instructions.",
    );
  });
});
