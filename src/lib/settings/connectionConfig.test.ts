import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { emptyInstructions } from "@ren/protocol/ren/instructions";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import {
  createConnectionConfigSync,
  getHostConfigStore,
  primaryHostConfig,
  setPrimaryHostConfigStore,
  type DaemonConfig,
} from "../daemon/hostConfigStore";
import { createInstructionsStore } from "./instructionsStore";
import { arePromptPredictionsEnabled } from "./promptPredictionsStore";
import { getSystemStore } from "./systemStore";

const settle = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => {
  setPrimaryHostConfigStore(null);
  flush();
});

const fullConfig = (overrides: Partial<DaemonConfig> = {}): DaemonConfig =>
  ({
    appendSystemPrompt: "Be brief.",
    features: { dictation: { enabled: true, stt: { provider: "local", model: "a" } } },
    ren: {
      threadTitles: { enabled: true },
      visuals: { enabled: true },
      mainCheckoutAutoUpdate: { enabled: true },
      promptPredictions: { enabled: true },
    },
    metadataGeneration: { providers: [] },
    ...overrides,
  }) as unknown as DaemonConfig;

it("reads daemon config once on connect for prompt predictions, dictation, systemStore, and thread prompt, keeps them across reconnect, and clears on error", async () => {
  let respond: () => Promise<{ config: DaemonConfig }> = async () => ({
    config: fullConfig(),
  });
  const get = vi.fn(() => respond());
  const patch = vi.fn(async (next: Partial<DaemonConfig>) => ({
    config: fullConfig(next),
  }));
  const client = {
    config: { get, patch },
    admin: { getLastServerInfoMessage: () => null },
  } as unknown as RenDaemonClient;
  const instructions = createInstructionsStore({
    api: { load: vi.fn(async () => ({})), save: vi.fn(), applied: vi.fn() } as never,
  });
  const system = getSystemStore(client);
  const [connState, setConnState] = createSignal<DaemonConnState>("connecting");
  const dispose = createRoot((d) => {
    createConnectionConfigSync({
      daemon: { connState, getClientForHost: () => client },
      reloadInstructions: instructions.forceRefresh,
    });
    return d;
  });
  flush();

  const drops: ((err: Error) => void)[] = [];
  const loaded = respond;
  respond = () =>
    new Promise((_, reject) => {
      drops.push(reject);
    });
  setConnState("connected");
  flush();
  setConnState("reconnecting");
  flush();
  expect(drops).toHaveLength(1);
  for (const drop of drops) drop(new Error("Connection lost"));
  await settle();
  expect(instructions.threadPromptError()).toBeNull();

  get.mockClear();
  respond = loaded;
  setConnState("connected");
  flush();
  await settle();
  expect(get).toHaveBeenCalledTimes(1);
  expect([
    instructions.threadPrompt(),
    arePromptPredictionsEnabled(),
    primaryHostConfig()?.features?.dictation.enabled,
    system.dictation()?.enabled,
    system.predictions()?.enabled,
  ]).toEqual(["Be brief.", true, true, true, true]);

  const calls = get.mock.calls.length;
  setConnState("reconnecting");
  flush();
  expect([
    instructions.threadPrompt(),
    arePromptPredictionsEnabled(),
    primaryHostConfig()?.features?.dictation.enabled,
    system.dictation()?.enabled,
  ]).toEqual(["Be brief.", true, true, true]);

  respond = async () => ({
    config: fullConfig({
      appendSystemPrompt: "Updated.",
      features: { dictation: { enabled: false, stt: { provider: "local", model: "a" } } },
    }),
  });
  setConnState("connected");
  flush();
  expect(instructions.threadPrompt()).toBe("Be brief.");
  expect(get.mock.calls.length).toBe(calls + 1);
  await settle();
  expect([
    instructions.threadPrompt(),
    primaryHostConfig()?.features?.dictation.enabled,
    system.dictation()?.enabled,
  ]).toEqual(["Updated.", false, false]);

  setConnState("error");
  flush();
  expect([
    instructions.threadPrompt(),
    arePromptPredictionsEnabled(),
    primaryHostConfig(),
    system.dictation(),
  ]).toEqual([null, false, null, null]);
  dispose();
});

it("isolates peer host config patches from primary prompt predictions, dictation, and thread prompt", async () => {
  const primaryClient = {
    config: {
      get: vi.fn(async () => ({ config: fullConfig() })),
      patch: vi.fn(async () => ({ config: fullConfig() })),
    },
    admin: { getLastServerInfoMessage: () => null },
  } as unknown as RenDaemonClient;
  const peerConfig = fullConfig({
    appendSystemPrompt: "Peer prompt.",
    features: { dictation: { enabled: false, stt: { provider: "local", model: "a" } } },
    ren: {
      threadTitles: { enabled: false },
      visuals: { enabled: false },
      mainCheckoutAutoUpdate: { enabled: false },
      promptPredictions: { enabled: false },
    },
  });
  const peerClient = {
    config: {
      get: vi.fn(async () => ({ config: peerConfig })),
      patch: vi.fn(async () => ({ config: peerConfig })),
    },
    admin: { getLastServerInfoMessage: () => null },
  } as unknown as RenDaemonClient;
  const instructions = createInstructionsStore({
    api: { load: vi.fn(async () => ({})), save: vi.fn(), applied: vi.fn() } as never,
  });
  const [connState, setConnState] = createSignal<DaemonConnState>("connected");
  const dispose = createRoot((d) => {
    createConnectionConfigSync({
      daemon: {
        connState,
        getClientForHost: (hostId) => (hostId ? peerClient : primaryClient),
      },
      reloadInstructions: instructions.forceRefresh,
    });
    return d;
  });
  await settle();
  expect([
    instructions.threadPrompt(),
    arePromptPredictionsEnabled(),
    primaryHostConfig()?.features?.dictation.enabled,
  ]).toEqual(["Be brief.", true, true]);

  const peerStore = getHostConfigStore(peerClient);
  await peerStore.patch({
    appendSystemPrompt: "Peer prompt.",
    features: { dictation: { enabled: false } },
    ren: { promptPredictions: { enabled: false } },
  });
  flush();
  expect(peerStore.config()?.appendSystemPrompt).toBe("Peer prompt.");
  expect([
    instructions.threadPrompt(),
    arePromptPredictionsEnabled(),
    primaryHostConfig()?.features?.dictation.enabled,
  ]).toEqual(["Be brief.", true, true]);
  setConnState("error");
  flush();
  dispose();
});

it("skips redundant config.get in createConnectionConfigSync when the host config store is already live", async () => {
  const get = vi.fn(async () => ({ requestId: "req-get", config: fullConfig() }));
  const patch = vi.fn(async () => ({ requestId: "req-patch", config: fullConfig() }));
  const client = { config: { get, patch } };
  const store = getHostConfigStore(client);
  const stopObserve = store.observe(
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
  await settle();
  await store.forceRefresh();
  expect(store.isLive()).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);

  const instructions = createInstructionsStore({
    api: {
      load: vi.fn(async () => emptyInstructions()),
      save: vi.fn(async () => emptyInstructions()),
      applied: vi.fn(async () => null),
    },
  });
  const dispose = createRoot((d) => {
    createConnectionConfigSync({
      daemon: { connState: () => "connected", getClientForHost: () => client },
      reloadInstructions: instructions.forceRefresh,
    });
    return d;
  });
  await settle();
  expect(get).toHaveBeenCalledTimes(1);
  dispose();
  stopObserve();
});
