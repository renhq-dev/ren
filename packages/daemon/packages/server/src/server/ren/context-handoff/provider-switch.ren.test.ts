import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { AgentManager } from "../../agent/agent-manager.js";
import { TestAgentStorage as AgentStorage } from "../../test-utils/agent-storage.js";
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
import { pruneExpiredHandoffBundles } from "./bundle-files.js";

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
  listCommandsCalls = 0;
  closed = false;
  private listeners = new Set<(event: AgentStreamEvent) => void>();
  private turnCount = 0;

  private readonly params: {
    id: string;
    provider: AgentProvider;
    model?: string | null;
    commands?: Array<{ name: string; description: string; argumentHint: string }>;
    onListCommands?: () => Promise<void>;
  };

  constructor(params: {
    id: string;
    provider: AgentProvider;
    model?: string | null;
    commands?: Array<{ name: string; description: string; argumentHint: string }>;
    onListCommands?: () => Promise<void>;
  }) {
    this.params = params;
    this.id = params.id;
    this.provider = params.provider;
  }

  async listCommands() {
    this.listCommandsCalls += 1;
    if (this.params.onListCommands) {
      await this.params.onListCommands();
    }
    return this.params.commands ?? [];
  }

  subscribe(listener: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async run(prompt: AgentPromptInput): Promise<AgentRunResult> {
    this.receivedPrompts.push({ prompt });
    return { sessionId: this.id, finalText: "ok", timeline: [] };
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
  readonly capabilities: AgentClient["capabilities"];
  readonly created: Array<{
    session: SwitchFakeSession;
    config: AgentSessionConfig;
    options?: AgentCreateSessionOptions;
  }> = [];
  listCommandsCalls = 0;

  readonly provider: AgentProvider;
  private readonly factory: (
    config: AgentSessionConfig,
    options?: AgentCreateSessionOptions,
    index?: number,
  ) => SwitchFakeSession;
  private readonly opts:
    | {
        readonly commands?: Array<{ name: string; description: string; argumentHint: string }>;
        readonly capabilities?: Partial<AgentClient["capabilities"]>;
        readonly defaultOptions?: Record<string, unknown>;
        readonly onListCommands?: () => Promise<void>;
      }
    | undefined;

  constructor(
    provider: AgentProvider,
    factory: (
      config: AgentSessionConfig,
      options?: AgentCreateSessionOptions,
      index?: number,
    ) => SwitchFakeSession,
    opts?: {
      readonly commands?: Array<{ name: string; description: string; argumentHint: string }>;
      readonly capabilities?: Partial<AgentClient["capabilities"]>;
      readonly defaultOptions?: Record<string, unknown>;
      readonly onListCommands?: () => Promise<void>;
    },
  ) {
    this.provider = provider;
    this.factory = factory;
    this.opts = opts;
    this.capabilities = { ...BASE_CAPABILITIES, ...opts?.capabilities };
  }

  effectiveOptions(own: Record<string, unknown> | undefined) {
    return { ...this.opts?.defaultOptions, ...own };
  }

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

  async listCommands() {
    this.listCommandsCalls += 1;
    if (this.opts?.onListCommands) {
      await this.opts.onListCommands();
    }
    return this.opts?.commands ?? [];
  }
}

async function setupHarness(
  clients: { claude: SwitchFakeClient; codex: SwitchFakeClient },
  options?: { readonly withHandoffsDir?: boolean },
) {
  const dir = mkdtempSync(join(tmpdir(), "ren-handoff-switch-"));
  const handoffsDir = options?.withHandoffsDir ? join(dir, "handoffs") : undefined;
  onTestFinished(() => {
    if (handoffsDir) {
      pruneExpiredHandoffBundles(handoffsDir, { maxAgeMs: -1 });
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const logger = createTestLogger();
  const storage = new AgentStorage(join(dir, "agents.json"), logger);
  const timelineDb = openTestTimelineDatabase(join(dir, "timeline.sqlite"));
  const timeline = createStoredAgentTimeline(timelineDb);
  const definitions = buildProviderRegistry(logger);
  const manager = new AgentManager({
    logger,
    registry: storage,
    ...(handoffsDir ? { handoffsDir } : {}),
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
  return { dir, handoffsDir, manager, logger };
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

describe("AgentManager provider switch with file-backed uniform handoffs", () => {
  it("delivers deterministic masked handoff with read-only bundle, merges Claude additionalDirectories, and reuses the bundle on first send", async () => {
    const claudeClient = new SwitchFakeClient(
      "claude",
      (config, _opts, idx) =>
        new SwitchFakeSession({
          id: `claude-${idx}`,
          provider: "claude",
          ...(config.model !== undefined ? { model: config.model } : {}),
        }),
      { defaultOptions: { additionalDirectories: ["/existing/shared-docs"] } },
    );
    const codexClient = new SwitchFakeClient(
      "codex",
      (config, _options, idx) =>
        new SwitchFakeSession({
          id: `codex-${idx}`,
          provider: "codex",
          ...(config.model !== undefined ? { model: config.model } : {}),
        }),
    );

    const { dir, handoffsDir, manager, logger } = await setupHarness(
      { claude: claudeClient, codex: codexClient },
      { withHandoffsDir: true },
    );

    const agent = await manager.createAgent(
      { provider: "codex", cwd: dir, model: "gpt-5.4" },
      randomUUID(),
      { workspaceId: undefined },
    );

    const bigText = "Detailed discussion about token refresh race and /compact command. ".repeat(
      1_400,
    );
    await runAndWaitIdle(manager, agent.id, bigText, logger);

    await manager.switchAgentProvider(agent.id, {
      toProvider: "claude",
      model: "claude-opus-4-6",
    });
    const bundlesAfterFirstAttempt = readdirSync(handoffsDir!);
    expect(bundlesAfterFirstAttempt).toHaveLength(1);
    const session = claudeClient.created.at(0)!.session;
    expect(session.receivedPrompts).toHaveLength(0);
    await runAndWaitIdle(manager, agent.id, "Now add unit tests for token refresh", logger);
    const handoffPrompt = session.receivedPrompts.at(0)!.prompt;

    expect(claudeClient.created).toHaveLength(1);
    expect(readdirSync(handoffsDir!)).toEqual(bundlesAfterFirstAttempt);

    const liveCall = claudeClient.created.at(0);
    expect(liveCall?.config.providerOptions?.additionalDirectories).toEqual([
      "/existing/shared-docs",
      handoffsDir,
    ]);
    expect(
      manager.getAgent(agent.id)?.config.providerOptions?.additionalDirectories,
    ).toBeUndefined();

    expect(Array.isArray(handoffPrompt)).toBe(true);
    const firstBundleName = bundlesAfterFirstAttempt.at(0) ?? "";
    const rendered = renderProviderPromptText(handoffPrompt);
    expect(rendered).toContain("Full earlier context (read-only files):");
    expect(rendered).toContain(join(handoffsDir!, firstBundleName, "conversation.md"));
    expect(rendered).toContain("/\u2060compact");
    expect(rendered).toContain(`Source thread: ${agent.id}`);
    expect(rendered).toContain("Now add unit tests for token refresh");

    const convDisk = readFileSync(join(handoffsDir!, firstBundleName, "conversation.md"), "utf8");
    expect(convDisk).toContain("Detailed discussion about token refresh race");

    await manager.deleteAgentState(agent.id);
    expect(existsSync(join(handoffsDir!, firstBundleName))).toBe(false);
  });

  it("transfers short clean threads verbatim without creating bundle files", async () => {
    const claudeClient = new SwitchFakeClient(
      "claude",
      (_config, _opts, idx) => new SwitchFakeSession({ id: `claude-${idx}`, provider: "claude" }),
    );
    const codexClient = new SwitchFakeClient(
      "codex",
      (_config, _opts, idx) => new SwitchFakeSession({ id: `codex-${idx}`, provider: "codex" }),
    );

    const { dir, handoffsDir, manager, logger } = await setupHarness(
      { claude: claudeClient, codex: codexClient },
      { withHandoffsDir: true },
    );

    const agent = await manager.createAgent({ provider: "claude", cwd: dir }, randomUUID(), {
      workspaceId: undefined,
    });
    await runAndWaitIdle(manager, agent.id, "Short prompt with /compact mention", logger);

    await manager.switchAgentProvider(agent.id, { toProvider: "codex" });
    await runAndWaitIdle(manager, agent.id, "Continue on Codex", logger);
    const handoffPrompt = codexClient.created.at(0)!.session.receivedPrompts.at(0)!.prompt;

    expect(codexClient.created).toHaveLength(1);
    expect(existsSync(handoffsDir!) ? readdirSync(handoffsDir!) : []).toHaveLength(0);
    const rendered = renderProviderPromptText(handoffPrompt);
    expect(rendered).toContain("/\u2060compact");
    expect(rendered).toContain("Continue on Codex");
  });

  it("defers on slash and session-only commands, delivers on ordinary turn, skips discovery on follow-ups, and aborts when Stop settles during deferred prep", async () => {
    let releaseLookup!: () => void;
    let lookupStarted!: () => void;
    let gateLookup = false;
    const lookupStartedPromise = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });

    const claudeClient = new SwitchFakeClient(
      "claude",
      (_config, _opts, idx) =>
        new SwitchFakeSession({
          id: `claude-${idx}`,
          provider: "claude",
          commands: [{ name: "/tmp", description: "Session command", argumentHint: "" }],
          onListCommands: async () => {
            if (!gateLookup) return;
            lookupStarted();
            await new Promise<void>((resolve) => {
              releaseLookup = resolve;
            });
          },
        }),
    );
    const codexClient = new SwitchFakeClient(
      "codex",
      (_config, _opts, idx) => new SwitchFakeSession({ id: `codex-${idx}`, provider: "codex" }),
    );

    const { dir, handoffsDir, manager, logger } = await setupHarness(
      { claude: claudeClient, codex: codexClient },
      { withHandoffsDir: true },
    );

    const agent = await manager.createAgent({ provider: "codex", cwd: dir }, randomUUID(), {
      workspaceId: undefined,
    });
    await runAndWaitIdle(manager, agent.id, "Long history ".repeat(2_800), logger);

    await manager.switchAgentProvider(agent.id, { toProvider: "claude" });
    await runAndWaitIdle(manager, agent.id, "/tmp arg", logger);
    const handoffPrompt = claudeClient.created.at(0)!.session.receivedPrompts.at(0)!.prompt;
    await expect.poll(() => manager.hasInFlightRun(agent.id)).toBe(false);

    expect(handoffPrompt).toBe("/tmp arg");
    const liveSession = claudeClient.created.at(0)!.session;
    expect(liveSession.receivedPrompts).toHaveLength(1);

    gateLookup = true;
    const canceledRun = startAgentRun(manager, agent.id, "/tmp second", logger, {
      runOptions: { clientMessageId: randomUUID() },
    });
    await lookupStartedPromise;
    const cancelResult = await manager.cancelAgentRun(agent.id);
    expect(cancelResult.status).toBe("settled");
    releaseLookup();
    const dispatch = await canceledRun;
    if (dispatch.disposition !== "turn_started") throw new Error(dispatch.disposition);
    await expect(dispatch.started).rejects.toThrow(/cancel/i);
    expect(manager.hasInFlightRun(agent.id)).toBe(false);
    expect(liveSession.receivedPrompts).toHaveLength(1);

    gateLookup = false;
    await runAndWaitIdle(manager, agent.id, "/Users/dev/file.ts inspect this", logger);
    expect(liveSession.receivedPrompts).toHaveLength(2);
    expect(Array.isArray(liveSession.receivedPrompts.at(1)?.prompt)).toBe(true);
    expect(renderProviderPromptText(liveSession.receivedPrompts.at(1)!.prompt)).toContain(
      handoffsDir!,
    );

    const clientCmdsBefore = claudeClient.listCommandsCalls;
    const sessionCmdsBefore = liveSession.listCommandsCalls;
    await runAndWaitIdle(manager, agent.id, "Ordinary follow-up one", logger);
    await runAndWaitIdle(manager, agent.id, "Ordinary follow-up two", logger);
    expect(claudeClient.listCommandsCalls).toBe(clientCmdsBefore);
    expect(liveSession.listCommandsCalls).toBe(sessionCmdsBefore);
  });

  it("leaves malformed Claude additionalDirectories untouched for provider schema validation", async () => {
    const claudeClient = new SwitchFakeClient(
      "claude",
      (_config, _options, idx) =>
        new SwitchFakeSession({ id: `claude-${idx}`, provider: "claude" }),
    );
    const codexClient = new SwitchFakeClient(
      "codex",
      (_config, _options, idx) => new SwitchFakeSession({ id: `codex-${idx}`, provider: "codex" }),
    );

    const { dir, manager } = await setupHarness(
      { claude: claudeClient, codex: codexClient },
      { withHandoffsDir: true },
    );

    await manager.createAgent(
      {
        provider: "claude",
        cwd: dir,
        providerOptions: { additionalDirectories: "/not/an/array" },
      },
      randomUUID(),
      { workspaceId: undefined },
    );
    await manager.createAgent(
      {
        provider: "claude",
        cwd: dir,
        providerOptions: { additionalDirectories: ["/ok", 123] },
      },
      randomUUID(),
      { workspaceId: undefined },
    );

    expect(claudeClient.created.at(0)?.config.providerOptions?.additionalDirectories).toBe(
      "/not/an/array",
    );
    expect(claudeClient.created.at(1)?.config.providerOptions?.additionalDirectories).toEqual([
      "/ok",
      123,
    ]);
  });

  it("defers Unicode custom slash commands advertised by the target provider as strings", async () => {
    const claudeClient = new SwitchFakeClient(
      "claude",
      (_config, _options, idx) =>
        new SwitchFakeSession({ id: `claude-${idx}`, provider: "claude" }),
    );
    const codexClient = new SwitchFakeClient(
      "codex",
      (_config, _options, idx) => new SwitchFakeSession({ id: `codex-${idx}`, provider: "codex" }),
      { commands: [{ name: "/prompts:レビュー", description: "Review prompt", argumentHint: "" }] },
    );

    const { dir, manager, logger } = await setupHarness(
      { claude: claudeClient, codex: codexClient },
      { withHandoffsDir: true },
    );
    const agent = await manager.createAgent({ provider: "claude", cwd: dir }, randomUUID(), {
      workspaceId: undefined,
    });
    await runAndWaitIdle(manager, agent.id, "Initial context", logger);

    await manager.switchAgentProvider(agent.id, { toProvider: "codex" });
    await runAndWaitIdle(manager, agent.id, "/prompts:レビュー src/app.ts", logger);
    const handoffPrompt = codexClient.created.at(0)!.session.receivedPrompts.at(0)!.prompt;
    expect(handoffPrompt).toBe("/prompts:レビュー src/app.ts");
  });

  it("includes an overlapping tool result that arrived after a failed switch", async () => {
    let failCount = 0;
    const claudeClient = new SwitchFakeClient(
      "claude",
      (_config, _options, idx) =>
        new SwitchFakeSession({ id: `claude-${idx}`, provider: "claude" }),
    );
    const codexClient = new SwitchFakeClient("codex", (_config, _options, idx) => {
      failCount += 1;
      if (failCount === 1) throw new Error("transient launch failure");
      return new SwitchFakeSession({ id: `codex-${idx}`, provider: "codex" });
    });

    const { dir, manager, logger } = await setupHarness(
      { claude: claudeClient, codex: codexClient },
      { withHandoffsDir: true },
    );
    const agent = await manager.createAgent({ provider: "claude", cwd: dir }, randomUUID(), {
      workspaceId: undefined,
    });
    await manager.appendTimelineItem(agent.id, { type: "user_message", text: "Start work" });
    await manager.appendTimelineItem(agent.id, {
      type: "tool_call",
      callId: "overlap-call",
      name: "shell",
      status: "running",
      error: null,
      detail: { type: "shell", command: "pnpm check" },
    });
    await manager.appendTimelineItem(agent.id, { type: "user_message", text: "Mid steer" });

    await expect(
      manager.switchAgentProvider(agent.id, {
        toProvider: "codex",
      }),
    ).rejects.toThrow("transient launch failure");

    await manager.appendTimelineItem(agent.id, {
      type: "tool_call",
      callId: "overlap-call",
      name: "shell",
      status: "completed",
      error: null,
      detail: {
        type: "shell",
        command: "pnpm check",
        output: "OVERLAP_RESULT_COMPLETE_991",
        exitCode: 0,
      },
    });

    await manager.switchAgentProvider(agent.id, { toProvider: "codex" });
    await runAndWaitIdle(manager, agent.id, "Continue", logger);
    const handoffPrompt = codexClient.created.at(0)!.session.receivedPrompts.at(0)!.prompt;
    expect(renderProviderPromptText(handoffPrompt)).toContain("OVERLAP_RESULT_COMPLETE_991");
  });
});
