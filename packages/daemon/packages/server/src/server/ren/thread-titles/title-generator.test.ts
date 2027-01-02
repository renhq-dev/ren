import type { RenApi, RenProviderSnapshotResult } from "@ren/client";
import type { PluginHookAgent } from "@ren/plugin/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfiguredCandidates } from "../warm-helper/json-helper.js";
import { createWarmHelper } from "../warm-helper/warm-helper.js";
import {
  DONE_METADATA_KEY,
  buildTitlePrompt,
  generateThreadTitle,
  parseGeneratedTitle,
  sanitizeTitle,
  shouldTitle,
} from "./title-generator.js";

const renameThread = vi.fn(async (_threadId: string, _title: string): Promise<void> => undefined);
const deleteThread = vi.fn(async (_threadId: string): Promise<void> => undefined);

type Snapshot = RenProviderSnapshotResult;

const snapshot = (entries: Array<Record<string, unknown>>): Snapshot =>
  ({ entries: entries.map((entry) => ({ enabled: true, ...entry })) }) as unknown as Snapshot;

const hookThread = (overrides: Partial<PluginHookAgent> = {}): PluginHookAgent => ({
  id: "t1",
  workspaceId: "w1",
  parentAgentId: null,
  provider: "claude",
  cwd: "/repo",
  title: null,
  background: false,
  metadata: {},
  ...overrides,
});

interface FakeOptions {
  prompts?: string[];
  title?: string | null;
  archivedAt?: string | null;
  metadata?: Record<string, unknown>;
  providers?: Array<{ provider: string; model?: string; thinkingOptionId?: string }>;
  instructions?: string;
  worktreeInstructions?: string;
  results?: Array<{ status: string; lastMessage?: string | null; error?: string }>;
}

function fakeRen(options: FakeOptions = {}) {
  const setMetadata = vi.fn(async () => {});
  const created: Array<{ config: { provider: string }; prompt: string }> = [];
  const results = [
    ...(options.results ?? [{ status: "idle", lastMessage: '{"title":"Sidebar ETA"}' }]),
  ];
  const thread = {
    id: "t1",
    provider: "claude",
    model: "sonnet",
    runtimeInfo: null,
    cwd: "/repo",
    workspaceId: "w1",
    title: options.title ?? null,
    archivedAt: options.archivedAt ?? null,
    metadata: options.metadata ?? {},
  };
  const create = vi.fn(async (input: { config: { provider: string }; prompt: string }) => {
    created.push(input);
    const result = results.shift() ?? { status: "error", error: "none left" };
    return {
      id: `helper-${created.length}`,
      waitForFinish: async () => result,
      run: async () => results.shift() ?? { status: "idle", lastMessage: '{"title":"next title"}' },
      archive: async () => ({}),
    };
  });
  const refresh = vi.fn(async () => ({ agent: thread, project: null }));
  const ren = {
    agents: {
      ref: () => ({
        setMetadata,
        refresh,
        timeline: {
          refetch: async () => ({
            hasOlder: false,
            entries: (options.prompts ?? ["Fix the sidebar ETA rounding"]).map((text) => ({
              item: { type: "user_message", text },
              turnId: "turn-1",
            })),
          }),
        },
      }),
      create,
    },
    workspaces: { ref: () => ({ agents: { create } }) },
    config: {
      get: async () => ({
        config: {
          metadataGeneration: {
            providers: options.providers ?? [{ provider: "claude", model: "haiku" }],
            ...(options.worktreeInstructions ? { instructions: options.worktreeInstructions } : {}),
          },
          ren: { threadTitles: { enabled: true, instructions: options.instructions } },
        },
      }),
    },
    providers: {
      waitForReady: async () =>
        snapshot([
          {
            provider: "claude",
            enabled: true,
            models: [
              { id: "haiku", label: "Haiku", thinkingOptions: [{ id: "low" }] },
              { id: "sonnet", label: "Sonnet", isDefault: true },
            ],
            modes: [{ id: "default" }, { id: "plan" }],
          },
          {
            provider: "codex",
            enabled: true,
            models: [{ id: "gpt-6-luna", label: "Luna" }],
            modes: [],
          },
        ]),
      snapshot: async () => snapshot([]),
    },
  };
  return { ren: ren as unknown as RenApi, setMetadata, created, create, refresh };
}

const signal = () => new AbortController().signal;

describe("sanitizeTitle", () => {
  it("lowercases, drops quotes and hyphens, and keeps at most three words", () => {
    expect(sanitizeTitle('"Sidebar-ETA rounding fix now"')).toBe("sidebar eta rounding");
  });

  it("trims trailing filler words left by the word cap", () => {
    expect(sanitizeTitle("cache for the build")).toBe("cache");
  });

  it("returns null for punctuation only", () => {
    expect(sanitizeTitle(" ... ")).toBeNull();
  });

  it("strips control characters and line separators and preserves UTF-16 surrogate pairs at the 24-char cap", () => {
    expect(sanitizeTitle("\x00\x01\x07\x1b\x7f\u0085\u009b")).toBeNull();
    expect(sanitizeTitle("foo\x00bar\x1b")).toBe("foobar");
    expect(sanitizeTitle("hello\r\n\tworld\x07\u2028\u2029")).toBe("hello world");

    const boundaryEmoji = sanitizeTitle(`${"a".repeat(23)}🚀`);
    expect(boundaryEmoji).toBe("a".repeat(23));

    const allEmojis = sanitizeTitle("🚀".repeat(15));
    expect(allEmojis).toBe("🚀".repeat(12));
    expect(allEmojis?.length).toBe(24);
    expect(allEmojis?.isWellFormed()).toBe(true);

    const withLone = sanitizeTitle("sidebar\ud83d eta\x00");
    expect(withLone).not.toBeNull();
    const loneText = withLone ?? "";
    expect(loneText.length).toBeLessThanOrEqual(24);
    let hasControl = false;
    for (let i = 0; i < loneText.length; i += 1) {
      const code = loneText.charCodeAt(i);
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) hasControl = true;
    }
    expect(hasControl).toBe(false);
  });
});

describe("parseGeneratedTitle", () => {
  it("reads fenced JSON", () => {
    expect(parseGeneratedTitle('```json\n{"title": "Wifi Skips"}\n```')).toBe("wifi skips");
  });

  it("reads JSON wrapped in prose", () => {
    expect(parseGeneratedTitle('Here you go: {"title":"ren_config"} done')).toBe("ren config");
  });

  it("rejects output without a title", () => {
    expect(parseGeneratedTitle("sidebar eta")).toBeNull();
    expect(parseGeneratedTitle('{"name":"x"}')).toBeNull();
    expect(parseGeneratedTitle(null)).toBeNull();
  });
});

describe("buildTitlePrompt", () => {
  it("adds ren's style instructions before the JSON contract", () => {
    const prompt = buildTitlePrompt("fix it", "  Prefer Linear keys.  ", "abc");
    expect(prompt).toContain("Additional instructions:\nPrefer Linear keys.\n\nReturn JSON only");
    expect(prompt).toContain("<source_prompt_abc>\nfix it\n</source_prompt_abc>");
  });

  it("leaves blank instructions out", () => {
    expect(buildTitlePrompt("fix it", "   ", "abc")).not.toContain("Additional instructions");
  });

  it("truncates long prompts without splitting UTF-16 surrogate pairs", () => {
    expect(buildTitlePrompt("x".repeat(5000), null, "abc")).toContain(
      `${"x".repeat(4000)}\n[truncated]`,
    );
    const built = buildTitlePrompt(`${"x".repeat(3999)}🚀tail`, null, "deadbeef");
    expect(built).toContain(`${"x".repeat(3999)}\n[truncated]`);
    expect(built).toContain("<source_prompt_deadbeef>");
    expect(built).toContain("</source_prompt_deadbeef>");
    expect(built.isWellFormed()).toBe(true);
  });
});

describe("resolveConfiguredCandidates", () => {
  const snap = snapshot([
    {
      provider: "claude",
      models: [
        { id: "haiku", label: "Haiku", thinkingOptions: [{ id: "low" }] },
        { id: "sonnet", label: "Sonnet", isDefault: true },
      ],
      modes: [{ id: "plan" }],
    },
    {
      provider: "opencode",
      models: [{ id: "openrouter/minimax-m3", label: "MiniMax M3" }],
      modes: [],
    },
    { provider: "gemini", enabled: false, models: [{ id: "flash", label: "Flash" }] },
  ]);

  it("keeps the configured order and drops reasoning the model doesn't offer", () => {
    expect(
      resolveConfiguredCandidates(snap, [
        { provider: "claude", model: "sonnet", thinkingOptionId: "low" },
        { provider: "claude", model: "haiku", thinkingOptionId: "low" },
      ]),
    ).toEqual([
      { provider: "claude", model: "sonnet", modeId: "plan" },
      { provider: "claude", model: "haiku", thinkingOptionId: "low", modeId: "plan" },
    ]);
  });

  it("resolves a nested model ID under its host harness", () => {
    expect(
      resolveConfiguredCandidates(snap, [{ provider: "openrouter", model: "minimax-m3" }]),
    ).toEqual([{ provider: "opencode", model: "openrouter/minimax-m3" }]);
  });

  it("tries each harness's best curated model on Auto before a second one from the same harness", () => {
    const auto = snapshot([
      {
        provider: "codex",
        models: [{ id: "gpt-6.3-astra", isDefault: true }, { id: "gpt-5.4-mini" }],
        modes: [],
      },
      {
        provider: "claude",
        models: [
          { id: "claude-opus-5-6", isDefault: true },
          { id: "claude-haiku-4-5" },
          { id: "claude-haiku-5-5" },
        ],
        modes: [{ id: "plan" }],
      },
    ]);
    expect(resolveConfiguredCandidates(auto, [])).toEqual([
      { provider: "claude", model: "claude-haiku-5-5", modeId: "plan" },
      { provider: "codex", model: "gpt-5.4-mini" },
      { provider: "claude", model: "claude-haiku-4-5", modeId: "plan" },
    ]);
  });
});

describe("shouldTitle", () => {
  it("skips background threads and threads already titled", () => {
    expect(shouldTitle(hookThread())).toBe(true);
    expect(shouldTitle(hookThread({ background: true }))).toBe(false);
    expect(shouldTitle(hookThread({ metadata: { "ren-thread-titles.done": true } }))).toBe(false);
    expect(shouldTitle(hookThread({ metadata: { [DONE_METADATA_KEY]: "explicit-title" } }))).toBe(
      false,
    );
  });
});

const oneShotHelper = () =>
  createWarmHelper({
    logPrefix: "[test]",
    timeoutMs: 5000,
    maxUses: 1,
    deleteThread,
  });

describe("generateThreadTitle", () => {
  beforeEach(() => {
    renameThread.mockClear();
    deleteThread.mockClear();
  });

  it("renames the thread with ren's style instructions and marks it done", async () => {
    const { ren, setMetadata, created } = fakeRen({
      instructions: "  Prefer Linear keys.\n",
      worktreeInstructions: "Use kebab-case worktree names.",
    });
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    expect(created).toHaveLength(1);
    expect(created[0]?.config.provider).toBe("claude/haiku");
    expect(created[0]?.prompt).toContain("Additional instructions:\nPrefer Linear keys.");
    expect(created[0]?.prompt).not.toContain("kebab-case worktree");
    expect(renameThread).toHaveBeenCalledWith("t1", "sidebar eta");
    expect(setMetadata).toHaveBeenLastCalledWith({ [DONE_METADATA_KEY]: true });
  });

  it("tries the fallback model when the primary fails", async () => {
    const { ren, created } = fakeRen({
      providers: [
        { provider: "claude", model: "haiku" },
        { provider: "codex", model: "gpt-6-luna" },
      ],
      results: [
        { status: "error", error: "quota" },
        { status: "idle", lastMessage: '{"title":"shop grid"}' },
      ],
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    log.mockRestore();
    expect(created.map((input) => input.config.provider)).toEqual([
      "claude/haiku",
      "codex/gpt-6-luna",
    ]);
    expect(renameThread).toHaveBeenCalledWith("t1", "shop grid");
  });

  it("goes straight to the fallback for later threads once the primary hits its usage limit", async () => {
    const { ren, created } = fakeRen({
      providers: [
        { provider: "claude", model: "haiku" },
        { provider: "codex", model: "gpt-6-luna" },
      ],
      results: [
        {
          status: "error",
          error: "You've hit your weekly limit · resets Dec 20 at 8pm (America/New_York)",
        },
        { status: "idle", lastMessage: '{"title":"shop grid"}' },
        { status: "idle", lastMessage: '{"title":"sea"}' },
      ],
    });
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 1,
      deleteThread,
      now: () => Date.parse("2026-12-19T05:39:00.000Z"),
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await generateThreadTitle(
      hookThread({ id: "t1" }),
      "turn-1",
      ren,
      signal(),
      helper,
      renameThread,
    );
    await generateThreadTitle(
      hookThread({ id: "t2" }),
      "turn-1",
      ren,
      signal(),
      helper,
      renameThread,
    );
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
    log.mockRestore();
    expect(created.map((input) => input.config.provider)).toEqual([
      "claude/haiku",
      "codex/gpt-6-luna",
      "codex/gpt-6-luna",
    ]);
    expect(renameThread).toHaveBeenCalledWith("t2", "sea");
    await helper.dispose();
  });

  it("goes straight to the fallback for later threads once the primary fails with a billing/auth error", async () => {
    const { ren, created } = fakeRen({
      providers: [
        { provider: "claude", model: "haiku" },
        { provider: "codex", model: "gpt-6-luna" },
      ],
      results: [
        {
          status: "error",
          error:
            "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing",
        },
        { status: "idle", lastMessage: '{"title":"shop grid"}' },
        { status: "idle", lastMessage: '{"title":"sea"}' },
      ],
    });
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 1,
      deleteThread,
      now: () => Date.parse("2026-12-19T05:39:00.000Z"),
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await generateThreadTitle(
      hookThread({ id: "t1" }),
      "turn-1",
      ren,
      signal(),
      helper,
      renameThread,
    );
    await generateThreadTitle(
      hookThread({ id: "t2" }),
      "turn-1",
      ren,
      signal(),
      helper,
      renameThread,
    );
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
    log.mockRestore();
    expect(created.map((input) => input.config.provider)).toEqual([
      "claude/haiku",
      "codex/gpt-6-luna",
      "codex/gpt-6-luna",
    ]);
    expect(renameThread).toHaveBeenCalledWith("t2", "sea");
    await helper.dispose();
  });

  it.each([1, 2])("does not write when cancelled during refresh %i", async (step) => {
    const controller = new AbortController();
    const { ren, setMetadata, refresh } = fakeRen({ title: step === 1 ? "named" : null });
    const read = refresh.getMockImplementation()!;
    refresh.mockImplementation(async () => {
      if (refresh.mock.calls.length === step) controller.abort();
      return read();
    });
    await generateThreadTitle(
      hookThread(),
      "turn-1",
      ren,
      controller.signal,
      oneShotHelper(),
      renameThread,
    );
    expect(refresh).toHaveBeenCalledTimes(step);
    expect(renameThread).not.toHaveBeenCalled();
    expect(setMetadata).not.toHaveBeenCalled();
  });

  it("renames a provisional title containing a thread mention label", async () => {
    const { ren } = fakeRen({
      prompts: ["Ask [@Design](thread://dev.box:abc/) about sidebar ETA"],
      title: "Ask @Design about sidebar ETA",
    });
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    expect(renameThread).toHaveBeenCalledWith("t1", "sidebar eta");
  });

  it("leaves a thread someone already named", async () => {
    const { ren, setMetadata, create } = fakeRen({ title: "my own name" });
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    expect(create).not.toHaveBeenCalled();
    expect(setMetadata).toHaveBeenCalledWith({ [DONE_METADATA_KEY]: "explicit-title" });
  });

  it("honors a done mark that landed after the hook fired", async () => {
    const { ren, create } = fakeRen({ metadata: { [DONE_METADATA_KEY]: true } });
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    expect(create).not.toHaveBeenCalled();
    expect(renameThread).not.toHaveBeenCalled();
  });

  it("marks threads past their first turn without generating", async () => {
    const { ren, setMetadata, create } = fakeRen({ prompts: ["first", "second"] });
    await generateThreadTitle(hookThread(), "turn-2", ren, signal(), oneShotHelper(), renameThread);
    expect(create).not.toHaveBeenCalled();
    expect(setMetadata).toHaveBeenCalledWith({ [DONE_METADATA_KEY]: "not-first-turn" });
  });

  it("does not write metadata onto already-archived threads on later turns or first turn", async () => {
    const archivedMultiTurn = fakeRen({
      prompts: ["first", "second"],
      archivedAt: "2027-01-02T00:51:18.000Z",
    });
    await generateThreadTitle(
      hookThread(),
      "turn-2",
      archivedMultiTurn.ren,
      signal(),
      oneShotHelper(),
      renameThread,
    );
    expect(archivedMultiTurn.create).not.toHaveBeenCalled();
    expect(archivedMultiTurn.setMetadata).not.toHaveBeenCalled();
    expect(renameThread).not.toHaveBeenCalled();

    const archivedFirstTurn = fakeRen({
      prompts: ["first"],
      archivedAt: "2027-01-02T00:51:18.000Z",
    });
    await generateThreadTitle(
      hookThread(),
      "turn-1",
      archivedFirstTurn.ren,
      signal(),
      oneShotHelper(),
      renameThread,
    );
    expect(archivedFirstTurn.create).not.toHaveBeenCalled();
    expect(archivedFirstTurn.setMetadata).not.toHaveBeenCalled();
    expect(renameThread).not.toHaveBeenCalled();
  });

  it("uses the built-in style without instructions, ignoring the host's worktree instructions", async () => {
    const { ren, created } = fakeRen({ worktreeInstructions: "Use kebab-case worktree names." });
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    expect(created[0]?.prompt).toContain("never kebab-case");
    expect(created[0]?.prompt).not.toContain("Additional instructions");
    expect(created[0]?.prompt).not.toContain("kebab-case worktree");
  });

  it("uses the built-in style when ren's instructions are blank", async () => {
    const { ren, created } = fakeRen({ instructions: " \n " });
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    expect(created[0]?.prompt).not.toContain("Additional instructions");
  });

  it("creates no helper on Auto without a curated model, and runs a pinned frontier model", async () => {
    const auto = fakeRen({ providers: [] });
    await generateThreadTitle(
      hookThread(),
      "turn-1",
      auto.ren,
      signal(),
      oneShotHelper(),
      renameThread,
    );
    expect(auto.create).not.toHaveBeenCalled();
    expect(renameThread).not.toHaveBeenCalled();

    const pinned = fakeRen({ providers: [{ provider: "claude", model: "sonnet" }] });
    await generateThreadTitle(
      hookThread(),
      "turn-1",
      pinned.ren,
      signal(),
      oneShotHelper(),
      renameThread,
    );
    expect(pinned.created.map((input) => input.config.provider)).toEqual(["claude/sonnet"]);
    expect(renameThread).toHaveBeenCalledWith("t1", "sidebar eta");
  });

  it("keeps the provisional title when no model returns a usable title", async () => {
    const { ren } = fakeRen({ results: [{ status: "idle", lastMessage: "no json here" }] });
    await generateThreadTitle(hookThread(), "turn-1", ren, signal(), oneShotHelper(), renameThread);
    expect(renameThread).not.toHaveBeenCalled();
  });

  it("reuses one warm helper across threads, rotates when style instructions change, and disposes cleanly", async () => {
    const options: FakeOptions = {
      results: [
        { status: "idle", lastMessage: '{"title":"first topic"}' },
        { status: "idle", lastMessage: '{"title":"second topic"}' },
        { status: "idle", lastMessage: '{"title":"third topic"}' },
      ],
    };
    const { ren, create } = fakeRen(options);
    const helper = createWarmHelper({
      logPrefix: "[test]",
      timeoutMs: 5000,
      maxUses: 15,
      deleteThread,
    });

    await generateThreadTitle(
      hookThread({ id: "t1" }),
      "turn-1",
      ren,
      signal(),
      helper,
      renameThread,
    );
    await generateThreadTitle(
      hookThread({ id: "t2" }),
      "turn-1",
      ren,
      signal(),
      helper,
      renameThread,
    );
    expect(create).toHaveBeenCalledTimes(1);

    options.instructions = "Prefer Linear keys.";
    await generateThreadTitle(
      hookThread({ id: "t3" }),
      "turn-1",
      ren,
      signal(),
      helper,
      renameThread,
    );
    expect(create).toHaveBeenCalledTimes(2);
    expect(deleteThread).toHaveBeenCalledWith("helper-1");

    await helper.dispose();
    expect(deleteThread).toHaveBeenCalledWith("helper-2");
  });
});
