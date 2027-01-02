import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveSettings } from "./liveSettings";
import { createDaemonStore } from "../daemon/daemon";
import { must } from "../../test/assert";

const daemon = vi.hoisted(() => {
  const requests: { call: string; resolve: () => void; reject: (err: Error) => void }[] = [];
  const request = (call: string) =>
    new Promise<void>((resolve, reject) => requests.push({ call, resolve, reject }));
  return { requests, request };
});

vi.mock("@ren/client/internal/daemon-client", () => {
  const agents = ["a", "b"].map((id) => ({
    id,
    provider: "claude",
    model: "m0",
    thinkingOptionId: "e0",
    currentModeId: "p0",
    updatedAt: "2026-12-14T00:00:00.000Z",
  }));
  const makeObserved = <T>(snapshot: T) => ({
    ready: Promise.resolve(snapshot),
    subscribe: (observer: { snapshot: (s: T) => void }) => {
      observer.snapshot(snapshot);
      return () => {};
    },
    release: async () => {},
  });
  return {
    DaemonRpcError: class extends Error {},
    DaemonClient: class {
      connect = async () => {};
      close = async () => {};
      getLastServerInfoMessage = () => null;
      subscribeConnectionStatus = () => () => {};
      onAgentAttentionRequired = () => () => {};
      observeAgents = () => makeObserved({ entries: agents.map((agent) => ({ agent })) });
      observeWorkspaces = () => makeObserved({ entries: [] });
      setAgentModel = (id: string, value: string) => daemon.request(`${id} model ${value}`);
      setAgentThinkingOption = (id: string, value: string) =>
        daemon.request(`${id} effort ${value}`);
      setAgentMode = (id: string, value: string) => daemon.request(`${id} mode ${value}`);
      setAgentOptions = (id: string, patch: unknown, options?: { expectedProvider?: string }) =>
        daemon.request(`${id} options ${JSON.stringify(patch)} ${options?.expectedProvider}`);
      applyAgentConfig = (id: string) => daemon.request(`${id} config`);
      switchAgentProvider = async (id: string, options: { provider: string; modeId: string }) => ({
        agent: {
          id,
          provider: options.provider,
          model: "m0",
          thinkingOptionId: "e0",
          currentModeId: options.modeId,
          updatedAt: "2026-12-14T00:00:01.000Z",
        },
      });
      sendAgentMessage = (id: string, text: string) => daemon.request(`${id} message ${text}`);
    },
  };
});
vi.mock("@ren/client/api", () => ({
  createRenApi: () => ({
    agents: { ref: () => ({}) },
    providers: {
      snapshot: async () => ({ entries: [] }),
      listModels: async () => ({ models: [] }),
      listModes: async () => ({ modes: [] }),
      listControls: async () => ({ controls: [] }),
      subscribe: () => () => {},
      waitForReady: async () => {},
    },
    observeEvents: () => ({
      ready: Promise.resolve({}),
      subscribe: () => () => {},
      release: async () => {},
    }),
    projects: { list: async () => ({ projects: [] }) },
    config: { get: async () => ({}) },
    dispose: async () => {},
  }),
}));

let dispose = () => {};

async function setup() {
  const { store, live, onError } = createRoot((d) => {
    dispose = d;
    const store = createDaemonStore({ reconcileSelectedId: (id) => id });
    const onError = vi.fn();
    const live = createLiveSettings(onError);
    return { store, live, onError };
  });
  flush();
  await store.connect();
  flush();
  const client = store.getClient()!;
  const settle = async (index: number, error?: string) => {
    if (error) must(daemon.requests[index]).reject(new Error(error));
    else must(daemon.requests[index]).resolve();
    await new Promise((resolve) => setTimeout(resolve));
  };
  const agent = (id = "a") => store.threads().find((a) => a.id === id)!;
  return {
    client,
    live,
    onError,
    settle,
    agent,
    sent: () => daemon.requests.map((r) => r.call),
    pickModel: (modelId: string, id = "a") => {
      void live.apply(id, "claude", { modelId }, () => client.setThreadModel(id, modelId));
      flush();
    },
    pickReasoning: (thinkingOptionId: string, id = "a") => {
      void live.apply(id, "claude", { reasoningId: thinkingOptionId }, () =>
        client.setThreadReasoning(id, thinkingOptionId),
      );
      flush();
    },
    pickPermissions: (modeId: string, id = "a") => {
      void live.apply(id, "claude", { permissionId: modeId }, () =>
        client.setThreadPermissions(id, modeId),
      );
      flush();
    },
    pickOptions: (options: Record<string, unknown>, id = "a") => {
      void live.apply(id, "claude", { options }, () =>
        client.setThreadOptions(id, options, "claude"),
      );
      flush();
    },
  };
}

describe("createLiveSettings", () => {
  beforeEach(() => {
    daemon.requests.length = 0;
    vi.stubGlobal("window", { location: { protocol: "http:", host: "localhost" } });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => {
    dispose();
    dispose = () => {};
    vi.unstubAllGlobals();
  });

  it("sends every pick and message in the order the user acted, waiting for none of them", async () => {
    const { client, pickModel, pickReasoning, pickPermissions, sent } = await setup();
    pickModel("m1");
    pickModel("m2");
    pickReasoning("e1");
    void client.sendMessage("a", "hi");
    pickPermissions("p1");
    expect(sent()).toEqual([
      "a model m1",
      "a model m2",
      "a effort e1",
      "a message hi",
      "a mode p1",
    ]);
  });

  it("shows a pick only once the daemon confirms it", async () => {
    const { live, agent, pickReasoning, pickPermissions, settle } = await setup();
    pickReasoning("e1");
    pickPermissions("p1");
    expect(agent()).toMatchObject({ thinkingOptionId: "e0", currentModeId: "p0" });
    expect(live.latest("a", "claude")).toEqual({ reasoningId: "e1", permissionId: "p1" });

    await settle(0);
    expect(agent()).toMatchObject({ thinkingOptionId: "e1", currentModeId: "p0" });
    expect(live.latest("a", "claude")).toEqual({ permissionId: "p1" });
    await settle(1);
    expect(agent()).toMatchObject({ thinkingOptionId: "e1", currentModeId: "p1" });
    expect(live.latest("a", "claude")).toEqual({});
  });

  it("keeps the newer pick of a setting pending when an older one is confirmed or fails", async () => {
    const { live, agent, onError, pickModel, settle } = await setup();
    pickModel("m1");
    pickModel("m2");
    pickModel("m3");
    await settle(0);
    expect(live.latest("a", "claude")).toEqual({ modelId: "m3" });
    await settle(1, "rejected");
    expect(live.latest("a", "claude")).toEqual({ modelId: "m3" });
    expect(agent().model).toBe("m1");
    expect(onError.mock.calls).toEqual([["a", "rejected"]]);
    await settle(2);
    expect(agent().model).toBe("m3");
    expect(live.latest("a", "claude")).toEqual({});
  });

  it("keeps every option pending while toggles overlap, and settles each on its own", async () => {
    const { live, agent, onError, pickOptions, sent, settle } = await setup();
    pickOptions({ fast_mode: true });
    pickOptions({ ultracode: true });
    pickOptions({ fast_mode: false });
    expect(sent()).toEqual([
      'a options {"fast_mode":true} claude',
      'a options {"ultracode":true} claude',
      'a options {"fast_mode":false} claude',
    ]);
    expect(live.latest("a", "claude")).toEqual({ options: { fast_mode: false, ultracode: true } });

    await settle(0);
    expect(agent().options).toEqual({ fast_mode: true });
    expect(live.latest("a", "claude")).toEqual({ options: { fast_mode: false, ultracode: true } });
    await settle(1, "rejected");
    expect(onError.mock.calls).toEqual([["a", "rejected"]]);
    expect(live.latest("a", "claude")).toEqual({ options: { fast_mode: false } });
    await settle(2);
    expect(agent().options).toEqual({ fast_mode: false });
    expect(live.latest("a", "claude")).toEqual({});
  });

  it("drops a reset option and keeps the others when the daemon confirms", async () => {
    const { client, live, agent, pickOptions, settle } = await setup();
    pickOptions({ fast_mode: true, tier: "flex" });
    await settle(0);
    pickOptions({ tier: null });
    expect(live.latest("a", "claude")).toEqual({ options: { tier: null } });
    await settle(1);
    expect(agent().options).toEqual({ fast_mode: true });

    void client.applyThreadConfig("a", { options: { ultracode: true } }, "claude");
    await settle(2);
    expect(agent().options).toEqual({ fast_mode: true, ultracode: true });
  });

  it("keeps confirmations and errors on the thread they belong to", async () => {
    const { live, agent, onError, pickPermissions, settle } = await setup();
    pickPermissions("p1", "a");
    pickPermissions("p2", "b");
    expect([live.latest("a", "claude"), live.latest("b", "claude")]).toEqual([
      { permissionId: "p1" },
      { permissionId: "p2" },
    ]);
    await settle(0, "rejected");
    expect(onError.mock.calls).toEqual([["a", "rejected"]]);
    expect(live.latest("b", "claude")).toEqual({ permissionId: "p2" });
    await settle(1);
    expect([agent("a").currentModeId, agent("b").currentModeId]).toEqual(["p0", "p2"]);
  });

  it("leaves the new harness alone when picks for the one it replaced are confirmed late", async () => {
    const { client, live, agent, pickModel, pickReasoning, pickPermissions, pickOptions, settle } =
      await setup();
    pickPermissions("auto");
    pickModel("m1");
    pickReasoning("e1");
    pickOptions({ fast_mode: true });
    void client.applyThreadConfig("a", { permissionId: "plan", modelId: "m2" }, "claude");
    await client.switchThreadHarness("a", {
      provider: "antigravity",
      modeId: "default",
      text: "go",
    });
    const moved = { ...agent() };
    expect(moved).toMatchObject({ provider: "antigravity", currentModeId: "default" });
    expect(live.latest("a", "antigravity")).toEqual({});
    expect(live.latest("a", "claude")).toMatchObject({ permissionId: "auto", modelId: "m1" });

    for (const index of [0, 1, 2, 3, 4]) await settle(index);
    expect(agent()).toEqual(moved);
    expect(live.latest("a", "claude")).toEqual({});
  });
});
