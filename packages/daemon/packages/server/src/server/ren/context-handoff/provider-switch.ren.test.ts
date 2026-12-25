import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { startAgentRun } from "../../agent/agent-prompt.js";
import { buildProviderRegistry } from "../../agent/provider-registry.js";
import { createStoredAgentTimeline } from "../../agent/timeline/index.js";
import { openTestTimelineDatabase } from "../../agent/timeline/testing.js";
import type {
  AgentClient,
  AgentCreateSessionOptions,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentProvider,
  AgentRunOptions,
  AgentRunResult,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "../../agent/agent-sdk-types.js";
import { renderProviderPromptText } from "../../agent/provider-switch/index.js";

const BASE_CAPABILITIES = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: true,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: true,
  supportsRewindFiles: true,
  supportsRewindBoth: false,
} as const;

class SwitchFakeSession implements AgentSession {
  readonly id: string;
  readonly provider: AgentProvider;
  readonly capabilities = BASE_CAPABILITIES;
  readonly receivedPrompts: Array<{ prompt: AgentPromptInput; options?: AgentRunOptions }> = [];
  closed = false;
  private listeners = new Set<(event: AgentStreamEvent) => void>();
  private turnCount = 0;

  constructor(
    private readonly params: {
      id: string;
      provider: AgentProvider;
      model?: string | null;
      onRun?: (prompt: AgentPromptInput) => Promise<string>;
    },
  ) {
    this.id = params.id;
    this.provider = params.provider;
  }

  subscribe(listener: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async run(prompt: AgentPromptInput): Promise<AgentRunResult> {
    this.receivedPrompts.push({ prompt });
    const finalText = this.params.onRun ? await this.params.onRun(prompt) : "ok";
    return { sessionId: this.id, finalText, timeline: [] };
  }

  async startTurn(
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    this.receivedPrompts.push(options !== undefined ? { prompt, options } : { prompt });
    this.turnCount += 1;
    const turnId = `${this.provider}-turn-${this.turnCount}`;
    const rendered = renderProviderPromptText(prompt);
    queueMicrotask(() => {
      if (options?.clientMessageId) {
        for (const listener of this.listeners) {
          listener({
            type: "timeline",
            provider: this.provider,
            turnId,
            item: {
              type: "user_message",
              text: rendered,
              messageId: `${this.provider}-msg-${this.turnCount}`,
              clientMessageId: options.clientMessageId,
            },
          });
        }
      }
      for (const listener of this.listeners) {
        listener({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: { type: "assistant_message", text: `${this.provider} reply ${this.turnCount}` },
        });
        listener({ type: "turn_completed", provider: this.provider, turnId });
      }
    });
    return { turnId };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}
  async getRuntimeInfo() {
    return {
      provider: this.provider,
      sessionId: this.id,
      model: this.params.model ?? `${this.provider}-model`,
    };
  }
  async getAvailableModes() {
    return [];
  }
  async getCurrentMode() {
    return null;
  }
  async setMode() {}
  getPendingPermissions() {
    return [];
  }
  async respondToPermission() {}
  describePersistence(): AgentPersistenceHandle {
    return { provider: this.provider, sessionId: this.id };
  }
  async interrupt() {}
  async close() {
    this.closed = true;
  }
}

class SwitchFakeClient implements AgentClient {
  readonly capabilities = BASE_CAPABILITIES;
  readonly created: Array<{
    session: SwitchFakeSession;
    config: AgentSessionConfig;
    options?: AgentCreateSessionOptions;
  }> = [];

  constructor(
    readonly provider: AgentProvider,
    private readonly factory: (
      config: AgentSessionConfig,
      options?: AgentCreateSessionOptions,
      index?: number,
    ) => SwitchFakeSession,
  ) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async createSession(
    config: AgentSessionConfig,
    _launchContext?: unknown,
    options?: AgentCreateSessionOptions,
  ): Promise<AgentSession> {
    const session = this.factory(config, options, this.created.length);
    this.created.push(options !== undefined ? { session, config, options } : { session, config });
    return session;
  }

  async resumeSession(): Promise<AgentSession> {
    const last = this.created.at(-1);
    if (!last) throw new Error("No session created");
    return last.session;
  }

  async fetchCatalog() {
    return { models: [], modes: [] };
  }
}

async function setupHarness(clients: { claude: SwitchFakeClient; codex: SwitchFakeClient }) {
  const dir = mkdtempSync(join(tmpdir(), "ren-handoff-switch-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const logger = createTestLogger();
  const storage = new AgentStorage(join(dir, "agents.json"), logger);
  const timelineDb = openTestTimelineDatabase(join(dir, "timeline.sqlite"));
  const timeline = createStoredAgentTimeline(timelineDb);
  const definitions = buildProviderRegistry(logger);
  const manager = new AgentManager({
    logger,
    registry: storage,
    timeline,
    clients,
    providerDefinitions: {
      claude: definitions.claude,
      codex: definitions.codex,
    },
  });
  onTestFinished(async () => {
    await manager.flush().catch(() => undefined);
    await timeline.close().catch(() => undefined);
    timelineDb.close();
  });
  return { dir, manager, logger };
}

async function runAndWaitIdle(
  manager: AgentManager,
  agentId: string,
  prompt: AgentPromptInput,
  logger: ReturnType<typeof createTestLogger>,
): Promise<void> {
  const idle = new Promise<void>((resolve) => {
    const unsub = manager.subscribe(
      (event) => {
        if (event.type === "agent_state" && event.agent.lifecycle === "idle") {
          unsub();
          resolve();
        }
      },
      { agentId, replayState: false },
    );
  });
  await startAgentRun(manager, agentId, prompt, logger, {
    runOptions: { clientMessageId: randomUUID() },
  });
  await idle;
}

describe("AgentManager provider switch with target-model compaction", () => {
  it("compacts long threads on target model with capped effort and prepends escaped inline handoff", async () => {
    const claudeClient = new SwitchFakeClient(
      "claude",
      (config, _opts, idx) =>
        new SwitchFakeSession({
          id: `claude-${idx}`,
          provider: "claude",
          ...(config.model !== undefined ? { model: config.model } : {}),
        }),
    );
    const codexClient = new SwitchFakeClient("codex", (config, _options, idx) => {
      return new SwitchFakeSession({
        id: `codex-${idx}`,
        provider: "codex",
        ...(config.model !== undefined ? { model: config.model } : {}),
        onRun: async () => "Compacted summary: auth race fixed in auth.ts [seq 2] after /compact.",
      });
    });

    const { dir, manager, logger } = await setupHarness({
      claude: claudeClient,
      codex: codexClient,
    });

    const agent = await manager.createAgent(
      { provider: "claude", cwd: dir, model: "claude-opus-4" },
      randomUUID(),
      { workspaceId: undefined },
    );

    const bigText = "Detailed discussion about token refresh race. ".repeat(900);
    await runAndWaitIdle(manager, agent.id, bigText, logger);

    const switched = await manager.switchAgentProvider(agent.id, {
      toProvider: "codex",
      model: "gpt-5.4",
      thinkingOptionId: "xhigh",
      prompt: "Now add unit tests for token refresh",
      messageId: randomUUID(),
    });

    expect(codexClient.created).toHaveLength(2);
    const compactionCall = codexClient.created[0];
    const liveCall = codexClient.created[1];

    expect(compactionCall?.options?.persistSession).toBe(false);
    expect(compactionCall?.config.model).toBe("gpt-5.4");
    expect(compactionCall?.config.thinkingOptionId).toBe("low");
    expect(compactionCall?.session.closed).toBe(true);

    expect(liveCall?.options?.persistSession).toBeUndefined();
    expect(switched.context.mode).toBe("compacted");
    expect(Array.isArray(switched.handoffPrompt)).toBe(true);
    const rendered = renderProviderPromptText(switched.handoffPrompt);
    expect(rendered).toContain("Compacted summary: auth race fixed in auth.ts [seq 2]");
    expect(rendered).toContain("/\u2060compact");
    expect(rendered).toContain(`Source thread: ${agent.id}`);
    expect(rendered).toContain("Now add unit tests for token refresh");
  });

  it("transfers short threads verbatim without calling the target model and escapes slash commands", async () => {
    const claudeClient = new SwitchFakeClient(
      "claude",
      (_config, _opts, idx) => new SwitchFakeSession({ id: `claude-${idx}`, provider: "claude" }),
    );
    const codexClient = new SwitchFakeClient(
      "codex",
      (_config, _opts, idx) => new SwitchFakeSession({ id: `codex-${idx}`, provider: "codex" }),
    );

    const { dir, manager, logger } = await setupHarness({
      claude: claudeClient,
      codex: codexClient,
    });

    const agent = await manager.createAgent({ provider: "claude", cwd: dir }, randomUUID(), {
      workspaceId: undefined,
    });
    await runAndWaitIdle(manager, agent.id, "Short prompt with /compact mention", logger);

    const switched = await manager.switchAgentProvider(agent.id, {
      toProvider: "codex",
      prompt: "Continue on Codex",
      messageId: randomUUID(),
    });

    expect(codexClient.created).toHaveLength(1);
    expect(switched.context.mode).toBe("verbatim");
    expect(Array.isArray(switched.handoffPrompt)).toBe(true);
    const rendered = renderProviderPromptText(switched.handoffPrompt);
    expect(rendered).toContain("/\u2060compact");
    expect(rendered).toContain("Continue on Codex");
  });

  it("preserves leading slash commands across retries and delivers deferred inline handoff on the next ordinary prompt", async () => {
    const claudeClient = new SwitchFakeClient(
      "claude",
      (_config, _opts, idx) => new SwitchFakeSession({ id: `claude-${idx}`, provider: "claude" }),
    );
    const codexClient = new SwitchFakeClient(
      "codex",
      (_config, _opts, idx) => new SwitchFakeSession({ id: `codex-${idx}`, provider: "codex" }),
    );

    const { dir, manager, logger } = await setupHarness({
      claude: claudeClient,
      codex: codexClient,
    });

    const agent = await manager.createAgent({ provider: "claude", cwd: dir }, randomUUID(), {
      workspaceId: undefined,
    });
    await runAndWaitIdle(manager, agent.id, "Earlier turn mentioning /compact", logger);

    await expect(
      manager.switchAgentProvider(agent.id, {
        toProvider: "codex",
        prompt: "/plan abc",
        messageId: randomUUID(),
        admitFirstTurn: async () => {
          throw new Error("transient pre-turn admission failure");
        },
      }),
    ).rejects.toThrow("transient pre-turn admission failure");

    await manager.switchAgentProvider(agent.id, {
      toProvider: "codex",
      prompt: "/plan abc",
      messageId: randomUUID(),
      admitFirstTurn: async (res, switchReservationToken) => {
        const dispatch = await startAgentRun(manager, agent.id, res.handoffPrompt, logger, {
          idleOnly: true,
          skipPluginReload: true,
          switchReservationToken,
          runOptions: { clientMessageId: randomUUID() },
        });
        if (dispatch.disposition === "turn_started") {
          await dispatch.started;
        }
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    const liveSession = codexClient.created.at(0)!.session;
    expect(liveSession.receivedPrompts).toHaveLength(1);
    expect(liveSession.receivedPrompts[0]?.prompt).toBe("/plan abc");

    await runAndWaitIdle(manager, agent.id, "Now continue with the task", logger);
    expect(liveSession.receivedPrompts).toHaveLength(2);
    const secondPrompt = liveSession.receivedPrompts.at(1)!.prompt;
    expect(Array.isArray(secondPrompt)).toBe(true);
    const renderedSecond = renderProviderPromptText(secondPrompt);
    expect(renderedSecond).toContain("/\u2060compact");
    expect(renderedSecond).toContain("Now continue with the task");
  });
});
