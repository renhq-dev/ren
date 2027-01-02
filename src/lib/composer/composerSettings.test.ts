import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Thread, ThreadQueueItem } from "../daemon/domain";
import { createComposerSettings } from "./composerSettings";
import { createPrimaryCatalog } from "../harnesses/hostCatalog";
import { hostHarnessCatalog, primaryHarnessCatalog } from "../harnesses/harnesses";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { Profile } from "../harnesses/profiles";
import type { SendState } from "./pendingHarnessSwitch";

const effort = (...ids: string[]) => ids.map((id) => ({ id, label: id }));
const harness = (
  harnessId: string,
  permissions: [string, string | null][],
): HarnessCatalogEntry => ({
  harnessId,
  label: harnessId,
  defaultPermissionId: permissions[0]?.[0] ?? null,
  models: [
    {
      id: "m1",
      label: "M1",
      reasoningOptions: effort("low", "high"),
      defaultReasoningId: "low",
    },
    {
      id: "m2",
      label: "M2",
      reasoningOptions: effort("low", "high"),
      defaultReasoningId: "low",
    },
  ],
  permissions: permissions.map(([id, permissionTier]) => ({ id, label: id, permissionTier })),
});
const claude = harness("claude", [
  ["plan", "planning"],
  ["default", "safe"],
  ["auto", "moderate"],
  ["bypassPermissions", "dangerous"],
]);
const codex = harness("codex", [
  ["auto", "moderate"],
  ["full-access", "dangerous"],
]);
const thread = (patch: Partial<Thread> = {}) =>
  ({
    id: "a",
    provider: "claude",
    model: "m1",
    thinkingOptionId: "high",
    currentModeId: "auto",
    availableModes: [],
    options: null,
    controls: null,
    cwd: "/ren",
    status: "idle",
    pendingPermissions: [],
    ...patch,
  }) as unknown as Thread;
type QueuedSwitch = NonNullable<ThreadQueueItem["providerSwitch"]>;

let dispose = () => {};
afterEach(() => {
  dispose();
  vi.restoreAllMocks();
});

function setup(
  initial = thread(),
  opts: { catalog?: HarnessCatalogEntry[]; remote?: boolean } = {},
) {
  const listModels = new Map<string, PromiseWithResolvers<unknown>>();
  const client = {
    setThreadModel: vi.fn(async () => {}),
    setThreadReasoning: vi.fn(async () => {}),
    setThreadPermissions: vi.fn(async () => {}),
    setThreadOptions: vi.fn(async () => {}),
    applyThreadConfig: vi.fn(async () => {}),
    harnesses: {
      listControls: vi.fn(() => new Promise(() => {})),
      listModels: vi.fn((p: string) => {
        const d = Promise.withResolvers<unknown>();
        listModels.set(p, d);
        return d.promise;
      }),
      listModes: vi.fn(async () => null),
    },
  };
  const errors: Record<string, string | null> = {};
  const out = createRoot((d) => {
    dispose = d;
    const [agent, setAgent] = createSignal<Thread | null>(initial);
    const [queuedSwitch, setQueuedSwitch] = createSignal<QueuedSwitch | null>(null);
    const [sendState, setSendState] = createSignal<SendState>("idle");
    const [running, setRunning] = createSignal(false);
    const settings = createComposerSettings({
      thread: agent,
      threadId: () => agent()?.id ?? null,
      draft: () => null,
      creating: () => false,
      catalog: () => opts.catalog ?? [claude, codex],
      profiles: () => [],
      harnessPrefs: () => ({}),
      client: () => client as never,
      clientEpoch: () => 1,
      hostId: () => (opts.remote ? "srv_gpu" : null),
      connState: () => "connected",
      running,
      sendState,
      queuedSwitch,
      setError: (id, msg) => {
        errors[id] = msg;
      },
      setComposerError: (msg) => {
        errors.composer = msg;
      },
    });
    const wrap =
      <T>(setter: (v: T) => void) =>
      (v: T) => {
        setter(v);
        flush();
      };
    return {
      settings,
      client,
      errors,
      listModels,
      setAgent: wrap(setAgent),
      setQueuedSwitch: wrap(setQueuedSwitch),
      setSendState: wrap(setSendState),
      setRunning: wrap(setRunning),
    };
  });
  flush();
  return out;
}

describe("createComposerSettings contract", () => {
  it("isolates remote fallback lookups and drops stale lookups after switching threads", async () => {
    const t = setup(thread({ id: "srv_gpu:a", provider: "gemini", model: "gpu" }), {
      catalog: [],
      remote: true,
    });
    t.client.harnesses.listModes.mockResolvedValueOnce({
      modes: [{ id: "ask", label: "Ask" }],
    } as never);
    t.listModels.get("gemini")!.resolve({ models: [{ id: "gpu", label: "GPU" }] });
    await vi.waitFor(() =>
      expect(t.settings.effectiveEntry()?.models.map((m) => m.id)).toEqual(["gpu"]),
    );
    expect(
      hostHarnessCatalog(t.client as never)
        .getKnown("gemini")
        ?.models.map((m) => m.id),
    ).toEqual(["gpu"]);
    expect(primaryHarnessCatalog.getKnown("gemini")).toBeNull();
    dispose();

    const t2 = setup(thread({ provider: "ghost" }));
    t2.setAgent(thread({ id: "b", provider: "phantom" }));
    t2.listModels.get("ghost")!.resolve({ models: [{ id: "g1", label: "G1" }] });
    await new Promise((r) => setTimeout(r));
    expect(t2.settings.effectiveEntry()).toBeNull();
    t2.listModels.get("phantom")!.resolve({ models: [{ id: "p1", label: "P1" }] });
    await vi.waitFor(() => expect(t2.settings.effectiveEntry()?.harnessId).toBe("phantom"));
  });

  it("stages switches behind queued/in-flight sends, compares identity on clear, and blocks null permissions", () => {
    const t = setup();
    t.setRunning(true);
    t.setQueuedSwitch({
      provider: "codex",
      model: "m1",
      modeId: "auto",
      thinkingOptionId: "low",
    });
    t.settings.pickModel("claude", "m2");
    flush();
    expect(t.settings.skillSource()).toEqual({ threadId: "a", harnessId: "claude" });
    expect(t.client.setThreadModel).not.toHaveBeenCalled();
    expect(t.settings.transferPlan()).toMatchObject({
      switchQueued: true,
      sameHarness: true,
      delivery: "queue",
    });
    t.settings.pickModel("claude", "m1");
    flush();
    t.setSendState("switch");
    t.setQueuedSwitch(null);
    t.settings.resetPendingHarnessSwitch();
    flush();
    expect(t.settings.pendingHarnessSwitch()).not.toBeNull();
    t.setSendState("idle");
    expect(t.settings.pendingHarnessSwitch()).toBeNull();

    t.settings.pickModel("codex", "m1");
    flush();
    const delivered = t.settings.pendingHarnessSwitch()!;
    t.settings.patchPendingHarnessSwitch({ permissionId: "full-access" });
    flush();
    expect(t.settings.skillSource()).toMatchObject({
      harnessId: "codex",
      model: "m1",
      cwd: "/ren",
      permissionId: "full-access",
    });
    const newer = t.settings.pendingHarnessSwitch()!;
    t.settings.clearPendingHarnessSwitch("a", delivered);
    flush();
    expect(t.settings.pendingHarnessSwitch()).toBe(newer);
    t.settings.clearPendingHarnessSwitch("a", newer);
    flush();
    expect(t.settings.pendingHarnessSwitch()).toBeNull();

    const tNull = setup(thread({ currentModeId: null }));
    tNull.settings.pickModel("codex", "m1");
    flush();
    expect(tNull.settings.transferPlan()?.issue).toBe("permissions");
    tNull.settings.pickPermissions("auto");
    flush();
    expect(tNull.settings.transferPlan()?.issue).toBeNull();
  });

  it("applies live picks optimistically, reverts on failure, keeps newest rapid pick, and leaves pending switch flags alone", async () => {
    const warn = vi.spyOn(console, "warn");
    const t = setup();
    const r1 = Promise.withResolvers<void>();
    const r2 = Promise.withResolvers<void>();
    t.client.setThreadReasoning
      .mockImplementationOnce(() => r1.promise)
      .mockImplementationOnce(() => r2.promise);
    t.settings.pickReasoning("low");
    flush();
    t.settings.pickReasoning("high");
    flush();
    t.setAgent(thread({ thinkingOptionId: "low" }));
    r1.resolve();
    await new Promise((r) => setTimeout(r));
    expect(t.settings.applyingReasoning()).toBe(true);
    expect(t.settings.reasoningId()).toBe("high");
    t.setAgent(thread({ thinkingOptionId: "high" }));
    r2.resolve();
    await vi.waitFor(() => expect(t.settings.applyingReasoning()).toBe(false));

    let failMode!: (e: Error) => void;
    t.client.setThreadPermissions.mockImplementationOnce(
      () => new Promise<void>((_, rej) => (failMode = rej)),
    );
    t.settings.pickPermissions("default");
    flush();
    expect(t.settings.selection().permissionId).toBe("default");
    failMode(new Error("Mode rejected"));
    await vi.waitFor(() => expect(t.settings.selection().permissionId).toBe("auto"));
    expect(t.errors.a).toBe("Mode rejected");

    t.client.setThreadModel.mockImplementationOnce(() => new Promise<void>(() => {}));
    t.settings.pickModel("claude", "m2");
    flush();
    t.settings.pickModel("codex", "m1");
    flush();
    expect(t.settings.applyingModel()).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("applies same-harness profiles optimistically using LiveSettings keys, translates back for applyThreadConfig, reverts on failure, and informs pending transfer warnings", async () => {
    const t = setup(thread({ currentModeId: "auto", thinkingOptionId: "high", model: "m1" }));
    const profile: Profile = {
      id: "p-safe",
      name: "Safe low",
      harnessId: "claude",
      model: "m2",
      permissionId: "default",
      reasoningId: "low",
      options: { fast_mode: false },
    };

    let failProfile!: (e: Error) => void;
    t.client.applyThreadConfig.mockImplementationOnce(
      () => new Promise<void>((_, rej) => (failProfile = rej)),
    );
    t.settings.pickProfile(profile);
    flush();
    expect(t.settings.selection()).toEqual({
      modelId: "m2",
      permissionId: "default",
      reasoningId: "low",
    });
    expect(t.settings.reasoningId()).toBe("low");
    expect([
      t.settings.applyingModel(),
      t.settings.applyingPermissions(),
      t.settings.applyingReasoning(),
    ]).toEqual([true, true, true]);
    expect(t.client.applyThreadConfig).toHaveBeenCalledWith(
      "a",
      { modelId: "m2", permissionId: "default", reasoningId: "low", options: { fast_mode: false } },
      "claude",
    );

    failProfile(new Error("Profile rejected"));
    await vi.waitFor(() => expect(t.settings.applyingPermissions()).toBe(false));
    expect(t.settings.selection()).toEqual({
      modelId: "m1",
      permissionId: "auto",
      reasoningId: "high",
    });
    expect(t.settings.reasoningId()).toBe("high");
    expect(t.errors.a).toBe("Profile rejected");

    const pendingReq = Promise.withResolvers<void>();
    t.client.applyThreadConfig.mockImplementationOnce(() => pendingReq.promise);
    t.settings.pickProfile(profile);
    flush();
    expect(t.settings.selection().permissionId).toBe("default");
    expect(t.settings.reasoningId()).toBe("low");

    t.settings.pickModel("codex", "m1");
    flush();
    expect(t.settings.pendingHarnessSwitch()?.looserThan).toBe("default in Claude Code");
  });

  it("keeps live switch options intact while prefetching draftScope and preserves the draft cache across draft-thread-draft round trips", async () => {
    const listControls = vi.fn(async (req: { provider: string }) => ({
      controls:
        req.provider === "codex/m1"
          ? [{ type: "toggle", key: "live_flag", label: "Live flag" }]
          : [{ type: "toggle", key: "fast_mode", label: "Fast mode" }],
      defaults: {},
    }));
    const client = {
      setThreadModel: vi.fn(async () => {}),
      setThreadReasoning: vi.fn(async () => {}),
      setThreadPermissions: vi.fn(async () => {}),
      setThreadOptions: vi.fn(async () => {}),
      applyThreadConfig: vi.fn(async () => {}),
      harnesses: {
        listControls,
        listModels: vi.fn(async () => null),
        listModes: vi.fn(async () => null),
      },
    };
    const draftSource = {
      harnessId: "claude",
      modelId: "m1",
      reasoningId: "high",
      permissionId: "auto",
      harnessOptions: null,
      carriesOptions: false,
      cwd: "/ren",
      matchedProfileId: null,
      onModelChange: () => {},
      onApplyProfile: () => {},
      onReasoningChange: () => {},
      onPermissionsChange: () => {},
      onOptionsChange: () => {},
    };
    const { settings, setDraftOpen, setDraftPresented } = createRoot((d) => {
      dispose = d;
      const [draftOpen, setDraftOpen] = createSignal(false);
      const [draftPresented, setDraftPresented] = createSignal(false);
      const settings = createComposerSettings({
        thread: () => thread(),
        threadId: () => "a",
        draft: () => (draftPresented() ? draftSource : null),
        draftScope: () => ({
          draft: () => (draftOpen() || draftPresented() ? draftSource : null),
          client: () => client as never,
          hostId: () => null,
          clientEpoch: () => 1,
        }),
        creating: () => false,
        catalog: () => [claude, codex],
        profiles: () => [],
        harnessPrefs: () => ({}),
        client: () => client as never,
        clientEpoch: () => 1,
        hostId: () => null,
        connState: () => "connected",
        running: () => false,
        sendState: () => "idle",
        queuedSwitch: () => null,
        setError: () => {},
        setComposerError: () => {},
      });
      return { settings, setDraftOpen, setDraftPresented };
    });
    flush();

    settings.pickModel("codex", "m1");
    flush();
    await vi.waitFor(() =>
      expect(settings.harnessOptions().map((option) => option.key)).toEqual(["live_flag"]),
    );

    setDraftOpen(true);
    flush();
    expect(settings.harnessOptions().map((option) => option.key)).toEqual(["live_flag"]);
    await vi.waitFor(() => expect(settings.draftOptionsSettled()).toBe(true));
    expect(settings.harnessOptions().map((option) => option.key)).toEqual(["live_flag"]);

    setDraftPresented(true);
    flush();
    expect(settings.harnessOptions().map((option) => option.key)).toEqual(["fast_mode"]);
    const callsAfterEnter = listControls.mock.calls.length;

    setDraftOpen(false);
    flush();
    expect(settings.harnessOptions().map((option) => option.key)).toEqual(["fast_mode"]);
    expect(settings.optionsSettled()).toBe(true);
    setDraftPresented(false);
    flush();
    expect(listControls.mock.calls.length).toBe(callsAfterEnter);

    setDraftOpen(true);
    flush();
    expect(settings.draftOptionsSettled()).toBe(true);
    setDraftPresented(true);
    flush();
    expect(settings.harnessOptions().map((option) => option.key)).toEqual(["fast_mode"]);
    expect(listControls.mock.calls.length).toBe(callsAfterEnter);
  });

  it("defers missing-harness fallback fetches until catalogLoaded settles, then fetches truly unknown harnesses", async () => {
    const listModels = vi.fn(async () => ({ models: [{ id: "m-custom", label: "Custom" }] }));
    const listModes = vi.fn(async () => ({ modes: [{ id: "ask", label: "Ask" }] }));
    const client = {
      setThreadModel: vi.fn(async () => {}),
      setThreadReasoning: vi.fn(async () => {}),
      setThreadPermissions: vi.fn(async () => {}),
      setThreadOptions: vi.fn(async () => {}),
      applyThreadConfig: vi.fn(async () => {}),
      harnesses: {
        listControls: vi.fn(() => new Promise(() => {})),
        listModels,
        listModes,
      },
    };
    const { settings, setCatalog, setCatalogLoaded, setAgent } = createRoot((d) => {
      dispose = d;
      const [agent, setAgent] = createSignal<Thread | null>(thread({ provider: "claude" }));
      const [catalog, setCatalog] = createSignal<HarnessCatalogEntry[]>([]);
      const [catalogLoaded, setCatalogLoaded] = createSignal(false);
      const settings = createComposerSettings({
        thread: agent,
        threadId: () => agent()?.id ?? null,
        draft: () => null,
        creating: () => false,
        catalog,
        catalogLoaded,
        profiles: () => [],
        harnessPrefs: () => ({}),
        client: () => client as never,
        clientEpoch: () => 1,
        hostId: () => null,
        connState: () => "connected",
        running: () => false,
        sendState: () => "idle",
        queuedSwitch: () => null,
        setError: () => {},
        setComposerError: () => {},
      });
      return { settings, setCatalog, setCatalogLoaded, setAgent };
    });
    flush();

    expect(listModels).not.toHaveBeenCalled();
    expect(listModes).not.toHaveBeenCalled();

    setCatalog([claude, codex]);
    setCatalogLoaded(true);
    flush();
    expect(listModels).not.toHaveBeenCalled();
    expect(listModes).not.toHaveBeenCalled();
    expect(settings.effectiveEntry()?.harnessId).toBe("claude");

    setAgent(thread({ id: "u1", provider: "uninstalled-harness" }));
    flush();
    await vi.waitFor(() =>
      expect(settings.effectiveEntry()?.harnessId).toBe("uninstalled-harness"),
    );
    expect(listModels).toHaveBeenCalledExactlyOnceWith("uninstalled-harness");
    expect(listModes).toHaveBeenCalledExactlyOnceWith("uninstalled-harness");
  });

  it("defers fallback fetchEntry while a provider is still loading in a partial snapshot without blocking genuinely absent harnesses", async () => {
    const listModels = vi.fn(async (provider: string) => ({
      models: [{ id: `${provider}-m1`, label: provider }],
    }));
    const listModes = vi.fn(async () => ({ modes: [{ id: "ask", label: "Ask" }] }));
    const client = {
      setThreadModel: vi.fn(async () => {}),
      setThreadReasoning: vi.fn(async () => {}),
      setThreadPermissions: vi.fn(async () => {}),
      setThreadOptions: vi.fn(async () => {}),
      applyThreadConfig: vi.fn(async () => {}),
      harnesses: {
        listControls: vi.fn(() => new Promise(() => {})),
        listModels,
        listModes,
      },
    };
    const { settings, setCatalog, setCatalogLoading, setAgent } = createRoot((d) => {
      dispose = d;
      const [agent, setAgent] = createSignal<Thread | null>(thread({ provider: "claude" }));
      const [catalog, setCatalog] = createSignal<HarnessCatalogEntry[]>([codex]);
      const [catalogLoading, setCatalogLoading] = createSignal<readonly string[]>(["claude"]);
      const settings = createComposerSettings({
        thread: agent,
        threadId: () => agent()?.id ?? null,
        draft: () => null,
        creating: () => false,
        catalog,
        catalogLoaded: () => true,
        catalogLoading,
        profiles: () => [],
        harnessPrefs: () => ({}),
        client: () => client as never,
        clientEpoch: () => 1,
        hostId: () => null,
        connState: () => "connected",
        running: () => false,
        sendState: () => "idle",
        queuedSwitch: () => null,
        setError: () => {},
        setComposerError: () => {},
      });
      return { settings, setCatalog, setCatalogLoading, setAgent };
    });
    flush();

    expect(listModels).not.toHaveBeenCalled();
    expect(listModes).not.toHaveBeenCalled();

    setAgent(thread({ id: "g1", provider: "ghost-harness" }));
    flush();
    await vi.waitFor(() => expect(settings.effectiveEntry()?.harnessId).toBe("ghost-harness"));
    expect(listModels).toHaveBeenCalledExactlyOnceWith("ghost-harness");

    setAgent(thread({ id: "c1", provider: "claude" }));
    flush();
    expect(listModels).toHaveBeenCalledTimes(1);

    setCatalog([codex]);
    setCatalogLoading([]);
    flush();
    await vi.waitFor(() => expect(settings.effectiveEntry()?.harnessId).toBe("claude"));
    expect(listModels).toHaveBeenCalledTimes(2);
    expect(listModels).toHaveBeenLastCalledWith("claude");
  });

  it("keeps an absent harness at one fallback pair when unrelated providers finish loading in separate pushes", async () => {
    const pushes: Array<(snap?: unknown) => void> = [];
    const listModels = vi.fn(async (provider: string) => ({
      models: [{ id: `${provider}-m1`, label: provider }],
    }));
    const listModes = vi.fn(async () => ({ modes: [{ id: "ask", label: "Ask" }] }));
    const readySnap = (provider: string, modelId: string) => ({
      provider,
      label: provider,
      status: "ready",
      enabled: true,
      defaultModeId: "ask",
      models: [{ id: modelId, label: modelId }],
      modes: [{ id: "ask", label: "Ask" }],
    });
    const loadingSnap = (provider: string) => ({
      provider,
      label: provider,
      status: "loading",
      enabled: true,
      models: [],
    });
    const client = {
      setThreadModel: vi.fn(async () => {}),
      setThreadReasoning: vi.fn(async () => {}),
      setThreadPermissions: vi.fn(async () => {}),
      setThreadOptions: vi.fn(async () => {}),
      applyThreadConfig: vi.fn(async () => {}),
      harnesses: {
        snapshot: vi.fn(async () => ({
          entries: [readySnap("codex", "gpt"), loadingSnap("gemini"), loadingSnap("claude")],
        })),
        subscribe: vi.fn((handler: (snap?: unknown) => void) => {
          pushes.push(handler);
          return () => {};
        }),
        listControls: vi.fn(() => new Promise(() => {})),
        listModels,
        listModes,
      },
    };

    const { catalog, settings } = createRoot((d) => {
      dispose = d;
      const catalog = createPrimaryCatalog(() => client as never);
      const settings = createComposerSettings({
        thread: () => thread({ id: "abs-1", provider: "uninstalled-boot-harness" }),
        threadId: () => "abs-1",
        draft: () => null,
        creating: () => false,
        catalog: catalog.catalog,
        catalogLoaded: catalog.loaded,
        catalogLoading: catalog.loading,
        profiles: () => [],
        harnessPrefs: () => ({}),
        client: () => client as never,
        clientEpoch: () => 1,
        hostId: () => null,
        connState: () => "connected",
        running: () => false,
        sendState: () => "idle",
        queuedSwitch: () => null,
        setError: () => {},
        setComposerError: () => {},
      });
      return { catalog, settings };
    });
    flush();

    await vi.waitFor(() => expect(catalog.loaded()).toBe(true));
    await vi.waitFor(() =>
      expect(settings.effectiveEntry()?.harnessId).toBe("uninstalled-boot-harness"),
    );
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(listModes).toHaveBeenCalledTimes(1);

    pushes[0]!({
      entries: [readySnap("codex", "gpt"), readySnap("gemini", "flash"), loadingSnap("claude")],
    });
    flush();
    expect(catalog.loading()).toEqual(["claude"]);

    pushes[0]!({
      entries: [
        readySnap("codex", "gpt"),
        readySnap("gemini", "flash"),
        readySnap("claude", "sonnet"),
      ],
    });
    flush();
    expect(catalog.loading()).toEqual([]);

    await new Promise((r) => setTimeout(r));
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(listModes).toHaveBeenCalledTimes(1);
  });
});
