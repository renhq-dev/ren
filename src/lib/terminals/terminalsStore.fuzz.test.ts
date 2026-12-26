import { batch, createRoot, createSignal, untrack } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { hostIdFromKey } from "../daemon/hostRef";
import { runSeeded, type SeededPrng } from "../../test/prng";
import type { LocationSources, TerminalScope } from "./terminalLocations";
import type { TerminalInfo } from "./terminalProtocol";
import {
  createTerminalsStore,
  partitionTerminals,
  reduceTerminalCreate,
  reduceTerminalListPhase,
  reduceTerminalSession,
  type TerminalCreateEvent,
  type TerminalCreateState,
  type TerminalListEvent,
  type TerminalListPhase,
  type TerminalRemoteHost,
  type TerminalSessionEvent,
  type TerminalSessionState,
} from "./terminalsStore";

const REDUCER_SEEDS = Array.from({ length: 60 }, (_, i) => 0x81e0_0001 + i * 7103);
const PARTITION_SEEDS = Array.from({ length: 60 }, (_, i) => 0x82f0_0001 + i * 6317);
const STORE_SEEDS = Array.from({ length: 30 }, (_, i) => 0x83a0_0001 + i * 5237);

function pickMaybe<T>(rng: SeededPrng, items: readonly (T | undefined)[]): T | undefined {
  return items[rng.int(items.length)];
}

function assertFuzz(condition: boolean, ctx: string, detail: string): void {
  if (!condition) {
    throw new Error(`TerminalsStore fuzz invariant failed (${ctx}): ${detail}`);
  }
}

function assertValidListPhase(state: TerminalListPhase, ctx: string): void {
  const keys = Object.keys(state).sort();
  if (state.kind === "pending" || state.kind === "ready") {
    assertFuzz(
      JSON.stringify(keys) === '["kind"]',
      ctx,
      `unexpected keys on ${state.kind} list phase: ${JSON.stringify(keys)}`,
    );
  } else if (state.kind === "failed") {
    assertFuzz(
      JSON.stringify(keys) === '["error","kind"]' && typeof state.error === "string",
      ctx,
      `invalid failed list phase: ${JSON.stringify(state)}`,
    );
  } else {
    assertFuzz(false, ctx, `unknown list phase kind: ${JSON.stringify(state)}`);
  }
}

function assertValidSessionState(state: TerminalSessionState, ctx: string): void {
  const keys = Object.keys(state).sort();
  if (state.kind === "closed") {
    assertFuzz(
      JSON.stringify(keys) === '["kind"]',
      ctx,
      `closed session leaked extra fields: ${JSON.stringify(keys)}`,
    );
  } else if (state.kind === "normal") {
    assertFuzz(
      JSON.stringify(keys) === '["kind","pendingCascade","selectedId","threadId"]' &&
        (state.threadId === undefined || typeof state.threadId === "string") &&
        (state.selectedId === null || typeof state.selectedId === "string") &&
        (state.pendingCascade === null || typeof state.pendingCascade.sameThread === "boolean"),
      ctx,
      `invalid normal session state: ${JSON.stringify(state)}`,
    );
  } else if (state.kind === "dedicated") {
    assertFuzz(
      JSON.stringify(keys) === '["kind","terminalId","threadId"]' &&
        (state.threadId === undefined || typeof state.threadId === "string") &&
        (state.terminalId === null || typeof state.terminalId === "string"),
      ctx,
      `invalid dedicated session state: ${JSON.stringify(state)}`,
    );
  } else {
    assertFuzz(false, ctx, `unknown session kind: ${JSON.stringify(state)}`);
  }
}

function assertValidCreateState(state: TerminalCreateState, ctx: string): void {
  const keys = Object.keys(state).sort();
  if (state.kind === "idle") {
    assertFuzz(
      JSON.stringify(keys) === '["kind"]',
      ctx,
      `idle create state leaked extra fields: ${JSON.stringify(keys)}`,
    );
  } else if (state.kind === "creating") {
    assertFuzz(
      JSON.stringify(keys) === '["dedicated","heldId","kind"]' &&
        (state.heldId === null || typeof state.heldId === "string") &&
        typeof state.dedicated === "boolean",
      ctx,
      `invalid creating state: ${JSON.stringify(state)}`,
    );
  } else {
    assertFuzz(false, ctx, `unknown create kind: ${JSON.stringify(state)}`);
  }
}

function refReduceListPhase(prev: TerminalListPhase, event: TerminalListEvent): TerminalListPhase {
  if (event.type === "start") return { kind: "pending" };
  if (event.type === "ready") return { kind: "ready" };
  if (event.type === "fail") return { kind: "failed", error: event.error };
  return prev;
}

function refReduceSession(
  prev: TerminalSessionState,
  event: TerminalSessionEvent,
): TerminalSessionState {
  if (event.type === "open-normal") {
    return {
      kind: "normal",
      threadId: event.threadId,
      selectedId: event.selectedId,
      pendingCascade: event.pendingCascade,
    };
  }
  if (event.type === "open-dedicated") {
    return { kind: "dedicated", threadId: event.threadId, terminalId: null };
  }
  if (event.type === "select") {
    return prev.kind === "normal"
      ? { ...prev, selectedId: event.terminalId, pendingCascade: null }
      : prev;
  }
  if (event.type === "clear-cascade") {
    return prev.kind === "normal" && prev.pendingCascade !== null
      ? { ...prev, pendingCascade: null }
      : prev;
  }
  if (event.type === "resolve-cascade") {
    if (prev.kind !== "normal" || prev.pendingCascade === null) return prev;
    return {
      ...prev,
      selectedId: event.selectedId ?? prev.selectedId,
      pendingCascade: event.clearCascade ? null : prev.pendingCascade,
    };
  }
  if (event.type === "created") {
    if (event.dedicated) {
      return prev.kind === "dedicated" ? { ...prev, terminalId: event.terminalId } : prev;
    }
    return prev.kind === "normal"
      ? { ...prev, selectedId: event.terminalId, pendingCascade: null }
      : prev;
  }
  if (event.type === "close") {
    return prev.kind === "closed" ? prev : { kind: "closed" };
  }
  return prev;
}

function refReduceCreate(
  prev: TerminalCreateState,
  event: TerminalCreateEvent,
): TerminalCreateState {
  if (event.type === "start") {
    return prev.kind === "creating"
      ? prev
      : { kind: "creating", heldId: event.heldId, dedicated: event.dedicated };
  }
  if (event.type === "finish") {
    return prev.kind === "idle" ? prev : { kind: "idle" };
  }
  return prev;
}

function cleanPosixPathOracle(raw: string | undefined | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let collapsed = "";
  let prevSlash = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "/") {
      if (!prevSlash) collapsed += "/";
      prevSlash = true;
    } else {
      collapsed += ch;
      prevSlash = false;
    }
  }
  if (collapsed.length > 1 && collapsed.endsWith("/")) {
    return collapsed.slice(0, -1);
  }
  return collapsed;
}

function oracleIsLocalPath(terminalCwd: string | undefined, scopeCwd: string | undefined): boolean {
  const t = cleanPosixPathOracle(terminalCwd);
  const s = cleanPosixPathOracle(scopeCwd);
  if (!t || !s) return false;
  if (t === s) return true;
  if (s === "/") return t.startsWith("/");
  return t.startsWith(`${s}/`);
}

function oracleStartedAt(createdAt: string | null | undefined): number {
  const parsed = Date.parse(createdAt ?? "");
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
}

function randomPath(rng: SeededPrng): string | undefined {
  return pickMaybe(rng, [
    undefined,
    "",
    "   ",
    "/",
    "///",
    "/home/me",
    "/home/me/",
    "/home/me/ren",
    "/home/me/ren/",
    "/home/me/ren/src",
    "/home/me/ren//packages/daemon/",
    "/home/me/ren-2",
    "/home/me/ren-2/src",
    "/srv/gpu/app",
    "/srv/gpu/app/train",
    "/srv/gpu/app2",
  ]);
}

describe("terminalsStore pure reducer fuzz", () => {
  it("keeps reduceTerminalListPhase, reduceTerminalSession, and reduceTerminalCreate structurally valid and matching reference models", async () => {
    let totalSteps = 0;

    for (const seed of REDUCER_SEEDS) {
      await runSeeded("terminal-reducers", seed, (rng) => {
        let listPhase: TerminalListPhase = { kind: "pending" };
        let refListPhase: TerminalListPhase = { kind: "pending" };
        let session: TerminalSessionState = { kind: "closed" };
        let refSession: TerminalSessionState = { kind: "closed" };
        let createState: TerminalCreateState = { kind: "idle" };
        let refCreate: TerminalCreateState = { kind: "idle" };

        const threadIds = [undefined, "t1", "t2", "srv_gpu:t3"] as const;
        const termIds = [null, "term-1", "term-2", "srv_gpu:term-3"] as const;
        const trace: string[] = [];

        for (let step = 0; step < 60; step++) {
          totalSteps++;
          const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
          const which = rng.int(3);

          if (which === 0) {
            const ev: TerminalListEvent = rng.pick([
              { type: "start" },
              { type: "ready" },
              { type: "fail", error: `err-${step}` },
              { type: "unknown-ev" } as unknown as TerminalListEvent,
            ]);
            trace.push(`list:${ev.type}`);
            const prev = listPhase;
            listPhase = reduceTerminalListPhase(listPhase, ev);
            refListPhase = refReduceListPhase(refListPhase, ev);
            assertValidListPhase(listPhase, ctx());
            assertFuzz(
              JSON.stringify(listPhase) === JSON.stringify(refListPhase),
              ctx(),
              `listPhase=${JSON.stringify(listPhase)} != ${JSON.stringify(refListPhase)}`,
            );
            if ((ev as { type: string }).type === "unknown-ev") {
              assertFuzz(listPhase === prev, ctx(), `unknown list event mutated state`);
            }
          } else if (which === 1) {
            const ev: TerminalSessionEvent = rng.pick([
              {
                type: "open-normal",
                threadId: pickMaybe(rng, threadIds),
                selectedId: rng.pick(termIds),
                pendingCascade: rng.bool(0.5) ? { sameThread: rng.bool() } : null,
              },
              { type: "open-dedicated", threadId: pickMaybe(rng, threadIds) },
              { type: "select", terminalId: rng.pick(termIds) },
              { type: "clear-cascade" },
              {
                type: "resolve-cascade",
                selectedId: rng.pick(termIds),
                clearCascade: rng.bool(),
              },
              {
                type: "created",
                terminalId: `created-${step}`,
                dedicated: rng.bool(),
              },
              { type: "close" },
              { type: "unknown-session" } as unknown as TerminalSessionEvent,
            ]);
            trace.push(`session:${ev.type}`);
            const prev = session;
            session = reduceTerminalSession(session, ev);
            refSession = refReduceSession(refSession, ev);
            assertValidSessionState(session, ctx());
            assertFuzz(
              JSON.stringify(session) === JSON.stringify(refSession),
              ctx(),
              `session=${JSON.stringify(session)} != ${JSON.stringify(refSession)}`,
            );
            if (ev.type === "close" && prev.kind === "closed") {
              assertFuzz(session === prev, ctx(), `idempotent close broke ref identity`);
            }
            if (
              (ev.type === "clear-cascade" || ev.type === "resolve-cascade") &&
              (prev.kind !== "normal" || prev.pendingCascade === null)
            ) {
              assertFuzz(
                session === prev,
                ctx(),
                `${ev.type} mutated state without pendingCascade`,
              );
            }
          } else {
            const ev: TerminalCreateEvent = rng.pick([
              { type: "start", heldId: rng.pick(termIds), dedicated: rng.bool() },
              { type: "finish" },
              { type: "unknown-create" } as unknown as TerminalCreateEvent,
            ]);
            trace.push(`create:${ev.type}`);
            const prev = createState;
            createState = reduceTerminalCreate(createState, ev);
            refCreate = refReduceCreate(refCreate, ev);
            assertValidCreateState(createState, ctx());
            assertFuzz(
              JSON.stringify(createState) === JSON.stringify(refCreate),
              ctx(),
              `create=${JSON.stringify(createState)} != ${JSON.stringify(refCreate)}`,
            );
            if (ev.type === "start" && prev.kind === "creating") {
              assertFuzz(createState === prev, ctx(), `nested start overwrote creating state`);
            }
            if (ev.type === "finish" && prev.kind === "idle") {
              assertFuzz(createState === prev, ctx(), `idle finish broke ref identity`);
            }
          }
        }
      });
    }

    expect(totalSteps).toBe(REDUCER_SEEDS.length * 60);
  });

  it("regression: reduceTerminalSession ignores resolve-cascade when no cascade is pending", () => {
    const steady: TerminalSessionState = {
      kind: "normal",
      threadId: "t1",
      selectedId: "term-1",
      pendingCascade: null,
    };
    const next = reduceTerminalSession(steady, {
      type: "resolve-cascade",
      selectedId: "term-2",
      clearCascade: true,
    });
    expect(next).toBe(steady);
  });
});

describe("partitionTerminals differential-oracle fuzz", () => {
  it("preserves exact count, disjointness, host isolation, folder boundaries, and age order across mixed terminals", async () => {
    let totalChecks = 0;

    for (const seed of PARTITION_SEEDS) {
      await runSeeded("partitionTerminals", seed, (rng) => {
        const count = rng.pick([0, 1, 2, 10, 40, rng.int(65)]);
        const hostPrefixes = [null, "srv_gpu", "srv_ci"] as const;
        const timestamps = [
          undefined,
          "",
          "not-a-date",
          "2026-12-01T00:00:00.000Z",
          "2026-12-10T12:00:00.000Z",
          "2026-12-20T08:30:00.000Z",
          "2026-12-26T00:00:00.000Z",
        ];

        const terminals: TerminalInfo[] = Array.from({ length: count }, (_, idx) => {
          const host = rng.pick(hostPrefixes);
          const id = host ? `${host}:t${idx}` : `t${idx}`;
          const createdAt = pickMaybe(rng, timestamps);
          return {
            id,
            name: `Terminal ${idx + 1}`,
            cwd: randomPath(rng),
            ...(createdAt !== undefined ? { createdAt } : {}),
            ...(rng.bool(0.3)
              ? { workspaceId: host ? `${host}:wks_${idx % 3}` : `wks_${idx % 3}` }
              : {}),
          };
        });

        for (let s = 0; s < 6; s++) {
          totalChecks++;
          const scopeHost = rng.pick(hostPrefixes);
          const scopeCwd = randomPath(rng);
          const scope: TerminalScope | null = rng.bool(0.15)
            ? null
            : {
                locationId: rng.bool(0.5) ? "wks_0" : null,
                cwd: scopeCwd ?? "",
                ...(scopeHost ? { hostId: scopeHost } : {}),
              };
          const ctx = `seed=${seed} s=${s} count=${count} scope=${JSON.stringify(scope)}`;
          const groups = partitionTerminals(terminals, scope);

          assertFuzz(
            groups.local.length + groups.other.length === terminals.length,
            ctx,
            `count mismatch local=${groups.local.length} other=${groups.other.length} total=${terminals.length}`,
          );

          const seen = new Set<TerminalInfo>();
          for (const item of [...groups.local, ...groups.other]) {
            assertFuzz(!seen.has(item), ctx, `duplicate terminal ${item.id}`);
            seen.add(item);
          }
          for (const item of terminals) {
            assertFuzz(seen.has(item), ctx, `dropped terminal ${item.id}`);
          }

          const expectedHost = scope?.hostId ?? null;
          for (const item of groups.local) {
            const termHost = hostIdFromKey(item.id) ?? null;
            assertFuzz(
              termHost === expectedHost && oracleIsLocalPath(item.cwd, scope?.cwd),
              ctx,
              `terminal ${item.id} (${item.cwd}) wrongly placed in local`,
            );
          }
          for (const item of groups.other) {
            const termHost = hostIdFromKey(item.id) ?? null;
            assertFuzz(
              !(termHost === expectedHost && oracleIsLocalPath(item.cwd, scope?.cwd)),
              ctx,
              `terminal ${item.id} (${item.cwd}) wrongly placed in other`,
            );
          }

          for (const [label, list] of [
            ["local", groups.local],
            ["other", groups.other],
          ] as const) {
            for (let i = 1; i < list.length; i++) {
              const prevTime = oracleStartedAt(list[i - 1]?.createdAt);
              const currTime = oracleStartedAt(list[i]?.createdAt);
              assertFuzz(
                prevTime <= currTime,
                ctx,
                `${label} not sorted by createdAt at i=${i}: ${prevTime} > ${currTime}`,
              );
            }
          }
        }
      });
    }

    expect(totalChecks).toBe(PARTITION_SEEDS.length * 6);
  });

  it("regression: partitionTerminals classifies root-scope descendants as local while preserving host isolation", () => {
    const rootScope: TerminalScope = { locationId: null, cwd: "/" };
    const groups = partitionTerminals(
      [
        { id: "t1", name: "root", cwd: "/" },
        { id: "t2", name: "sub", cwd: "/home/me/ren" },
        { id: "srv_gpu:t3", name: "remote", cwd: "/home/me/ren" },
        { id: "t4", name: "none", cwd: undefined },
      ],
      rootScope,
    );
    expect(groups.local.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(groups.other.map((t) => t.id)).toEqual(["srv_gpu:t3", "t4"]);
  });
});

interface FakeObserver {
  snapshot: (payload: { terminals: TerminalInfo[] }) => void;
  update: (payload: { terminals: TerminalInfo[] }) => void;
  error: (err: unknown) => void;
}

interface PendingCall<T> {
  settled: boolean;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}

function makeFakeHostApi(prefix: string) {
  let activeSubs = 0;
  let totalReleased = 0;
  let observer: FakeObserver | undefined;
  const createCalls: Array<PendingCall<{ terminal: TerminalInfo | null; error: string | null }>> =
    [];
  const killCalls: Array<PendingCall<{ success: boolean }>> = [];
  const renameCalls: Array<PendingCall<{ success: boolean; error: string | null }>> = [];

  const api = {
    admin: { getLastServerInfoMessage: () => ({ homeDir: "/home/me" }) },
    observeTerminals: vi.fn(() => {
      activeSubs++;
      let released = false;
      return {
        subscribe: (next: FakeObserver) => {
          observer = next;
          return () => {
            if (observer === next) observer = undefined;
          };
        },
        release: async () => {
          if (!released) {
            released = true;
            activeSubs--;
            totalReleased++;
          }
        },
      };
    }),
    createTerminal: vi.fn(() => {
      const deferred = Promise.withResolvers<{
        terminal: TerminalInfo | null;
        error: string | null;
      }>();
      const entry: PendingCall<{ terminal: TerminalInfo | null; error: string | null }> = {
        settled: false,
        resolve: (value) => {
          if (entry.settled) return;
          entry.settled = true;
          deferred.resolve(value);
        },
        reject: (err) => {
          if (entry.settled) return;
          entry.settled = true;
          deferred.reject(err);
        },
      };
      createCalls.push(entry);
      return deferred.promise;
    }),
    sendTerminalInput: vi.fn(),
    killTerminal: vi.fn(() => {
      const deferred = Promise.withResolvers<{ success: boolean }>();
      const entry: PendingCall<{ success: boolean }> = {
        settled: false,
        resolve: (value) => {
          if (entry.settled) return;
          entry.settled = true;
          deferred.resolve(value);
        },
        reject: (err) => {
          if (entry.settled) return;
          entry.settled = true;
          deferred.reject(err);
        },
      };
      killCalls.push(entry);
      return deferred.promise;
    }),
    renameTerminal: vi.fn(() => {
      const deferred = Promise.withResolvers<{ success: boolean; error: string | null }>();
      const entry: PendingCall<{ success: boolean; error: string | null }> = {
        settled: false,
        resolve: (value) => {
          if (entry.settled) return;
          entry.settled = true;
          deferred.resolve(value);
        },
        reject: (err) => {
          if (entry.settled) return;
          entry.settled = true;
          deferred.reject(err);
        },
      };
      renameCalls.push(entry);
      return deferred.promise;
    }),
    emitSnapshot: (terminals: TerminalInfo[]) => observer?.snapshot({ terminals }),
    emitUpdate: (terminals: TerminalInfo[]) => observer?.update({ terminals }),
    emitError: (err: unknown) => observer?.error(err),
    activeSubs: () => activeSubs,
    totalReleased: () => totalReleased,
    createCalls,
    killCalls,
    renameCalls,
    prefix,
  };

  return api;
}

const drain = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const EMPTY_SOURCES: Omit<LocationSources, "scopeCwd"> = {
  locations: [],
  projects: [],
};

describe("createTerminalsStore lifecycle state-machine fuzz", () => {
  it("never throws, prevents loading/error contradictions, resets cleanly on disconnect/close, and leaks zero subscriptions", async () => {
    let totalSteps = 0;

    for (const seed of STORE_SEEDS) {
      await runSeeded("terminalsStore-lifecycle", seed, async (rng) => {
        const primaryApi = makeFakeHostApi("p");
        const remoteApi = makeFakeHostApi("r");
        const remoteHost: TerminalRemoteHost = {
          hostId: "srv_gpu",
          hostLabel: "GPU Box",
          client: remoteApi as unknown as RenDaemonClient,
          locationSources: () => EMPTY_SOURCES,
        };

        const [client] = createSignal(primaryApi as unknown as RenDaemonClient);
        const [connState, setConnState] = createSignal<DaemonConnState>("connected");
        const [threadId, setThreadId] = createSignal<string | undefined>("th-1");
        const [scope, setScope] = createSignal<TerminalScope | null>({
          locationId: null,
          cwd: "/home/me/ren",
        });
        const [remoteHosts, setRemoteHosts] = createSignal<readonly TerminalRemoteHost[]>([
          remoteHost,
        ]);

        const { store, dispose } = createRoot((d) => ({
          store: createTerminalsStore({
            client,
            connState,
            threadId,
            scope,
            locationSources: () => EMPTY_SOURCES,
            remoteHosts,
            primaryHostId: () => "srv_mac",
            primaryHostLabel: () => "Mac",
            multiHost: () => remoteHosts().length > 0,
          }),
          dispose: d,
        }));

        let termSeq = 1;
        const makeTerms = (prefix: string, n: number): TerminalInfo[] =>
          Array.from({ length: n }, (_, i) => ({
            id: `${prefix}-${i + 1}`,
            name: `${prefix}-${i + 1}`,
            cwd: rng.pick(["/home/me/ren", "/home/me/other", "/srv/gpu/app"]),
            createdAt: `2026-12-${String(10 + i).padStart(2, "0")}T00:00:00.000Z`,
          }));

        const trace: string[] = [];

        const checkInvariants = (ctx: string) => {
          const connected = store.connected();
          const listState = store.listState();
          const listError = store.listError();
          const actionError = store.actionError();
          const combinedError = store.error();

          if (!connected) {
            assertFuzz(
              listState === "offline",
              ctx,
              `disconnected store reported listState=${listState}`,
            );
            assertFuzz(!store.creating(), ctx, `disconnected store remained creating`);
          } else {
            assertFuzz(
              listState === "pending" || listState === "ready" || listState === "failed",
              ctx,
              `connected store reported invalid listState=${listState}`,
            );
            if (listState === "pending" || listState === "ready") {
              assertFuzz(
                listError === null,
                ctx,
                `listState=${listState} had stale listError=${listError}`,
              );
            } else {
              assertFuzz(typeof listError === "string", ctx, `failed listState missing listError`);
            }
          }

          assertFuzz(
            combinedError === (actionError ?? listError),
            ctx,
            `error()=${combinedError} != actionError??listError`,
          );

          const list = store.list();
          const groups = store.groups();
          const ordered = store.ordered();
          assertFuzz(
            groups.local.length + groups.other.length === list.length &&
              ordered.length === list.length,
            ctx,
            `partition/ordered length mismatch with list (${list.length})`,
          );

          if (store.isOpen() && store.activeId() !== null) {
            const aid = store.activeId()!;
            assertFuzz(
              list.some((t) => t.id === aid),
              ctx,
              `activeId=${aid} not present in list`,
            );
          }
          assertFuzz(
            primaryApi.activeSubs() <= 1 && remoteApi.activeSubs() <= 1,
            ctx,
            `leaked subscriptions primary=${primaryApi.activeSubs()} remote=${remoteApi.activeSubs()}`,
          );
        };

        try {
          for (let step = 0; step < 50; step++) {
            totalSteps++;
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);

            if (roll < 14) {
              const nextConn = rng.pick<DaemonConnState>(["connected", "reconnecting", "error"]);
              trace.push(`conn(${nextConn})`);
              setConnState(nextConn);
            } else if (roll < 22) {
              const nextRemotes = rng.bool(0.5) ? [remoteHost] : [];
              trace.push(`remotes(${nextRemotes.length})`);
              setRemoteHosts(nextRemotes);
            } else if (roll < 36) {
              const target = rng.bool(0.65) ? primaryApi : remoteApi;
              const n = rng.int(4);
              if (rng.bool(0.6)) {
                trace.push(`snap(${target.prefix},${n})`);
                target.emitSnapshot(makeTerms(target.prefix, n));
              } else if (rng.bool(0.75)) {
                trace.push(`upd(${target.prefix},${n})`);
                target.emitUpdate(makeTerms(target.prefix, n));
              } else {
                trace.push(`listErr(${target.prefix})`);
                target.emitError(new Error(`list fail ${step}`));
              }
            } else if (roll < 42) {
              trace.push("retryList");
              store.retryList();
            } else if (roll < 52) {
              const list = store.list();
              const pickId = list.length > 0 && rng.bool(0.5) ? rng.pick(list).id : null;
              trace.push(`open(${pickId ?? "auto"})`);
              store.open(pickId);
            } else if (roll < 58) {
              trace.push("close");
              store.close();
              assertFuzz(!store.isOpen() && !store.creating(), ctx(), `close did not reset`);
            } else if (roll < 64) {
              const prevTid = untrack(threadId);
              const nextTid = pickMaybe(rng, [undefined, "th-1", "th-2", "srv_gpu:th-3"]);
              trace.push(`thread(${nextTid ?? "none"})`);
              batch(() => {
                setThreadId(nextTid);
                setScope(
                  rng.pick([
                    null,
                    { locationId: null, cwd: "/home/me/ren" },
                    { locationId: null, cwd: "/srv/gpu/app", hostId: "srv_gpu" },
                  ]),
                );
              });
              if (nextTid !== prevTid) {
                assertFuzz(
                  !store.isOpen() && !store.creating(),
                  ctx(),
                  `thread switch did not reset open/creating state`,
                );
              }
            } else if (roll < 70) {
              const list = store.list();
              if (list.length > 0) {
                const picked = rng.pick(list);
                trace.push(`select(${picked.id})`);
                store.select(picked.id);
              }
            } else if (roll < 80) {
              const sc = untrack(scope) ?? { locationId: null, cwd: "/home/me/ren" };
              const kind = rng.int(3);
              if (kind === 0) {
                trace.push("create");
                void store.create(sc);
              } else if (kind === 1) {
                trace.push("runInTerm");
                store.runInTerminal(sc, "echo hi", "Run");
              } else {
                trace.push("dedFail");
                store.openDedicatedFailure(`fail-${step}`);
              }
            } else if (roll < 90) {
              const pendingCreates = [
                ...primaryApi.createCalls
                  .filter((c) => !c.settled)
                  .map((c) => ({ api: primaryApi, c })),
                ...remoteApi.createCalls
                  .filter((c) => !c.settled)
                  .map((c) => ({ api: remoteApi, c })),
              ];
              if (pendingCreates.length > 0) {
                const { api, c } = rng.pick(pendingCreates);
                const outcome = rng.int(3);
                if (outcome === 0) {
                  const id = `${api.prefix}-new-${termSeq++}`;
                  trace.push(`createOk(${id})`);
                  c.resolve({
                    terminal: { id, name: id, cwd: "/home/me/ren" },
                    error: null,
                  });
                } else if (outcome === 1) {
                  trace.push("createNull");
                  c.resolve({ terminal: null, error: "spawn failed" });
                } else {
                  trace.push("createRej");
                  c.reject(new Error("rpc timeout"));
                }
              }
            } else if (roll < 96) {
              const list = store.list();
              if (list.length > 0) {
                const target = rng.pick(list);
                if (rng.bool(0.5)) {
                  trace.push(`stop(${target.id})`);
                  void store.stop(target.id);
                  const pendingKills = [
                    ...primaryApi.killCalls.filter((c) => !c.settled),
                    ...remoteApi.killCalls.filter((c) => !c.settled),
                  ];
                  for (const k of pendingKills) {
                    if (rng.bool(0.75)) k.resolve({ success: true });
                    else k.reject(new Error("kill err"));
                  }
                } else {
                  trace.push(`rename(${target.id})`);
                  void store.rename(target.id, `title-${step}`);
                  const pendingRenames = [
                    ...primaryApi.renameCalls.filter((c) => !c.settled),
                    ...remoteApi.renameCalls.filter((c) => !c.settled),
                  ];
                  for (const r of pendingRenames) {
                    if (rng.bool(0.75)) r.resolve({ success: true, error: null });
                    else r.resolve({ success: false, error: "rename failed" });
                  }
                }
              }
            } else {
              trace.push("clearError");
              store.clearError();
            }

            await drain();
            checkInvariants(ctx());
          }
        } finally {
          for (const c of [...primaryApi.createCalls, ...remoteApi.createCalls]) {
            if (!c.settled) c.resolve({ terminal: null, error: "canceled" });
          }
          for (const k of [...primaryApi.killCalls, ...remoteApi.killCalls]) {
            if (!k.settled) k.resolve({ success: false });
          }
          for (const r of [...primaryApi.renameCalls, ...remoteApi.renameCalls]) {
            if (!r.settled) r.resolve({ success: false, error: "canceled" });
          }
          dispose();
          await drain();
        }

        assertFuzz(
          primaryApi.activeSubs() === 0 && remoteApi.activeSubs() === 0,
          `seed=${seed} cleanup`,
          `subscriptions leaked after dispose: primary=${primaryApi.activeSubs()} remote=${remoteApi.activeSubs()}`,
        );
      });
    }

    expect(totalSteps).toBe(STORE_SEEDS.length * 50);
  });

  it("regression: disconnecting during terminal creation clears creating state and ignores late RPC resolution", async () => {
    const api = makeFakeHostApi("p");
    const [client] = createSignal(api as unknown as RenDaemonClient);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const { store, dispose } = createRoot((d) => ({
      store: createTerminalsStore({
        client,
        connState,
        threadId: () => "th-1",
        scope: () => ({ locationId: null, cwd: "/home/me/ren" }),
        locationSources: () => EMPTY_SOURCES,
        remoteHosts: () => [],
        primaryHostId: () => "srv_mac",
        primaryHostLabel: () => "Mac",
        multiHost: () => false,
      }),
      dispose: d,
    }));

    try {
      store.open();
      const pending = store.create({ locationId: null, cwd: "/home/me/ren" });
      expect(store.creating()).toBe(true);

      setConnState("reconnecting");
      expect(store.listState()).toBe("offline");
      expect(store.creating()).toBe(false);

      api.createCalls[0]?.resolve({
        terminal: { id: "late-1", name: "late-1", cwd: "/home/me/ren" },
        error: null,
      });
      await pending;
      await drain();
      expect(store.creating()).toBe(false);
      expect(store.activeId()).toBeNull();
    } finally {
      dispose();
    }
  });
});
