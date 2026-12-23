import { createRoot, createSignal } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import type { PluginRpcClient } from "../daemon/pluginSubscription";
import {
  createPromptPredictionsStore,
  setPromptPredictionsEnabled,
} from "./promptPredictionsStore";

const entry = (text: string) => ({
  turnKey: "e:1",
  predictions: [text],
  updatedAt: "2026-01-01T00:00:00.000Z",
});

afterEach(() => setPromptPredictionsEnabled(false));

it("listens only while predictions are on, replaces on snapshot, applies updates and evictions, and starts again when turned back on", () => {
  const host = fakePluginClient();
  const [client, setClient] = createSignal<PluginRpcClient | null>(null);
  const { store, dispose } = createRoot((d) => ({
    store: createPromptPredictionsStore(client),
    dispose: d,
  }));
  setClient(host.client);
  expect(host.subs).toHaveLength(0);

  setPromptPredictionsEnabled(true);
  host.push({ type: "snapshot", entries: { t1: entry("Run tests"), t2: entry("Commit") } });
  host.push({ type: "update", changes: { t1: entry("Ship locally"), t2: null } });
  expect([store.forThread("t1"), store.forThread("t2"), store.forThread(null)]).toEqual([
    entry("Ship locally"),
    undefined,
    undefined,
  ]);

  setPromptPredictionsEnabled(false);
  expect(host.subs[0].released).toBe(true);
  setPromptPredictionsEnabled(true);
  host.push({ type: "snapshot", entries: { t3: entry("Reconnected") } });
  expect([host.subs.length, store.forThread("t1"), store.forThread("t3")]).toEqual([
    2,
    undefined,
    entry("Reconnected"),
  ]);
  dispose();
  expect(host.subs[1].released).toBe(true);
});
