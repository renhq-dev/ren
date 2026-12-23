import { createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../harnesses/accountRegistry";
import {
  AUTO_RPC,
  createAutoPick,
  describeAutoPick,
  fetchAutoPick,
  lacksFastModel,
  type AutoPick,
} from "./autoModel";
import type { HarnessCatalogEntry } from "../harnesses/models";

const catalog = [
  {
    provider: "claude",
    label: "Claude Code",
    models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5" }],
  },
  {
    provider: "antigravity",
    label: "Antigravity",
    models: [{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" }],
  },
] as unknown as HarnessCatalogEntry[];

describe("fetchAutoPick", () => {
  it("asks the plugin's auto RPC, asks the always-on plugin when the feature is off, and reads a missing RPC as unknown", async () => {
    const invokePluginRpc = vi.fn(async () => ({ kind: "none" }));
    expect(await fetchAutoPick({ invokePluginRpc }, "ren-thread-titles")).toEqual({ kind: "none" });
    expect(invokePluginRpc).toHaveBeenCalledWith("ren-thread-titles", AUTO_RPC, {});

    const turnedOff = vi.fn(async (pluginId: string) => {
      if (pluginId === "ren-thread-titles") throw new Error("Unknown plugin RPC: auto");
      return { kind: "none" };
    });
    expect(await fetchAutoPick({ invokePluginRpc: turnedOff }, "ren-thread-titles")).toEqual({
      kind: "none",
    });
    expect(turnedOff).toHaveBeenLastCalledWith("ren-auto-model", AUTO_RPC, {});

    const missing = {
      invokePluginRpc: async () => Promise.reject(new Error("Unknown plugin RPC: auto")),
    };
    expect(await fetchAutoPick(missing, "ren-prompt-predictions")).toBeNull();
  });
});

describe("describeAutoPick", () => {
  it("names the model and harness as the rest of the config surfaces do, or what Auto falls back to", () => {
    const model = (provider: string, id: string) => ({
      kind: "model" as const,
      provider,
      model: id,
    });
    const text = (pick: Parameters<typeof describeAutoPick>[0]) =>
      describeAutoPick(pick, catalog)?.text ?? null;
    expect(text(model("claude", "claude-haiku-5-5"))).toBe("Auto is using Claude Code / Haiku 5.5");
    expect(describeAutoPick(model("claude", "claude-haiku-5-5"), catalog)?.target).toMatchObject({
      modelLabel: "Haiku 5.5",
      harnessLabel: "Claude Code",
      modelBrand: "claude",
      accountTag: null,
    });
    expect(text(model("antigravity", "claude-sonnet-5-5"))).toBe(
      "Auto is using Antigravity / Claude Sonnet 5.5",
    );
    expect(text({ kind: "none" })).toBe("No model available right now");
    expect(describeAutoPick(null, catalog)).toBeNull();
  });

  it("tags an alternate account the Auto pick runs on", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    try {
      const line = describeAutoPick(
        { kind: "model", provider: "claude-alt", model: "claude-haiku-5-5" },
        catalog,
      );
      expect(line?.target?.accountTag).toBe("Alternate");
      expect(line?.target?.harnessLabel).toBe("Claude Code");
    } finally {
      resetRegisteredAlternateAccounts();
    }
  });
});

describe("lacksFastModel", () => {
  it("holds only on Auto, once the host says it has no fast model", () => {
    expect(lacksFastModel(null, { kind: "not-installed" })).toBe(true);
    expect(lacksFastModel({ provider: "codex" }, { kind: "not-installed" })).toBe(false);
    expect(lacksFastModel(null, { kind: "none" })).toBe(false);
    expect(lacksFastModel(null, null)).toBe(false);
  });
});

describe("createAutoPick", () => {
  it("asks each host it is given, never shows one host's answer for another, and drops a reply that lands late", async () => {
    const answers: AutoPick[] = [
      { kind: "model", provider: "claude", model: "claude-haiku-5-5" },
      { kind: "model", provider: "codex", model: "gpt-6.1-terra" },
    ];
    let settleLate: (pick: AutoPick | null) => void = () => {};
    const load = vi.fn(async (_host: object) => answers.shift() ?? null);
    const [host, setHost] = createSignal<object | null>(null);
    const { pick, dispose } = createRoot((dispose) => ({
      pick: createAutoPick(host, load),
      dispose,
    }));
    const flush = () => new Promise((resolve) => setTimeout(resolve));
    const first = {};
    const second = {};

    expect(load).not.toHaveBeenCalled();
    setHost(first);
    await flush();
    expect(pick()).toEqual({ kind: "model", provider: "claude", model: "claude-haiku-5-5" });

    setHost(second);
    expect(pick()).toBeNull();
    await flush();
    expect(pick()).toEqual({ kind: "model", provider: "codex", model: "gpt-6.1-terra" });
    expect(load.mock.calls).toEqual([[first], [second]]);

    load.mockImplementationOnce(() => new Promise((resolve) => (settleLate = resolve)));
    setHost(first);
    setHost(null);
    settleLate({ kind: "none" });
    await flush();
    expect(pick()).toBeNull();
    dispose();
  });

  it("keeps the last answer on screen while the same host is asked again", async () => {
    let settle: (pick: AutoPick | null) => void = () => {};
    const load = vi.fn(
      (_host: object) => new Promise<AutoPick | null>((resolve) => (settle = resolve)),
    );
    const [catalog, setCatalog] = createSignal<readonly string[]>([]);
    const host = {};
    const { pick, dispose } = createRoot((dispose) => ({
      pick: createAutoPick(() => (catalog() ? host : null), load),
      dispose,
    }));
    const flush = () => new Promise((resolve) => setTimeout(resolve));

    settle({ kind: "none" });
    await flush();
    expect(pick()).toEqual({ kind: "none" });

    setCatalog(["codex"]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(pick()).toEqual({ kind: "none" });
    settle({ kind: "model", provider: "codex", model: "gpt-5.4-mini" });
    await flush();
    expect(pick()).toEqual({ kind: "model", provider: "codex", model: "gpt-5.4-mini" });
    dispose();
  });
});
