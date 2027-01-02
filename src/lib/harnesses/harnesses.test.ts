import { asHostId, type HostId } from "../daemon/hostRef";
import { flush, createRoot, createSignal } from "solid-js";
import { must } from "../../test/assert";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveHarnessEntry } from "./models";
import { createRenDaemonClient } from "../daemon/client";
import type { ProjectsHost } from "../daemon/projects";
import type { RenDaemonClient } from "../daemon/daemon";
import { createPrimaryCatalog } from "./hostCatalog";
import { compareHarnesses, hostHarnessCatalog, primaryHarnessCatalog } from "./harnesses";

const model = (id: string, thinkingOptions: Array<{ id: string; label: string }> = []) => ({
  id,
  label: id.toUpperCase(),
  thinkingOptions,
});
const mode = (id: string) => ({ id, label: id, icon: "Shield" });
const ready = (provider: string, ...models: string[]) => ({
  provider,
  label: provider,
  status: "ready",
  enabled: true,
  defaultModeId: "ask",
  models: models.map((id) => model(id)),
  modes: [mode("ask")],
});
const client = (providers: {
  entries?: unknown[];
  snapshot?: () => Promise<unknown>;
  listModels?: () => Promise<unknown>;
  listModes?: () => Promise<unknown>;
}) =>
  ({
    harnesses: { snapshot: async () => ({ entries: providers.entries ?? [] }), ...providers },
  }) as unknown as RenDaemonClient;
const offline = () => Promise.reject(new Error("offline"));

afterEach(() => vi.unstubAllGlobals());

describe("harnesses contract", () => {
  it("persists v1 catalog fields and reuses the hydrated model and permissions on refresh", async () => {
    const key = "ren.providerMeta.v1";
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (name: string) => data.get(name) ?? null,
      setItem: (name: string, value: string) => data.set(name, value),
    });
    const entry = {
      ...ready("codex-work"),
      extends: "codex",
      models: [
        { ...model("gpt", [{ id: "high", label: "High" }]), defaultThinkingOptionId: "high" },
      ],
    };
    const host = client({ entries: [entry] });
    await primaryHarnessCatalog.load(host);
    const stored = JSON.parse(data.get(key) ?? "null") as { catalog: Record<string, unknown>[] };
    const saved = must(stored.catalog[0]);
    expect(saved).toMatchObject({
      provider: "codex-work",
      parentProvider: "codex",
      defaultModeId: "ask",
      modes: entry.modes,
      models: entry.models,
    });
    expect(Object.keys(saved)).not.toContain("harnessId");
    expect(Object.keys(saved)).not.toContain("permissions");
    vi.resetModules();
    await (await import("../i18n/runtime")).initI18n();
    const { primaryHarnessCatalog: restored } = await import("./harnesses");
    const first = restored.getKnown("codex-work");
    expect(first).toMatchObject({
      harnessId: "codex-work",
      parentHarnessId: "codex",
      defaultPermissionId: "ask",
      permissions: entry.modes,
      models: [{ reasoningOptions: entry.models[0]?.thinkingOptions, defaultReasoningId: "high" }],
    });
    await restored.load(host);
    expect(restored.getKnown("codex-work")).toBe(first);
  });

  it("hydrates primary icons and picker accounts on boot without leaking them to peers", async () => {
    const work = {
      ...ready("codex-work", "private"),
      parentProvider: "codex",
      accountLabel: "Studio",
    };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) =>
        key === "ren.providerMeta.v1" ? JSON.stringify({ catalog: [work] }) : null,
    });
    vi.resetModules();
    await (await import("../i18n/runtime")).initI18n();
    const { createRoot, createSignal, flush } = await import("solid-js");
    const { fakeHostRegistry } = await import("../../test/fakeHostRegistry");
    const { fakeDaemon } = await import("../../test/fakeDaemon");
    const { resolveParentHarness, resolveModelBrand } = await import("./models");
    expect(resolveParentHarness("codex-work")).toBe("codex");
    expect(resolveModelBrand("private", "codex-work")).toBe("openai");
    const { dispose, scope, setHostId } = createRoot((dispose) => {
      const [hostId, setHostId] = createSignal<HostId | null>(null);
      const scope = fakeHostRegistry(fakeDaemon()).select({ hostId });
      return { dispose, scope, setHostId };
    });
    expect(scope.alternateAccounts()).toMatchObject([
      { id: "codex-work", parentHarnessId: "codex", label: "Studio" },
    ]);
    setHostId(asHostId("peer"));
    flush();
    expect(scope.alternateAccounts()).toEqual([]);
    dispose();
  });

  it("loads stored lists, preserves removed entries until fetched, and keeps ref stability", async () => {
    const entry = {
      provider: "claude",
      label: "Claude",
      defaultModeId: "ask",
      models: [model("b")],
      modes: [],
    };
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", {
      getItem: () =>
        JSON.stringify({
          catalog: [entry],
          missing: [
            {
              provider: "pi",
              label: "Pi",
              defaultModeId: null,
              models: [model("p")],
              modes: [mode("ask")],
            },
          ],
        }),
    });
    vi.resetModules();
    await (await import("../i18n/runtime")).initI18n();
    const restored = await import("./harnesses");
    expect(restored.primaryHarnessCatalog.getKnown("pi")).toMatchObject({
      models: [{ id: "p" }],
      permissions: [{ id: "ask" }],
    });
    expect(restored.primaryHarnessCatalog.getKnown("claude")).toEqual({
      harnessId: "claude",
      label: "Claude",
      defaultPermissionId: "ask",
      models: [{ id: "b", label: "B", reasoningOptions: [] }],
      permissions: [],
    });

    const [, codex] = (await primaryHarnessCatalog.load(
      client({ entries: [ready("claude", "b"), ready("codex", "a")] }),
    ))!.entries;
    const next = (await primaryHarnessCatalog.load(
      client({ entries: [ready("claude", "b", "d"), ready("codex", "a")] }),
    ))!.entries;
    expect(next.find((e) => e.harnessId === "codex")).toBe(codex);
    expect(next.find((e) => e.harnessId === "claude")?.models.map((m) => m.id)).toEqual(["b", "d"]);

    await primaryHarnessCatalog.load(client({ entries: [ready("claude", "b")] }));
    expect(
      await primaryHarnessCatalog.fetchEntry(
        client({ listModels: offline, listModes: offline }),
        "codex",
      ),
    ).toMatchObject({ models: [{ id: "a" }] });
    const fetched = await primaryHarnessCatalog.fetchEntry(
      client({
        listModels: async () => ({ models: [model("c")] }),
        listModes: async () => ({ modes: [mode("plan")] }),
      }),
      "codex",
    );
    expect(fetched).toMatchObject({ models: [{ id: "c" }], permissions: [{ id: "plan" }] });
    expect(resolveHarnessEntry(next, "codex", { ...fetched, harnessId: "pi" })).toMatchObject({
      harnessId: "codex",
    });
    expect(resolveHarnessEntry([], "codex", { ...fetched, harnessId: "pi" })).toBeNull();
  });

  it("isolates host catalogs, drops stale/disconnected loads, and hands live subscribers the newest snapshot", async () => {
    vi.resetModules();
    await (await import("../i18n/runtime")).initI18n();
    const h = await import("./harnesses");
    let finish!: () => void;
    const snapshot = vi
      .fn()
      .mockReturnValueOnce(
        new Promise((r) => (finish = () => r({ entries: [ready("codex", "a")] }))),
      )
      .mockResolvedValue({ entries: [{ ...ready("codex", "a"), enabled: false }] });
    const host = client({ snapshot });

    const older = h.primaryHarnessCatalog.load(host);
    const coalesced = h.primaryHarnessCatalog.load(host);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(await h.primaryHarnessCatalog.load(host, undefined, { force: true })).toEqual({
      entries: [],
      settled: true,
      loading: [],
    });
    expect(snapshot).toHaveBeenCalledTimes(2);
    finish();
    flush();
    expect(await older).toEqual({ entries: [], settled: true, loading: [] });
    expect(await coalesced).toEqual({ entries: [], settled: true, loading: [] });
    expect(h.primaryHarnessCatalog.getKnown("codex")).toBeNull();

    const peer = client({
      entries: [
        ready("gemini", "flash"),
        { ...ready("claude-work", "opus"), label: "Work", extends: "claude" },
      ],
    });
    expect(
      (await h.hostHarnessCatalog(peer).load(peer))?.entries.map(
        ({ label, parentHarnessId, accountLabel }) => [label, parentHarnessId, accountLabel],
      ),
    ).toEqual([
      ["Claude Code (Work)", "claude", "Work"],
      ["Gemini CLI", undefined, undefined],
    ]);
    expect(h.primaryHarnessCatalog.getKnown("gemini")).toBeNull();
    const down = client({ snapshot: offline });
    expect(await h.hostHarnessCatalog(down).load(down)).toEqual({
      entries: [],
      settled: false,
      loading: [],
    });

    const replies: Array<() => void> = [];
    let ids = ["m1"];
    const multi = {
      harnesses: {
        snapshot: () => {
          const entries = [ready("gemini", ...ids)];
          return new Promise((resolve) => replies.push(() => resolve({ entries })));
        },
        listModels: async () => null,
        listModes: async () => null,
      },
    } as unknown as RenDaemonClient;
    const subA = h.hostHarnessCatalog(multi).load(multi);
    ids = ["m2"];
    let openB = true;
    const subB = h.hostHarnessCatalog(multi).load(multi, () => openB);
    expect(replies).toHaveLength(1);
    openB = false;
    must(replies[0])();
    expect(await subB).toBeNull();
    expect((await subA)?.entries.flatMap((e) => e.models.map((m) => m.id))).toEqual(["m1"]);

    const forcedA = h.hostHarnessCatalog(multi).load(multi);
    ids = ["m3"];
    let openForced = true;
    const forcedB = h.hostHarnessCatalog(multi).load(multi, () => openForced, { force: true });
    expect(replies).toHaveLength(3);
    openForced = false;
    replies
      .slice(1)
      .toReversed()
      .forEach((r) => r());
    expect(await forcedB).toBeNull();
    expect((await forcedA)?.entries.flatMap((e) => e.models.map((m) => m.id))).toEqual(["m3"]);
  });

  it("shares a harnessId subscription and snapshot until the last host scope leaves", async () => {
    const replies: Array<(harnessId: string) => void> = [];
    const snapshot = vi.fn(
      () =>
        new Promise((resolve) =>
          replies.push((harnessId) => resolve({ entries: [ready(harnessId, "m")] })),
        ),
    );
    const release = vi.fn();
    const subscribe = vi.fn((_update: () => void, _options: { onRestored: () => void }) => release);
    const providers = { snapshot, subscribe };
    const first = client(providers);
    const second = client(providers);
    const [active, setActive] = createSignal(first);
    const { registry, dispose } = createRoot((dispose) => ({
      registry: fakeHostRegistry(
        fakeDaemon({
          hostPool: fakeHostPool({ connectedChannels: () => [fakePeer("gpu", active())] }),
        }),
      ),
      dispose,
    }));
    const mount = (getClient: () => RenDaemonClient = active) =>
      createRoot((dispose) => ({
        scope: registry.select({ hostId: () => asHostId("gpu"), client: getClient }),
        dispose,
      }));
    const routed = { ...first };
    expect(hostHarnessCatalog(routed)).toBe(hostHarnessCatalog(first));
    expect(hostHarnessCatalog(second)).not.toBe(hostHarnessCatalog(first));
    const a = mount(() => routed);
    const b = mount();
    expect(subscribe).toHaveBeenCalledOnce();
    expect(snapshot).toHaveBeenCalledOnce();
    a.dispose();
    flush();
    expect(release).not.toHaveBeenCalled();
    must(replies[0])("claude");
    await vi.waitFor(() => expect(b.scope.remoteCatalogLoaded()).toBe(true));
    const c = mount();
    expect(c.scope.catalog()).toBe(b.scope.catalog());
    expect(c.scope.remoteCatalogLoaded()).toBe(true);
    must(subscribe.mock.calls[0])[1].onRestored();
    expect(snapshot).toHaveBeenCalledTimes(2);
    setActive(second);
    flush();
    expect(release).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(snapshot).toHaveBeenCalledTimes(3);
    expect(b.scope.remoteCatalogLoaded()).toBe(false);
    must(replies[2])("codex");
    await vi.waitFor(() => expect(b.scope.remoteCatalogLoaded()).toBe(true));
    must(replies[1])("stale");
    await new Promise((resolve) => setTimeout(resolve));
    expect(b.scope.catalog().map((entry) => entry.harnessId)).toEqual(["codex"]);
    expect(c.scope.catalog()).toBe(b.scope.catalog());
    b.dispose();
    c.dispose();
    dispose();
    flush();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("normalizes thinking labels without mutating ids and keeps newer catalog entries over slow lookups", async () => {
    vi.resetModules();
    await (await import("../i18n/runtime")).initI18n();
    const h = await import("./harnesses");
    let entries: unknown[] = [];
    let finish!: (res: unknown) => void;
    const host = {
      harnesses: {
        snapshot: async () => ({ entries }),
        listModels: vi.fn(() => new Promise((r) => (finish = r))),
        listModes: async () => ({ modes: [mode("ask")] }),
      },
    } as unknown as RenDaemonClient;
    const lookup = h.primaryHarnessCatalog.fetchEntry(host, "codex");
    await vi.waitFor(() => expect(host.harnesses.listModels).toHaveBeenCalled());
    entries = [
      {
        ...ready("codex"),
        models: [
          model("m", [
            { id: "low", label: " low " },
            { id: "minimal", label: "   " },
          ]),
        ],
      },
    ];
    await h.primaryHarnessCatalog.load(host);
    finish({ models: [model("old")] });
    flush();
    expect((await lookup).models[0]?.reasoningOptions).toEqual([
      { id: "low", label: "Low" },
      { id: "minimal", label: "Minimal" },
    ]);
    expect(h.primaryHarnessCatalog.getKnown("codex")?.models.map((m) => m.id)).toEqual(["m"]);
    expect(primaryHarnessCatalog.getKnown("nonexistent")).toBeNull();
  });

  it("breaks equal harness label ties deterministically by harnessId id", () => {
    const list = [
      { harnessId: "zeta-acp", label: "Custom" },
      { harnessId: "alpha-acp", label: "custom" },
    ];
    expect(list.toSorted(compareHarnesses).map((entry) => entry.harnessId)).toEqual([
      "alpha-acp",
      "zeta-acp",
    ]);
    expect(
      list
        .toReversed()
        .toSorted(compareHarnesses)
        .map((entry) => entry.harnessId),
    ).toEqual(["alpha-acp", "zeta-acp"]);
  });

  it("ignores workspace-scoped providers_snapshot_update pushes in the global host catalog", async () => {
    const pushes: Array<(snap?: unknown) => void> = [];
    let resolveGlobal!: (value: unknown) => void;
    const host = {
      harnesses: {
        snapshot: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveGlobal = resolve;
            }),
        ),
        waitForReady: vi.fn(() => new Promise(() => {})),
        subscribe: vi.fn((handler: (snap?: unknown) => void) => {
          pushes.push(handler);
          return () => {};
        }),
      },
    } as unknown as RenDaemonClient;

    let dispose = () => {};
    const catalog = createRoot((d) => {
      dispose = d;
      return createPrimaryCatalog(() => host);
    });
    flush();
    try {
      const push = must(pushes[0]);
      push({ cwd: "/repo/worktree-a", entries: [ready("opencode", "ws-only-model")] });
      flush();
      expect(catalog.catalog().find((e) => e.harnessId === "opencode")).toBeUndefined();
      expect(host.harnesses.snapshot).toHaveBeenCalledTimes(1);

      resolveGlobal({ entries: [ready("codex", "global-model")] });
      await vi.waitFor(() =>
        expect(catalog.catalog().map((e) => [e.harnessId, e.models.map((m) => m.id)])).toEqual([
          ["codex", ["global-model"]],
        ]),
      );

      push({ cwd: "/repo/worktree-b", entries: [ready("opencode", "ws-b-model")] });
      flush();
      expect(catalog.catalog().map((e) => [e.harnessId, e.models.map((m) => m.id)])).toEqual([
        ["codex", ["global-model"]],
      ]);
    } finally {
      dispose();
    }
  });

  it("exposes loading provider IDs on partial snapshots and clears them when pushes settle", async () => {
    const pushes: Array<(snap?: unknown) => void> = [];
    const host = {
      harnesses: {
        snapshot: vi.fn(async () => ({
          entries: [
            ready("codex", "gpt"),
            { provider: "gemini", label: "Gemini", status: "loading", enabled: true, models: [] },
          ],
        })),
        subscribe: vi.fn((handler: (snap?: unknown) => void) => {
          pushes.push(handler);
          return () => {};
        }),
      },
    } as unknown as RenDaemonClient;

    let dispose = () => {};
    const catalog = createRoot((d) => {
      dispose = d;
      return createPrimaryCatalog(() => host);
    });
    flush();
    try {
      await vi.waitFor(() => expect(catalog.loaded()).toBe(true));
      expect(catalog.loading()).toEqual(["gemini"]);
      expect(catalog.catalog().map((e) => e.harnessId)).toEqual(["codex"]);

      must(pushes[0])({
        entries: [ready("codex", "gpt"), ready("gemini", "flash")],
      });
      flush();
      expect(catalog.loading()).toEqual([]);
      expect(catalog.catalog().map((e) => e.harnessId)).toEqual(["codex", "gemini"]);
    } finally {
      dispose();
    }
  });

  it("refreshes createPrimaryCatalog to the updated model on reconnect after usage releases while offline", async () => {
    type Obs = { snapshot?: (snap: unknown) => void; update?: (msg: unknown) => void };
    let connected = true;
    const statusListeners = new Set<(state: { status: string }) => void>();
    const emitStatus = (status: string) => {
      connected = status === "connected";
      for (const listener of Array.from(statusListeners)) listener({ status });
    };
    const subs: Array<{ events: string[]; obs: Obs; release: ReturnType<typeof vi.fn> }> = [];
    let currentModel = "model-v1";
    const snapshot = vi.fn(async () => ({ entries: [ready("codex", currentModel)] }));
    type ClientDeps = Parameters<typeof createRenDaemonClient>[0];
    const daemon = {
      get isConnected() {
        return connected;
      },
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    } as unknown as ClientDeps["daemon"];
    const api = {
      config: {} as ClientDeps["api"]["config"],
      agents: { ref: vi.fn() },
      providers: { snapshot } as unknown as ClientDeps["api"]["providers"],
      observeEvents: vi.fn((events: string[]) => {
        const entry: (typeof subs)[number] = {
          events,
          obs: {},
          release: vi.fn(async () => {}),
        };
        subs.push(entry);
        return {
          ready: Promise.resolve({ subscriptionId: `s-${subs.length}` }),
          subscribe: (obs: Obs) => {
            entry.obs = obs;
            return () => {};
          },
          release: entry.release,
        };
      }),
    } as unknown as ClientDeps["api"];

    const renClient = createRenDaemonClient({
      daemon,
      api,
      projectsHost: {} as ProjectsHost,
      confirmLocalThread: vi.fn(async () => {}),
      mergeLocalOptions: vi.fn(() => ({ options: {} })),
      upsertLocalThread: vi.fn(),
    });

    let dispose = () => {};
    const catalog = createRoot((d) => {
      dispose = d;
      return createPrimaryCatalog(() => renClient);
    });
    const offUsage = renClient.subscribeUsageReportChanges(() => {});
    flush();
    try {
      await vi.waitFor(() => expect(subs).toHaveLength(1));
      subs[0]!.obs.snapshot?.({ subscriptionId: "s-1" });
      await vi.waitFor(() =>
        expect(catalog.catalog().find((e) => e.harnessId === "codex")?.models[0]?.id).toBe(
          "model-v1",
        ),
      );
      expect(snapshot).toHaveBeenCalledTimes(1);

      emitStatus("disconnected");
      currentModel = "model-v2";
      offUsage();
      await vi.waitFor(() => expect(subs).toHaveLength(2));

      emitStatus("connected");
      subs[1]!.obs.snapshot?.({ subscriptionId: "s-2" });
      await vi.waitFor(() =>
        expect(catalog.catalog().find((e) => e.harnessId === "codex")?.models[0]?.id).toBe(
          "model-v2",
        ),
      );
      expect(snapshot).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });
});
