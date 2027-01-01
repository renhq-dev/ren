import { flush, createMemo, createRoot } from "solid-js";
import type { HostDirectory, HostSummary, RenAgent, RenProject, RenWorkspace } from "@ren/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSeeded } from "../../test/prng";
import { asHostId, type HostId } from "./hostRef";
import {
  createHostPool,
  PEER_GRACE_MS,
  type HostPoolOrigin,
  type RoutedHostChannel,
} from "./hostPool";

const PEER_IDS = ["srv_alpha", "srv_beta", "srv_gamma"] as const;
const SEEDS = Array.from({ length: 12 }, (_, i) => 0x4057_0001 + i * 4099);

const drain = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`HostPool fuzz invariant failed (${context}): ${detail}`);
  }
}

function makeFakeSub<T>() {
  let handlers: {
    snapshot?: (s: T) => void;
    update?: (m: unknown) => void;
    error?: (e: unknown) => void;
  } = {};
  const release = vi.fn(async () => {});
  return {
    sub: {
      subscriptionId: "sub_fuzz",
      ready: Promise.resolve({} as T),
      subscribe: (obs: typeof handlers) => {
        handlers = obs;
        return () => {
          handlers = {};
        };
      },
      release,
    },
    emitSnapshot: (s: T) => handlers.snapshot?.(s),
    emitError: (e: unknown) => handlers.error?.(e),
    release,
  };
}

function makeHost(serverId: string, enabled: boolean, status: HostSummary["status"]): HostSummary {
  return {
    registrationId: `reg_${serverId}`,
    serverId,
    label: serverId,
    source: { id: "manual", key: serverId },
    metadata: {},
    enabled,
    status,
    targetDescription: `ssh dev@${serverId}`,
    lastOnlineAt: "2026-12-26T00:00:00.000Z",
    nextRetryAt: null,
    error: null,
  };
}

function makeOrigin(epoch: number) {
  const hostsSub = makeFakeSub<HostDirectory>();
  const origin: HostPoolOrigin = {
    daemon: {
      subscribeConnectionStatus: () => () => {},
      getLastServerInfoMessage: () => ({
        serverId: "srv_primary",
        hostname: `Primary ${epoch}`,
        features: { connectedHosts: true },
      }),
    } as never,
    api: {
      hosts: {
        observe: () => hostsSub.sub,
        list: vi.fn(async (): Promise<HostDirectory> => ({
          self: { serverId: "srv_primary", label: "Primary" },
          hosts: [],
        })),
        add: vi.fn(),
        update: vi.fn(),
        remove: vi.fn(),
      },
    } as never,
  };
  return { origin, hostsSub };
}

interface FakePeer {
  hostId: HostId;
  epoch: number;
  agentsSub: ReturnType<typeof makeFakeSub<{ entries: Array<{ agent: RenAgent }> }>>;
  workspacesSub: ReturnType<typeof makeFakeSub<{ entries: RenWorkspace[] }>>;
  routed: RoutedHostChannel;
  disposed: number;
  hydratedAgents: boolean;
  hydratedWorkspaces: boolean;
  emitAgents: () => void;
  emitWorkspaces: () => void;
  failAgents: () => void;
  failWorkspaces: () => void;
  setStatus: (status: string) => void;
}

function makeFakePeer(hostId: HostId, epoch: number): FakePeer {
  const agentsSub = makeFakeSub<{ entries: Array<{ agent: RenAgent }> }>();
  const workspacesSub = makeFakeSub<{ entries: RenWorkspace[] }>();
  const statusListeners = new Set<(state: { status: string }) => void>();
  const peer: FakePeer = {
    hostId,
    epoch,
    agentsSub,
    workspacesSub,
    disposed: 0,
    hydratedAgents: false,
    hydratedWorkspaces: false,
    emitAgents: () => {
      peer.hydratedAgents = true;
      agentsSub.emitSnapshot({ entries: [] });
    },
    emitWorkspaces: () => {
      peer.hydratedWorkspaces = true;
      workspacesSub.emitSnapshot({ entries: [] });
    },
    failAgents: () => {
      peer.hydratedAgents = true;
      agentsSub.emitError(new Error("agents failed"));
    },
    failWorkspaces: () => {
      peer.hydratedWorkspaces = true;
      workspacesSub.emitError(new Error("workspaces failed"));
    },
    setStatus: (status) => statusListeners.forEach((l) => l({ status })),
    routed: {
      daemon: {
        observeAgents: () => agentsSub.sub,
        observeWorkspaces: () => workspacesSub.sub,
        subscribeConnectionStatus: (l: (s: { status: string }) => void) => {
          statusListeners.add(l);
          return () => statusListeners.delete(l);
        },
      } as never,
      api: {
        agents: {
          list: async () => ({ entries: [] }),
          ref: vi.fn(() => ({ timeline: {}, queue: {}, backgroundWork: {} })),
        },
        workspaces: { list: async () => ({ entries: [] }) },
        projects: { list: vi.fn(async () => ({ projects: [] as RenProject[] })) },
        config: { get: async () => ({ config: {} }), patch: async () => ({ config: {} }) },
        providers: {
          snapshot: vi.fn(),
          refresh: vi.fn(),
          diagnostic: vi.fn(),
          listModels: vi.fn(),
          listModes: vi.fn(),
          listControls: vi.fn(),
          subscribe: vi.fn(() => () => {}),
          waitForReady: vi.fn(),
        },
        observeEvents: () => makeFakeSub<unknown>().sub,
      } as never,
      dispose: async () => {
        peer.disposed += 1;
      },
    },
  };
  return peer;
}

interface PendingOpen {
  hostId: HostId;
  epoch: number;
  signal: AbortSignal;
  settled: boolean;
  resolve: (ch: RoutedHostChannel) => void;
  reject: (err: Error) => void;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createHostPool state-machine fuzz", () => {
  it("discovers self without routing to it and resets tracked epochs on removal", async () => {
    for (const seed of SEEDS) {
      await runSeeded("hostPoolDiscovery", seed, async (rng) => {
        const { origin, hostsSub } = makeOrigin(1);
        vi.spyOn(origin.daemon, "getLastServerInfoMessage").mockReturnValue(null);
        const self = { serverId: "srv_primary", label: "Primary" };
        const id = rng.pick(PEER_IDS);
        const opened: HostId[] = [];
        const { pool, epoch, dispose } = createRoot((dispose) => {
          const pool = createHostPool({
            openChannel: async (_, hostId) => {
              opened.push(hostId);
              return makeFakePeer(hostId, 1).routed;
            },
          });
          const epoch = createMemo(() => pool.peerEpochFor(id));
          return { pool, epoch, dispose };
        });
        flush();
        try {
          pool.attach(origin);
          flush();
          expect(pool.primaryHost()).toBeNull();
          expect(pool.hostInfoFor(null)).toMatchObject({ isPrimary: true, hostId: null });
          const terminals = rng.bool();
          pool.setRemoteTerminals(() => terminals);
          flush();
          expect(pool.multiHostActive()).toBe(terminals);
          for (let round = 1; round <= 3; round++) {
            const hosts = [makeHost(self.serverId, true, "online"), makeHost(id, true, "online")];
            if (rng.bool()) hosts.reverse();
            hostsSub.emitSnapshot({ self, hosts });
            await drain();
            expect(pool.primaryHost()).toEqual(self);
            expect(pool.hostInfoFor(self.serverId)).toEqual(pool.hostInfoFor(null));
            expect(pool.hostInfoFor(null)).toMatchObject({
              isPrimary: true,
              hostId: self.serverId,
              label: self.label,
              status: "online",
            });
            expect(pool.hostInfoFor(id)).toMatchObject({
              isPrimary: false,
              hostId: id,
              status: "online",
            });
            expect(opened).toEqual(Array(round).fill(id));
            expect(pool.peerEpochFor(self.serverId)).toBe(0);
            expect(epoch()).toBe(1);
            expect(pool.multiHostActive()).toBe(true);
            const channel = pool.getChannel(id);
            expect(channel?.connected()).toBe(true);
            const enabled = rng.bool();
            const next = enabled ? "offline" : "disabled";
            hostsSub.emitSnapshot({ self, hosts: [makeHost(id, enabled, next)] });
            flush();
            expect(channel?.connected()).toBe(false);
            expect(epoch()).toBeGreaterThan(1);
            expect(pool.hostInfoFor(id)).toMatchObject({
              isPrimary: false,
              hostId: id,
              enabled,
              status: next,
            });
            for (const active of [true, false]) {
              pool.setRemoteTerminals(() => active);
              flush();
              expect(pool.multiHostActive()).toBe(enabled || active);
            }
            hostsSub.emitSnapshot({ self, hosts: [] });
            flush();
            expect(epoch()).toBe(0);
            expect(pool.multiHostActive()).toBe(false);
          }
        } finally {
          dispose();
        }
      });
    }
  });

  it("enforces partial hydration gate, grace-window expiry, disabled eviction, and reconnect epoch isolation", async () => {
    vi.useFakeTimers();
    let totalSteps = 0;

    for (const seed of SEEDS) {
      await runSeeded("hostPool", seed, async (rng) => {
        let nowMs = 0;
        let currentEpoch = 1;
        let originState = makeOrigin(currentEpoch);
        const pendingOpens: PendingOpen[] = [];
        const createdPeers: FakePeer[] = [];
        const peerDirectory = new Map<
          HostId,
          { present: boolean; enabled: boolean; status: HostSummary["status"] }
        >(
          PEER_IDS.map((id) => [asHostId(id), { present: true, enabled: true, status: "offline" }]),
        );
        const droppedGrace = new Map<HostId, number>();

        const expireGrace = () => {
          for (const [hostId, expiresAt] of droppedGrace) {
            if (nowMs >= expiresAt) droppedGrace.delete(hostId);
          }
        };

        const { pool, dispose } = createRoot((d) => ({
          pool: createHostPool({
            retryDelayMs: 500,
            openChannel: (_origin, hostId, signal) =>
              new Promise<RoutedHostChannel>((resolve, reject) => {
                pendingOpens.push({
                  hostId,
                  epoch: currentEpoch,
                  signal,
                  settled: false,
                  resolve,
                  reject,
                });
              }),
          }),
          dispose: d,
        }));
        flush();

        const pushDirectory = () => {
          const prevConnected = new Map<HostId, FakePeer>();
          for (const ch of pool.connectedChannels()) {
            const matched = createdPeers.find((p) => p.routed.api === ch.api);
            if (matched) prevConnected.set(ch.hostId, matched);
          }
          const list: HostSummary[] = [];
          for (const [id, entry] of peerDirectory) {
            if (entry.present) list.push(makeHost(id, entry.enabled, entry.status));
          }
          originState.hostsSub.emitSnapshot({
            self: { serverId: "srv_primary", label: "Primary" },
            hosts: list,
          });
          flush();
          for (const [hostId, dir] of peerDirectory) {
            if (!dir.present || !dir.enabled) {
              droppedGrace.delete(hostId);
              continue;
            }
            const prev = prevConnected.get(hostId);
            if (prev && dir.status !== "online" && prev.hydratedAgents && prev.hydratedWorkspaces) {
              droppedGrace.set(hostId, nowMs + PEER_GRACE_MS);
            }
          }
        };

        const checkInvariants = (ctx: string) => {
          expireGrace();
          const listed = pool.listedChannels();
          const connected = pool.connectedChannels();
          const listedIds = listed.map((p) => p.hostId);
          assertInvariant(
            new Set(listedIds).size === listedIds.length,
            ctx,
            `duplicate hostIds in listedChannels: ${listedIds.join(",")}`,
          );
          const expectedListed = new Set<HostId>();
          for (const ch of connected) {
            const matchedPeer = createdPeers.find((p) => p.routed.api === ch.api);
            assertInvariant(
              matchedPeer?.epoch === currentEpoch,
              ctx,
              `connected channel ${ch.hostId} belongs to stale epoch ${matchedPeer?.epoch} != ${currentEpoch}`,
            );
            const dir = peerDirectory.get(ch.hostId);
            assertInvariant(
              dir !== undefined && dir.present && dir.enabled && dir.status === "online",
              ctx,
              `connected channel ${ch.hostId} is not online/enabled in directory`,
            );
            const expectedHydrated =
              Boolean(matchedPeer?.hydratedAgents) && Boolean(matchedPeer?.hydratedWorkspaces);
            assertInvariant(
              ch.listsSettled() === expectedHydrated,
              ctx,
              `listsSettled mismatch for ${ch.hostId}: actual=${ch.listsSettled()} expected=${expectedHydrated} (agents=${matchedPeer?.hydratedAgents}, workspaces=${matchedPeer?.hydratedWorkspaces})`,
            );
            if (expectedHydrated) {
              expectedListed.add(ch.hostId);
            }
          }
          for (const [hostId, expiresAt] of droppedGrace) {
            const dir = peerDirectory.get(hostId);
            if (dir?.present && dir.enabled && nowMs < expiresAt) {
              expectedListed.add(hostId);
            }
          }
          assertInvariant(
            listedIds.length === expectedListed.size &&
              listedIds.every((id) => expectedListed.has(id)),
            ctx,
            `listedChannels mismatch: actual=[${listedIds.join(",")}] expected=[${[...expectedListed].join(",")}] now=${nowMs}`,
          );
        };

        const trace: string[] = [];

        try {
          pool.attach(originState.origin);
          pushDirectory();

          for (let step = 0; step < 30; step++) {
            totalSteps++;
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);

            if (roll < 30) {
              const id = asHostId(rng.pick(PEER_IDS));
              const mode = rng.int(4);
              if (mode === 0) {
                peerDirectory.set(id, { present: true, enabled: true, status: "online" });
              } else if (mode === 1) {
                peerDirectory.set(id, { present: true, enabled: true, status: "offline" });
              } else if (mode === 2) {
                peerDirectory.set(id, { present: true, enabled: false, status: "online" });
              } else {
                peerDirectory.set(id, { present: false, enabled: false, status: "offline" });
              }
              trace.push(`dir(${id},${mode})`);
              pushDirectory();
            } else if (roll < 55) {
              const open = pendingOpens.filter((p) => !p.settled);
              if (open.length > 0) {
                const target = rng.pick(open);
                target.settled = true;
                if (rng.bool(0.75)) {
                  const fake = makeFakePeer(target.hostId, target.epoch);
                  createdPeers.push(fake);
                  trace.push(`openOk(${target.hostId},e${target.epoch})`);
                  target.resolve(fake.routed);
                } else {
                  trace.push(`openFail(${target.hostId},e${target.epoch})`);
                  target.reject(new Error("route failed"));
                }
              }
            } else if (roll < 78) {
              const live = pool.connectedChannels();
              if (live.length > 0) {
                const ch = rng.pick(live);
                const fake = createdPeers.find((p) => p.routed.api === ch.api);
                if (fake) {
                  const subRoll = rng.int(4);
                  if (subRoll === 0) {
                    trace.push(`hydAgents(${ch.hostId})`);
                    fake.emitAgents();
                  } else if (subRoll === 1) {
                    trace.push(`hydWorkspaces(${ch.hostId})`);
                    fake.emitWorkspaces();
                  } else if (subRoll === 2) {
                    trace.push(`hydErr(${ch.hostId})`);
                    if (rng.bool()) fake.failAgents();
                    else fake.failWorkspaces();
                  } else {
                    trace.push(`peerFlap(${ch.hostId})`);
                    fake.setStatus("disconnected");
                    flush();
                    fake.setStatus("connected");
                  }
                }
              }
            } else if (roll < 92) {
              const dt = rng.pick([500, 2_000, PEER_GRACE_MS - 1, PEER_GRACE_MS + 100]);
              trace.push(`tick(${dt})`);
              nowMs += dt;
              vi.advanceTimersByTime(dt);
            } else {
              trace.push(`reattach(e${currentEpoch + 1})`);
              droppedGrace.clear();
              pool.detach();
              flush();
              currentEpoch += 1;
              originState = makeOrigin(currentEpoch);
              pool.attach(originState.origin);
              pushDirectory();
            }

            await drain();
            checkInvariants(ctx());
          }

          for (const id of PEER_IDS) {
            peerDirectory.set(asHostId(id), { present: true, enabled: true, status: "offline" });
          }
          pushDirectory();
          nowMs += PEER_GRACE_MS + 1000;
          vi.advanceTimersByTime(PEER_GRACE_MS + 1000);
          await drain();
          for (const open of pendingOpens) {
            if (!open.settled) {
              open.settled = true;
              const late = makeFakePeer(open.hostId, open.epoch);
              createdPeers.push(late);
              open.resolve(late.routed);
            }
          }
          await drain();

          const finalCtx = `seed=${seed} final`;
          assertInvariant(
            pool.connectedChannels().length === 0 && pool.listedChannels().length === 0,
            finalCtx,
            `channels remained after offline + grace expiry`,
          );
          for (const peer of createdPeers) {
            assertInvariant(
              peer.disposed === 1,
              finalCtx,
              `peer ${peer.hostId} (epoch ${peer.epoch}) disposed ${peer.disposed} times (expected 1)`,
            );
          }
        } finally {
          pool.detach();
          dispose();
        }
      });
    }

    expect(totalSteps).toBe(SEEDS.length * 30);
  });
});
