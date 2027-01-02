import { describe, expect, it, vi } from "vitest";
import type { AcpCatalogEntry } from "@ren/protocol/acp-catalog";
import { createHarnessesStore } from "./harnessesStore";
import type { RenDaemonClient } from "../daemon/daemon";
import { must } from "../../test/assert";

const QWEN: AcpCatalogEntry = {
  id: "qwen-code",
  title: "Qwen Code",
  description: "Alibaba's Qwen coding assistant",
  version: "0.26.0",
  installLink: "https://qwenlm.github.io",
  command: ["npx", "-y", "@qwen-code/qwen-code@0.26.0", "--acp"],
};

function setup(initial: Record<string, Record<string, unknown>> = {}) {
  const host = { providers: structuredClone(initial) };
  const patch = vi.fn(
    async (input: {
      providers?: Record<string, Record<string, unknown>>;
      removeProviders?: string[];
    }) => {
      for (const [id, entry] of Object.entries(input.providers ?? {}))
        host.providers[id] = { ...host.providers[id], ...entry };
      for (const id of input.removeProviders ?? []) delete host.providers[id];
      return { config: { providers: structuredClone(host.providers) } };
    },
  );
  const client = {
    config: {
      get: vi.fn(async () => ({ config: { providers: structuredClone(host.providers) } })),
      patch,
    },
    harnesses: {
      snapshot: vi.fn(async () => ({
        entries: [
          { provider: "claude", status: "ready", enabled: true },
          ...Object.entries(host.providers)
            .filter(([, e]) => e.extends === "acp")
            .map(([provider, e]) => ({
              provider,
              label: e.label,
              status: "unavailable",
              enabled: true,
              source: "custom",
            })),
        ],
      })),
      refresh: vi.fn(async () => {}),
      subscribe: vi.fn(() => () => {}),
      diagnostic: vi.fn(async () => ({ diagnostic: "" })),
    },
    admin: {
      inspectProviderInstallation: vi.fn(async () => ({
        error: null,
        installation: { canUpdate: false, inspection: { status: "not_installed" } },
      })),
      checkProviderUpdates: vi.fn(async () => ({ error: null, updateCheck: null })),
    },
  } as unknown as RenDaemonClient;
  return {
    store: createHarnessesStore(client, { syncGlobalRegistry: false }),
    client,
    patch,
    host,
  };
}

describe("harnessesStore ACP contract", () => {
  it("adds, inspects, removes, and clears cached details on re-add without overwriting external or built-in entries", async () => {
    const { store, client, patch, host } = setup({ claude: { shownModels: [] } });
    await store.retry();

    expect(await store.addHarness(QWEN)).toEqual({ ok: true });
    expect(patch).toHaveBeenCalledWith({
      providers: {
        "qwen-code": {
          extends: "acp",
          label: "Qwen Code",
          description: QWEN.description,
          command: QWEN.command,
          env: {},
        },
      },
    });
    expect(store.isAcpHarness("qwen-code")).toBe(true);
    expect(store.isAcpHarness("  QWEN-CODE ")).toBe(true);
    expect(store.isAcpHarness("claude")).toBe(false);
    expect(store.details().get("qwen-code")?.installation?.inspection?.status).toBe(
      "not_installed",
    );

    expect(await store.removeHarness("qwen-code", "Qwen Code")).toBe(true);
    expect(store.isAcpHarness("qwen-code")).toBe(false);
    expect(store.details().has("qwen-code")).toBe(false);

    vi.mocked(client.admin.inspectProviderInstallation).mockResolvedValueOnce({
      provider: "qwen-code",
      requestId: "r2",
      error: null,
      installation: { canUpdate: false, inspection: { status: "installed", version: "1.2.3" } },
    });
    expect(await store.addHarness(QWEN)).toEqual({ ok: true });
    expect(store.details().get("qwen-code")?.installation?.inspection).toEqual({
      status: "installed",
      version: "1.2.3",
    });

    patch.mockClear();
    expect(await store.removeHarness("claude", "Claude Code")).toBe(false);
    expect(patch).not.toHaveBeenCalled();

    host.providers["vt-code"] = { extends: "acp", label: "VT (mine)", env: { KEEP: "1" } };
    expect(await store.addHarness({ ...QWEN, id: "vt-code", title: "VT Code" })).toEqual({
      ok: false,
      error: null,
    });
    expect(host.providers["vt-code"]).toEqual({
      extends: "acp",
      label: "VT (mine)",
      env: { KEEP: "1" },
    });
    expect(patch).not.toHaveBeenCalled();
  });

  it("waits for the latest installation check when a subscribe reload supersedes loading -> unavailable", async () => {
    let onChanged: (() => void) | undefined;
    let qwenStatus: "loading" | "unavailable" = "loading";
    const { store, client, host } = setup();
    const currentSnapshot = () => ({
      requestId: "snap",
      generatedAt: "2026-12-20T00:00:00.000Z",
      entries: [
        { provider: "claude", status: "ready" as const, enabled: true },
        ...Object.entries(host.providers)
          .filter(([, e]) => e.extends === "acp")
          .map(([provider, e]) => ({
            provider,
            label: String(e.label),
            status: qwenStatus,
            enabled: true,
            source: "custom" as const,
          })),
      ],
    });
    vi.mocked(client.harnesses.subscribe).mockImplementation((cb) => {
      onChanged = () => cb(currentSnapshot());
      return () => {};
    });
    vi.mocked(client.harnesses.snapshot).mockImplementation(async () => currentSnapshot());
    const stop = store.open();
    await vi.waitFor(() => expect(store.harnesses()).not.toBeNull());

    const resolvers: Array<(v: unknown) => void> = [];
    vi.mocked(client.admin.inspectProviderInstallation).mockImplementation(
      () => new Promise((r) => resolvers.push(r)) as never,
    );
    let settled = false;
    const adding = store.addHarness(QWEN).then((r) => {
      settled = true;
      return r;
    });
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    qwenStatus = "unavailable";
    onChanged?.();
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));

    must(resolvers[0])({
      provider: "qwen-code",
      requestId: "r1",
      error: null,
      installation: { canUpdate: false, inspection: { status: "installed", version: "0.1.0" } },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    must(resolvers[1])({
      provider: "qwen-code",
      requestId: "r2",
      error: null,
      installation: { canUpdate: false, inspection: { status: "not_installed" } },
    });
    expect(await adding).toEqual({ ok: true });
    expect(store.details().get("qwen-code")?.installation?.inspection?.status).toBe(
      "not_installed",
    );
    stop();
  });

  it("writes nothing when config.get fails before add or remove", async () => {
    const { store, client, patch } = setup({ "vt-code": { extends: "acp", label: "VT Code" } });
    await store.retry();
    vi.mocked(client.config.get).mockRejectedValue(new Error("timed out"));
    expect(await store.addHarness(QWEN)).toEqual({
      ok: false,
      error: "Couldn't add Qwen Code. timed out",
    });
    expect(await store.removeHarness("vt-code", "VT Code")).toBe(false);
    expect(patch).not.toHaveBeenCalled();
  });
});
