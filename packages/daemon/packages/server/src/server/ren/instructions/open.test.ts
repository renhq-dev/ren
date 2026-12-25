import type { RenApi } from "@ren/client";
import type { PluginSessionOpenRequest } from "@ren/plugin/server";
import type { AppliedOpen, InstructionsFile } from "@ren/protocol/ren/instructions";
import { modelFamily } from "@ren/protocol/ren/model-family";
import { describe, expect, it, vi } from "vitest";
import { createOpenHook } from "./open.js";

const NOW = "2026-12-19T10:00:00.000Z";
const entry = (text: string) => ({ text, updatedAt: NOW });
const FILE: InstructionsFile = {
  harnesses: { claude: entry("Claude Code text."), antigravity: entry("Antigravity text.") },
  families: { opus: entry("Opus text.") },
  models: { "kimi-k3": entry("Kimi text.") },
};

interface Fake {
  extendsMap?: Record<string, string>;
  defaults?: Record<string, string>;
}

function fakeRen(fake: Fake): RenApi {
  return {
    config: {
      get: vi.fn(async () => {
        throw new Error("should not call ren.config.get");
      }),
    },
    providers: {
      snapshot: async () => ({
        entries: Object.entries(fake.defaults ?? {}).map(([provider, model]) => ({
          provider,
          models: [
            { id: "other", isDefault: false },
            { id: model, isDefault: true },
          ],
        })),
      }),
    },
  } as unknown as RenApi;
}

function request(overrides: Partial<PluginSessionOpenRequest> = {}): PluginSessionOpenRequest {
  const { capabilities, ...rest } = overrides;
  return {
    agentId: "t1",
    workspaceId: "w1",
    provider: "claude",
    model: "claude-opus-5-5",
    cwd: "/repo",
    reason: "resume",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    capabilities: {
      tools: true,
      disabledTools: [],
      appendSystemPrompt: true,
      mcpServers: true,
      ...capabilities,
    },
    appendSystemPrompt: ["Thread links nudge."],
    tools: [],
    env: {},
    mcpServers: {},
    ...rest,
  };
}

function mount(
  file: InstructionsFile | Error = FILE,
  extraNudges?: Array<(request: PluginSessionOpenRequest) => string | null>,
) {
  const opens: Array<[string, AppliedOpen]> = [];
  const log = vi.fn();
  const reads = { count: 0 };
  const open = (overrides: Partial<PluginSessionOpenRequest>, fake: Fake = {}) => {
    const hook = createOpenHook({
      readInstructions: async () => {
        reads.count++;
        if (file instanceof Error) throw file;
        return file;
      },
      recordOpen: async (id, opened) => {
        opens.push([id, opened]);
      },
      parentHarness: (provider) => fake.extendsMap?.[provider] ?? provider,
      ...(extraNudges !== undefined ? { extraNudges } : {}),
      familyOf: modelFamily,
      now: () => (reads.count ? "late" : NOW),
      log,
    });
    return hook({ request: request(overrides) }, { ren: fakeRen(fake) });
  };
  return { open, opens, log };
}

describe("instructions open hook", () => {
  it("appends the harness, then the family, after earlier plugin instructions", async () => {
    const { open, opens } = mount();
    const result = await open({});
    expect(result?.appendSystemPrompt).toEqual([
      "Thread links nudge.",
      "Claude Code text.",
      "Opus text.",
    ]);
    expect(opens).toEqual([["t1", { provider: "claude", at: NOW }]]);
  });

  it("applies a family in every harness that runs it", async () => {
    const { open } = mount();
    const result = await open({ provider: "antigravity" });
    expect(result?.appendSystemPrompt).toEqual([
      "Thread links nudge.",
      "Antigravity text.",
      "Opus text.",
    ]);
  });

  it("uses the harness default when no model was picked, and only the harness layer when that is unknown", async () => {
    const { open } = mount();
    const unpicked = await open({ model: null }, { defaults: { claude: "claude-opus-5-5" } });
    expect(unpicked?.appendSystemPrompt).toEqual([
      "Thread links nudge.",
      "Claude Code text.",
      "Opus text.",
    ]);
    const unknown = await open({ model: null });
    expect(unknown?.appendSystemPrompt).toEqual(["Thread links nudge.", "Claude Code text."]);
  });

  it("keys the harness layer synchronously by the parent harness for an extra account without config IPC", async () => {
    const { open, opens } = mount();
    const result = await open(
      { provider: "claude-work", model: "claude-sonnet-5-5" },
      { extendsMap: { "claude-work": "claude" } },
    );
    expect(result?.appendSystemPrompt).toEqual(["Thread links nudge.", "Claude Code text."]);
    expect(opens[0]?.[1].provider).toBe("claude-work");
  });

  it("falls back to the exact model row, and to nothing for an unknown model", async () => {
    const { open } = mount();
    const exact = await open({ provider: "codex", model: "kimi-k3" });
    expect(exact?.appendSystemPrompt).toEqual(["Thread links nudge.", "Kimi text."]);
    expect(await open({ provider: "codex", model: "mystery" })).toBeUndefined();
  });

  it("covers threads without a workspace, but leaves background helpers, internal generators, history reads, and harnesses that ignore appended instructions alone", async () => {
    const { open, opens } = mount();
    expect(await open({ background: true })).toBeUndefined();
    expect(await open({ internal: true, title: "Commit generator" })).toBeUndefined();
    expect(await open({ purpose: "history" })).toBeUndefined();
    expect(
      await open({
        capabilities: {
          tools: true,
          disabledTools: [],
          appendSystemPrompt: false,
          mcpServers: true,
        },
      }),
    ).toBeUndefined();
    expect(opens).toEqual([]);
    expect(await open({ workspaceId: null })).toBeDefined();
  });

  it("never fails the open when the file can't be read and still appends extra nudges", async () => {
    const { open, log } = mount(new Error("EACCES"), [() => "Extra nudge."]);
    const result = await open({});
    expect(result?.appendSystemPrompt).toEqual(["Thread links nudge.", "Extra nudge."]);
    expect(log).toHaveBeenCalled();
  });
});
