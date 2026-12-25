import { describe, expect, it } from "vitest";
import { familyLabel, modelFamily } from "./model-family.js";

const LIVE_CATALOGS: Record<string, Record<string, string | null>> = {
  claude: {
    "claude-opus-5-5": "opus",
    "claude-opus-5": "opus",
    "claude-fable-5-2": "fable",
    "claude-fable-5-1": "fable",
    "claude-fable-5": "fable",
    "claude-opus-4-8[1m]": "opus",
    "claude-opus-4-8": "opus",
    "claude-sonnet-5-5": "sonnet",
    "claude-sonnet-5": "sonnet",
    "claude-sonnet-5[1m]": "sonnet",
    "claude-opus-4-7[1m]": "opus",
    "claude-opus-4-7": "opus",
    "claude-opus-4-6[1m]": "opus",
    "claude-opus-4-6": "opus",
    "claude-sonnet-4-6[1m]": "sonnet",
    "claude-sonnet-4-6": "sonnet",
    "claude-haiku-5-5": "haiku",
    "claude-haiku-4-5": "haiku",
  },
  codex: {
    "gpt-6.3-astra": "gpt-6",
    "gpt-6.2-astra": "gpt-6",
    "gpt-6.2-sol": "gpt-6",
    "gpt-6.1-terra": "gpt-6",
    "gpt-6.1-sol": "gpt-6",
    "gpt-6-astra": "gpt-6",
    "gpt-6-sol": "gpt-6",
    "gpt-6-luna": "gpt-6",
    "gpt-5.6-luna": "gpt-5",
  },
  antigravity: {
    "gemini-4-neon": "gemini-neon",
    "gemini-4-carbon": "gemini-carbon",
    "gemini-helium": "gemini-helium",
    "gemini-4-hydrogen": "gemini-hydrogen",
    "gemini-pro-orchestrator-neon": null,
    "gemini-pro-orchestrator": null,
    "claude-opus-5-5": "opus",
    "claude-sonnet-5-5": "sonnet",
  },
  opencode: {
    "opencode/deepseek-v4.1-flash-free": null,
    "opencode/muse-ember-1.1-free": null,
    "opencode/subq-savant-1.4-free": null,
    "opencode/flint-v1.1-free": null,
    "google-ai-plan/gemini-4-neon": "gemini-neon",
    "opencode/hy4-flash-free": null,
    "google-ai-plan/gemini-4-hydrogen": "gemini-hydrogen",
    "google-ai-plan/gemini-4-carbon": "gemini-carbon",
    "opencode/iceman-free": null,
    "lithosai/deepseek-ai/DeepSeek-V4.1-Flash-fast": null,
    "lithosai/deepseek-ai/DeepSeek-V4.1-Flash": null,
    "lithosai/deepseek-ai/DeepSeek-V4.1-Flash-ultra": null,
    "opencode/nemotron-3.5-super-vl-free": null,
    "opencode/mimo-v2.6-flash-free": null,
    "lithosai/zai-org/GLM-5.3-Flash-ultra": null,
    "lithosai/zai-org/GLM-5.3-Flash": null,
    "lithosai/zai-org/GLM-5.3": null,
    "google-ai-plan/gemini-3.5-flash-lite": "gemini-flash-lite",
    "google-ai-plan/gemini-flash-lite-latest": "gemini-flash-lite",
  },
};

describe("modelFamily", () => {
  for (const [harness, models] of Object.entries(LIVE_CATALOGS)) {
    it(`maps every model in the live ${harness} catalog`, () => {
      for (const [model, family] of Object.entries(models)) {
        expect([model, modelFamily(model)?.key ?? null]).toEqual([model, family]);
      }
    });
  }

  it("names families for display", () => {
    expect(modelFamily("claude-opus-5-5")).toEqual({ key: "opus", label: "Opus" });
    expect(modelFamily("gpt-6.3-astra")).toEqual({ key: "gpt-6", label: "GPT-6" });
    expect(modelFamily("gemini-4-neon")).toEqual({ key: "gemini-neon", label: "Gemini Neon" });
    expect(modelFamily("gemini-2.5-pro")).toEqual({ key: "gemini-pro", label: "Gemini Pro" });
    expect(modelFamily("gemini-3.5-flash-lite")).toEqual({
      key: "gemini-flash-lite",
      label: "Gemini Flash Lite",
    });
  });

  it("names a family from its key alone, matching the label of its models", () => {
    for (const model of [
      "claude-opus-5-5",
      "gpt-6.3-astra",
      "gemini-4-neon",
      "gemini-3.5-flash-lite",
    ]) {
      const family = modelFamily(model)!;
      expect(familyLabel(family.key)).toBe(family.label);
    }
    expect(familyLabel("mystery")).toBe("mystery");
  });

  it("keeps a family across harnesses and future versions", () => {
    expect(modelFamily("claude-opus-6")?.key).toBe("opus");
    expect(modelFamily("anthropic/claude-opus-5-5")?.key).toBe("opus");
    expect(modelFamily("gpt-7.1-astra")?.key).toBe("gpt-7");
    expect(modelFamily("gemini-5-neon")?.key).toBe("gemini-neon");
  });

  it("leaves unknown and empty models without a family", () => {
    expect(modelFamily("kimi-k3")).toBeNull();
    expect(modelFamily("")).toBeNull();
    expect(modelFamily(null)).toBeNull();
    expect(modelFamily("gemini-")).toBeNull();
    expect(modelFamily("model-constructor-1")).toBeNull();
  });
});
