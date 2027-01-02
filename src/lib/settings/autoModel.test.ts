import { createRoot, createSignal, flush } from "solid-js";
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
    harnessId: "claude",
    label: "Claude Code",
    models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5" }],
  },
  {
    harnessId: "antigravity",
    label: "Antigravity",
    models: [{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" }],
  },
] as unknown as HarnessCatalogEntry[];

describe("fetchAutoPick", () => {
  it("asks the canonical always-on auto-model RPC and reads a missing RPC as unknown", async () => {
    const invokePluginRpc = vi.fn(async () => ({ kind: "none" }));
    expect(await fetchAutoPick({ invokePluginRpc }, "ren-thread-titles")).toEqual({ kind: "none" });
    expect(invokePluginRpc).toHaveBeenCalledWith("ren-auto-model", AUTO_RPC, {});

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
    expect(text(model("claude", "claude-haiku-5-5"))).toBe(
      "Auto is using Claude Code / Haiku 5.5.",
    );
    expect(describeAutoPick(model("claude", "claude-haiku-5-5"), catalog)?.target).toMatchObject({
      modelLabel: "Haiku 5.5",
      harnessLabel: "Claude Code",
      modelBrand: "claude",
      accountTag: null,
    });
    expect(text(model("antigravity", "claude-sonnet-5-5"))).toBe(
      "Auto is using Antigravity / Claude Sonnet 5.5.",
    );
    expect(text({ kind: "none" })).toBe("No model available right now.");
    expect(describeAutoPick(null, catalog)).toBeNull();
  });

  it("tags an alternate account the Auto pick runs on", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    flush();
    try {
      const line = describeAutoPick(
        { kind: "model", provider: "claude-alt", model: "claude-haiku-5-5" },
        catalog,
      );
      expect(line?.target?.accountTag).toBe("Alternate");
      expect(line?.target?.harnessLabel).toBe("Claude Code");
    } finally {
      resetRegisteredAlternateAccounts();
      flush();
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
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    const first = {};
    const second = {};

    flush();
    expect(load).not.toHaveBeenCalled();
    setHost(first);
    await settle();
    expect(pick()).toEqual({ kind: "model", provider: "claude", model: "claude-haiku-5-5" });

    setHost(second);
    flush();
    expect(pick()).toBeNull();
    await settle();
    expect(pick()).toEqual({ kind: "model", provider: "codex", model: "gpt-6.1-terra" });
    expect(load.mock.calls).toEqual([[first], [second]]);

    load.mockImplementationOnce(() => new Promise((resolve) => (settleLate = resolve)));
    setHost(first);
    flush();
    setHost(null);
    flush();
    settleLate({ kind: "none" });
    await settle();
    expect(pick()).toBeNull();
    dispose();
  });

  it("keeps the last answer on screen while the same host is asked again", async () => {
    let settleLate: (pick: AutoPick | null) => void = () => {};
    const load = vi.fn(
      (_host: object) => new Promise<AutoPick | null>((resolve) => (settleLate = resolve)),
    );
    const [catalog, setCatalog] = createSignal<readonly string[]>([]);
    const host = {};
    const { pick, dispose } = createRoot((dispose) => ({
      pick: createAutoPick(() => (catalog() ? host : null), load),
      dispose,
    }));
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    flush();
    settleLate({ kind: "none" });
    await settle();
    expect(pick()).toEqual({ kind: "none" });

    setCatalog(["codex"]);
    flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(pick()).toEqual({ kind: "none" });
    settleLate({ kind: "model", provider: "codex", model: "gpt-5.4-mini" });
    await settle();
    expect(pick()).toEqual({ kind: "model", provider: "codex", model: "gpt-5.4-mini" });
    dispose();
  });

  it("coalesces and caches settled picks by source and cacheKey, invalidating when cacheKey changes while keeping the previous pick visible", async () => {
    let resolveLoad: (pick: AutoPick | null) => void = () => {};
    const load = vi.fn(
      (_host: object) => new Promise<AutoPick | null>((resolve) => (resolveLoad = resolve)),
    );
    const host = {};
    const [key, setKey] = createSignal("v1");
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    const first = createRoot((dispose) => ({
      pick: createAutoPick(() => host, load, key),
      dispose,
    }));
    const second = createRoot((dispose) => ({
      pick: createAutoPick(() => host, load, key),
      dispose,
    }));
    flush();
    expect(load).toHaveBeenCalledTimes(1);

    resolveLoad({ kind: "model", provider: "claude", model: "haiku" });
    await settle();
    expect(first.pick()).toEqual({ kind: "model", provider: "claude", model: "haiku" });
    expect(second.pick()).toEqual({ kind: "model", provider: "claude", model: "haiku" });
    first.dispose();
    second.dispose();

    const remount = createRoot((dispose) => ({
      pick: createAutoPick(() => host, load, key),
      dispose,
    }));
    flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(remount.pick()).toEqual({ kind: "model", provider: "claude", model: "haiku" });

    setKey("v2");
    flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(remount.pick()).toEqual({ kind: "model", provider: "claude", model: "haiku" });
    resolveLoad({ kind: "none" });
    await settle();
    expect(remount.pick()).toEqual({ kind: "none" });
    remount.dispose();

    const [fresh, setFresh] = createSignal(false);
    const detail = createRoot((dispose) => ({
      pick: createAutoPick(() => host, load, key, fresh),
      dispose,
    }));
    flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(detail.pick()).toEqual({ kind: "none" });

    setFresh(true);
    flush();
    expect(load).toHaveBeenCalledTimes(3);
    expect(detail.pick()).toEqual({ kind: "none" });
    resolveLoad({ kind: "model", provider: "codex", model: "mini" });
    await settle();
    expect(detail.pick()).toEqual({ kind: "model", provider: "codex", model: "mini" });
    detail.dispose();
  });
});
