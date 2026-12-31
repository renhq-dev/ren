import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import type { RenDaemonClient } from "../daemon/client";
import { getHostConfigStore, setPrimaryHostConfigStore } from "../daemon/hostConfigStore";
import type { PluginRpcClient } from "../daemon/pluginSubscription";
import { createPromptPredictionsStore } from "./promptPredictionsStore";
import { must } from "../../test/assert";

const entry = (text: string) => ({
  turnKey: "e:1",
  predictions: [text],
  updatedAt: "2026-01-01T00:00:00.000Z",
});

afterEach(() => {
  setPrimaryHostConfigStore(null);
  flush();
});

it("listens only while predictions are on in primary HostConfigStore, replaces on snapshot, applies updates and evictions, and starts again when turned back on", async () => {
  const host = fakePluginClient();
  const [client, setClient] = createSignal<PluginRpcClient | null>(null);
  let predictionsOn = false;
  const configClient = {
    config: {
      get: vi.fn(async () => ({
        config: { ren: { promptPredictions: { enabled: predictionsOn } } },
      })),
      patch: vi.fn(
        async (patch: {
          appendSystemPrompt?: string;
          ren?: { promptPredictions?: { enabled?: boolean } };
        }) => {
          if (patch.ren?.promptPredictions?.enabled !== undefined) {
            predictionsOn = patch.ren.promptPredictions.enabled;
          }
          return {
            config: {
              appendSystemPrompt: patch.appendSystemPrompt ?? "",
              ren: { promptPredictions: { enabled: predictionsOn } },
            },
          };
        },
      ),
    },
  } as unknown as RenDaemonClient;
  const hostConfig = getHostConfigStore(configClient);
  setPrimaryHostConfigStore(hostConfig);
  flush();

  const { store, dispose } = createRoot((d) => ({
    store: createPromptPredictionsStore(client),
    dispose: d,
  }));
  flush();
  setClient(host.client);
  flush();
  expect(host.subs).toHaveLength(0);

  await hostConfig.patch({ ren: { promptPredictions: { enabled: true } } });
  flush();
  host.push({ type: "snapshot", entries: { t1: entry("Run tests"), t2: entry("Commit") } });
  host.push({ type: "update", changes: { t1: entry("Ship locally"), t2: null } });
  host.push({ type: "update" });
  host.push({ type: "snapshot", entries: null });
  host.push({ type: "future" });
  flush();
  expect([store.forThread("t1"), store.forThread("t2"), store.forThread(null)]).toEqual([
    entry("Ship locally"),
    undefined,
    undefined,
  ]);

  await hostConfig.patch({ appendSystemPrompt: "Unrelated change" });
  flush();
  expect(host.subs).toHaveLength(1);
  expect(must(host.subs[0]).released).toBe(false);

  await hostConfig.patch({ ren: { promptPredictions: { enabled: false } } });
  flush();
  expect(must(host.subs[0]).released).toBe(true);
  await hostConfig.patch({ ren: { promptPredictions: { enabled: true } } });
  flush();
  host.push({ type: "snapshot", entries: { t3: entry("Reconnected") } });
  flush();
  expect([host.subs.length, store.forThread("t1"), store.forThread("t3")]).toEqual([
    2,
    undefined,
    entry("Reconnected"),
  ]);
  dispose();
  expect(must(host.subs[1]).released).toBe(true);
});
