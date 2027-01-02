import { createRoot, flush } from "solid-js";
import { expect, it, onTestFinished, vi } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createAppUpdatesStore, createManualUpdateCheck } from "../platform/appUpdates";
import { createFleetUpdates } from "./fleetUpdates";

const current = {
  appVersion: "1.0.0",
  bundleId: "current",
  builtAt: "2026-01-01T00:00:00Z",
  minNativeApi: 1,
};

it("shares the primary fleet check and falls back to loopback during a daemon outage", async () => {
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

it("waits for an in-flight peer-only offer on a remote connection and bounds stalled reads", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const reply = Promise.withResolvers<unknown>();
  const peer = fakePluginClient(() => reply.promise);
  const primary = fakePluginClient(async () => ({ ownerKind: "checkout" }));
  const check = createRoot((dispose) => {
    onTestFinished(dispose);
    const store = createAppUpdatesStore({
      current,
      shell: null,
      hostname: "remote.example",
      autoCheck: false,
      fetchManifest: async () => current,
      fetchRelease: async () => ({ latestVersion: current.appVersion, checkedAt: 1 }),
      fleet: createFleetUpdates({
        hosts: () => [
          { serverId: "mac", client: primary.client },
          { serverId: "peer", client: peer.client },
        ],
        primaryHostId: () => "mac",
      }),
    });
    return createManualUpdateCheck(() => store);
  });
  flush();
  const result = check.run();
  await vi.advanceTimersByTimeAsync(100);
  expect(check.feedback().kind).toBe("checking");
  expect(peer.invoke).toHaveBeenCalledOnce();
  reply.resolve({
    ownerKind: "npm",
    currentVersion: "0.9.0",
    latestVersion: "1.0.0",
    pending: null,
    canSelfUpdate: false,
  });
  expect(await result).toBe("offered");
  peer.invoke.mockImplementationOnce(() => new Promise(() => {}));
  const next = check.run();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await next).toBe("offered");
  expect(peer.invoke).toHaveBeenCalledTimes(2);
});
