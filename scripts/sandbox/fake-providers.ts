import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { toolStreamFrames, toolStreamGate } from "./tool-stream.ts";
import {
  BUILTIN_PROVIDER_IDS,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentMode,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentPersistenceHandle,
  type AgentPromptInput,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentRuntimeInfo,
  type AgentSession,
  type AgentSessionConfig,
  type AgentSlashCommand,
  type AgentStreamEvent,
  type AgentTimelineItem,
  type ProviderCatalog,
} from "@ren/server/sandbox";
import type { ProviderFixtureMode } from "./types.ts";

const STANDARD_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: true,
  supportsMcpServers: false,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

const THINKING_OPTIONS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High", isDefault: true },
];

const PROVIDER_CATALOGS: Partial<Record<string, ProviderCatalog>> = {
  claude: {
    defaultModeId: "acceptEdits",
    modes: [
      {
        id: "plan",
        label: "Plan Mode",
        description: "Analyze without edits",
        colorTier: "planning",
        permissionTier: "planning",
      },
      {
        id: "default",
        label: "Always Ask",
        description: "Prompt before tools",
        colorTier: "safe",
        permissionTier: "safe",
      },
      {
        id: "acceptEdits",
        label: "Accept File Edits",
        description: "Auto-approve edits",
        colorTier: "moderate",
        permissionTier: "moderate",
      },
      {
        id: "bypassPermissions",
        label: "Bypass",
        description: "Skip prompts",
        colorTier: "dangerous",
        permissionTier: "dangerous",
        isUnattended: true,
      },
    ],
    models: [
      {
        provider: "claude",
        id: "claude-opus-4-6",
        label: "Claude Opus 4.6",
        isDefault: true,
        thinkingOptions: THINKING_OPTIONS,
        defaultThinkingOptionId: "high",
      },
      {
        provider: "claude",
        id: "claude-sonnet-4-6",
        label: "Claude Sonnet 4.6",
        thinkingOptions: THINKING_OPTIONS,
        defaultThinkingOptionId: "medium",
      },
    ],
  },
  codex: {
    defaultModeId: "auto",
    modes: [
      {
        id: "auto",
        label: "Default Permissions",
        description: "Edit files and run commands",
        colorTier: "moderate",
        permissionTier: "moderate",
      },
      {
        id: "full-access",
        label: "Full Access",
        description: "Skip approval prompts",
        colorTier: "dangerous",
        permissionTier: "dangerous",
        isUnattended: true,
      },
    ],
    models: [
      {
        provider: "codex",
        id: "gpt-5.4",
        label: "GPT-5.4",
        isDefault: true,
        thinkingOptions: THINKING_OPTIONS,
        defaultThinkingOptionId: "high",
      },
      {
        provider: "codex",
        id: "gpt-5.4-mini",
        label: "GPT-5.4 Mini",
        thinkingOptions: THINKING_OPTIONS,
        defaultThinkingOptionId: "low",
      },
    ],
  },
  opencode: {
    defaultModeId: "default",
    modes: [
      {
        id: "default",
        label: "Default",
        description: "Standard tool permissions",
        colorTier: "moderate",
        permissionTier: "moderate",
      },
    ],
    models: [
      {
        provider: "opencode",
        id: "opencode-default",
        label: "OpenCode Default",
        isDefault: true,
        thinkingOptions: THINKING_OPTIONS,
        defaultThinkingOptionId: "medium",
      },
    ],
  },
};

type SandboxDraftControls = Awaited<ReturnType<NonNullable<AgentClient["listControls"]>>>;

const CLAUDE_CONTROLS: SandboxDraftControls = {
  controls: [
    {
      type: "toggle",
      key: "fast_mode",
      label: "Fast mode",
      description: "Prioritize lower-latency responses",
      icon: "zap",
      defaultValue: false,
    },
  ],
  options: { fast_mode: false },
};

const SLASH_COMMANDS: AgentSlashCommand[] = [
  {
    name: "review",
    description: "Review staged and unstaged changes",
    argumentHint: "[path]",
    kind: "command",
  },
  {
    name: "plan",
    description: "Draft a step-by-step plan before editing",
    argumentHint: "<goal>",
    kind: "command",
  },
  {
    name: "tests",
    description: "Run targeted unit and integration tests",
    argumentHint: "[filter]",
    kind: "skill",
  },
];

type WithoutProvider<T> = T extends unknown ? Omit<T, "provider"> : never;
type ProviderlessEvent = WithoutProvider<AgentStreamEvent>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function promptToText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") return prompt;
  if (Array.isArray(prompt)) {
    return prompt
      .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return JSON.stringify(prompt);
}

class SandboxAgentSession implements AgentSession {
  readonly capabilities: AgentCapabilityFlags = STANDARD_CAPABILITIES;
  readonly provider: string;
  readonly id: string;
  private modeId: string | null;
  private model: string | null;
  private thinkingOptionId: string | null;
  private readonly scenarioTag: string | null;
  private scenarioConsumed = false;
  private readonly modes: AgentMode[];
  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private readonly history: AgentStreamEvent[] = [];
  private activeTurnId: string | null = null;
  private turnCounter = 0;
  private interruptGate = createDeferred<void>();
  private pendingPermissions: AgentPermissionRequest[] = [];
  private permissionGate: Deferred<AgentPermissionResponse> | null = null;
  private closed = false;

  constructor(provider: string, config: AgentSessionConfig, sessionId?: string) {
    const catalog = PROVIDER_CATALOGS[provider];
    if (!catalog) throw new Error(`Unknown sandbox provider: ${provider}`);
    this.provider = provider;
    this.id = sessionId ?? randomUUID();
    this.modes = catalog.modes;
    this.modeId = config.modeId ?? catalog.defaultModeId ?? catalog.modes.at(0)?.id ?? null;
    this.model = config.model ?? catalog.models.at(0)?.id ?? null;
    this.thinkingOptionId = config.thinkingOptionId ?? "high";
    this.scenarioTag = config.systemPrompt?.startsWith("sandbox:")
      ? config.systemPrompt.slice("sandbox:".length)
      : null;
  }

  private emit(event: ProviderlessEvent): void {
    const tagged = {
      ...event,
      provider: this.provider,
      ...(this.activeTurnId ? { turnId: this.activeTurnId } : {}),
    } as AgentStreamEvent;
    this.history.push(tagged);
    for (const cb of this.subscribers) {
      try {
        cb(tagged);
      } catch {
        continue;
      }
    }
  }

  private item(item: AgentTimelineItem): void {
    this.emit({ type: "timeline", item });
  }

  private cancelled(reason = "interrupted"): void {
    this.emit({ type: "turn_canceled", reason });
  }

  private async waitOrInterrupt(ms: number): Promise<boolean> {
    let resolveSleep!: (value: boolean) => void;
    const sleep = new Promise<boolean>((resolve) => {
      resolveSleep = resolve;
    });
    const timer = setTimeout(() => resolveSleep(false), ms);
    const interrupted = this.interruptGate.promise.then(() => true);
    const result = await Promise.race([sleep, interrupted]);
    clearTimeout(timer);
    return result || this.closed;
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    for (const event of this.history) {
      yield event;
    }
  }

  async run(prompt: AgentPromptInput, _options?: AgentRunOptions): Promise<AgentRunResult> {
    const text = `Sandbox reply (${this.provider}): ${promptToText(prompt).slice(0, 120)}`;
    return {
      sessionId: this.id,
      finalText: text,
      timeline: [{ type: "assistant_message", text }],
      usage: { inputTokens: 24, outputTokens: 18 },
    };
  }

  async startTurn(prompt: AgentPromptInput): Promise<{ turnId: string }> {
    if (this.activeTurnId) {
      throw new Error("A foreground turn is already active");
    }
    const turnId = `sandbox-turn-${++this.turnCounter}`;
    this.activeTurnId = turnId;
    this.interruptGate = createDeferred<void>();
    void this.runTurn(promptToText(prompt));
    return { turnId };
  }

  private async runTurn(text: string): Promise<void> {
    try {
      this.emit({ type: "thread_started", sessionId: this.id });
      this.emit({ type: "turn_started" });

      const scenario = !this.scenarioConsumed ? this.scenarioTag : null;
      this.scenarioConsumed = true;

      const streamId = /\btool stream stability ([a-z-]+)\b/.exec(text)?.[1];
      if (streamId && process.env.REN_STATE_DIR) {
        await this.runToolStream(streamId, process.env.REN_STATE_DIR);
        return;
      }
      if (scenario === "streaming" || /\bstart streaming\b/i.test(text)) {
        await this.runStreamingScenario();
        return;
      }
      if (
        scenario === "swarm-permission" ||
        scenario === "permission" ||
        /\bask permission\b/i.test(text)
      ) {
        await this.runPermissionScenario(scenario === "swarm-permission");
        return;
      }
      if (scenario === "subagent") {
        await this.runSubagentScenario();
        return;
      }
      if (scenario === "swarm-work" || scenario === "queued" || /\bhold queue turn\b/i.test(text)) {
        await this.runQueuedHoldScenario();
        return;
      }
      if (scenario === "workflow" || /\bsettle workflow findings\b/i.test(text)) {
        await this.runWorkflowFollowUpScenario();
        return;
      }
      if (scenario === "error" || /\btrigger error\b/i.test(text)) {
        await this.waitOrInterrupt(30);
        this.emit({
          type: "turn_failed",
          error:
            "Sandbox provider error: upstream rate limit exceeded (HTTP 429). Retry or switch model.",
          code: "rate_limit",
        });
        return;
      }

      this.item({
        type: "reasoning",
        text: "Checking repository context and preparing deterministic response.",
      });
      if (await this.waitOrInterrupt(40)) {
        this.cancelled();
        return;
      }
      this.item({
        type: "assistant_message",
        messageId: randomUUID(),
        text: `Acknowledged in sandbox (${this.provider} · ${this.model ?? "default"}): ${text.trim() || "(empty prompt)"}`,
      });
      this.emit({
        type: "turn_completed",
        usage: { inputTokens: 42, outputTokens: 28 },
      });
    } finally {
      this.activeTurnId = null;
      this.pendingPermissions = [];
      this.permissionGate = null;
    }
  }

  private async runToolStream(id: string, stateDir: string): Promise<void> {
    for (const [frame, items] of Object.entries(toolStreamFrames(id))) {
      if (frame !== "single") {
        const gate = toolStreamGate(stateDir, id, frame);
        const deadline = Date.now() + 30_000;
        while (!existsSync(gate)) {
          if (Date.now() >= deadline || (await this.waitOrInterrupt(25))) {
            this.cancelled();
            return;
          }
        }
      }
      for (const item of items) this.item(item);
    }
    this.emit({ type: "turn_completed" });
  }

  private async runStreamingScenario(): Promise<void> {
    const callId = randomUUID();
    this.item({
      type: "reasoning",
      text: "Profiling timeline scroll anchoring during token bursts across 120 Hz frames.",
    });
    this.item({
      type: "tool_call",
      callId,
      name: "Read",
      status: "completed",
      detail: { type: "read", filePath: "src/stream/coalescer.ts" },
      error: null,
    });
    const chunks = [
      "Streaming live benchmark notes from `src/stream/coalescer.ts`.\n\n",
      "### Coalescer findings\n\n",
      "- **Bucket reuse:** avoids cloning the frame array on every incoming delta.\n",
      "- **Scroll anchor:** keeps reading offset locked while new chunks append below.\n",
      "- **Markdown parser:** keeps open fenced blocks out of the LRU until closed.\n\n",
      "```ts\nexport function flushFrame(buckets: Map<string, string[]>): number {\n",
      "  let emitted = 0;\n  for (const parts of buckets.values()) emitted += parts.length;\n",
      "  buckets.clear();\n  return emitted;\n}\n```\n\n",
      "### Frame budget breakdown\n\n",
      "1. **Input coalescing:** merges consecutive assistant text deltas inside one animation frame so layout recalculates once per 8.3 ms budget.\n",
      "2. **Anchor pinning:** records the nearest visible block offset above the fold whenever the reader scrolls away from the live tail.\n",
      "3. **Turn settle:** reconciles trailing status rows and working slots without snapping a detached reader back to the bottom.\n\n",
      "```ts\nexport interface FrameSample {\n",
      "  readonly frame: number;\n",
      "  readonly commitMs: number;\n",
      "  readonly anchorDriftPx: number;\n",
      "}\n\n",
      "export function withinBudget(sample: FrameSample): boolean {\n",
      "  return sample.commitMs <= 8.3 && Math.abs(sample.anchorDriftPx) <= 1;\n",
      "}\n```\n\n",
      "### Verification checklist\n\n",
      "- Checked desktop 1440x900 viewport with sidebar open and long code fences rendered.\n",
      "- Checked mobile 390x844 viewport with touch momentum scrolling and safe-area clearance.\n",
      "- Checked rapid turn completion handoff into idle state with zero layout jump.\n\n",
      "Continuing live frame sampling while the turn stays active… ",
    ];
    for (const chunk of chunks) {
      this.item({ type: "assistant_message", text: chunk });
      if (await this.waitOrInterrupt(35)) {
        this.cancelled();
        return;
      }
    }
    for (let tick = 1; tick <= 60; tick += 1) {
      if (await this.waitOrInterrupt(800)) {
        this.cancelled();
        return;
      }
      this.item({ type: "assistant_message", text: `[sample ${tick}: 6.${tick % 9} ms] ` });
    }
    this.emit({ type: "turn_completed", usage: { inputTokens: 120, outputTokens: 240 } });
  }

  private async runPermissionScenario(swarm: boolean): Promise<void> {
    const callId = randomUUID();
    const command = swarm
      ? "pnpm run qa:webkit"
      : "git push --force-with-lease origin feat/stream-cache";
    this.item({
      type: "tool_call",
      callId,
      name: "Bash",
      status: "running",
      detail: { type: "shell", command },
      error: null,
    });
    const request: AgentPermissionRequest = {
      id: randomUUID(),
      provider: this.provider,
      name: "Bash",
      kind: "tool",
      title: "Run shell command",
      description: swarm
        ? "Check the stream cache in WebKit."
        : "Push rebased feature branch with lease protection.",
      input: { command },
      detail: { type: "shell", command },
    };
    this.pendingPermissions = [request];
    this.permissionGate = createDeferred<AgentPermissionResponse>();
    this.emit({ type: "permission_requested", request });

    const response = await Promise.race([
      this.permissionGate.promise,
      this.interruptGate.promise.then(
        () =>
          ({
            behavior: "deny",
            interrupt: true,
            message: "Interrupted",
          }) satisfies AgentPermissionResponse,
      ),
    ]);
    this.pendingPermissions = [];
    this.permissionGate = null;
    this.emit({
      type: "permission_resolved",
      requestId: request.id,
      resolution: response,
    });

    if (response.behavior === "deny") {
      this.item({
        type: "tool_call",
        callId,
        name: "Bash",
        status: "canceled",
        detail: { type: "shell", command },
        error: null,
      });
      this.cancelled("permission denied");
      return;
    }

    this.item({
      type: "tool_call",
      callId,
      name: "Bash",
      status: "completed",
      detail: {
        type: "shell",
        command,
        output: swarm
          ? "WebKit checks passed."
          : "To https://github.com/acme/horizon.git\n   a1b2c3d..e4f5g6h feat/stream-cache -> feat/stream-cache\n",
        exitCode: 0,
      },
      error: null,
    });
    this.item({
      type: "assistant_message",
      messageId: randomUUID(),
      text: swarm ? "The WebKit checks passed." : "Permission approved and branch pushed cleanly.",
    });
    this.emit({ type: "turn_completed", usage: { inputTokens: 64, outputTokens: 24 } });
  }

  private async runSubagentScenario(): Promise<void> {
    const callId = randomUUID();
    const stressCallId = randomUUID();
    const fallbackCallId = randomUUID();
    this.item({
      type: "tool_call",
      callId,
      name: "Task",
      status: "running",
      detail: {
        type: "sub_agent",
        subAgentType: "Explore",
        description: "Audit scroll anchoring edge cases",
        log: "Inspecting src/stream/coalescer.ts and test coverage…",
      },
      error: null,
    });
    this.item({
      type: "tool_call",
      callId: stressCallId,
      name: "Task",
      status: "running",
      detail: {
        type: "sub_agent",
        subAgentType: "Explore",
        description:
          "Audit scroll anchoring edge cases across every timeline surface and nested virtualization boundary",
        log: "",
      },
      error: null,
    });
    this.item({
      type: "tool_call",
      callId: fallbackCallId,
      name: "Task",
      status: "running",
      detail: {
        type: "sub_agent",
        subAgentType: "Explore",
        description: "Check fallback without model",
        log: "",
      },
      error: null,
    });
    this.emit({
      type: "provider_subagent",
      event: {
        type: "upsert",
        id: "sub-audit-1",
        toolCallId: callId,
        title: "Explore",
        description: "Audit scroll anchoring edge cases",
        model: "claude-sonnet-4-6",
        subtitle: "Explore · High · 16.5k tokens",
        status: "running",
      },
    });
    this.emit({
      type: "provider_subagent",
      event: {
        type: "timeline",
        id: "sub-audit-1",
        item: {
          type: "user_message",
          text: "Audit scroll anchoring edge cases in the timeline scroller.",
        },
      },
    });
    this.emit({
      type: "provider_subagent",
      event: {
        type: "timeline",
        id: "sub-audit-1",
        item: {
          type: "assistant_message",
          text: "Inspecting `src/lib/motion/scrollAnchor.ts` and verifying bottom-stick retention across layout shifts.",
        },
      },
    });
    this.emit({
      type: "provider_subagent",
      event: {
        type: "upsert",
        id: "sub-stress-2",
        toolCallId: stressCallId,
        title: "Explore",
        description:
          "Audit scroll anchoring edge cases across every timeline surface and nested virtualization boundary",
        model: "anthropic/claude-opus-4-6-extended-context-preview",
        subtitle: "Explore · Extra High · 142.8k tokens · nested-worktree-check",
        status: "running",
      },
    });
    this.emit({
      type: "provider_subagent",
      event: {
        type: "timeline",
        id: "sub-stress-2",
        item: {
          type: "assistant_message",
          text: "Verifying truncation and overflow resilience with long model IDs and subtitles.",
        },
      },
    });
    this.emit({
      type: "provider_subagent",
      event: {
        type: "upsert",
        id: "sub-fallback-3",
        toolCallId: fallbackCallId,
        title: "Explore",
        description: "Check fallback without model",
        subtitle: "Explore",
        status: "running",
      },
    });
    this.emit({
      type: "provider_subagent",
      event: {
        type: "timeline",
        id: "sub-fallback-3",
        item: {
          type: "assistant_message",
          text: "Running without a reported model to verify graceful fallback.",
        },
      },
    });
    this.emit({
      type: "background_work",
      items: [
        {
          id: "bg-audit-1",
          kind: "subagent",
          description: "Audit scroll anchoring edge cases",
          canStop: true,
        },
      ],
    });
    this.item({
      type: "assistant_message",
      messageId: randomUUID(),
      text: "Spawned Explore subagents to audit scroll anchoring while this thread stays ready for updates.",
    });
    if (await this.waitOrInterrupt(120_000)) {
      this.emit({ type: "background_work", items: [] });
      this.cancelled();
      return;
    }
    this.emit({ type: "background_work", items: [] });
    this.emit({ type: "turn_completed", usage: { inputTokens: 50, outputTokens: 30 } });
  }

  private async runQueuedHoldScenario(): Promise<void> {
    const callId = randomUUID();
    this.item({
      type: "tool_call",
      callId,
      name: "Bash",
      status: "running",
      detail: { type: "shell", command: "pnpm vitest run --reporter=verbose" },
      error: null,
    });
    this.item({
      type: "assistant_message",
      text: "Running the full regression suite before picking up queued follow-ups…",
    });
    if (await this.waitOrInterrupt(120_000)) {
      this.cancelled();
      return;
    }
    this.emit({ type: "turn_completed", usage: { inputTokens: 40, outputTokens: 20 } });
  }

  private async runWorkflowFollowUpScenario(): Promise<void> {
    const callId = randomUUID();
    this.item({
      type: "tool_call",
      callId,
      name: "Read",
      status: "completed",
      detail: { type: "read", filePath: "src/components/topBar/TopBar.tsx" },
      error: null,
    });
    this.item({
      type: "reasoning",
      text: "Checking the Back button insertion inside the start wrapper and the 820px title grid track width during sidebar glides.",
    });
    if (await this.waitOrInterrupt(120_000)) {
      this.cancelled();
      return;
    }
    this.item({
      type: "assistant_message",
      messageId: randomUUID(),
      text: "Settled both P2 findings by stabilizing the Back slot during collapse and constraining the title grid track.",
    });
    this.emit({ type: "turn_completed", usage: { inputTokens: 84, outputTokens: 32 } });
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    return {
      provider: this.provider,
      sessionId: this.id,
      model: this.model,
      thinkingOptionId: this.thinkingOptionId,
      modeId: this.modeId,
    };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return this.modes;
  }

  async getCurrentMode(): Promise<string | null> {
    return this.modeId;
  }

  async setMode(modeId: string): Promise<void> {
    this.modeId = modeId;
    this.emit({
      type: "mode_changed",
      currentModeId: this.modeId,
      availableModes: this.modes,
    });
  }

  async setModel(modelId: string | null): Promise<void> {
    this.model = modelId;
    this.emit({
      type: "model_changed",
      runtimeInfo: await this.getRuntimeInfo(),
    });
  }

  async setThinkingOption(thinkingOptionId: string | null): Promise<void> {
    this.thinkingOptionId = thinkingOptionId;
    this.emit({
      type: "thinking_option_changed",
      thinkingOptionId,
    });
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [...this.pendingPermissions];
  }

  async respondToPermission(requestId: string, response: AgentPermissionResponse): Promise<void> {
    if (!this.pendingPermissions.some((req) => req.id === requestId)) return;
    this.permissionGate?.resolve(response);
  }

  describePersistence(): AgentPersistenceHandle | null {
    return { provider: this.provider, sessionId: this.id };
  }

  async interrupt(): Promise<void> {
    this.interruptGate.resolve();
  }

  async listCommands(): Promise<AgentSlashCommand[]> {
    return SLASH_COMMANDS;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.interruptGate.resolve();
    this.subscribers.clear();
  }
}

function createUnavailableClient(provider: string): AgentClient {
  return {
    provider,
    capabilities: STANDARD_CAPABILITIES,
    catalogRefresh: "on_demand",
    async createSession(): Promise<AgentSession> {
      throw new Error(`Provider ${provider} is unavailable in this sandbox preset`);
    },
    async resumeSession(): Promise<AgentSession> {
      throw new Error(`Provider ${provider} is unavailable in this sandbox preset`);
    },
    installation: {
      async inspect() {
        return { status: "not_installed" as const };
      },
    },
    async fetchCatalog(): Promise<ProviderCatalog> {
      return { models: [], modes: [] };
    },
    async isAvailable(): Promise<boolean> {
      return false;
    },
    async checkAvailability() {
      return { status: "unavailable" as const };
    },
  };
}

function createAvailableClient(provider: string): AgentClient {
  return {
    provider,
    capabilities: STANDARD_CAPABILITIES,
    catalogRefresh: "on_demand",
    async createSession(config: AgentSessionConfig): Promise<AgentSession> {
      return new SandboxAgentSession(provider, config);
    },
    async resumeSession(
      handle: AgentPersistenceHandle,
      overrides?: Partial<AgentSessionConfig>,
    ): Promise<AgentSession> {
      return new SandboxAgentSession(
        provider,
        { provider, cwd: overrides?.cwd ?? process.cwd(), ...overrides },
        handle.sessionId,
      );
    },
    installation: {
      async inspect() {
        return { status: "installed" as const, version: "1.0.0" };
      },
    },
    async fetchCatalog(): Promise<ProviderCatalog> {
      const catalog = PROVIDER_CATALOGS[provider];
      if (!catalog) throw new Error(`Unknown sandbox provider: ${provider}`);
      return catalog;
    },
    async listCommands(): Promise<AgentSlashCommand[]> {
      return SLASH_COMMANDS;
    },
    ...(provider === "claude"
      ? {
          async listControls(): Promise<SandboxDraftControls> {
            return CLAUDE_CONTROLS;
          },
        }
      : {}),
    async isAvailable(): Promise<boolean> {
      return true;
    },
    async checkAvailability() {
      return { status: "available" as const };
    },
  };
}

export function installedProvidersForMode(mode: ProviderFixtureMode): readonly string[] {
  if (mode === "empty") return [];
  if (mode === "single") return ["claude"];
  return ["claude", "codex", "opencode"];
}

export function createSandboxAgentClients(mode: ProviderFixtureMode): Record<string, AgentClient> {
  const installed = new Set(installedProvidersForMode(mode));
  const clients: Record<string, AgentClient> = {};
  for (const provider of BUILTIN_PROVIDER_IDS) {
    clients[provider] = installed.has(provider)
      ? createAvailableClient(provider)
      : createUnavailableClient(provider);
  }
  return clients;
}
