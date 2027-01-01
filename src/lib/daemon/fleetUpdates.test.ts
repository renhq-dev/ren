import { createRoot, flush } from "solid-js";
import { expect, it, onTestFinished, vi } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createAppUpdatesStore } from "../platform/appUpdates";
import { createFleetUpdates } from "./fleetUpdates";

it("shares the primary fleet check and falls back to loopback during a daemon outage", async () => {
  const current = {
    appVersion: "1.0.0",
    bundleId: "current",
    builtAt: "2026-01-01T00:00:00Z",
    minNativeApi: 1,
  };
  const pending = {
    targetVersion: "1.1.0",
    requestedAt: current.builtAt,
    state: "pending",
    mode: "when-idle",
    lastError: null,
  };
  const service = { work: null, canSelfUpdate: true, pending };
  const primary = fakePluginClient(async () => ({
    ...service,
    ownerKind: "managed",
    currentVersion: current.appVersion,
    latestVersion: pending.targetVersion,
  }));
  const peer = fakePluginClient(async () => ({ ...service, ownerKind: "npm", pending: null }));
  const hostFetcher = vi.fn(async () =>
    Response.json({ ...service, pending: { ...pending, state: "applying" } }),
  );
  const store = createRoot((dispose) => {
    onTestFinished(dispose);
    return createAppUpdatesStore({
      current,
      shell: null,
      autoCheck: true,
      hostFetcher,
      fetchManifest: async () => current,
      fetchRelease: async () => ({ latestVersion: pending.targetVersion, checkedAt: 1 }),
      fleet: createFleetUpdates({
        hosts: () => [
          { serverId: "mac", client: primary.client },
          { serverId: "peer", client: peer.client },
        ],
        primaryHostId: () => "mac",
      }),
    });
  });
  flush();
  await vi.waitFor(() => expect(store.fleet?.row("mac")?.phase).toBe("waiting"));
  await store.checkNow();
  flush();
  expect(store.hostUpdate()?.phase).toBe("waiting");
  expect(hostFetcher).not.toHaveBeenCalled();
  primary.invoke.mockRejectedValueOnce(new Error("offline"));
  await store.checkNow();
  flush();
  expect(hostFetcher).toHaveBeenCalledOnce();
  expect(store.hostUpdate()?.phase).toBe("applying");
});
