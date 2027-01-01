import { asHostId, type HostId } from "../daemon/hostRef";
import { flush, createRoot, createSignal } from "solid-js";
import { must } from "../../test/assert";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveHarnessEntry } from "./models";
import type { RenDaemonClient } from "../daemon/daemon";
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
    providers: { snapshot: async () => ({ entries: providers.entries ?? [] }), ...providers },
  }) as unknown as RenDaemonClient;
const offline = () => Promise.reject(new Error("offline"));

afterEach(() => vi.unstubAllGlobals());

describe("harnesses contract", () => {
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
      modes: [{ id: "ask" }],
    });
    expect(restored.primaryHarnessCatalog.getKnown("claude")).toEqual(entry);

    const [, codex] = (await primaryHarnessCatalog.load(
      client({ entries: [ready("claude", "b"), ready("codex", "a")] }),
    ))!.entries;
    const next = (await primaryHarnessCatalog.load(
      client({ entries: [ready("claude", "b", "d"), ready("codex", "a")] }),
    ))!.entries;
    expect(next.find((e) => e.provider === "codex")).toBe(codex);
    expect(next.find((e) => e.provider === "claude")?.models.map((m) => m.id)).toEqual(["b", "d"]);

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
    expect(fetched).toMatchObject({ models: [{ id: "c" }], modes: [{ id: "plan" }] });
    expect(resolveHarnessEntry(next, "codex", { ...fetched, provider: "pi" })).toMatchObject({
      provider: "codex",
    });
    expect(resolveHarnessEntry([], "codex", { ...fetched, provider: "pi" })).toBeNull();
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
    expect(await h.primaryHarnessCatalog.load(host)).toEqual({
      entries: [],
      settled: true,
      loading: [],
    });
    finish();
    flush();
    expect(await older).toEqual({ entries: [], settled: true, loading: [] });
    expect(h.primaryHarnessCatalog.getKnown("codex")).toBeNull();

    const peer = client({
      entries: [
        ready("gemini", "flash"),
        { ...ready("claude-work", "opus"), label: "Work", extends: "claude" },
      ],
    });
    expect(
      (await h.hostHarnessCatalog(peer).load(peer))?.entries.map(
        ({ label, parentProvider, accountLabel }) => [label, parentProvider, accountLabel],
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
      providers: {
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
    openB = false;
    replies.toReversed().forEach((r) => r());
    expect(await subB).toBeNull();
    expect((await subA)?.entries.flatMap((e) => e.models.map((m) => m.id))).toEqual(["m2"]);
  });

  it("shares a provider subscription and snapshot until the last host scope leaves", async () => {
    const replies: Array<(provider: string) => void> = [];
    const snapshot = vi.fn(
      () =>
        new Promise((resolve) =>
          replies.push((provider) => resolve({ entries: [ready(provider, "m")] })),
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
    expect(b.scope.catalog().map((entry) => entry.provider)).toEqual(["codex"]);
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
      providers: {
        snapshot: async () => ({ entries }),
        listModels: vi.fn(() => new Promise((r) => (finish = r))),
        listModes: async () => ({ modes: [mode("ask")] }),
      },
    } as unknown as RenDaemonClient;
    const lookup = h.primaryHarnessCatalog.fetchEntry(host, "codex");
    await vi.waitFor(() => expect(host.providers.listModels).toHaveBeenCalled());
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
    expect((await lookup).models[0]?.thinkingOptions).toEqual([
      { id: "low", label: "Low" },
      { id: "minimal", label: "Minimal" },
    ]);
    expect(h.primaryHarnessCatalog.getKnown("codex")?.models.map((m) => m.id)).toEqual(["m"]);
    expect(primaryHarnessCatalog.getKnown("nonexistent")).toBeNull();
  });

  it("breaks equal harness label ties deterministically by provider id", () => {
    const list = [
      { provider: "zeta-acp", label: "Custom" },
      { provider: "alpha-acp", label: "custom" },
    ];
    expect(list.toSorted(compareHarnesses).map((entry) => entry.provider)).toEqual([
      "alpha-acp",
      "zeta-acp",
    ]);
    expect(
      list
        .toReversed()
        .toSorted(compareHarnesses)
        .map((entry) => entry.provider),
    ).toEqual(["alpha-acp", "zeta-acp"]);
  });
});
