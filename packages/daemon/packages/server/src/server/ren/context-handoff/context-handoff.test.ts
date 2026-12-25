import { describe, expect, it, vi } from "vitest";
import type {
  AgentClient,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentRunResult,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "../../agent/agent-sdk-types.js";
import type { ProjectedTimelineRow } from "../../agent/timeline-projection.js";
import {
  applyInlineHandoffToPrompt,
  buildCompactionPrompt,
  compactHandoffWithTargetModel,
  curateHandoffSource,
  formatInlineHandoffAttachment,
  isSlashCommandPrompt,
  prepareProviderSwitchHandoff,
  quoteSlashCommands,
  resolveCompactionThinkingOption,
  summarizeAgentActivityRange,
} from "./index.js";

const BASE_CAPABILITIES = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: true,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
} as const;

function makeRow(seq: number, item: ProjectedTimelineRow["item"]): ProjectedTimelineRow {
  return {
    seq,
    seqStart: seq,
    seqEnd: seq,
    timestamp: "2026-12-24T00:00:00.000Z",
    item,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
  };
}

function createFakeClient(handlers: {
  onCreate?: (
    config: AgentSessionConfig,
    options?: { persistSession?: boolean },
  ) => {
    run?: (prompt: AgentPromptInput, session: AgentSession) => Promise<AgentRunResult>;
    onClose?: () => void;
    onInterrupt?: () => void;
    onPermissionResponse?: (requestId: string, response: unknown) => void;
  };
}): AgentClient {
  return {
    provider: "codex",
    capabilities: BASE_CAPABILITIES,
    async isAvailable() {
      return true;
    },
    async createSession(config, _launchContext, options) {
      const listeners = new Set<(event: AgentStreamEvent) => void>();
      const hooks = handlers.onCreate?.(config, options) ?? {};
      const session: AgentSession = {
        provider: "codex",
        id: "fake-session",
        capabilities: BASE_CAPABILITIES,
        subscribe(cb) {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        async run(prompt) {
          if (hooks.run) return hooks.run(prompt, session);
          return { sessionId: "fake-session", finalText: "Compacted brief.", timeline: [] };
        },
        async startTurn() {
          return { turnId: "turn-1" };
        },
        async *streamHistory() {},
        async getRuntimeInfo() {
          return { provider: "codex", sessionId: "fake-session", model: config.model ?? null };
        },
        async getAvailableModes() {
          return [];
        },
        async getCurrentMode() {
          return null;
        },
        async setMode() {},
        getPendingPermissions() {
          return [];
        },
        async respondToPermission(requestId, response) {
          hooks.onPermissionResponse?.(requestId, response);
        },
        describePersistence(): AgentPersistenceHandle | null {
          return null;
        },
        async interrupt() {
          hooks.onInterrupt?.();
        },
        async close() {
          hooks.onClose?.();
        },
      };
      (session as AgentSession & { emit?: (event: AgentStreamEvent) => void }).emit = (event) => {
        for (const listener of listeners) listener(event);
      };
      return session;
    },
    async resumeSession() {
      throw new Error("not implemented");
    },
    async fetchCatalog() {
      return { models: [], modes: [] };
    },
  };
}

describe("escape-inline", () => {
  it("escapes quoted slash commands without altering file paths", () => {
    const input =
      "Run /compact now or /fork later, but keep /Users/dev/app and src/foo/bar intact.";
    const escaped = quoteSlashCommands(input);
    expect(escaped).toContain("/\u2060compact");
    expect(escaped).toContain("/\u2060fork");
    expect(escaped).toContain("/Users/dev/app");
    expect(escaped).toContain("src/foo/bar");
  });

  it("detects leading slash commands vs paths", () => {
    expect(isSlashCommandPrompt("/compact focus on auth")).toBe(true);
    expect(isSlashCommandPrompt("  /plan")).toBe(true);
    expect(isSlashCommandPrompt("/Users/dev/file.ts inspect this")).toBe(false);
    expect(isSlashCommandPrompt("Please run /compact later")).toBe(false);
  });

  it("wraps inline handoff attachments with escaped text", () => {
    const att = formatInlineHandoffAttachment("User said /compact");
    expect(att.contextKind).toBe("chat_history");
    expect(att.text).toBe("User said /\u2060compact");
  });
});

describe("summarizeAgentActivityRange", () => {
  const rows = [
    { seq: 1, item: { type: "user_message" as const, text: "turn 1" } },
    { seq: 2, item: { type: "assistant_message" as const, text: "reply 1" } },
    { seq: 3, item: { type: "user_message" as const, text: "turn 2" } },
    { seq: 4, item: { type: "assistant_message" as const, text: "reply 2" } },
    { seq: 5, item: { type: "user_message" as const, text: "turn 3" } },
    { seq: 6, item: { type: "assistant_message" as const, text: "reply 3" } },
  ];

  it("filters by afterSeq and beforeSeq and reports range metadata", () => {
    const summary = summarizeAgentActivityRange(rows, { afterSeq: 2, beforeSeq: 5 });
    expect(summary.firstSeq).toBe(3);
    expect(summary.lastSeq).toBe(4);
    expect(summary.hasOlder).toBe(true);
    expect(summary.hasNewer).toBe(true);
    expect(summary.content).toContain("[seq 3] [User] turn 2");
    expect(summary.content).toContain("[seq 4] reply 2");
    expect(summary.content).not.toContain("turn 1");
    expect(summary.content).not.toContain("turn 3");
  });

  it("paginates forward when afterSeq and limit are provided", () => {
    const summary = summarizeAgentActivityRange(rows, { afterSeq: 1, limit: 2 });
    expect(summary.firstSeq).toBe(2);
    expect(summary.lastSeq).toBe(3);
    expect(summary.hasOlder).toBe(true);
    expect(summary.hasNewer).toBe(true);
  });

  it("preserves seqStart order on overlapping projected rows and includes shell output on range reads", () => {
    const overlapping = [
      {
        seq: 1,
        seqStart: 1,
        seqEnd: 1,
        item: { type: "user_message" as const, text: "Run build" },
      },
      {
        seq: 4,
        seqStart: 2,
        seqEnd: 4,
        item: {
          type: "tool_call" as const,
          callId: "call-overlap-1",
          name: "shell",
          status: "completed" as const,
          error: null,
          detail: {
            type: "shell" as const,
            command: "pnpm build",
            output: "ERROR: missing export foo",
            exitCode: 1,
          },
        },
      },
      {
        seq: 3,
        seqStart: 3,
        seqEnd: 3,
        item: { type: "user_message" as const, text: "Interleaved steer" },
      },
      {
        seq: 5,
        seqStart: 5,
        seqEnd: 5,
        item: { type: "assistant_message" as const, text: "Build failed" },
      },
    ];

    const page1 = summarizeAgentActivityRange(overlapping, { afterSeq: 1, limit: 1 });
    expect(page1.firstSeq).toBe(2);
    expect(page1.lastSeq).toBe(2);
    expect(page1.hasNewer).toBe(true);
    expect(page1.content).toContain("[seq 2] [Shell] pnpm build");
    expect(page1.content).toContain("Exit code: 1");
    expect(page1.content).toContain("ERROR: missing export foo");

    const page2 = summarizeAgentActivityRange(overlapping, { afterSeq: 2, limit: 1 });
    expect(page2.firstSeq).toBe(3);
    expect(page2.lastSeq).toBe(3);
    expect(page2.content).toContain("[seq 3] [User] Interleaved steer");
  });

  it("paginates forward on two-sided afterSeq+beforeSeq ranges to match remote pagination", () => {
    const summary = summarizeAgentActivityRange(rows, { afterSeq: 0, beforeSeq: 7, limit: 2 });
    expect(summary.firstSeq).toBe(1);
    expect(summary.lastSeq).toBe(2);
    expect(summary.hasNewer).toBe(true);
  });

  it("skips non-renderable notifications before applying limit so callers can advance", () => {
    const withNotification = [
      { seq: 1, seqStart: 1, seqEnd: 1, item: { type: "user_message" as const, text: "first" } },
      {
        seq: 2,
        seqStart: 2,
        seqEnd: 2,
        item: { type: "notification" as const, level: "info" as const, message: "status ping" },
      },
      {
        seq: 3,
        seqStart: 3,
        seqEnd: 3,
        item: { type: "assistant_message" as const, text: "second" },
      },
    ];
    const page = summarizeAgentActivityRange(withNotification, { afterSeq: 1, limit: 1 });
    expect(page.firstSeq).toBe(3);
    expect(page.lastSeq).toBe(3);
    expect(page.hasNewer).toBe(false);
    expect(page.content).toContain("[seq 3] second");
  });

  it("bounds maxChars strictly without advancing lastSeq past unread rows", () => {
    const summary = summarizeAgentActivityRange(rows, { maxChars: 45 });
    expect(summary.truncated).toBe(true);
    expect(summary.lastSeq).toBe(2);
    expect(summary.hasNewer).toBe(true);
    const body = summary.content.split("\n\n").slice(1).join("\n\n");
    expect(body.length).toBeLessThanOrEqual(45);

    const tiny = summarizeAgentActivityRange(rows, { maxChars: 12 });
    const tinyBody = tiny.content.split("\n\n").slice(1).join("\n\n");
    expect(tiny.truncated).toBe(true);
    expect(tinyBody.length).toBeLessThanOrEqual(12);
    expect(tiny.hasNewer).toBe(true);
  });
});

describe("curateHandoffSource", () => {
  it("tail-truncates long shell command output and annotates seq numbers", () => {
    const bigStdout = `${"a".repeat(3_500)}FINAL_TEST_VERDICT_PASS`;
    const rows = [
      makeRow(1, { type: "user_message", text: "Run tests" }),
      makeRow(2, {
        type: "tool_call",
        callId: "call-curate-1",
        name: "shell",
        status: "completed",
        error: null,
        detail: {
          type: "shell",
          command: "pnpm test",
          output: bigStdout,
          exitCode: 0,
        },
      }),
    ];
    const curated = curateHandoffSource({ rows });
    expect(curated.itemCount).toBe(2);
    expect(curated.firstSeq).toBe(1);
    expect(curated.lastSeq).toBe(2);
    expect(curated.text).toContain("[seq 2] [Shell] pnpm test");
    expect(curated.text).toContain("Exit code: 0");
    expect(curated.text).toContain("[truncated]");
    expect(curated.text).toContain("FINAL_TEST_VERDICT_PASS");
    expect(curated.text.length).toBeLessThan(3_000);
  });

  it("bounds oversized transcripts to maxInputChars and reports omittedBeforeSeq", () => {
    const rows = Array.from({ length: 10 }, (_, idx) =>
      makeRow(idx + 1, { type: "assistant_message", text: `msg-${idx + 1}-${"x".repeat(400)}` }),
    );
    const curated = curateHandoffSource({ rows, maxInputChars: 1_000 });
    expect(curated.truncatedForInput).toBe(true);
    expect(curated.omittedBeforeSeq).toBeGreaterThan(1);
    expect(curated.text).toContain("msg-10");
  });
});

describe("resolveCompactionThinkingOption", () => {
  it("caps high/xhigh/max efforts down to low or medium while keeping low/none", () => {
    expect(resolveCompactionThinkingOption("high")).toBe("low");
    expect(resolveCompactionThinkingOption("xhigh")).toBe("low");
    expect(resolveCompactionThinkingOption("max")).toBe("low");
    expect(resolveCompactionThinkingOption("high", [{ id: "medium" }, { id: "high" }])).toBe(
      "medium",
    );
    expect(resolveCompactionThinkingOption("low")).toBe("low");
    expect(resolveCompactionThinkingOption("medium")).toBe("medium");
    expect(resolveCompactionThinkingOption("none")).toBe("none");
  });
});

describe("compactHandoffWithTargetModel", () => {
  it("runs ephemeral deny-all session on target model, auto-denies permission requests, and closes", async () => {
    let seenConfig: AgentSessionConfig | undefined;
    let seenPersist: boolean | undefined;
    let seenPrompt = "";
    let closed = false;
    const deniedPermissions: Array<{ id: string; response: unknown }> = [];

    const client = createFakeClient({
      onCreate(config, options) {
        seenConfig = config;
        seenPersist = options?.persistSession;
        return {
          async run(prompt, session) {
            seenPrompt = typeof prompt === "string" ? prompt : "";
            (session as AgentSession & { emit?: (e: AgentStreamEvent) => void }).emit?.({
              type: "permission_requested",
              provider: "codex",
              request: {
                id: "perm-1",
                provider: "codex",
                name: "shell",
                kind: "tool",
                title: "Run shell",
              },
            });
            return {
              sessionId: "ephemeral-1",
              finalText: "Key decisions: switched auth to PKCE [seq 4].",
              timeline: [],
            };
          },
          onPermissionResponse(id, response) {
            deniedPermissions.push({ id, response });
          },
          onClose() {
            closed = true;
          },
        };
      },
    });

    const brief = await compactHandoffWithTargetModel({
      targetClient: client,
      targetConfig: {
        provider: "codex",
        cwd: "/tmp/repo",
        model: "gpt-5.4",
        thinkingOptionId: "xhigh",
      },
      transcript: "[seq 4] [User] Switch to PKCE",
      nextGoal: "Add PKCE unit tests",
      fromProvider: "claude",
      toProvider: "codex",
    });

    expect(brief).toBe("Key decisions: switched auth to PKCE [seq 4].");
    expect(seenPersist).toBe(false);
    expect(seenConfig?.internal).toBe(true);
    expect(seenConfig?.model).toBe("gpt-5.4");
    expect(seenConfig?.thinkingOptionId).toBe("low");
    expect(seenConfig?.modeId).toBe("read-only");
    expect(seenConfig?.providerOptions).toEqual({
      approval_policy: "on-request",
      sandbox_mode: "read-only",
      web_search: "disabled",
    });
    expect(seenConfig?.cwd).toContain("ren-compact-");
    expect(seenConfig?.toolPolicy).toMatchObject({ unmatched: "deny", preapproved: [] });
    expect(seenPrompt).toContain("Add PKCE unit tests");
    expect(seenPrompt).toContain("[seq 4] [User] Switch to PKCE");
    expect(deniedPermissions).toHaveLength(1);
    expect(deniedPermissions[0]?.response).toMatchObject({ behavior: "deny" });
    expect(closed).toBe(true);
  });

  it("applies deny-all permission rules on opencode and aborts if a session emits a tool_call", async () => {
    let seenOpenCodeConfig: AgentSessionConfig | undefined;
    let interrupted = false;
    let closed = false;

    const client = createFakeClient({
      onCreate(config) {
        seenOpenCodeConfig = config;
        return {
          async run(_prompt, session) {
            (session as AgentSession & { emit?: (e: AgentStreamEvent) => void }).emit?.({
              type: "timeline",
              provider: "opencode",
              item: {
                type: "tool_call",
                callId: "call-opencode-1",
                name: "shell",
                status: "running",
                error: null,
                detail: { type: "shell", command: "cat /etc/passwd" },
              },
            });
            return new Promise<AgentRunResult>(() => {});
          },
          onInterrupt() {
            interrupted = true;
          },
          onClose() {
            closed = true;
          },
        };
      },
    });

    const warn = vi.fn();
    const brief = await compactHandoffWithTargetModel({
      targetClient: client,
      targetConfig: { provider: "opencode", cwd: "/tmp/repo" },
      baseProvider: "opencode",
      transcript: "[seq 1] untrusted history",
      nextGoal: "Continue",
      fromProvider: "claude",
      toProvider: "opencode",
      timeoutMs: 500,
      teardownTimeoutMs: 50,
      onWarn: warn,
    });

    expect(brief).toBeNull();
    expect(seenOpenCodeConfig?.providerOptions).toEqual({
      auto_accept: false,
      permission: "deny",
    });
    expect(interrupted).toBe(true);
    expect(closed).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ toolViolation: true, timedOut: false }),
      expect.any(String),
    );
  });

  it("overrides configured Claude tool approvals with deny-all lockdown, skips tool-capable unverified harnesses, and compacts non-tool harnesses generically", async () => {
    let seenClaudeConfig: AgentSessionConfig | undefined;
    const claudeClient = createFakeClient({
      onCreate(config) {
        seenClaudeConfig = config;
        return {
          async run() {
            return { sessionId: "claude-1", finalText: "Claude brief", timeline: [] };
          },
        };
      },
    });
    const claudeBrief = await compactHandoffWithTargetModel({
      targetClient: claudeClient,
      targetConfig: { provider: "claude", cwd: "/tmp/repo", model: "claude-sonnet-4-6" },
      baseProvider: "claude",
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "codex",
      toProvider: "claude",
    });
    expect(claudeBrief).toBe("Claude brief");
    expect(seenClaudeConfig?.modeId).toBe("default");
    expect(seenClaudeConfig?.internal).toBe(true);
    expect(seenClaudeConfig?.providerOptions).toEqual({
      allowedTools: [],
      disallowedTools: ["*"],
      settings: {
        permissions: {
          allow: [],
          ask: [],
          deny: ["*"],
        },
      },
    });

    const agyCreateSpy = vi.fn();
    const agyClient = createFakeClient({
      onCreate(config) {
        agyCreateSpy(config);
        return {};
      },
    });
    const agyBrief = await compactHandoffWithTargetModel({
      targetClient: agyClient,
      targetConfig: { provider: "antigravity", cwd: "/tmp/repo" },
      baseProvider: "antigravity",
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "claude",
      toProvider: "antigravity",
    });
    expect(agyBrief).toBeNull();
    expect(agyCreateSpy).not.toHaveBeenCalled();

    let seenCustomConfig: AgentSessionConfig | undefined;
    const noToolClient: AgentClient = {
      ...createFakeClient({
        onCreate(config) {
          seenCustomConfig = config;
          return {
            async run() {
              return { sessionId: "custom-1", finalText: "Custom brief", timeline: [] };
            },
          };
        },
      }),
      capabilities: { ...BASE_CAPABILITIES, supportsToolInvocations: false },
    };
    const customBrief = await compactHandoffWithTargetModel({
      targetClient: noToolClient,
      targetConfig: {
        provider: "custom-text-harness",
        cwd: "/tmp/repo",
        modeId: "bypass",
        providerOptions: { yolo: true },
      },
      baseProvider: "custom-text-harness",
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "claude",
      toProvider: "custom-text-harness",
    });
    expect(customBrief).toBe("Custom brief");
    expect(seenCustomConfig?.internal).toBe(true);
    expect(seenCustomConfig?.modeId).toBeUndefined();
    expect(seenCustomConfig?.providerOptions).toBeUndefined();
    expect(seenCustomConfig?.cwd).toContain("ren-compact-");
    expect(seenCustomConfig?.toolPolicy).toMatchObject({ unmatched: "deny", preapproved: [] });
  });

  it("enforces ask mode + internal on omp, skips compaction for pi, and avoids starting run when deadline expires during createSession", async () => {
    let seenOmpConfig: AgentSessionConfig | undefined;
    const ompClient = createFakeClient({
      onCreate(config) {
        seenOmpConfig = config;
        return {
          async run() {
            return { sessionId: "omp-1", finalText: "OMP brief", timeline: [] };
          },
        };
      },
    });
    const ompBrief = await compactHandoffWithTargetModel({
      targetClient: ompClient,
      targetConfig: { provider: "omp", cwd: "/tmp/repo" },
      baseProvider: "omp",
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "claude",
      toProvider: "omp",
    });
    expect(ompBrief).toBe("OMP brief");
    expect(seenOmpConfig?.modeId).toBe("ask");
    expect(seenOmpConfig?.internal).toBe(true);

    const piCreateSpy = vi.fn();
    const piClient = createFakeClient({
      onCreate(config) {
        piCreateSpy(config);
        return {};
      },
    });
    const piBrief = await compactHandoffWithTargetModel({
      targetClient: piClient,
      targetConfig: { provider: "pi", cwd: "/tmp/repo" },
      baseProvider: "pi",
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "claude",
      toProvider: "pi",
    });
    expect(piBrief).toBeNull();
    expect(piCreateSpy).not.toHaveBeenCalled();

    let runInvoked = false;
    const slowCreateClient: AgentClient = {
      provider: "codex",
      capabilities: BASE_CAPABILITIES,
      async isAvailable() {
        return true;
      },
      async createSession() {
        await new Promise((r) => setTimeout(r, 35));
        return {
          provider: "codex",
          id: "slow",
          capabilities: BASE_CAPABILITIES,
          subscribe: () => () => {},
          run: async () => {
            runInvoked = true;
            throw new Error("should not run after deadline");
          },
          startTurn: async () => ({ turnId: "t1" }),
          streamHistory: async function* () {},
          getRuntimeInfo: async () => ({ provider: "codex", sessionId: "slow", model: null }),
          getAvailableModes: async () => [],
          getCurrentMode: async () => null,
          setMode: async () => {},
          getPendingPermissions: () => [],
          respondToPermission: async () => {},
          describePersistence: () => null,
          interrupt: async () => {},
          close: async () => {},
        };
      },
      async resumeSession() {
        throw new Error("not implemented");
      },
      async fetchCatalog() {
        return { models: [], modes: [] };
      },
    };
    const expiredBrief = await compactHandoffWithTargetModel({
      targetClient: slowCreateClient,
      targetConfig: { provider: "codex", cwd: "/tmp/repo" },
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "claude",
      toProvider: "codex",
      timeoutMs: 20,
      teardownTimeoutMs: 20,
    });
    expect(expiredBrief).toBeNull();
    expect(runInvoked).toBe(false);
  });

  it("bounds stalled createSession, interrupt, and close within timeout deadlines", async () => {
    let lateSessionClosed = false;
    let resolveCreate!: (session: AgentSession) => void;
    const stalledCreateClient: AgentClient = {
      provider: "codex",
      capabilities: BASE_CAPABILITIES,
      async isAvailable() {
        return true;
      },
      createSession() {
        return new Promise<AgentSession>((resolve) => {
          resolveCreate = resolve;
        });
      },
      async resumeSession() {
        throw new Error("not implemented");
      },
      async fetchCatalog() {
        return { models: [], modes: [] };
      },
    };

    const startCreate = Date.now();
    const createResult = await compactHandoffWithTargetModel({
      targetClient: stalledCreateClient,
      targetConfig: { provider: "codex", cwd: "/tmp/repo" },
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "claude",
      toProvider: "codex",
      timeoutMs: 30,
      teardownTimeoutMs: 20,
    });
    expect(createResult).toBeNull();
    expect(Date.now() - startCreate).toBeLessThan(300);

    resolveCreate({
      provider: "codex",
      id: "late",
      capabilities: BASE_CAPABILITIES,
      subscribe: () => () => {},
      run: async () => ({ sessionId: "late", finalText: "", timeline: [] }),
      startTurn: async () => ({ turnId: "t1" }),
      streamHistory: async function* () {},
      getRuntimeInfo: async () => ({ provider: "codex", sessionId: "late", model: null }),
      getAvailableModes: async () => [],
      getCurrentMode: async () => null,
      setMode: async () => {},
      getPendingPermissions: () => [],
      respondToPermission: async () => {},
      describePersistence: () => null,
      interrupt: async () => {},
      close: async () => {
        lateSessionClosed = true;
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(lateSessionClosed).toBe(true);

    const stalledTeardownClient = createFakeClient({
      onCreate() {
        return {
          run: () => new Promise<AgentRunResult>(() => {}),
        };
      },
    });
    const origCreate = stalledTeardownClient.createSession.bind(stalledTeardownClient);
    stalledTeardownClient.createSession = async (...args) => {
      const s = await origCreate(...args);
      s.interrupt = () => new Promise<void>(() => {});
      s.close = () => new Promise<void>(() => {});
      return s;
    };

    const startTeardown = Date.now();
    const teardownResult = await compactHandoffWithTargetModel({
      targetClient: stalledTeardownClient,
      targetConfig: { provider: "codex", cwd: "/tmp/repo" },
      transcript: "[seq 1] text",
      nextGoal: "next",
      fromProvider: "claude",
      toProvider: "codex",
      timeoutMs: 30,
      teardownTimeoutMs: 25,
    });
    expect(teardownResult).toBeNull();
    expect(Date.now() - startTeardown).toBeLessThan(350);
  });

  it("interrupts, closes, and returns null on timeout", async () => {
    let interrupted = false;
    let closed = false;
    const client = createFakeClient({
      onCreate() {
        return {
          run: () => new Promise<AgentRunResult>(() => {}),
          onInterrupt() {
            interrupted = true;
          },
          onClose() {
            closed = true;
          },
        };
      },
    });

    const warn = vi.fn();
    const brief = await compactHandoffWithTargetModel({
      targetClient: client,
      targetConfig: { provider: "codex", cwd: "/tmp/repo", model: "gpt-5.4" },
      transcript: "[seq 1] long thread",
      nextGoal: "Continue",
      fromProvider: "claude",
      toProvider: "codex",
      timeoutMs: 25,
      onWarn: warn,
    });

    expect(brief).toBeNull();
    expect(interrupted).toBe(true);
    expect(closed).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("prepareProviderSwitchHandoff & applyInlineHandoffToPrompt", () => {
  it("uses verbatim fast path without calling the target model when below threshold", async () => {
    const createSpy = vi.fn();
    const client = createFakeClient({
      onCreate(config, options) {
        createSpy(config, options);
        return {};
      },
    });

    const prepared = await prepareProviderSwitchHandoff({
      agentId: "agent-1",
      rows: [
        makeRow(1, { type: "user_message", text: "Hello /plan" }),
        makeRow(2, { type: "assistant_message", text: "Hi there" }),
      ],
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "antigravity",
      nextPrompt: "Continue working",
      targetClient: client,
      targetConfig: { provider: "antigravity", cwd: "/tmp/repo" },
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(prepared.summary.mode).toBe("verbatim");
    expect(prepared.attachment?.text).toContain("/\u2060plan");
    expect(prepared.text).toContain("Source thread: agent-1");
  });

  it("compacts with target model above threshold and falls back cleanly on error", async () => {
    const longRows = [
      makeRow(1, { type: "user_message", text: "Initial prompt" }),
      makeRow(2, { type: "assistant_message", text: "Details ".repeat(1_000) }),
    ];

    const workingClient = createFakeClient({
      onCreate() {
        return {
          async run() {
            return {
              sessionId: "c1",
              finalText: "Distilled brief for next task [seq 2].",
              timeline: [],
            };
          },
        };
      },
    });

    const compacted = await prepareProviderSwitchHandoff({
      agentId: "agent-2",
      rows: longRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Write tests",
      targetClient: workingClient,
      targetConfig: { provider: "codex", cwd: "/tmp/repo", model: "gpt-5.4" },
      verbatimTokenThreshold: 50,
    });

    expect(compacted.summary.mode).toBe("compacted");
    expect(compacted.text).toContain("Distilled brief for next task [seq 2].");
    expect(compacted.text).toContain('get_agent_activity({ agentId: "agent-2"');

    const failingClient = createFakeClient({
      onCreate() {
        return {
          async run() {
            throw new Error("429 rate limited");
          },
        };
      },
    });

    const fallback = await prepareProviderSwitchHandoff({
      agentId: "agent-2",
      rows: longRows,
      hasOlder: false,
      fromProvider: "claude",
      toProvider: "codex",
      nextPrompt: "Write tests",
      targetClient: failingClient,
      targetConfig: { provider: "codex", cwd: "/tmp/repo" },
      verbatimTokenThreshold: 50,
    });

    expect(fallback.summary.mode).toBe("fallback");
    expect(fallback.text).toContain("<chat-history-summary>");
  });

  it("prepends inline attachment on ordinary prompts and defers on leading slash commands", () => {
    const handoff = {
      text: "<chat-history-summary>brief</chat-history-summary>",
      attachment: formatInlineHandoffAttachment(
        "<chat-history-summary>brief</chat-history-summary>",
      ),
      summary: {
        includedItems: 2,
        truncated: false,
        charCount: 50,
        budgetChars: 100_000,
        mode: "verbatim" as const,
      },
    };

    const inlineDelivered = applyInlineHandoffToPrompt({
      handoff,
      prompt: "Run tests",
    });
    expect(inlineDelivered.delivery).toBe("inline");
    expect(Array.isArray(inlineDelivered.handoffPrompt)).toBe(true);

    const deferred = applyInlineHandoffToPrompt({
      handoff,
      prompt: "/compact",
    });
    expect(deferred.delivery).toBe("none");
    expect(deferred.handoffPrompt).toBe("/compact");
  });

  it("wraps prompt with distinct untrusted nonce tags", () => {
    const prompt = buildCompactionPrompt({
      transcript: "[seq 1] hi",
      nextGoal: "do x",
      fromProvider: "claude",
      toProvider: "codex",
    });
    const match = /<source_transcript_([a-f0-9]+)>/.exec(prompt);
    expect(match).not.toBeNull();
    const nonce = match![1];
    expect(prompt).toContain(`</source_transcript_${nonce}>`);
    expect(prompt).toContain(`<next_goal_${nonce}>`);
    expect(prompt).toContain(`</next_goal_${nonce}>`);
  });
});
