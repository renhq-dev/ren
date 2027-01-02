import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registeredAlternateAccounts, setRegisteredAlternateAccounts } from "./accountRegistry";
import { canUpdateHarness } from "./harnessesAdmin";
import { SIGNED_IN_LINGER_MS } from "./harnessAccountFlow";
import { createHarnessesStore, getHarnessesStore } from "./harnessesStore";
import { createPrimaryCatalog, getLiveHarnessSnapshot } from "./hostCatalog";
import { getHostConfigStore } from "../daemon/hostConfigStore";
import type { RenDaemonClient } from "../daemon/daemon";
import type { UsageReportEntry } from "../daemon/client";
import { must } from "../../test/assert";

type Operation = { status: "running" | "succeeded" | "failed"; id: string; message?: string };
interface Observer {
  snapshot: (value: { update: { operation: Operation } | null }) => void;
  update: (msg: { type: string; payload: { operation: Operation } }) => void;
  error: (err: Error) => void;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);
const usageOk = (sourceId: string, pct = 96): UsageReportEntry => ({
  id: `${sourceId}:oauth`,
  sourceId,
  sourceLabel: sourceId,
  account: { label: "Work" },
  fetchedAt: "2026-12-17T00:00:00.000Z",
  report: {
    status: "available",
    windows: [{ id: "5h", label: "5-hour", remainingPct: pct, durationSeconds: 18000 }],
  },
});

function setup(opts: { harnessConfigs?: Record<string, Record<string, unknown>> } = {}) {
  const observers = new Map<string, Observer>();
  const onSnapshot: Array<(snap?: { entries: unknown[]; cwd?: string }) => void> = [];
  const onRestored: Array<() => void> = [];
  const onFailed: Array<() => void> = [];
  const onEstablished: Array<() => void> = [];
  const harnessConfigs: Record<string, Record<string, unknown>> = opts.harnessConfigs
    ? structuredClone(opts.harnessConfigs)
    : { claude: { enabled: true } };
  const state = {
    version: "1.0",
    latest: "1.1",
    operation: null as Operation | null,
    enabled: {} as Record<string, boolean>,
    applied: {} as Record<string, boolean>,
  };
  const release = vi.fn(async () => {});
  const admin = {
    getLastServerInfoMessage: vi.fn((): { homeDir?: string } => ({ homeDir: "/Users/me" })),
    inspectProviderInstallation: vi.fn(async (provider: string, _options?: object) => {
      if (provider === "antigravity") throw new Error("timed out");
      return {
        error: null,
        installation: {
          canUpdate: true,
          inspection: { status: "installed", version: state.version },
        },
      };
    }),
    checkProviderUpdates: vi.fn(async (_provider: string, _options?: object): Promise<object> => ({
      error: null,
      updateCheck: { status: state.version === state.latest ? "current" : "available" },
    })),
    updateProvider: vi.fn(async (_provider: string): Promise<object> => ({
      error: null,
      update: { operation: { status: "running", id: "op-1" } },
    })),
    observeProviderUpdates: vi.fn((provider: string) => ({
      subscribe: (observer: Observer) => {
        observers.set(provider, observer);
        observer.snapshot({ update: state.operation ? { operation: state.operation } : null });
        return () => observers.delete(provider);
      },
      release,
    })),
  };
  const providers = {
    snapshot: vi.fn(async () => ({
      entries: ["claude", "codex", "antigravity"].map((provider) => ({
        provider,
        status: "ready",
        enabled: state.applied[provider] ?? true,
      })),
    })),
    refresh: vi.fn(async () => {}),
    diagnostic: vi.fn(async () => ({ diagnostic: "Codex\n  Status: Ready" })),
    subscribe: vi.fn(
      (
        handler: (snap?: { entries: unknown[]; cwd?: string }) => void,
        options?: {
          onRestored?: () => void;
          onFailed?: () => void;
          onEstablished?: () => void;
        },
      ) => {
        onSnapshot.push(handler);
        if (options?.onRestored) onRestored.push(options.onRestored);
        if (options?.onFailed) onFailed.push(options.onFailed);
        if (options?.onEstablished) onEstablished.push(options.onEstablished);
        return () => {};
      },
    ),
  };
  const config = {
    get: vi.fn(async () => ({ config: { providers: { ...harnessConfigs } } })),
    patch: vi.fn(
      async (patch: {
        providers?: Record<string, Record<string, unknown>>;
        removeProviders?: string[];
      }) => {
        if (patch.providers) {
          for (const [provider, entry] of Object.entries(patch.providers)) {
            harnessConfigs[provider] = { ...harnessConfigs[provider], ...entry };
            if (typeof entry.enabled === "boolean") state.enabled[provider] = entry.enabled;
          }
        }
        if (patch.removeProviders) {
          for (const id of patch.removeProviders) delete harnessConfigs[id];
        }
        return { config: { providers: { ...harnessConfigs } } };
      },
    ),
  };
  const client = { admin, harnesses: providers, config } as unknown as RenDaemonClient;
  const progress = (operation: Operation) =>
    observers
      .get("codex")
      ?.update({ type: "provider.installation.update.progress", payload: { operation } });
  return {
    store: createHarnessesStore(client),
    client,
    admin,
    providers,
    config,
    harnessConfigs,
    applyConfig: () => Object.assign(state.applied, state.enabled),
    observers,
    onSnapshot,
    onRestored,
    onFailed,
    onEstablished,
    state,
    release,
    progress,
  };
}

describe("createHarnessesStore", () => {
  it("writes isolated directories, parses both modes and keeps custom paths unique", async () => {
    const { store, config } = setup();
    store.open();
    await settle();
    const env = { REGION: "west" };
    const baseUrl = "https://example.org/v1";
    expect(
      (
        await store.addAccount("codex", {
          name: "Work",
          configDir: null,
          shareStaticConfig: true,
          baseUrl,
          env,
        })
      ).ok,
    ).toBe(true);
    expect(config.patch).toHaveBeenCalledWith({
      providers: {
        "codex-work": {
          extends: "codex",
          label: "Work",
          env,
          instanceSettings: { codexHome: { mode: "managed" }, shareStaticConfig: true, baseUrl },
        },
      },
    });
    expect(store.accounts()[0]).toMatchObject({
      configDir: null,
      managed: { shareStaticConfig: true },
    });
    expect(
      (
        await store.addAccount("claude", {
          name: "Lab",
          configDir: "~/lab",
          shareStaticConfig: true,
        })
      ).ok,
    ).toBe(true);
    expect(config.patch).toHaveBeenLastCalledWith({
      providers: {
        "claude-lab": {
          extends: "claude",
          label: "Lab",
          instanceSettings: { configDir: { mode: "custom", path: "/Users/me/lab" } },
        },
      },
    });
    expect(store.accounts()[0]?.configDir).toBe("/Users/me/lab");
    expect(
      await store.addAccount("claude", { name: "Duplicate", configDir: "~/lab" }),
    ).toMatchObject({ ok: false, field: "configDir" });
  });

  it("edits whole maps while retaining legacy paths, unrelated variables and instance settings", async () => {
    const env = { CODEX_HOME: "/me/work", KEEP: "  original  ", REMOVE: "1", CHANGE: "old" };
    const { store, config, harnessConfigs } = setup({
      harnessConfigs: {
        work: {
          extends: "codex",
          label: "Work",
          env,
          instanceSettings: { credentialSource: "cli_login", baseUrl: "https://old.example.org" },
        },
      },
    });
    store.open();
    await settle();
    const initial = store.environment("work");
    expect(initial.env).toEqual({ KEEP: env.KEEP, REMOVE: "1", CHANGE: "old" });
    harnessConfigs.work!.env = { ...env, ADDED: "later" };
    expect(
      await store.saveEnvironment("work", initial, {
        baseUrl: "",
        env: { KEEP: env.KEEP, CHANGE: "new" },
      }),
    ).toEqual({ ok: true });
    expect(config.patch).toHaveBeenCalledWith({
      providers: {
        work: {
          instanceSettings: { credentialSource: "cli_login" },
          env: { CODEX_HOME: env.CODEX_HOME, KEEP: env.KEEP, ADDED: "later", CHANGE: "new" },
        },
      },
    });
    expect(store.accounts()[0]?.configDir).toBe(env.CODEX_HOME);
    expect(store.environment("work").baseUrl).toBe("");
  });

  it("keeps other harnesses when one fails to inspect, gates first render on all checks, and preserves rows on reload error", async () => {
    const { store, admin, providers } = setup();
    const inspect = admin.inspectProviderInstallation.getMockImplementation()!;
    let answer!: () => void;
    admin.inspectProviderInstallation.mockImplementation((provider, options) =>
      provider === "codex"
        ? new Promise((resolve) => (answer = () => resolve(inspect(provider, options))))
        : inspect(provider, options),
    );
    store.open();
    await settle();
    expect([store.harnesses(), store.details().size]).toEqual([null, 0]);
    answer();
    await settle();
    expect(store.harnesses()?.map((h) => h.harnessId)).toEqual(["antigravity", "claude", "codex"]);
    expect(store.details().get("antigravity")?.installation).toBeNull();
    expect(store.details().get("codex")?.updateCheck?.status).toBe("available");
    expect(store.loadError()).toBeNull();

    providers.snapshot.mockRejectedValueOnce(new Error("offline"));
    await store.retry();
    expect([store.harnesses()?.length, store.loadError()]).toEqual([3, "offline"]);
  });

  it("re-reads once after snapshot interrupts a cold load and checks newly available harnesses", async () => {
    const { store, admin, providers, onSnapshot } = setup();
    const check = admin.checkProviderUpdates.getMockImplementation()!;
    let answer!: () => void;
    admin.checkProviderUpdates.mockImplementation((provider, options) =>
      provider === "codex"
        ? new Promise((resolve) => (answer = () => resolve(check(provider, options))))
        : check(provider, options),
    );
    store.open();
    await settle();
    must(onSnapshot[0])();
    must(onSnapshot[0])();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledOnce();
    answer();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(2);

    const list = await providers.snapshot();
    const unavailable = setup();
    unavailable.providers.snapshot.mockResolvedValueOnce({
      entries: list.entries.map((e) =>
        e.provider === "codex" ? { ...e, status: "unavailable" } : e,
      ),
    });
    unavailable.store.open();
    await settle();
    expect(unavailable.admin.checkProviderUpdates).not.toHaveBeenCalledWith(
      "codex",
      expect.anything(),
    );
    unavailable.admin.checkProviderUpdates.mockClear();
    must(unavailable.onSnapshot[0])();
    await settle();
    expect(unavailable.admin.checkProviderUpdates.mock.calls).toEqual([
      ["codex", { refresh: false }],
    ]);
  });

  it.each([
    ["request rejects", () => Promise.reject(new Error("offline"))],
    ["host refuses", async () => ({ error: "offline", updateCheck: null })],
    [
      "check errors",
      async () => ({ error: null, updateCheck: { status: "error", message: "offline" } }),
    ],
  ])("withdraws a cached update on refresh when %s, until retry succeeds", async (_name, fail) => {
    const { store, admin } = setup();
    store.open();
    await settle();
    expect(canUpdateHarness(store.details().get("codex"))).toBe(true);
    const check = admin.checkProviderUpdates.getMockImplementation()!;
    admin.checkProviderUpdates.mockImplementation((provider) =>
      provider === "codex" ? fail() : check(provider),
    );
    await store.refresh();
    expect(canUpdateHarness(store.details().get("codex"))).toBe(false);
    expect(store.checkError()).toContain("offline");
    admin.inspectProviderInstallation.mockImplementation(async () => ({
      error: null,
      installation: { canUpdate: true, inspection: { status: "installed", version: "1.0" } },
    }));
    admin.checkProviderUpdates.mockImplementation(check);
    await store.retry();
    expect([store.checkError(), canUpdateHarness(store.details().get("codex"))]).toEqual([
      null,
      true,
    ]);
  });

  it("keeps following updates until everyone who opened it has closed it", async () => {
    const { store, observers } = setup();
    const closeCanvas = store.open();
    const closeSettings = store.open();
    await settle();
    closeCanvas();
    expect(observers.size).toBe(2);
    closeSettings();
    expect(observers.size).toBe(0);
  });

  it("tracks update lifecycle, handles already-done/failed/lost/error outcomes, and releases subscriptions on close", async () => {
    const { store, state, admin, observers, release, progress } = setup();
    const close = store.open();
    await settle();
    expect([store.phases().size, observers.size]).toEqual([0, 2]);

    void store.update("codex");
    flush();
    expect(store.phases().get("codex")).toBe("updating");
    await settle();
    state.version = "1.1";
    progress({ status: "succeeded", id: "op-1" });
    flush();
    expect(store.phases().get("codex")).toBe("updated");
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.phases().has("codex")).toBe(false);

    const failed = setup();
    failed.store.open();
    await settle();
    await failed.store.update("codex");
    failed.progress({ status: "failed", id: "op-1", message: "boom" });
    flush();
    expect(failed.store.phases().size).toBe(0);

    const lost = setup();
    lost.store.open();
    await settle();
    await lost.store.update("codex");
    lost.observers.get("codex")?.snapshot({ update: null });
    flush();
    expect(lost.store.phases().size).toBe(0);

    await lost.store.update("codex");
    lost.observers.get("codex")?.error(new Error("denied"));
    flush();
    expect(lost.store.actionError()).toContain("denied");

    admin.updateProvider.mockResolvedValueOnce({
      error: null,
      update: { operation: { status: "failed", id: "op-3", message: "No space left" } },
    });
    await store.update("codex");
    expect(store.actionError()).toContain("No space left");

    close();
    flush();
    expect([observers.size, release.mock.calls.length]).toEqual([0, 2]);
    store.open();
    flush();
    expect(store.actionError()).toBeNull();
  });

  it("rechecks after an update that settled while closed, and stops offering it if the follow-up check fails", async () => {
    const { store, state, admin } = setup();
    const close = store.open();
    await settle();
    await store.update("codex");
    close();
    flush();
    expect(store.phases().get("codex")).toBe("updating");
    state.version = "1.1";
    admin.inspectProviderInstallation.mockClear();
    store.open();
    await settle();
    expect(store.phases().size).toBe(0);
    expect(admin.inspectProviderInstallation).toHaveBeenCalledWith("codex", { refresh: true });

    const failFollowUp = setup();
    failFollowUp.store.open();
    await settle();
    await failFollowUp.store.update("codex");
    failFollowUp.admin.checkProviderUpdates.mockRejectedValueOnce(new Error("offline"));
    failFollowUp.progress({ status: "succeeded", id: "op-1" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(canUpdateHarness(failFollowUp.store.details().get("codex"))).toBe(false);
  });

  it("caches diagnostics per harness until snapshot changes or harness toggles, and retries after error", async () => {
    const { store, providers, onSnapshot } = setup();
    store.open();
    await settle();
    await store.diagnostic("codex");
    await store.diagnostic("claude");
    await store.diagnostic("codex");
    expect(providers.diagnostic).toHaveBeenCalledTimes(2);

    must(onSnapshot[0])();
    await settle();
    await store.diagnostic("codex");
    expect(providers.diagnostic).toHaveBeenCalledTimes(2);

    const list = await providers.snapshot();
    providers.snapshot.mockResolvedValue({
      entries: list.entries.map((e) =>
        e.provider === "codex" ? { ...e, status: "error", error: "auth" } : e,
      ),
    });
    must(onSnapshot[0])();
    await settle();
    await store.diagnostic("codex");
    expect(providers.diagnostic).toHaveBeenCalledTimes(3);

    const toggled = setup();
    toggled.store.open();
    await settle();
    await toggled.store.diagnostic("codex");
    const turnedOff = toggled.store.setEnabled("codex", false);
    flush();
    toggled.applyConfig();
    await turnedOff;
    await toggled.store.diagnostic("codex");
    expect(toggled.providers.diagnostic).toHaveBeenCalledTimes(2);

    const fresh = setup();
    fresh.providers.diagnostic.mockRejectedValueOnce(new Error("offline"));
    await expect(fresh.store.diagnostic("codex")).rejects.toThrow("offline");
    expect(await fresh.store.diagnostic("codex")).toContain("Ready");
  });

  it("holds harness enable switch until snapshot agrees, ignores double-flip, and scopes errors", async () => {
    const { store, config, providers, applyConfig, onSnapshot } = setup();
    store.open();
    await settle();
    const done = store.setEnabled("codex", false);
    flush();
    expect(store.switching().get("codex")).toBe(false);
    await done;
    expect(config.patch).toHaveBeenCalledWith({ providers: { codex: { enabled: false } } });
    expect(store.harnesses()?.find((h) => h.harnessId === "codex")?.enabled).toBe(true);
    applyConfig();
    flush();
    onSnapshot.forEach((fn) => fn());
    await settle();
    expect(store.harnesses()?.find((h) => h.harnessId === "codex")?.enabled).toBe(false);
    expect(store.switching().has("codex")).toBe(false);

    config.patch.mockRejectedValueOnce(new Error("locked"));
    const first = store.setEnabled("claude", false);
    flush();
    await store.setEnabled("claude", true);
    await first;
    expect(store.actionErrorFor("claude")).toContain("locked");
    expect(store.actionErrorFor("codex")).toBeNull();

    providers.refresh.mockRejectedValueOnce(new Error("offline"));
    await store.refresh();
    expect(store.actionErrorFor("codex")).toContain("offline");
    expect(store.actionErrorFor("claude")).toContain("offline");
  });

  it("shares store per client and separates syncGlobalRegistry: false stores", () => {
    const client = setup().client;
    expect(getHarnessesStore(client)).toBe(getHarnessesStore(client));
    expect(getHarnessesStore(client)).not.toBe(setup().client && getHarnessesStore(setup().client));
    const scoped = getHarnessesStore(client, { syncGlobalRegistry: false });
    expect(getHarnessesStore(client, { syncGlobalRegistry: false })).toBe(scoped);
    expect(getHarnessesStore(client)).not.toBe(scoped);
  });

  it("adds/removes accounts with tilde expansion, blocks directory collisions, and skips global registry sync when opted out", async () => {
    const { store, config, admin } = setup({
      harnessConfigs: {
        codex: { enabled: true, env: { CODEX_HOME: "/Users/me/.codex-default" } },
        "codex-work": {
          extends: "codex",
          label: "Work",
          env: { CODEX_HOME: "/Users/me/.codex-work" },
        },
      },
    });
    store.open();
    await settle();
    expect((await store.addAccount("codex", { name: "Dup", configDir: "~/.codex" })).ok).toBe(
      false,
    );
    expect(
      (await store.addAccount("codex", { name: "Dup", configDir: "~/.codex-default" })).ok,
    ).toBe(false);
    expect(
      (await store.addAccount("codex", { name: "Dot", configDir: "~/.codex-work/." })).ok,
    ).toBe(false);
    expect(
      await store.addAccount("codex", { name: "Work!", configDir: "~/.codex-work-2" }),
    ).toEqual({
      ok: true,
      id: "codex-work-2",
      configDir: "/Users/me/.codex-work-2",
    });
    expect(await store.removeAccount("codex", "codex-work-2", "Work!")).toBe(true);
    expect(config.patch).toHaveBeenLastCalledWith({ removeProviders: ["codex-work-2"] });

    admin.getLastServerInfoMessage.mockReturnValue({});
    expect(
      (await store.addAccount("codex", { name: "NoHome", configDir: "~/.codex-personal" })).ok,
    ).toBe(false);

    setRegisteredAlternateAccounts([
      { id: "claude-primary", parentHarnessId: "claude", label: "Primary", enabled: true },
    ]);
    flush();
    const remote = setup({
      harnessConfigs: {
        claude: { enabled: true },
        "claude-remote": {
          extends: "claude",
          label: "Remote",
          enabled: true,
          env: { CLAUDE_CONFIG_DIR: "/home/ml/.claude-remote" },
        },
      },
    });
    flush();
    const remoteStore = createHarnessesStore(remote.client, { syncGlobalRegistry: false });
    const close = remoteStore.open();
    await settle();
    expect(remoteStore.accounts().map((a) => a.id)).toEqual(["claude-remote"]);
    expect(registeredAlternateAccounts().map((a) => a.id)).toEqual(["claude-primary"]);
    close();
  });

  it("returns from addAccount before background probe finishes and guards verifyAccountSignIn against staleness, removal, and close", async () => {
    const { store, providers } = setup({
      harnessConfigs: {
        claude: { enabled: true },
        "claude-work": {
          extends: "claude",
          label: "Work",
          env: { CLAUDE_CONFIG_DIR: "/Users/me/.claude-work" },
        },
      },
    });
    flush();
    const refreshResolvers: Array<() => void> = [];
    providers.refresh.mockImplementation(
      () => new Promise<void>((resolve) => refreshResolvers.push(resolve)),
    );
    const close = store.open();
    await settle();

    let usageReports: UsageReportEntry[] = [];
    const sync = vi.fn(async () => {});
    const evaluateAuth = ({
      account,
      usageReports: reports,
    }: {
      account: { id: string };
      usageReports: readonly UsageReportEntry[];
    }) =>
      reports.some((r) => r.sourceId === account.id && r.report.status === "available")
        ? ({ kind: "signed_in" } as const)
        : ({ kind: "not_signed_in" } as const);
    const added = await store.addAccount(
      "claude",
      { name: "Extra", configDir: "~/.claude-extra" },
      { sync, getUsageReports: () => usageReports, evaluateAuth },
    );
    expect(added.ok).toBe(true);
    expect(store.accountStates().get("claude-extra")).toEqual({ kind: "setting_up" });
    expect(sync).not.toHaveBeenCalled();
    refreshResolvers.shift()!();
    await settle();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(store.accountStates().get("claude-extra")).toEqual({
      kind: "not_signed_in",
      afterSignIn: false,
    });

    const stale = store.verifyAccountSignIn("claude", "claude-work", {
      sync: async () => {},
      getUsageReports: () => [],
      evaluateAuth,
    });
    const newer = store.verifyAccountSignIn("claude", "claude-work", {
      sync: async () => {
        usageReports = [usageOk("claude-work")];
      },
      getUsageReports: () => usageReports,
      evaluateAuth,
    });
    must(refreshResolvers[1])();
    await newer;
    expect(store.accountStates().get("claude-work")).toEqual({
      kind: "signed_in",
      highlight: true,
    });
    must(refreshResolvers[0])();
    await stale;
    expect(store.accountStates().get("claude-work")).toEqual({
      kind: "signed_in",
      highlight: true,
    });
    await vi.advanceTimersByTimeAsync(SIGNED_IN_LINGER_MS);
    expect(store.accountStates().get("claude-work")).toEqual({
      kind: "signed_in",
      highlight: false,
    });

    const pendingBeforeRemove = store.verifyAccountSignIn("claude", "claude-work", {
      sync: async () => {},
      getUsageReports: () => usageReports,
    });
    const pendingRefresh = refreshResolvers.at(-1)!;
    providers.refresh.mockResolvedValueOnce(undefined);
    expect(await store.removeAccount("claude", "claude-work", "Work")).toBe(true);
    pendingRefresh();
    await pendingBeforeRemove;
    expect(store.accountStates().has("claude-work")).toBe(false);

    close();
    flush();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves forced detail checks when a snapshot notification supersedes manual refresh", async () => {
    const { store, admin, providers, onSnapshot, state } = setup();
    const close = store.open();
    await settle();
    expect(store.details().get("codex")?.updateCheck?.status).toBe("available");

    const snapImpl = providers.snapshot.getMockImplementation()!;
    const pendingSnapshots: Array<() => void> = [];
    providers.snapshot.mockImplementation(
      () => new Promise((resolve) => pendingSnapshots.push(() => resolve(snapImpl()))),
    );
    state.version = "1.1";

    const refreshing = store.refresh();
    await settle();
    expect(pendingSnapshots).toHaveLength(1);

    must(onSnapshot[0])();
    await settle();
    expect(pendingSnapshots).toHaveLength(2);

    must(pendingSnapshots[0])();
    await settle();
    must(pendingSnapshots[1])();
    await refreshing;

    const codexChecks = admin.checkProviderUpdates.mock.calls
      .filter(([provider]) => provider === "codex")
      .map(([, opts]) =>
        opts && typeof opts === "object" && "refresh" in opts ? opts.refresh : undefined,
      );
    expect(codexChecks).toEqual([false, true]);
    expect(store.details().get("codex")?.updateCheck?.status).toBe("current");
    close();
  });

  it("applies pushed providers_snapshot_update directly, ignores cwd-scoped pushes, seeds from live hostCatalog, and reloads on restore", async () => {
    const { store, client, admin, providers, config, onSnapshot, onRestored, onEstablished } =
      setup();
    const stopCatalog = createPrimaryCatalog(() => client);
    onEstablished[0]?.();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(1);
    expect(stopCatalog.isLive?.()).toBe(true);

    const hostConfig = getHostConfigStore(client);
    const stopConfig = hostConfig.observe(
      { isConnected: true, subscribeConnectionStatus: () => () => {} },
      {
        observeEvents: () => ({
          subscriptionId: "sub-1",
          closed: Promise.resolve(),
          ready: Promise.resolve({ requestId: "req-1", subscriptionId: "sub-1" }),
          subscribe: (obs) => {
            obs.snapshot?.({ requestId: "req-1", subscriptionId: "sub-1" });
            return () => {};
          },
          release: async () => {},
        }),
      },
    );
    await hostConfig.forceRefresh();
    await settle();
    expect(config.get).toHaveBeenCalledTimes(1);

    const close = store.open();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(1);
    expect(config.get).toHaveBeenCalledTimes(1);
    expect(store.harnesses()?.map((h) => h.harnessId)).toEqual(["antigravity", "claude", "codex"]);

    admin.inspectProviderInstallation.mockClear();
    admin.checkProviderUpdates.mockClear();
    onSnapshot.forEach((fn) =>
      fn({
        cwd: "/tmp/workspace",
        entries: [{ provider: "claude", status: "ready", enabled: true }],
      }),
    );
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(1);
    expect(config.get).toHaveBeenCalledTimes(1);
    expect(store.harnesses()?.map((h) => h.harnessId)).toEqual(["antigravity", "claude", "codex"]);

    onSnapshot.forEach((fn) =>
      fn({
        entries: [
          { provider: "claude", status: "ready", enabled: true },
          { provider: "codex", status: "ready", enabled: false },
          { provider: "antigravity", status: "ready", enabled: true },
        ],
      }),
    );
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(1);
    expect(config.get).toHaveBeenCalledTimes(1);
    expect(store.harnesses()?.find((h) => h.harnessId === "codex")?.enabled).toBe(false);

    onRestored.at(-1)?.();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(2);

    close();
    stopConfig();
    expect(stopCatalog.loaded()).toBe(true);
  });

  it("refuses to share hostCatalog snapshots when provider observation failed and resumes sharing after recovery", async () => {
    const { store, client, providers, state, onFailed, onEstablished, onRestored } = setup();
    const catalog = createPrimaryCatalog(() => client);
    onFailed[0]?.();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(1);
    expect(getLiveHarnessSnapshot(client)).toBeNull();
    expect(catalog.isLive?.()).toBe(false);

    state.applied.codex = false;
    const close = store.open();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(2);
    expect(store.harnesses()?.find((h) => h.harnessId === "codex")?.enabled).toBe(false);
    close();

    onEstablished[0]?.();
    onRestored[0]?.();
    await settle();
    expect(providers.snapshot).toHaveBeenCalledTimes(3);
    expect(getLiveHarnessSnapshot(client)).not.toBeNull();
    expect(catalog.isLive?.()).toBe(true);
  });

  it("preserves completed discovery details when reopened with preserveDetails and rechecks on normal reopen or explicit refresh", async () => {
    const { store, admin, observers } = setup();
    const close1 = store.open();
    await settle();
    expect(admin.inspectProviderInstallation).toHaveBeenCalledTimes(3);
    expect(admin.checkProviderUpdates).toHaveBeenCalledTimes(3);
    expect(observers.size).toBe(2);
    close1();
    expect(observers.size).toBe(0);

    admin.inspectProviderInstallation.mockClear();
    admin.checkProviderUpdates.mockClear();
    const close2 = store.open({ preserveDetails: true });
    await settle();
    expect(admin.inspectProviderInstallation).not.toHaveBeenCalled();
    expect(admin.checkProviderUpdates).not.toHaveBeenCalled();
    expect(observers.size).toBe(2);

    await store.refresh();
    expect(admin.inspectProviderInstallation).toHaveBeenCalledTimes(3);
    expect(admin.checkProviderUpdates).toHaveBeenCalledTimes(3);
    close2();

    admin.inspectProviderInstallation.mockClear();
    admin.checkProviderUpdates.mockClear();
    const close3 = store.open();
    await settle();
    expect(admin.inspectProviderInstallation).toHaveBeenCalledTimes(3);
    expect(admin.checkProviderUpdates).toHaveBeenCalledTimes(3);
    close3();
  });
});
