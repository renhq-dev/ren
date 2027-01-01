import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
} from "../agent/agent-messages/index.js";
import { AgentTurnBusyError } from "../agent/agent-prompt.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createTestRenDaemon, type TestRenDaemon } from "../test-utils/ren-daemon.js";

const SERVICE_AUTHOR = { accountId: "plugin:ren-workflows", service: true };
const HUMAN_AUTHOR = { accountId: "owner", label: "Owner" };

const daemons: TestRenDaemon[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const entry of daemons.splice(0)) {
    await entry.close();
  }
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function callMcp(daemon: TestRenDaemon, agentId: string, method: string, params = {}) {
  const token = daemon.daemon.agentManager.getAgentMcpToken(agentId);
  const response = await fetch(`http://127.0.0.1:${daemon.port}/_internal/mcp/agents`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.text();
  const json = body.startsWith("{") ? body : (/^data: (.*)$/m.exec(body)?.[1] ?? "");
  return JSON.parse(json) as {
    result?: {
      content?: Array<{ text?: string }>;
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    };
  };
}

describe("service-account steer delivery", () => {
  it("steers a running turn without sweeping queued human or service prompts and falls back to queue on refusal", async () => {
    let running = true;
    let refuseSteer = false;
    const dispatched: Array<{
      ids: readonly string[];
      behavior: string;
      replaceRunning: boolean;
      idleOnly: boolean;
      clearPendingPermissions: boolean;
    }> = [];
    const delivery = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      isRunning: () => running,
      canSteer: () => true,
      dispatch: async (request) => {
        if (refuseSteer && request.activeTurnBehavior === "steer" && !request.replaceRunning) {
          throw new AgentTurnBusyError("steer unavailable");
        }
        dispatched.push({
          ids: [...request.messageIds],
          behavior: request.activeTurnBehavior,
          replaceRunning: request.replaceRunning,
          idleOnly: request.idleOnly,
          clearPendingPermissions: request.clearPendingPermissions,
        });
        return running && request.activeTurnBehavior === "steer"
          ? { disposition: "steered" }
          : { disposition: "turn_started", started: Promise.resolve() };
      },
      onError: (error) => {
        throw error;
      },
    });

    try {
      const human = await delivery.enqueue({
        recipientId: "a",
        messageId: "human-queued",
        text: "Wait for turn end",
        author: HUMAN_AUTHOR,
        activeTurnBehavior: "queue",
      });
      expect(human.status).toBe("queued");

      const serviceQueued = await delivery.enqueue({
        recipientId: "a",
        messageId: "service-queued",
        text: "Wait for turn end from plugin",
        author: SERVICE_AUTHOR,
        activeTurnBehavior: "queue",
      });
      expect(serviceQueued.status).toBe("queued");

      const wake = await delivery.enqueue({
        recipientId: "a",
        messageId: "wf-1",
        text: "Workflow finished",
        author: SERVICE_AUTHOR,
        activeTurnBehavior: "steer",
      });
      expect(wake).toMatchObject({ status: "dispatched", disposition: "steered" });
      expect(dispatched).toEqual([
        {
          ids: ["wf-1"],
          behavior: "steer",
          replaceRunning: false,
          idleOnly: false,
          clearPendingPermissions: false,
        },
      ]);
      expect((await delivery.list("a")).items.map((item) => item.id)).toEqual([
        "human-queued",
        "service-queued",
      ]);

      refuseSteer = true;
      const refused = await delivery.enqueue({
        recipientId: "a",
        messageId: "wf-2",
        text: "Second workflow finished",
        author: SERVICE_AUTHOR,
        activeTurnBehavior: "steer",
      });
      expect(refused.status).toBe("queued");
      expect((await delivery.list("a")).items.map((item) => item.id)).toEqual([
        "human-queued",
        "service-queued",
        "wf-2",
      ]);

      running = false;
      refuseSteer = false;
      delivery.notifyTurnEnded("a");
      await Promise.all([human.dispatched, serviceQueued.dispatched, refused.dispatched]);
      expect(dispatched.at(-1)?.ids).toEqual(["human-queued", "service-queued", "wf-2"]);
    } finally {
      await delivery.close();
    }
  });

  it("queues service steers on non-steering providers without replacing and still lets Send now promote them", async () => {
    let running = true;
    const dispatched: Array<{
      ids: readonly string[];
      behavior: string;
      replaceRunning: boolean;
      idleOnly: boolean;
    }> = [];
    const delivery = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      isRunning: () => running,
      canSteer: () => false,
      dispatch: async (request) => {
        dispatched.push({
          ids: [...request.messageIds],
          behavior: request.activeTurnBehavior,
          replaceRunning: request.replaceRunning,
          idleOnly: request.idleOnly,
        });
        return { disposition: "turn_started", started: Promise.resolve() };
      },
      onError: (error) => {
        throw error;
      },
    });

    try {
      const wake = await delivery.enqueue({
        recipientId: "a",
        messageId: "wf-1",
        text: "Workflow finished",
        author: SERVICE_AUTHOR,
        activeTurnBehavior: "steer",
      });
      expect(wake).toMatchObject({ status: "queued", activeTurnBehavior: "queue" });
      expect(dispatched).toEqual([]);

      const promoted = await delivery.promote("a", "wf-1", "steer");
      if (promoted.status !== "promoted") {
        throw new Error(`Expected promoted status, got ${promoted.status}`);
      }
      expect(await promoted.dispatched).toEqual(["wf-1"]);
      expect(dispatched).toEqual([
        { ids: ["wf-1"], behavior: "steer", replaceRunning: true, idleOnly: false },
      ]);
      running = false;
    } finally {
      await delivery.close();
    }
  });

  it("runs a Stop-held provider switch ahead of a service steer while letting a human direct prompt bypass Stop-held rows", async () => {
    let running = true;
    let onStop: ((agentId: string) => void) | undefined;
    const dispatched: Array<{ ids: readonly string[]; provider: string | undefined }> = [];
    const delivery = createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      isRunning: () => running,
      canSteer: () => true,
      onStop: (notify) => {
        onStop = notify;
        return () => {
          onStop = undefined;
        };
      },
      dispatch: async (request) => {
        dispatched.push({
          ids: [...request.messageIds],
          provider: request.providerSwitch?.provider,
        });
        running = true;
        return { disposition: "turn_started", started: Promise.resolve() };
      },
      onError: (error) => {
        throw error;
      },
    });

    try {
      const queuedSwitch = await delivery.enqueue({
        recipientId: "a",
        messageId: "sw-1",
        text: "Switch to codex",
        author: HUMAN_AUTHOR,
        providerSwitch: { provider: "codex", model: "gpt-5.4" },
        activeTurnBehavior: "queue",
      });
      expect(queuedSwitch.status).toBe("queued");

      running = false;
      onStop?.("a");
      expect((await delivery.list("a")).held).toBe(true);

      const wake = await delivery.enqueue({
        recipientId: "a",
        messageId: "wf-after-stop",
        text: "Workflow finished",
        author: SERVICE_AUTHOR,
        activeTurnBehavior: "steer",
      });
      expect(wake.status).toBe("queued");
      expect(dispatched).toEqual([{ ids: ["sw-1"], provider: "codex" }]);
      expect((await delivery.list("a")).items.map((item) => item.id)).toEqual(["wf-after-stop"]);

      running = false;
      onStop?.("a");
      expect((await delivery.list("a")).held).toBe(true);

      const humanDirect = await delivery.enqueue({
        recipientId: "a",
        messageId: "human-direct",
        text: "New human prompt",
        author: HUMAN_AUTHOR,
        direct: true,
        activeTurnBehavior: "steer",
      });
      expect(humanDirect.status).toBe("dispatched");
      expect(dispatched).toEqual([
        { ids: ["sw-1"], provider: "codex" },
        { ids: ["human-direct"], provider: undefined },
      ]);
    } finally {
      await delivery.close();
    }
  });

  it("steers workflow wakes into an open persistent turn on steering providers and queues without interrupting non-steering providers", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "ren-service-steer-"));
    tempDirs.push(stateDir);
    vi.stubEnv("REN_STATE_DIR", stateDir);

    let releaseCodex!: () => void;
    const holdCodex = new Promise<void>((resolve) => {
      releaseCodex = resolve;
    });
    let releaseClaude!: () => void;
    const holdClaude = new Promise<void>((resolve) => {
      releaseClaude = resolve;
    });
    const steeredPrompts: string[] = [];
    const claudePrompts: string[] = [];

    const codex = createTestAgentClient("codex", {
      supportsMcpServers: true,
      beforeTurnComplete: async (prompt) => {
        const text = typeof prompt === "string" ? prompt : "";
        if (text.includes("persistent-parent")) await holdCodex;
      },
      steerActiveTurn: async (prompt) => {
        const text = typeof prompt === "string" ? prompt : "";
        steeredPrompts.push(text);
        return { status: "accepted" };
      },
    });

    const claude = createTestAgentClient("claude", {
      supportsMcpServers: true,
      beforeTurnComplete: async (prompt) => {
        const text = typeof prompt === "string" ? prompt : "";
        claudePrompts.push(text);
        if (text.includes("non-steering-parent")) await holdClaude;
      },
    });

    const daemon = await createTestRenDaemon({
      renFeatures: true,
      pluginsEnabled: false,
      agentClients: { codex, claude },
    });
    daemons.push(daemon);
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    await client.connect();
    await client.patchDaemonConfig({
      ren: { threadTitles: { enabled: false }, promptPredictions: { enabled: false } },
    });

    try {
      const steeringParent = await client.createAgent({
        provider: "codex",
        cwd: daemon.workDir,
        initialPrompt: "persistent-parent",
        thinkingOptionId: "persistent",
      });
      await expect
        .poll(() => daemon.daemon.agentManager.getAgent(steeringParent.id)?.activeTurnId)
        .not.toBeNull();

      const script =
        'export const meta = { name: "wake-check", description: "test" };\n' +
        'return await agent("worker ping", { provider: "codex", model: "test" });\n';
      const launchSteering = await callMcp(daemon, steeringParent.id, "tools/call", {
        name: "run_workflow",
        arguments: { script },
      });
      expect(launchSteering.result?.isError).not.toBe(true);
      expect(launchSteering.result?.structuredContent).toMatchObject({ status: "running" });

      await expect
        .poll(() => steeredPrompts.some((text) => text.includes("Workflow wake-check succeeded")), {
          timeout: 15_000,
        })
        .toBe(true);
      expect(daemon.daemon.agentManager.hasInFlightRun(steeringParent.id)).toBe(true);
      releaseCodex();
      await client.waitForFinish(steeringParent.id, 10_000);

      const nonSteeringParent = await client.createAgent({
        provider: "claude",
        cwd: daemon.workDir,
        initialPrompt: "non-steering-parent",
      });
      await expect
        .poll(() => daemon.daemon.agentManager.getAgent(nonSteeringParent.id)?.activeTurnId)
        .not.toBeNull();
      const nonSteeringTurnId = daemon.daemon.agentManager.getAgent(
        nonSteeringParent.id,
      )?.activeTurnId;

      const launchNonSteering = await callMcp(daemon, nonSteeringParent.id, "tools/call", {
        name: "run_workflow",
        arguments: { script },
      });
      expect(launchNonSteering.result?.isError).not.toBe(true);
      expect(launchNonSteering.result?.structuredContent).toMatchObject({ status: "running" });

      await expect
        .poll(
          async () =>
            (await client.listAgentQueue(nonSteeringParent.id)).items.some((item) =>
              item.text.includes("Workflow wake-check succeeded"),
            ),
          { timeout: 15_000 },
        )
        .toBe(true);
      expect(daemon.daemon.agentManager.getAgent(nonSteeringParent.id)?.activeTurnId).toBe(
        nonSteeringTurnId,
      );
      expect(claudePrompts.some((text) => text.includes("Workflow wake-check succeeded"))).toBe(
        false,
      );

      releaseClaude();
      await expect
        .poll(async () => (await client.listAgentQueue(nonSteeringParent.id)).items, {
          timeout: 10_000,
        })
        .toEqual([]);
      await client.waitForFinish(nonSteeringParent.id, 10_000);
      expect(claudePrompts.some((text) => text.includes("Workflow wake-check succeeded"))).toBe(
        true,
      );
    } finally {
      releaseCodex();
      releaseClaude();
      await client.close();
    }
  }, 45_000);
});
