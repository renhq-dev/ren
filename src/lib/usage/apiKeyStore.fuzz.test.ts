import { createRoot, createSignal, untrack } from "solid-js";
import { describe, expect, it } from "vitest";
import type { ApiKeyHarness, HarnessKeyMode, HarnessKeyView } from "@ren/protocol/ren/credentials";
import type { DaemonRpcClient } from "../daemon/daemonRpc";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  createAntigravityKeyStore,
  createClaudeKeyStore,
  createModeSwitch,
  findExhaustedClaudeQuotaWindow,
  findExhaustedQuotaWindow,
  resolveOutOfQuotaCard,
  type ApiKeyThread,
  type OutOfQuotaInput,
} from "./apiKeyStore";
import type { UsageReportEntry, UsageReportWindow } from "./usageReconcile";

const QUOTA_SEEDS = Array.from({ length: 25 }, (_, i) => 0x51a0_0001 + i * 7919);
const CONCURRENCY_SEEDS = Array.from({ length: 30 }, (_, i) => 0x6b2c_0001 + i * 6151);

const NOW_SAMPLES = [
  Number.NaN,
  0,
  -1,
  -1_000_000,
  Number.NEGATIVE_INFINITY,
  Number.POSITIVE_INFINITY,
  Date.parse("2020-01-01T00:00:00.000Z"),
  Date.parse("2026-12-18T12:00:00.000Z"),
  Date.parse("2099-01-01T00:00:00.000Z"),
  8.64e15 - 1,
  Number.MAX_SAFE_INTEGER,
] as const;

const RESET_SAMPLES: readonly (string | null | undefined)[] = [
  null,
  undefined,
  "",
  "not-a-date",
  "2026-99-99T00:00:00Z",
  "1970-01-01T00:00:00.000Z",
  "2026-12-18T11:59:59.999Z",
  "2026-12-18T12:00:00.000Z",
  "2026-12-18T12:00:00.001Z",
  "2026-12-18T15:00:00.000Z",
  "2026-12-20T00:00:00.000Z",
  "2027-06-01T00:00:00.000Z",
  "2099-12-31T23:59:59.999Z",
];

const PCT_SAMPLES: readonly (number | null | undefined)[] = [
  null,
  undefined,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -50,
  -0.1,
  0,
  0.4,
  0.5,
  1,
  50,
  99.6,
  100,
  150,
];

const WINDOW_IDS = [
  { id: "gemini-five-hour", label: "Gemini · 5h" },
  { id: "gemini-weekly", label: "Gemini · Weekly" },
  { id: "claude-weekly", label: "Claude · Weekly" },
  { id: "five_hour", label: "Session" },
  { id: "weekly", label: "Weekly" },
  { id: "weekly_model_fable", label: "Fable" },
  { id: "other_window", label: "Other" },
] as const;

const ERROR_TEXTS = [
  null,
  undefined,
  "",
  "network timeout",
  "RESOURCE_EXHAUSTED",
  "HTTP 429 Too Many Requests",
  "You've hit your limit · resets 5pm",
  "Provider failed\n\ncode: rate_limit",
  "Wrote 4290 lines",
] as const;

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`apiKeyStore fuzz invariant failed (${context}): ${detail}`);
  }
}

function pickAny<T>(rng: SeededPrng, items: readonly T[]): T {
  return items[rng.int(items.length)] as T;
}

function makeWindow(rng: SeededPrng, idx: number): UsageReportWindow {
  const base = rng.pick(WINDOW_IDS);
  const usedPct = pickAny(rng, PCT_SAMPLES);
  const remainingPct = pickAny(rng, PCT_SAMPLES);
  const resetsAt = pickAny(rng, RESET_SAMPLES);
  return {
    id: `${base.id}${rng.bool(0.35) ? "" : `-${idx}`}`,
    label: base.label,
    ...(usedPct !== undefined ? { usedPct } : {}),
    ...(remainingPct !== undefined ? { remainingPct } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    tone: "default",
  };
}

function makeReport(rng: SeededPrng, idx: number, forceDefaultClaude = false): UsageReportEntry {
  const source = forceDefaultClaude ? "claude" : rng.pick(["antigravity", "claude", "codex"]);
  const providerId = forceDefaultClaude
    ? "claude"
    : source === "claude"
      ? pickAny(rng, ["claude", "claude-work", undefined])
      : undefined;
  const hostId = forceDefaultClaude ? undefined : rng.bool(0.2) ? "srv_remote" : undefined;
  const windowCount = forceDefaultClaude ? 1 + rng.int(4) : rng.int(6);
  const windows = Array.from({ length: windowCount }, (_, wIdx) => makeWindow(rng, wIdx));
  const status = forceDefaultClaude
    ? "available"
    : rng.pick(["available", "error", "unavailable"] as const);
  const availableReport = { status: "available" as const, windows };
  const report =
    status === "available"
      ? availableReport
      : status === "error"
        ? { status: "error" as const, message: "boom" }
        : { status: "unavailable" as const, problem: { kind: "expired" as const } };
  return {
    id: `${source}:${idx}`,
    sourceId: source,
    sourceLabel: source,
    ...(providerId ? { providerId } : {}),
    ...(hostId ? { hostId } : {}),
    account: { label: `acct-${idx}@example.test` },
    fetchedAt: "2026-12-18T11:00:00.000Z",
    report,
    ...(status === "error" && rng.bool(0.5)
      ? { lastSuccessful: { fetchedAt: "2026-12-18T10:00:00.000Z", report: availableReport } }
      : {}),
  } as unknown as UsageReportEntry;
}

function shuffle<T>(items: readonly T[], rng: SeededPrng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

interface PendingOp {
  id: number;
  kind: string;
  hostTag: string;
  settled: boolean;
  resolve: () => void;
  reject: (err: Error) => void;
}

interface HostServer {
  tag: string;
  harness: ApiKeyHarness;
  key: string | null;
  mode: HarnessKeyMode;
  client: { admin: DaemonRpcClient };
}

const drainMicrotasks = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const drain = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function makeThread(
  harness: ApiKeyHarness,
  id: string,
  status: ApiKeyThread["status"],
): ApiKeyThread {
  return {
    id,
    provider: harness,
    status,
    labels: {},
    updatedAt: "2026-12-18T11:00:00.000Z",
    archivedAt: null,
    workspaceId: "ws-1",
  };
}

describe("apiKeyStore quota-window and out-of-quota fuzz", () => {
  it("is deterministic, never throws, and picks the latest finite resetsAt regardless of window order", async () => {
    let totalChecks = 0;
    let agyExhaustedHits = 0;
    let claudeExhaustedHits = 0;
    let cardShownHits = 0;
    let cardNullHits = 0;

    for (const seed of QUOTA_SEEDS) {
      await runSeeded("apiKeyStore.quota", seed, (rng) => {
        for (let step = 0; step < 120; step++) {
          const nowMs = rng.pick(NOW_SAMPLES);
          const reports = rng.bool(0.25)
            ? [makeReport(rng, 0, true)]
            : Array.from({ length: rng.int(5) }, (_, i) => makeReport(rng, i));
          const gemini = rng.bool(0.5);
          const model = pickAny(rng, [
            null,
            undefined,
            "",
            "gemini-4-neon",
            "claude-sonnet-5",
            "claude-fable-1",
            "gpt-5",
          ]);
          const ctx = `seed=${seed} step=${step} nowMs=${String(nowMs)} gemini=${gemini} model=${String(model)}`;
          totalChecks++;

          const agyA = findExhaustedQuotaWindow(reports, nowMs, gemini);
          const agyB = findExhaustedQuotaWindow(reports, nowMs, gemini);
          assertInvariant(
            JSON.stringify(agyA) === JSON.stringify(agyB),
            ctx,
            `findExhaustedQuotaWindow non-deterministic`,
          );
          if (agyA) {
            agyExhaustedHits++;
            if (agyA.resetsAt !== null) {
              const parsed = Date.parse(agyA.resetsAt);
              assertInvariant(
                Number.isFinite(parsed),
                ctx,
                `findExhaustedQuotaWindow returned unparseable resetsAt=${JSON.stringify(agyA.resetsAt)}`,
              );
              if (Number.isFinite(nowMs)) {
                assertInvariant(
                  parsed > nowMs,
                  ctx,
                  `findExhaustedQuotaWindow returned expired resetsAt=${agyA.resetsAt} <= nowMs=${nowMs}`,
                );
              }
            }
          }

          const claudeOpts = rng.bool(0.5)
            ? {
                accounts: [
                  { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
                ],
                parentHarnessByAccountId: new Map([["claude-work", "claude"]]),
              }
            : {};
          const clA = findExhaustedClaudeQuotaWindow(reports, nowMs, model, claudeOpts);
          const clB = findExhaustedClaudeQuotaWindow(reports, nowMs, model, claudeOpts);
          assertInvariant(
            JSON.stringify(clA) === JSON.stringify(clB),
            ctx,
            `findExhaustedClaudeQuotaWindow non-deterministic`,
          );
          if (clA) {
            claudeExhaustedHits++;
            if (clA.resetsAt !== null) {
              const parsed = Date.parse(clA.resetsAt);
              assertInvariant(
                Number.isFinite(parsed),
                ctx,
                `findExhaustedClaudeQuotaWindow returned unparseable resetsAt=${JSON.stringify(clA.resetsAt)}`,
              );
              if (Number.isFinite(nowMs)) {
                assertInvariant(
                  parsed > nowMs,
                  ctx,
                  `findExhaustedClaudeQuotaWindow returned expired resetsAt=${clA.resetsAt} <= nowMs=${nowMs}`,
                );
              }
            }
          }

          const distinctWindows: UsageReportWindow[] = [
            {
              id: "gemini-none",
              label: "Gemini · None",
              remainingPct: 0,
              resetsAt: null,
              tone: "default",
            },
            {
              id: "gemini-bad",
              label: "Gemini · Bad",
              remainingPct: 0,
              resetsAt: "not-a-date",
              tone: "default",
            },
            {
              id: "gemini-soon",
              label: "Gemini · Soon",
              remainingPct: 0,
              resetsAt: "2026-12-18T14:00:00.000Z",
              tone: "default",
            },
            {
              id: "gemini-later",
              label: "Gemini · Later",
              remainingPct: 0,
              resetsAt: "2026-12-20T00:00:00.000Z",
              tone: "default",
            },
          ] as unknown as UsageReportWindow[];
          const shuffled = shuffle(distinctWindows, rng);
          const shuffleReport = {
            id: "antigravity:shuffle",
            sourceId: "antigravity",
            sourceLabel: "Antigravity",
            account: {},
            fetchedAt: "2026-12-18T11:00:00.000Z",
            report: { status: "available", windows: shuffled },
          } as unknown as UsageReportEntry;
          const picked = findExhaustedQuotaWindow(
            [shuffleReport],
            Date.parse("2026-12-18T12:00:00.000Z"),
            true,
          );
          assertInvariant(
            picked?.windowId === "gemini-later" && picked.resetsAt === "2026-12-20T00:00:00.000Z",
            ctx,
            `pickLatestExhausted was order-dependent: got ${JSON.stringify(picked)} for order ${shuffled.map((w) => w.id).join(",")}`,
          );

          const harnessId = pickAny(rng, [
            "antigravity",
            "claude",
            "claude-work",
            "codex",
            null,
            undefined,
          ]);
          const running = rng.bool(0.25);
          const onKey = rng.bool(0.25);
          const itemType = rng.pick(["error", "assistant_message", "user_message", "none"]);
          const errText = pickAny(rng, ERROR_TEXTS);
          const lastItem =
            itemType === "none"
              ? null
              : {
                  key: `turn-${step}`,
                  type: itemType,
                  text:
                    itemType === "assistant_message"
                      ? rng.bool(0.75)
                        ? `[System Error] ${errText ?? ""}`
                        : (errText ?? "")
                      : (errText ?? ""),
                };
          const cardInput: OutOfQuotaInput = {
            harnessId,
            model,
            running,
            lastError: pickAny(rng, ERROR_TEXTS),
            lastItem,
            reports,
            nowMs,
            onKey,
            ...claudeOpts,
          };
          const cardA = resolveOutOfQuotaCard(cardInput);
          const cardB = resolveOutOfQuotaCard(cardInput);
          assertInvariant(
            JSON.stringify(cardA) === JSON.stringify(cardB),
            ctx,
            `resolveOutOfQuotaCard non-deterministic`,
          );
          if (running || onKey || (harnessId !== "antigravity" && harnessId !== "claude")) {
            assertInvariant(
              cardA === null,
              ctx,
              `resolveOutOfQuotaCard returned card when ineligible: ${JSON.stringify(cardA)}`,
            );
          }
          if (cardA) {
            cardShownHits++;
            assertInvariant(
              cardA.harness === harnessId && cardA.turnKey === `turn-${step}`,
              ctx,
              `resolveOutOfQuotaCard mismatched harness/turnKey: ${JSON.stringify(cardA)}`,
            );
          } else {
            cardNullHits++;
          }
        }
      });
    }

    expect(totalChecks).toBe(3000);
    expect(agyExhaustedHits).toBeGreaterThan(100);
    expect(claudeExhaustedHits).toBeGreaterThan(50);
    expect(cardShownHits).toBeGreaterThan(100);
    expect(cardNullHits).toBeGreaterThan(500);
  });

  it("isolates host epochs, settles overlapping mode switches cleanly, and never leaves stuck busy flags", async () => {
    let totalOps = 0;
    let totalHostSwitches = 0;
    let totalOverlappingSwitches = 0;
    let totalStaleDrops = 0;

    for (const seed of CONCURRENCY_SEEDS) {
      await runSeeded("apiKeyStore.concurrency", seed, async (rng) => {
        const harness: ApiKeyHarness = rng.bool(0.5) ? "antigravity" : "claude";
        const pendingOps: PendingOp[] = [];
        let opSeq = 0;
        const trace: string[] = [];

        const enqueueOp = <T>(
          kind: string,
          hostTag: string,
          onResolve: () => T,
          failMessage: string,
        ): Promise<T> => {
          const deferred = Promise.withResolvers<T>();
          const op: PendingOp = {
            id: ++opSeq,
            kind,
            hostTag,
            settled: false,
            resolve: () => {
              if (op.settled) return;
              op.settled = true;
              try {
                deferred.resolve(onResolve());
              } catch (err) {
                deferred.reject(err);
              }
            },
            reject: (err) => {
              if (op.settled) return;
              op.settled = true;
              deferred.reject(err);
            },
          };
          pendingOps.push(op);
          totalOps++;
          return deferred.promise.catch((err) => {
            throw err instanceof Error ? err : new Error(failMessage);
          });
        };

        const createHost = (tag: string, hasKey: boolean, mode: HarnessKeyMode): HostServer => {
          const host: HostServer = {
            tag,
            harness,
            key: hasKey ? `KEY-${tag}-1234` : null,
            mode: hasKey ? mode : "subscription",
            client: null as unknown as { admin: DaemonRpcClient },
          };
          const view = (): HarnessKeyView => ({
            hasKey: Boolean(host.key),
            hint: host.key ? `…${tag}` : null,
            mode: host.mode,
            keySince: host.mode === "key" ? "2026-12-18T11:30:00.000Z" : null,
          });
          host.client = {
            admin: {
              invokePluginRpc: (_pluginId, method, raw) => {
                const input = raw as { apiKey?: string; mode?: HarnessKeyMode };
                return enqueueOp(
                  `rpc:${method}`,
                  tag,
                  () => {
                    if (method === "view") return view();
                    if (method === "save") {
                      host.key = input.apiKey ?? `KEY-${tag}-9999`;
                      return view();
                    }
                    if (method === "remove") {
                      const changed = host.mode === "key";
                      host.key = null;
                      host.mode = "subscription";
                      return { ...view(), changed };
                    }
                    if (method === "mode") {
                      const nextMode = input.mode ?? "subscription";
                      if (nextMode === "key" && !host.key) {
                        throw new Error("Save an API key first.");
                      }
                      const changed = host.mode !== nextMode;
                      host.mode = nextMode;
                      return { ...view(), changed };
                    }
                    throw new Error(`Unexpected method: ${method}`);
                  },
                  `${method} failed`,
                );
              },
            },
          };
          return host;
        };

        const hosts = [
          createHost("H1", true, "subscription"),
          createHost("H2", true, "key"),
          createHost("H3", false, "subscription"),
        ] as const;

        const [activeHost, setActiveHost] = createSignal<HostServer | null>(hosts[0]);
        const [connected, setConnected] = createSignal(true);
        const [threads, setThreads] = createSignal<readonly ApiKeyThread[]>([
          makeThread(harness, "t-1", "idle"),
          makeThread(harness, "t-2", "running"),
        ]);

        const { store, modeSwitch, dispose } = createRoot((d) => {
          const factory =
            harness === "antigravity" ? createAntigravityKeyStore : createClaudeKeyStore;
          const store = factory({
            client: () => activeHost()?.client ?? null,
            connected,
            now: () => Date.parse("2026-12-18T12:00:00.000Z"),
            listThreads: () =>
              enqueueOp(
                "listThreads",
                activeHost()?.tag ?? "none",
                () => untrack(threads),
                "list failed",
              ),
            threads,
            reports: () => [],
            refreshThread: (id) =>
              enqueueOp(
                `refresh:${id}`,
                activeHost()?.tag ?? "none",
                () => undefined,
                "refresh failed",
              ),
            updateThreadLabels: async (id, labels) => {
              setThreads((prev) =>
                prev.map((item) =>
                  item.id === id ? { ...item, labels: { ...item.labels, ...labels } } : item,
                ),
              );
            },
            refreshUsage: () => {},
            sendText: (id) =>
              enqueueOp(`send:${id}`, activeHost()?.tag ?? "none", () => undefined, "send failed"),
          });
          const modeSwitch = createModeSwitch(store, {
            harnessLabel: harness === "antigravity" ? "Antigravity" : "Claude",
          });
          return { store, modeSwitch, dispose: d };
        });

        const checkInvariants = (ctx: string) => {
          untrack(() => {
            const currentHost = activeHost();
            const v = store.view();
            if (currentHost === null) {
              assertInvariant(
                v === null,
                ctx,
                `view populated while client is null: ${JSON.stringify(v)}`,
              );
            } else if (v?.hint) {
              assertInvariant(
                v.hint === `…${currentHost.tag}`,
                ctx,
                `stale host hint leaked into active host ${currentHost.tag}: got ${v.hint}`,
              );
            }
            if (store.switching()) {
              assertInvariant(store.busy(), ctx, `switching=true while store.busy=false`);
            }
          });
        };

        try {
          for (let step = 0; step < 45; step++) {
            const ctx = () =>
              `seed=${seed} harness=${harness} step=${step} host=${untrack(activeHost)?.tag ?? "null"} trace=${trace.slice(-10).join(",")}`;
            const roll = rng.int(100);

            if (roll < 34) {
              const open = pendingOps.filter((op) => !op.settled);
              if (open.length > 0) {
                const op = rng.pick(open);
                const curTag = untrack(activeHost)?.tag ?? "null";
                if (op.hostTag !== curTag) totalStaleDrops++;
                if (rng.bool(0.75)) {
                  trace.push(`ok(${op.kind}@${op.hostTag})`);
                  op.resolve();
                } else {
                  trace.push(`err(${op.kind}@${op.hostTag})`);
                  op.reject(new Error(`injected ${op.kind} failure`));
                }
              }
            } else if (roll < 48) {
              const nextHost = rng.bool(0.15) ? null : rng.pick(hosts);
              if (nextHost !== untrack(activeHost)) totalHostSwitches++;
              trace.push(`host(${nextHost?.tag ?? "null"})`);
              setActiveHost(nextHost);
            } else if (roll < 56) {
              const nextConn = rng.bool(0.6);
              trace.push(`conn(${nextConn})`);
              setConnected(nextConn);
            } else if (roll < 64) {
              trace.push("load");
              void store.load().catch(() => {});
            } else if (roll < 72) {
              const tag = untrack(activeHost)?.tag ?? "H0";
              trace.push(`save(${tag})`);
              void store.saveKey(`KEY-${tag}-${step}`).catch(() => {});
            } else if (roll < 78) {
              trace.push("remove");
              void store.removeKey().catch(() => {});
            } else if (roll < 86) {
              const target: HarnessKeyMode = rng.bool(0.5) ? "key" : "subscription";
              if (untrack(store.busy) || untrack(modeSwitch.busy)) totalOverlappingSwitches++;
              if (rng.bool(0.5)) {
                trace.push(`req(${target})`);
                void modeSwitch.request(target);
              } else {
                trace.push(`sw(${target})`);
                void store.switchMode(target).catch(() => {});
              }
            } else if (roll < 92) {
              if (rng.bool(0.45)) {
                trace.push("confirm");
                void modeSwitch.confirm();
              } else if (rng.bool(0.5)) {
                trace.push("cancel");
                modeSwitch.cancel();
              } else {
                trace.push("retry");
                modeSwitch.retry();
              }
            } else {
              trace.push("continue");
              void store
                .continueThread({ threadId: "t-1", turnKey: `turn-${step}`, after: null })
                .catch(() => {});
            }

            await drainMicrotasks();
            checkInvariants(ctx());
          }

          for (let round = 0; round < 100; round++) {
            await drain();
            const open = pendingOps.filter((op) => !op.settled);
            if (open.length === 0) break;
            for (const op of open) {
              if (rng.bool(0.8)) op.resolve();
              else op.reject(new Error("drain failure"));
            }
          }
          await drain();

          const finalCtx = `seed=${seed} harness=${harness} finalHost=${untrack(activeHost)?.tag ?? "null"} trace=${trace.slice(-12).join(",")}`;
          checkInvariants(finalCtx);
          assertInvariant(!untrack(store.busy), finalCtx, `store.busy stuck true after drain`);
          assertInvariant(
            !untrack(store.switching),
            finalCtx,
            `store.switching stuck true after drain`,
          );
          assertInvariant(
            !untrack(modeSwitch.busy),
            finalCtx,
            `modeSwitch.busy stuck true after drain`,
          );
        } finally {
          store.dispose();
          dispose();
        }
      });
    }

    expect(totalOps).toBeGreaterThan(200);
    expect(totalHostSwitches).toBeGreaterThan(30);
    expect(totalOverlappingSwitches).toBeGreaterThan(30);
    expect(totalStaleDrops).toBeGreaterThan(20);
  });

  it("handles regression cases for NaN resetsAt ordering, host-switch isolation, removeKey restart gap, and modeSwitch plan races", async () => {
    const reports: UsageReportEntry[] = [
      {
        id: "antigravity:1",
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        account: {},
        fetchedAt: "2026-12-18T11:00:00.000Z",
        report: {
          status: "available",
          windows: [
            {
              id: "gemini-null",
              label: "Gemini · Null",
              remainingPct: 0,
              resetsAt: null,
              tone: "default",
            },
            {
              id: "gemini-invalid",
              label: "Gemini · Invalid",
              remainingPct: 0,
              resetsAt: "bad-date",
              tone: "default",
            },
            {
              id: "gemini-valid",
              label: "Gemini · Valid",
              remainingPct: 0,
              resetsAt: "2026-12-19T00:00:00.000Z",
              tone: "default",
            },
          ],
        },
      } as unknown as UsageReportEntry,
    ];
    expect(findExhaustedQuotaWindow(reports, Date.parse("2026-12-18T12:00:00.000Z"))).toEqual({
      windowId: "gemini-valid",
      resetsAt: "2026-12-19T00:00:00.000Z",
    });

    const invalidOnly: UsageReportEntry[] = [
      {
        id: "antigravity:2",
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        account: {},
        fetchedAt: "2026-12-18T11:00:00.000Z",
        report: {
          status: "available",
          windows: [
            {
              id: "gemini-invalid",
              label: "Gemini · Invalid",
              remainingPct: 0,
              resetsAt: "bad-date",
              tone: "default",
            },
          ],
        },
      } as unknown as UsageReportEntry,
    ];
    expect(findExhaustedQuotaWindow(invalidOnly, Date.parse("2026-12-18T12:00:00.000Z"))).toEqual({
      windowId: "gemini-invalid",
      resetsAt: null,
    });

    const plan1 = Promise.withResolvers<{ restart: number; busy: number }>();
    const plan2 = Promise.withResolvers<{ restart: number; busy: number }>();
    let planCalls = 0;
    const switchedTargets: HarnessKeyMode[] = [];
    const { ms, dispose } = createRoot((d) => {
      const ms = createModeSwitch({
        planModeSwitch: () => (++planCalls === 1 ? plan1.promise : plan2.promise),
        switchMode: async (target) => {
          switchedTargets.push(target);
        },
        busy: () => false,
        switchFailure: () => null,
        retrySwitch: async () => {},
      });
      return { ms, dispose: d };
    });
    try {
      const r1 = ms.request("key");
      const r2 = ms.request("subscription");
      plan2.resolve({ restart: 2, busy: 0 });
      await r2;
      expect(ms.busy()).toBe(true);
      expect(ms.pending()).toEqual({ target: "subscription", restart: 2, busy: 0 });

      plan1.resolve({ restart: 0, busy: 0 });
      await r1;
      expect(ms.busy()).toBe(false);
      expect(ms.pending()).toEqual({ target: "subscription", restart: 2, busy: 0 });
      expect(switchedTargets).toEqual([]);

      const plan3 = Promise.withResolvers<{ restart: number; busy: number }>();
      let calls2 = 0;
      const { ms: ms2, dispose: dispose2 } = createRoot((d) => {
        const ms = createModeSwitch({
          planModeSwitch: () => {
            calls2++;
            return plan3.promise;
          },
          switchMode: async (target) => {
            switchedTargets.push(target);
          },
          busy: () => false,
          switchFailure: () => null,
          retrySwitch: async () => {},
        });
        return { ms, dispose: d };
      });
      try {
        const r3 = ms2.request("key");
        ms2.cancel();
        plan3.resolve({ restart: 3, busy: 1 });
        await r3;
        expect(calls2).toBe(1);
        expect(ms2.pending()).toBeNull();
        expect(ms2.busy()).toBe(false);
        expect(switchedTargets).toEqual([]);
      } finally {
        dispose2();
      }
    } finally {
      dispose();
    }

    const hostASaveCalls: string[] = [];
    const hostBSaveCalls: string[] = [];
    const hostAGate = Promise.withResolvers<HarnessKeyView>();
    const hostA = {
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { apiKey?: string };
          if (method === "save") {
            hostASaveCalls.push(input.apiKey ?? "");
            return hostAGate.promise;
          }
          return { hasKey: true, hint: "…AAA1", mode: "subscription", keySince: null };
        },
      } as DaemonRpcClient,
    };
    const hostB = {
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { apiKey?: string };
          if (method === "save") hostBSaveCalls.push(input.apiKey ?? "");
          return {
            hasKey: false,
            hint: null,
            mode: "subscription",
            keySince: null,
          };
        },
      } as DaemonRpcClient,
    };
    const [client, setClient] = createSignal<{ admin: DaemonRpcClient } | null>(hostA);
    const { store, dispose: disposeStore } = createRoot((d) => {
      const store = createAntigravityKeyStore({
        client,
        connected: () => true,
        listThreads: async () => [],
        threads: () => [],
        reports: () => [],
        refreshThread: async () => {},
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
      return { store, dispose: d };
    });
    try {
      await drain();
      expect(store.view()?.hint).toBe("…AAA1");
      const saveOnA = store.saveKey("AIzaHostA");
      await drainMicrotasks();
      expect(hostASaveCalls).toEqual(["AIzaHostA"]);
      setClient(hostB);
      await drain();
      expect(store.view()).toEqual({
        hasKey: false,
        hint: null,
        mode: "subscription",
        keySince: null,
      });
      hostAGate.resolve({ hasKey: true, hint: "…AAA2", mode: "subscription", keySince: null });
      await expect(saveOnA).rejects.toThrow("Not connected to the primary host.");
      expect(store.view()).toEqual({
        hasKey: false,
        hint: null,
        mode: "subscription",
        keySince: null,
      });
      const cancelledBeforeStart = store.saveKey("AIzaQueued");
      setClient(hostA);
      await expect(cancelledBeforeStart).rejects.toThrow("Not connected to the primary host.");
      expect(hostASaveCalls).toEqual(["AIzaHostA"]);
      expect(hostBSaveCalls).toEqual([]);
    } finally {
      store.dispose();
      disposeStore();
    }

    const planGateA = Promise.withResolvers<readonly ApiKeyThread[]>();
    let hostAMode: HarnessKeyMode = "subscription";
    let hostBMode: HarnessKeyMode = "subscription";
    const hostAModeCalls: HarnessKeyMode[] = [];
    const hostBModeCalls: HarnessKeyMode[] = [];
    const planHostA = {
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { mode?: HarnessKeyMode };
          if (method === "mode" && input.mode) {
            hostAModeCalls.push(input.mode);
            hostAMode = input.mode;
            return {
              hasKey: true,
              hint: "…PLA1",
              mode: hostAMode,
              keySince: hostAMode === "key" ? "2026-12-18T11:30:00.000Z" : null,
              changed: true,
            };
          }
          return {
            hasKey: true,
            hint: "…PLA1",
            mode: hostAMode,
            keySince: null,
          };
        },
      } as DaemonRpcClient,
    };
    const planHostB = {
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { mode?: HarnessKeyMode };
          if (method === "mode" && input.mode) {
            hostBModeCalls.push(input.mode);
            hostBMode = input.mode;
            return {
              hasKey: true,
              hint: "…PLB1",
              mode: hostBMode,
              keySince: hostBMode === "key" ? "2026-12-18T11:30:00.000Z" : null,
              changed: true,
            };
          }
          return {
            hasKey: true,
            hint: "…PLB1",
            mode: hostBMode,
            keySince: null,
          };
        },
      } as DaemonRpcClient,
    };
    const [planClient, setPlanClient] = createSignal<{ admin: DaemonRpcClient } | null>(planHostA);
    let planListCalls = 0;
    const {
      store: planStore,
      modeSwitch: planModeSwitch,
      dispose: disposePlan,
    } = createRoot((d) => {
      const store = createAntigravityKeyStore({
        client: planClient,
        connected: () => true,
        listThreads: () => {
          planListCalls++;
          if (planListCalls === 1) return planGateA.promise;
          return Promise.resolve([makeThread("antigravity", "t-b1", "running")]);
        },
        threads: () => [makeThread("antigravity", "t-b1", "running")],
        reports: () => [],
        refreshThread: async () => {},
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
      const modeSwitch = createModeSwitch(store, { harnessLabel: "Antigravity" });
      return { store, modeSwitch, dispose: d };
    });
    try {
      await drain();
      const staleReq = planModeSwitch.request("key");
      await drainMicrotasks();
      setPlanClient(planHostB);
      await drain();
      planGateA.resolve([]);
      await staleReq;
      expect(hostBModeCalls).toEqual([]);
      expect(hostBMode).toBe("subscription");
      expect(planModeSwitch.pending()).toBeNull();

      await planModeSwitch.request("key");
      expect(planModeSwitch.pending()).toEqual({ target: "key", restart: 1, busy: 1 });
      setPlanClient(planHostA);
      await drain();
      expect(planModeSwitch.pending()).toBeNull();
      await planModeSwitch.confirm();
      expect(hostAModeCalls).toEqual([]);
      expect(hostBModeCalls).toEqual([]);
    } finally {
      planStore.dispose();
      disposePlan();
    }

    const refreshGate = Promise.withResolvers<void>();
    const refreshed: string[] = [];
    let serverMode: HarnessKeyMode = "subscription";
    let serverKey: string | null = "AIzaSyKEY1234";
    const raceHost = {
      admin: {
        invokePluginRpc: async (_p: string, method: string, raw: unknown) => {
          const input = raw as { mode?: HarnessKeyMode };
          const view = (): HarnessKeyView => ({
            hasKey: Boolean(serverKey),
            hint: serverKey ? "…1234" : null,
            mode: serverMode,
            keySince: serverMode === "key" ? "2026-12-18T11:30:00.000Z" : null,
          });
          if (method === "view") return view();
          if (method === "mode") {
            const changed = serverMode !== input.mode;
            serverMode = input.mode ?? "subscription";
            return { ...view(), changed };
          }
          if (method === "remove") {
            const changed = serverMode === "key";
            serverKey = null;
            serverMode = "subscription";
            return { ...view(), changed };
          }
          return view();
        },
      } as DaemonRpcClient,
    };
    const raceThreads = [makeThread("antigravity", "t-race", "idle")];
    const { store: raceStore, dispose: disposeRace } = createRoot((d) => {
      const store = createAntigravityKeyStore({
        client: () => raceHost,
        connected: () => true,
        listThreads: async () => raceThreads,
        threads: () => raceThreads,
        reports: () => [],
        refreshThread: async (id) => {
          refreshed.push(`${id}:${serverMode}`);
          if (refreshed.length === 1) await refreshGate.promise;
        },
        updateThreadLabels: async () => {},
        refreshUsage: () => {},
        sendText: async () => {},
      });
      return { store, dispose: d };
    });
    try {
      await drain();
      const sw = raceStore.switchMode("key");
      await drain();
      const rem = raceStore.removeKey();
      refreshGate.resolve();
      await Promise.all([sw, rem]);
      expect(refreshed).toEqual(["t-race:key", "t-race:subscription"]);
      expect(raceStore.busy()).toBe(false);
      expect(raceStore.switching()).toBe(false);
    } finally {
      raceStore.dispose();
      disposeRace();
    }
  });
});
