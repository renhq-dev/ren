import { createRoot, flush } from "solid-js";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAppUpdatesStore } from "./appUpdates";
import type { HostUpdateStatus, PendingUpdate } from "./edgeContract";
import type { EdgeFetcher } from "./edgeClient";

const current = {
  appVersion: "1.0.0",
  bundleId: "current",
  builtAt: "2026-01-01T00:00:00Z",
  minNativeApi: 1,
};
const idle = {
  activeAgents: 0,
  activeWorkflows: 0,
  activeSchedules: 0,
  activeSwarms: 0,
  incompatibleTerminals: 0,
  blocking: false,
};
const queued: PendingUpdate = {
  targetVersion: "1.1.0",
  requestedAt: "2026-01-01T00:00:00Z",
  state: "pending",
  mode: "when-idle",
  lastError: null,
};

async function setup(initial: HostUpdateStatus, hostname = "localhost") {
  let status = initial;
  let manifest = current;
  const reload = vi.fn();
  const fetcher = vi.fn<EdgeFetcher>(async () => Response.json(status));
  const requests = () =>
    fetcher.mock.calls.flatMap(([, init]) =>
      init?.method === "POST" && typeof init.body === "string" ? [JSON.parse(init.body)] : [],
    );
  const store = createRoot((dispose) => {
    onTestFinished(dispose);
    return createAppUpdatesStore({
      current,
      hostname,
      autoCheck: true,
      shell: null,
      hostFetcher: fetcher,
      fetchManifest: async () => manifest,
      fetchRelease: async () => ({ latestVersion: "1.1.0", checkedAt: 1 }),
      reload,
    });
  });
  await store.checkInBackground();
  flush();
  return {
    store,
    fetcher,
    requests,
    reload,
    async publish(next: HostUpdateStatus, bundle = current) {
      status = next;
      manifest = bundle;
      await store.hostUpdate()?.refresh();
      flush();
    },
  };
}

it("rechecks before an idle update and does not interrupt newly started work", async () => {
  const { store, fetcher, requests } = await setup({
    work: idle,
    canSelfUpdate: true,
    pending: null,
  });
  const read = store.hostUpdate();
  expect(read?.phase).toBe("idle");
  fetcher.mockResolvedValueOnce(
    Response.json({
      work: { ...idle, activeAgents: 1, blocking: true },
      pending: null,
      canSelfUpdate: true,
    }),
  );
  await read?.act("apply-now");
  flush();
  expect(store.hostUpdate()?.phase).toBe("busy");
  expect(requests()).toEqual([]);
  fetcher.mockResolvedValueOnce(
    Response.json({ work: null, canSelfUpdate: true, pending: queued }),
  );
  await store.hostUpdate()?.act("when-idle");
  flush();
  expect(store.hostUpdate()?.phase).toBe("waiting");
  expect(store.hostUpdate()?.work?.activeAgents).toBe(1);
  await store.hostUpdate()?.act("cancel");
  flush();
  expect(requests()).toEqual([
    { action: "when-idle", targetVersion: "1.1.0" },
    { action: "cancel" },
  ]);
  expect(store.hostUpdate()?.phase).toBe("idle");
});

it("restores intent and waits through disconnects for an explicit compatible reload", async () => {
  const service = { work: idle, canSelfUpdate: true, pending: null };
  const { store, requests, fetcher, reload, publish } = await setup({
    ...service,
    pending: queued,
  });
  expect(store.hostUpdate()?.phase).toBe("waiting");
  await publish({ ...service, pending: { ...queued, state: "applying" } });
  fetcher.mockRejectedValueOnce(new Error("offline"));
  await publish(service);
  expect(store.hostUpdate()?.phase).toBe("applying");
  await publish(service);
  expect(store.hostUpdate()?.phase).toBe("applying");
  await publish(service, { ...current, bundleId: "next", appVersion: queued.targetVersion });
  expect(store.hostUpdate()?.phase).toBe("reload");
  expect(store.notice()).toBe("update-ready");
  expect(requests()).toEqual([]);
  expect(reload).not.toHaveBeenCalled();
  await store.hostUpdate()?.reload();
  expect(reload).toHaveBeenCalledOnce();
});

it("keeps a failed cancellation only until the host advances the request", async () => {
  const waiting = { work: idle, canSelfUpdate: true, pending: queued };
  const { store, fetcher, publish } = await setup(waiting);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 409 }));
  await store.hostUpdate()?.act("cancel");
  await publish(waiting);
  expect(store.hostUpdate()).toMatchObject({ phase: "waiting", failed: true });
  await publish({ ...waiting, pending: { ...queued, state: "applying" } });
  expect(store.hostUpdate()).toMatchObject({ phase: "applying", failed: false });
  await publish(
    { ...waiting, pending: null },
    { ...current, bundleId: "next", appVersion: queued.targetVersion },
  );
  expect(store.hostUpdate()).toMatchObject({ phase: "reload", failed: false });
});

it("clears a local error on a replacement request and preserves a real host failure", async () => {
  const waiting = { work: idle, canSelfUpdate: true, pending: queued };
  const { store, fetcher, publish } = await setup(waiting);
  fetcher.mockRejectedValueOnce(new Error("offline"));
  await store.hostUpdate()?.act("cancel");
  flush();
  expect(store.hostUpdate()?.failed).toBe(true);
  const replacement = { ...queued, requestedAt: "2026-01-02T00:00:00Z" };
  await publish({ ...waiting, pending: replacement });
  expect(store.hostUpdate()).toMatchObject({ phase: "waiting", failed: false });
  await publish({
    ...waiting,
    pending: { ...replacement, state: "failed", lastError: "Install failed" },
  });
  expect(store.hostUpdate()).toMatchObject({ failed: true, error: "Install failed" });
});

it("hides a failed action when a new bundle arrives between host polls", async () => {
  const service = { work: idle, canSelfUpdate: true, pending: null };
  const { store, fetcher, publish } = await setup(service);
  fetcher
    .mockResolvedValueOnce(Response.json(service))
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  await store.hostUpdate()?.act("apply-now");
  flush();
  expect(store.hostUpdate()?.failed).toBe(true);
  await publish(service, { ...current, bundleId: "next", appVersion: queued.targetVersion });
  await store.checkManifestNow();
  flush();
  expect(store.hostUpdate()).toMatchObject({ phase: "reload", failed: false });
});

it("never assumes that a malformed work response means idle", async () => {
  const { store, requests, publish } = await setup({
    work: idle,
    pending: null,
    canSelfUpdate: true,
  });
  await publish({
    work: { ...idle, incompatibleTerminals: 2 },
    pending: null,
    canSelfUpdate: true,
  });
  expect(store.hostUpdate()?.phase).toBe("unavailable");
  expect(requests()).toEqual([]);
});

it("keeps foreground installs on the command path and never queries a remote edge for local controls", async () => {
  const status = { work: null, pending: null, canSelfUpdate: false };
  const local = await setup(status);
  expect(local.store.hostUpdate()).toBeNull();
  expect(local.store.notice()).toBe("release-available");
  const remote = await setup(status, "host.example");
  expect(remote.fetcher).not.toHaveBeenCalled();
  expect(remote.store.remoteHostUpdate()).toBe(true);
  expect(remote.store.notice()).toBeNull();
});
