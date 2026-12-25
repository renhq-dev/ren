import type { RenProviderSnapshotResult } from "@ren/client";
import { describe, expect, it } from "vitest";
import { resolveAutoPick } from "../auto-rpc.js";
import { findCuratedFallbacks, findCuratedModels } from "./curated-models.js";

const snapshot = (
  harnesses: Record<string, readonly string[]>,
  extra: Record<string, unknown> = {},
) =>
  ({
    entries: Object.entries(harnesses).map(([provider, ids]) => ({
      provider,
      status: "ready",
      enabled: true,
      models: ids.map((id, index) => ({ provider, id, label: id, isDefault: index === 0 })),
      ...extra,
    })),
  }) as unknown as RenProviderSnapshotResult;

const found = (harnesses: Record<string, readonly string[]>) =>
  findCuratedModels(snapshot(harnesses)).map(({ entry, model }) => `${entry.provider}:${model.id}`);

describe("findCuratedModels", () => {
  it("matches a curated ID behind a vendor prefix, a date suffix, or different casing", () => {
    for (const id of [
      "claude-haiku-4-5",
      "claude-haiku-4-5-20251001",
      "anthropic/claude-haiku-4-5",
      "anthropic/Claude-Haiku-4-5-20251001",
    ]) {
      expect(found({ opencode: [id] })).toEqual([`opencode:${id}`]);
    }
  });

  it("never matches a frontier model or part of an ID", () => {
    expect(
      found({
        claude: ["claude-opus-5-6", "claude-sonnet-5-6"],
        codex: ["gpt-6.3-astra", "gpt-5.4", "gpt-5.4-mini-high", "gpt-5.4-mini-2026"],
        antigravity: ["gemini-pro", "gemini-4-neon", "gemini-3-flash-image"],
        opencode: ["a/b/claude-haiku-5-5", "claude-haiku-5-5/pro", "mini", "flash"],
      }),
    ).toEqual([]);
  });

  it("ranks by model first, then built-in harnesses ahead of extra accounts", () => {
    expect(
      found({
        "claude-alt": ["claude-haiku-5-5"],
        opencode: ["openai/gpt-5.4-mini", "anthropic/claude-haiku-5-5"],
        codex: ["gpt-5.4-mini"],
        claude: ["claude-haiku-4-5", "claude-haiku-4-5-20251001", "claude-haiku-5-5"],
      }),
    ).toEqual([
      "claude:claude-haiku-5-5",
      "opencode:anthropic/claude-haiku-5-5",
      "claude-alt:claude-haiku-5-5",
      "claude:claude-haiku-4-5",
      "claude:claude-haiku-4-5-20251001",
      "codex:gpt-5.4-mini",
      "opencode:openai/gpt-5.4-mini",
    ]);
  });

  it("leaves out harnesses that are turned off", () => {
    expect(
      findCuratedModels(snapshot({ claude: ["claude-haiku-5-5"] }, { enabled: false })),
    ).toEqual([]);
  });
});

describe("findCuratedFallbacks", () => {
  const order = (harnesses: Record<string, readonly string[]>) =>
    findCuratedFallbacks(snapshot(harnesses)).map(
      ({ entry, model }) => `${entry.provider}:${model.id}`,
    );

  it("tries another built-in harness second, and an extra account never before its primary for the same model", () => {
    expect(
      order({
        "claude-alt": ["claude-haiku-4-5"],
        claude: ["claude-haiku-4-5", "claude-haiku-5-5"],
        pi: ["openai/gpt-5.4-mini", "openai-codex/gpt-5.4-mini"],
      }),
    ).toEqual([
      "claude:claude-haiku-5-5",
      "pi:openai/gpt-5.4-mini",
      "claude:claude-haiku-4-5",
      "claude-alt:claude-haiku-4-5",
      "pi:openai-codex/gpt-5.4-mini",
    ]);
  });

  it("keeps every harness's own models in priority order, and built-in harnesses ahead for the same model", () => {
    const models = ["claude-haiku-5-5", "claude-haiku-4-5", "gpt-5.4-mini"];
    const offers = Array.from({ length: 8 }, (_, bits) =>
      models.filter((_model, index) => bits & (1 << index)),
    );
    for (const claude of offers) {
      for (const codex of offers) {
        for (const extra of offers) {
          for (const other of offers) {
            const harnesses = { "claude-alt": extra, "codex-alt": other, codex, claude };
            const picks = order(harnesses);
            const at = (harness: string, model: string) => picks.indexOf(`${harness}:${model}`);
            expect(picks).toHaveLength(claude.length + codex.length + extra.length + other.length);
            expect(picks[0]).toBe(found(harnesses)[0]);
            for (const [harness, ids] of Object.entries(harnesses)) {
              const positions = ids.map((id) => at(harness, id));
              expect(positions).toEqual(positions.toSorted((a, b) => a - b));
              if (!harness.endsWith("-alt")) continue;
              for (const id of ids) {
                expect(at("claude", id)).toBeLessThan(at(harness, id));
                expect(at("codex", id)).toBeLessThan(at(harness, id));
              }
            }
          }
        }
      }
    }
  });

  it("keeps an extra account in priority order when no built-in harness has its model", () => {
    expect(order({ codex: ["gpt-5.4-mini"], "claude-alt": ["claude-haiku-5-5"] })).toEqual([
      "claude-alt:claude-haiku-5-5",
      "codex:gpt-5.4-mini",
    ]);
    expect(
      order({
        claude: ["claude-haiku-5-5", "claude-haiku-4-5"],
        gemini: ["gemini-2.5-flash"],
        "codex-alt": ["gpt-5.4-mini"],
      }),
    ).toEqual([
      "claude:claude-haiku-5-5",
      "codex-alt:gpt-5.4-mini",
      "gemini:gemini-2.5-flash",
      "claude:claude-haiku-4-5",
    ]);
    expect(
      order({ "codex-alt": ["gpt-5.4-mini", "gpt-5.4-nano"], "pi-alt": ["openai/gpt-5.4-nano"] }),
    ).toEqual(["codex-alt:gpt-5.4-mini", "pi-alt:openai/gpt-5.4-nano", "codex-alt:gpt-5.4-nano"]);
  });
});

describe("resolveAutoPick", () => {
  const helper = (...skipped: string[]) => ({
    skippedUntil: (provider: string) => (skipped.includes(provider) ? Date.now() + 60_000 : null),
  });

  it("names the model Auto runs next, and tells a usage limit apart from no curated model", () => {
    const both = snapshot({
      claude: ["claude-opus-5-6", "claude-haiku-5-5"],
      codex: ["gpt-5.4-mini"],
    });
    expect(resolveAutoPick(both, helper())).toEqual({
      kind: "model",
      provider: "claude",
      model: "claude-haiku-5-5",
    });
    expect(resolveAutoPick(both, helper("claude"))).toEqual({
      kind: "model",
      provider: "codex",
      model: "gpt-5.4-mini",
    });
    expect(resolveAutoPick(both, helper("claude", "codex"))).toEqual({ kind: "none" });
    expect(resolveAutoPick(snapshot({ claude: ["claude-opus-5-6"] }), helper())).toEqual({
      kind: "not-installed",
    });
    expect(resolveAutoPick(snapshot({}), null)).toEqual({ kind: "not-installed" });
  });

  it("doesn't report a missing model while a harness is still loading", () => {
    expect(resolveAutoPick(snapshot({ claude: [] }, { status: "loading" }), helper())).toEqual({
      kind: "loading",
    });
  });
});
