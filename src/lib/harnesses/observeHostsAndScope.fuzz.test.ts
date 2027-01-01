import type { HostSummary } from "../daemon/domain";
import {
  Errored,
  flush,
  createEffect,
  createRoot,
  createSignal,
  onCleanup,
  untrack,
} from "solid-js";
import { expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";
import { runSeeded } from "../../test/prng";
import type { RenDaemonClient } from "../daemon/daemon";
import { asHostId, type HostId } from "../daemon/hostRef";
import { buildHostDiagnostics } from "../daemon/hostsAdmin";
import { observeHosts } from "../daemon/observeHosts";
import { PEER_RECONNECT_NOTICE_DELAY_MS, RECONNECT_NOTICE_DELAY_MS } from "../pending";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";

it("disposes each observer root once, including failed opens, and ignores late work", async () => {
  for (let seed = 0x4b20; seed < 0x4b2c; seed++) {
    await runSeeded("observeHosts", seed, async (rng) => {
      const clients = [{ id: 1 }, { id: 2 }, { id: 3 }];
      const entry = () => ({ key: rng.pick(["", "a", "b", "c"]), client: rng.pick(clients) });
      const [entries, setEntries] = createSignal<ReturnType<typeof entry>[]>([]);
      const [tick, setTick] = createSignal(0);
      const roots: {
        key: string;
        client: number;
        current: () => boolean;
        cleanups: number;
        releases: number;
      }[] = [];
      const pulses: number[] = [];
      const late: number[] = [];
      const caught = vi.fn();
      let stop!: () => void;
      const dispose = createRoot((dispose) => {
        Errored({
          get children() {
            stop = observeHosts(entries, ({ key, client }, current, setup) => {
              const root = { key, client: client.id, current, cleanups: 0, releases: 0 };
              const id = roots.push(root) - 1;
              setup(() => {
                onCleanup(() => {
                  expect(current()).toBe(false);
                  root.cleanups++;
                });
                createEffect(tick, () => {
                  pulses.push(id);
                });
              });
              void Promise.resolve().then(() => {
                if (current()) late.push(id);
              });
              if (key === "fail") throw new Error("open failed");
              return () => root.releases++;
            });
            return null;
          },
          fallback: (error) => {
            caught(error());
            return null;
          },
        });
        return dispose;
      });
      flush();
      try {
        let opened = 0;
        for (let step = 0; step < 18; step++) {
          const next = rng.bool(0.25)
            ? untrack(entries).toReversed()
            : Array.from({ length: rng.int(8) }, entry);
          const wanted = new Map(next.map(({ key, client }) => [key, client.id]));
          const previous = roots.filter((root) => root.current());
          opened += [...wanted].filter(
            ([key, id]) => !previous.some((root) => root.key === key && root.client === id),
          ).length;
          setEntries(next);
          flush();
          expect(roots).toHaveLength(opened);
          const active = roots.filter((root) => root.current());
          expect(active).toHaveLength(wanted.size);
          expect(new Map(active.map((root) => [root.key, root.client]))).toEqual(wanted);
          pulses.length = 0;
          setTick(step + 1);
          flush();
          expect(pulses.sort((a, b) => a - b)).toEqual(active.map((root) => roots.indexOf(root)));
        }
        setEntries([...untrack(entries), { ...entry(), key: "fail" }]);
        flush();
        expect(caught).toHaveBeenCalledWith(new Error("open failed"));
        const failed = must(roots.at(-1));
        expect([failed.current(), failed.cleanups]).toEqual([false, 1]);
        const expectedLate = roots.flatMap((root, id) => (root.current() ? [id] : []));
        const stopped = rng.bool();
        if (stopped) stop();
        await Promise.resolve();
        expect(late).toEqual(stopped ? [] : expectedLate);
      } finally {
        dispose();
      }
      pulses.length = 0;
      setTick(-1);
      flush();
      expect(pulses).toEqual([]);
      for (const root of roots) {
        expect([root.current(), root.cleanups, root.releases]).toEqual([
          false,
          1,
          root.key === "fail" ? 0 : 1,
        ]);
      }
    });
  }
});

function host(serverId: string, state: HostSummary["status"]): HostSummary {
  return {
    registrationId: `reg-${serverId}`,
    serverId,
    label: serverId,
    enabled: state !== "disabled",
    status: state,
    nextRetryAt: null,
    lastOnlineAt: null,
    targetDescription: serverId,
    source: { id: "manual", key: serverId },
    metadata: {},
    error: null,
  };
}

function trackedPeer(id: HostId) {
  let listeners = 0;
  const providers: Pick<RenDaemonClient["harnesses"], "subscribe" | "snapshot"> = {
    snapshot: async () => ({
      entries: [],
      requestId: id,
      generatedAt: new Date(0).toISOString(),
    }),
    subscribe: () => {
      listeners++;
      return () => {
        listeners--;
      };
    },
  };
  const client = { harnesses: providers } as RenDaemonClient;
  return { peer: fakePeer(id, client), listeners: () => listeners };
}

it("cancels both reconnect timers across host switches and shares one catalog per live peer", () =>
  runSeeded("hostScope", 0x4b30, (rng) => {
    vi.useFakeTimers();
    const self = asHostId("srv_mac");
    const peers = [trackedPeer(asHostId("gpu")), trackedPeer(asHostId("mini"))];
    const [state, setState] = createSignal<HostSummary["status"]>("online");
    const [routed, setRouted] = createSignal(true);
    const daemon = fakeDaemon({
      hostPool: fakeHostPool({
        hosts: () => peers.map(({ peer }) => host(peer.hostId, state())),
        connectedChannels: () => (routed() ? peers.map(({ peer }) => peer) : []),
      }),
    });
    const { registry, dispose } = createRoot((dispose) => ({
      registry: fakeHostRegistry(daemon),
      dispose,
    }));
    const open = () =>
      createRoot((dispose) => {
        const [hostId, select] = createSignal<HostId | null>(null);
        const scope = registry.select({ hostId });
        return { scope, select, dispose };
      });
    const a = open();
    const b = open();
    const check = (visible: boolean, busy: boolean) => {
      const { scope } = a;
      expect([
        scope.offlineNotice() !== null,
        scope.offlinePlaceholder() !== null,
        scope.offlineConnecting(),
        scope.offlineBusy(),
      ]).toEqual([visible, visible, busy, busy]);
      for (const { peer, listeners } of peers) {
        const used = [a, b].some(({ scope }) => scope.hostId() === peer.hostId);
        expect(listeners()).toBe(untrack(routed) && used ? 1 : 0);
      }
    };
    const delay = (link: boolean) =>
      link ? RECONNECT_NOTICE_DELAY_MS : PEER_RECONNECT_NOTICE_DELAY_MS;
    try {
      for (let i = 0; i < 36; i++) {
        const id = rng.pick(peers).peer.hostId;
        setState("online");
        setRouted(true);
        a.select(id);
        b.select(rng.pick([null, id, rng.pick(peers).peer.hostId]));
        flush();
        check(false, false);
        let link = rng.bool();
        setState(link ? "connecting" : "online");
        setRouted(false);
        flush();
        for (let j = rng.int(5); j > 0; j--) {
          vi.advanceTimersByTime(rng.int(delay(link)));
          flush();
          check(false, false);
          link = !link;
          setState(link ? "connecting" : "online");
          flush();
        }
        vi.advanceTimersByTime(delay(link) - 1);
        flush();
        check(false, false);
        if (rng.bool()) {
          vi.advanceTimersByTime(1);
          flush();
          check(true, true);
          setState(link ? "online" : "connecting");
          flush();
          check(true, true);
        }
        if (rng.bool()) {
          setState(rng.bool() ? "offline" : "disabled");
          flush();
          check(true, false);
        }
        a.select(rng.bool() ? self : null);
        flush();
        expect(a.scope.connected()).toBe(true);
        vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS);
        flush();
        check(false, false);
      }
      const shared = rng.pick(peers);
      setState("online");
      flush();
      setRouted(true);
      flush();
      a.select(shared.peer.hostId);
      flush();
      b.select(shared.peer.hostId);
      flush();
      a.select(null);
      flush();
      expect(shared.listeners()).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      a.dispose();
      b.dispose();
      dispose();
      vi.useRealTimers();
    }
    expect(peers.map(({ listeners }) => listeners())).toEqual([0, 0]);
  }));

it("exports only allowlisted metrics and structured health from secret-bearing host reports", () =>
  runSeeded("hostDiagnostics", 0x4b33, (rng) => {
    for (let i = 0; i < 80; i++) {
      const marker = `private-${rng.int(1_000_000)}`;
      const target = `ssh://user-${marker}:password-${marker}@${marker}.local:${rng.int(65535)}`;
      const bearer = `Authorization: Bearer ${marker}`;
      const secret = rng.pick([
        target,
        bearer,
        `password=${marker}`,
        `\n  RSS: 7 MiB ${marker}`,
        `🔐\t"${marker}"`,
      ]);
      const peer = {
        ...host(marker, "offline"),
        label: secret,
        targetDescription: target,
        metadata: { token: marker },
        error: { code: marker, message: bearer },
      };
      const runtime = { version: `1.0.0-${marker}`, build: secret };
      const selected = rng.bool();
      const cores = 1 + rng.int(128);
      const metrics = { "CPU cores": String(cores), RSS: "2.5 MiB" };
      const diagnostic = [
        `  CPU cores: ${cores}`,
        "  RSS: 2.5 MiB",
        target,
        bearer,
        `  Projects: 1 active / 2 total ${secret}`,
        `  Node: v22.1.0-${secret}`,
        `  ${secret}: 123`,
        `  RSS: 9 MiB\t${secret}`,
        `  Available: ${secret}`,
      ].join("\n");
      const report = buildHostDiagnostics(
        runtime,
        [
          {
            host: peer,
            health: { ...runtime, route: "offline", threadsReady: false, locationsReady: false },
          },
        ],
        null,
        diagnostic,
        selected ? peer.registrationId : undefined,
        0,
      );
      expect(report).not.toContain(marker);
      const safe = { version: null, renBuild: null, sidebar: null };
      expect(JSON.parse(report)).toStrictEqual({
        primary: { ...safe, ...(!selected && { metrics }) },
        remotes: [
          {
            ...safe,
            physicalLink: "offline",
            retrySeconds: null,
            lastError: "other",
            routedSession: "offline",
            threadsReady: false,
            locationsReady: false,
            ...(selected && { metrics }),
          },
        ],
      });
    }
  }));
