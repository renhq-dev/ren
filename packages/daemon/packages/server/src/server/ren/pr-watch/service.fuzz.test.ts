import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WakeEvent, WakeEventKind } from "@ren/protocol/ren/pr-watch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GhError, type GhRunner } from "./gh.js";
import { createWatchService, type WatchService } from "./service.js";
import { loadState, saveState, WAKES_KEEP } from "./store.js";
import { check, comment, run as workflowRun, snapshot } from "./testkit.js";
import type { PrSnapshot, Watch, WatchStateFile, WorkflowRun } from "./types.js";

const SEEDS = [0, 4, 8, 12, 16, 20].map((i) => 0x9f4a_0001 + i * 7919);
const STEPS_PER_SEED = 32;

interface SeededPrng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createPrng(seed: number): SeededPrng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number): number => Math.floor(next() * maxExclusive);
  const bool = (probability = 0.5): boolean => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("Cannot pick from an empty list");
    return item;
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

async function runSeeded(
  suite: string,
  seed: number,
  run: (rng: SeededPrng) => Promise<void> | void,
): Promise<void> {
  const rng = createPrng(seed);
  try {
    await run(rng);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (detail.includes(`seed=${seed}`)) throw err;
    throw new Error(`[${suite} seed=${seed}] ${detail}`, { cause: err });
  }
}

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`PR-Watch fuzz invariant failed (${context}): ${detail}`);
  }
}

const ALL_WAKE_KINDS: readonly WakeEventKind[] = [
  "check_failed",
  "checks_finished",
  "review_or_comment",
  "ready_to_merge",
  "conflicts",
  "merged_or_closed",
  "workflow_finished",
  "after_merge",
];

function toPayload(snap: PrSnapshot) {
  return {
    data: {
      repository: {
        pullRequest: {
          number: snap.number,
          title: snap.title,
          url: snap.url,
          state: snap.state.toUpperCase(),
          isDraft: snap.isDraft,
          mergeable: snap.mergeable,
          mergeStateStatus: snap.mergeStateStatus,
          reviewDecision: snap.reviewDecision,
          headRefOid: snap.headSha,
          baseRefName: snap.baseRef,
          author: { login: snap.author },
          mergeCommit: snap.mergeCommitSha ? { oid: snap.mergeCommitSha } : null,
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: {
                    contexts: {
                      nodes: snap.checks.map((entry) => ({
                        __typename: "CheckRun",
                        databaseId: entry.key.replace(/\W/g, ""),
                        name: entry.name,
                        status: entry.state === "pending" ? "IN_PROGRESS" : "COMPLETED",
                        conclusion: entry.state === "pending" ? null : entry.state.toUpperCase(),
                        detailsUrl: entry.url,
                        title: entry.description,
                      })),
                    },
                  },
                },
              },
            ],
          },
          reviews: { nodes: [] },
          comments: {
            nodes: snap.activity.map((entry) => ({
              databaseId: entry.id.replace("comment:", ""),
              author: { login: entry.author },
              body: entry.body,
              url: entry.url,
            })),
          },
          reviewThreads: { nodes: [] },
        },
      },
    },
  };
}

function eventDedupKey(event: WakeEvent): string | null {
  switch (event.kind) {
    case "check_failed":
      return `check_failed:${event.number}:${event.headSha ?? ""}:${event.check.name}`;
    case "review_or_comment":
      return `activity:${event.number}:${event.author}:${event.excerpt}`;
    case "merged_or_closed":
      return `terminal:${event.number}:${event.state}`;
    case "workflow_finished":
      return `workflow:${event.number}:${event.runId}`;
    case "after_merge":
    case "checks_finished":
    case "conflicts":
    case "ready_to_merge":
    case "watch_error":
    default:
      return null;
  }
}

describe("pr-watch service state-machine fuzz", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("enforces terminal teardown, duplicate wake suppression, overlapping poll safety, and store consistency across restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ren-pr-watch-fuzz-"));
    let totalSteps = 0;
    let totalDeliveries = 0;

    try {
      for (const seed of SEEDS) {
        await runSeeded("pr-watch", seed, async (rng) => {
          const stateFile = join(dir, `state-${seed}.json`);
          const prNumbers = [7, 8, 9] as const;
          const urlOf = (num: number) => `https://github.com/acme/app/pull/${num}`;
          const variantUrlOf = (num: number, upper: boolean) =>
            upper
              ? `https://github.com/Acme/App/pull/${num}`
              : `https://github.com/acme/app/pull/${num}`;
          const agents = ["t1", "t2", "t3"] as const;

          const byNumber = new Map<number, PrSnapshot>();
          for (const num of prNumbers) {
            byNumber.set(
              num,
              snapshot({
                url: urlOf(num),
                number: num,
                title: `PR #${num}`,
                headSha: `sha-${num}-0`,
                checks: [check("lint", "pending", 1), check("test", "pending", 1)],
              }),
            );
          }

          const headRev = new Map<number, number>(prNumbers.map((n) => [n, 0]));
          const runsByRepo = new Map<string, WorkflowRun[]>();
          const transientErrorFor = new Map<number, GhError | null>();
          const fetchGates: Array<{ number: number; release: () => void }> = [];
          const sendGates: Array<{ release: () => void }> = [];
          const fetches: number[] = [];
          const activeThreads = new Set<string>(agents);
          const archivedOrDeleted = new Set<string>();
          const cancelledWatchIds = new Set<string>();
          const endedWatchIds = new Set<string>();
          const sentMessageIds = new Set<string>();
          const sentByWatch = new Map<string, string[]>();
          const sendViolations: string[] = [];
          const seenEventKeysByWatch = new Map<string, Set<string>>();
          const inflightPolls: Promise<void>[] = [];
          let commentSeq = 0;
          let failNextSends = 0;
          let stored: WatchStateFile = { version: 1, watches: [] };
          let currentClock = Date.UTC(2026, 11, 26, 0, 0, 0);
          vi.setSystemTime(currentClock);

          const runner: GhRunner = async (args) => {
            if (args[0] === "auth") return "";
            if (args[0] === "run") {
              const runs = runsByRepo.get("acme/app") ?? [];
              return JSON.stringify(
                runs.map((entry) => ({
                  ...entry,
                  databaseId: entry.id,
                  workflowName: entry.name,
                })),
              );
            }
            const expr = args.find((arg) => arg.startsWith("expr="))?.slice(5);
            if (expr !== undefined) {
              return JSON.stringify({ data: { repository: { object: null } } });
            }
            const number = Number(args.find((arg) => arg.startsWith("number="))?.slice(7));
            fetches.push(number);
            if (fetchGates.length < 3 && rng.bool(0.18)) {
              let release = () => undefined as void;
              const gate = new Promise<void>((resolve) => {
                release = resolve;
              });
              fetchGates.push({ number, release });
              await gate;
            }
            const err = transientErrorFor.get(number);
            if (err) {
              transientErrorFor.set(number, null);
              throw err;
            }
            const snap = byNumber.get(number);
            if (!snap) throw new GhError("not_found", `PR #${number} not found`);
            return JSON.stringify(toPayload(snap));
          };

          const bootService = async (): Promise<WatchService> => {
            const service = createWatchService({
              storage: {
                load: async () => structuredClone(stored),
                save: async (next) => {
                  stored = structuredClone(next);
                },
              },
              run: runner,
              log: () => undefined,
              isThreadActive: async (agentId) => activeThreads.has(agentId),
              now: () => Date.now(),
              send: async (agentId, _text, messageId) => {
                if (sendGates.length < 2 && rng.bool(0.15)) {
                  let release = () => undefined as void;
                  const gate = new Promise<void>((resolve) => {
                    release = resolve;
                  });
                  sendGates.push({ release });
                  await gate;
                }
                if (failNextSends > 0) {
                  failNextSends -= 1;
                  throw new Error("thread busy");
                }
                const watchId = messageId.split(":")[1] ?? "";
                if (sentMessageIds.has(messageId)) {
                  sendViolations.push(`duplicate wake delivery for messageId=${messageId}`);
                }
                if (archivedOrDeleted.has(agentId)) {
                  sendViolations.push(
                    `delivered wake ${messageId} to archived/deleted agent ${agentId}`,
                  );
                }
                if (cancelledWatchIds.has(watchId)) {
                  sendViolations.push(`delivered wake ${messageId} for cancelled watch ${watchId}`);
                }
                sentMessageIds.add(messageId);
                const list = sentByWatch.get(watchId) ?? [];
                list.push(messageId);
                sentByWatch.set(watchId, list);
              },
            });
            await service.start();
            return service;
          };

          let service = await bootService();
          const trace: string[] = [];

          const checkStoreAndServiceInvariants = (ctx: string) => {
            assertInvariant(
              sendViolations.length === 0,
              ctx,
              `wake delivery invariant violations: ${sendViolations.join("; ")}`,
            );
            const view = service.snapshot();
            const seenIds = new Set<string>();
            for (const w of stored.watches) {
              assertInvariant(!seenIds.has(w.id), ctx, `duplicate watch id ${w.id} in store`);
              seenIds.add(w.id);
              assertInvariant(
                w.wakes.length <= WAKES_KEEP,
                ctx,
                `watch ${w.id} exceeded WAKES_KEEP (${w.wakes.length})`,
              );
              if (w.status === "active") {
                assertInvariant(
                  w.endReason === null && w.endedAt === null,
                  ctx,
                  `active watch ${w.id} has endReason=${w.endReason} endedAt=${w.endedAt}`,
                );
                assertInvariant(
                  !archivedOrDeleted.has(w.agentId),
                  ctx,
                  `archived/deleted agent ${w.agentId} still has active watch ${w.id}`,
                );
                assertInvariant(
                  !endedWatchIds.has(w.id),
                  ctx,
                  `ended watch ${w.id} reverted to active`,
                );
              } else {
                endedWatchIds.add(w.id);
                assertInvariant(
                  w.endReason !== null && w.endedAt !== null,
                  ctx,
                  `ended watch ${w.id} missing endReason or endedAt`,
                );
                assertInvariant(
                  w.pending === null,
                  ctx,
                  `ended watch ${w.id} still has non-null pending batch`,
                );
              }

              let maxWakeSeq = 0;
              const seenKeys = seenEventKeysByWatch.get(w.id) ?? new Set<string>();
              const wakeSeqs = new Set<number>();
              for (const wake of w.wakes) {
                assertInvariant(
                  !wakeSeqs.has(wake.seq),
                  ctx,
                  `watch ${w.id} has duplicate wake seq ${wake.seq}`,
                );
                wakeSeqs.add(wake.seq);
                if (wake.seq > maxWakeSeq) maxWakeSeq = wake.seq;
              }
              assertInvariant(
                w.seq >= maxWakeSeq,
                ctx,
                `watch ${w.id} seq=${w.seq} < maxWakeSeq=${maxWakeSeq}`,
              );

              for (const wake of w.wakes) {
                if (seenKeys.has(`wake:${wake.seq}`)) continue;
                seenKeys.add(`wake:${wake.seq}`);
                for (const ev of wake.events) {
                  const key = eventDedupKey(ev);
                  if (!key) continue;
                  assertInvariant(
                    !seenKeys.has(key),
                    ctx,
                    `duplicate event emitted on watch ${w.id}: ${key}`,
                  );
                  seenKeys.add(key);
                }
              }
              seenEventKeysByWatch.set(w.id, seenKeys);
            }

            assertInvariant(
              view.watches.length === stored.watches.length,
              ctx,
              `snapshot watches (${view.watches.length}) != stored watches (${stored.watches.length})`,
            );
          };

          const mutatePr = (num: number, rngInner: SeededPrng) => {
            const cur = byNumber.get(num);
            if (cur?.state !== "open") return;
            const kind = rngInner.int(7);
            if (kind === 0) {
              const rev = (headRev.get(num) ?? 0) + 1;
              headRev.set(num, rev);
              byNumber.set(num, {
                ...cur,
                headSha: `sha-${num}-${rev}`,
                checks: [check("lint", "pending", rev + 1), check("test", "pending", rev + 1)],
              });
              trace.push(`push(${num},r${rev})`);
            } else if (kind === 1) {
              const rev = (headRev.get(num) ?? 0) + 1;
              byNumber.set(num, {
                ...cur,
                checks: [check("lint", "failure", rev), check("test", "pending", rev)],
              });
              trace.push(`checkFail(${num})`);
            } else if (kind === 2) {
              const rev = (headRev.get(num) ?? 0) + 1;
              byNumber.set(num, {
                ...cur,
                checks: [check("lint", "success", rev), check("test", "success", rev)],
              });
              trace.push(`checkPass(${num})`);
            } else if (kind === 3) {
              const cid = `comment:${++commentSeq}`;
              const reviewer = rngInner.pick(["bob", "carol", "alice"]);
              byNumber.set(num, {
                ...cur,
                commentCount: cur.commentCount + 1,
                activity: [...cur.activity, comment(cid, reviewer)],
              });
              trace.push(`comment(${num},${reviewer})`);
            } else if (kind === 4) {
              const ready = cur.mergeStateStatus !== "CLEAN";
              byNumber.set(num, {
                ...cur,
                mergeable: "MERGEABLE",
                mergeStateStatus: ready ? "CLEAN" : "BLOCKED",
              });
              trace.push(`ready(${num},${ready})`);
            } else if (kind === 5) {
              const conflicting = cur.mergeable !== "CONFLICTING";
              byNumber.set(num, {
                ...cur,
                mergeable: conflicting ? "CONFLICTING" : "MERGEABLE",
                mergeStateStatus: conflicting ? "DIRTY" : "BLOCKED",
              });
              trace.push(`conflict(${num},${conflicting})`);
            } else {
              const merged = rngInner.bool(0.65);
              const mergeSha = merged ? `merge-${num}` : null;
              byNumber.set(num, {
                ...cur,
                state: merged ? "merged" : "closed",
                mergeCommitSha: mergeSha,
              });
              if (merged && mergeSha && rngInner.bool(0.5)) {
                const existing = runsByRepo.get("acme/app") ?? [];
                existing.push(
                  workflowRun(100 + num, {
                    name: "deploy",
                    headSha: mergeSha,
                    status: rngInner.bool(0.5) ? "completed" : "in_progress",
                    conclusion: "success",
                  }),
                );
                runsByRepo.set("acme/app", existing);
              }
              trace.push(`${merged ? "merge" : "close"}(${num})`);
            }
          };

          const flushAllGates = async () => {
            while (fetchGates.length > 0) fetchGates.shift()?.release();
            while (sendGates.length > 0) sendGates.shift()?.release();
            await Promise.allSettled(inflightPolls.splice(0));
            await vi.advanceTimersByTimeAsync(0);
          };

          try {
            for (let step = 0; step < STEPS_PER_SEED; step++) {
              totalSteps++;
              const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-10).join(",")}`;
              const roll = rng.int(100);

              if (roll < 18) {
                const liveAgents = agents.filter((a) => activeThreads.has(a));
                if (liveAgents.length > 0) {
                  const agentId = rng.pick(liveAgents);
                  const chosenCount = rng.bool(0.65) ? 1 : 2;
                  const chosenNums: number[] = [];
                  while (chosenNums.length < chosenCount) {
                    const n = rng.pick(prNumbers);
                    if (!chosenNums.includes(n)) chosenNums.push(n);
                  }
                  const wakeOn: WakeEventKind[] = [];
                  for (const kind of ALL_WAKE_KINDS) {
                    if (rng.bool(0.45)) wakeOn.push(kind);
                  }
                  if (wakeOn.length === 0) wakeOn.push("merged_or_closed");
                  const workflow = wakeOn.includes("workflow_finished") ? "deploy" : null;
                  const createUrls = chosenNums.map((n) => variantUrlOf(n, rng.bool(0.2)));
                  trace.push(`create(${agentId},[${chosenNums.join(",")}])`);
                  const createPromise = service
                    .create({
                      agentId,
                      prs: createUrls,
                      wakeOn,
                      workflow,
                    })
                    .catch(() => null);
                  await flushAllGates();
                  const created = await createPromise;
                  if (created?.status === "ended") {
                    assertInvariant(
                      created.wakes.length === 0,
                      ctx(),
                      `ended-at-create watch ${created.id} recorded ghost wakes`,
                    );
                  }
                }
              } else if (roll < 38) {
                const num = rng.pick(prNumbers);
                mutatePr(num, rng);
                const runs = runsByRepo.get("acme/app");
                if (runs && runs.length > 0 && rng.bool(0.4)) {
                  const target = rng.pick(runs);
                  target.status = "completed";
                  target.conclusion = "success";
                }
              } else if (roll < 56) {
                const num = rng.pick(prNumbers);
                const url = urlOf(num);
                trace.push(`pollOverlap(${num})`);
                const p1 = service.pollNow(url);
                const p2 = service.pollNow(url);
                inflightPolls.push(p1, p2);
                if (rng.bool(0.5)) {
                  await flushAllGates();
                } else {
                  await vi.advanceTimersByTimeAsync(0);
                }
              } else if (roll < 64) {
                if (fetchGates.length > 0) {
                  const g = fetchGates.shift();
                  g?.release();
                  trace.push(`releaseFetch(${g?.number})`);
                }
                if (sendGates.length > 0) {
                  sendGates.shift()?.release();
                  trace.push("releaseSend");
                }
                await vi.advanceTimersByTimeAsync(0);
              } else if (roll < 72) {
                const num = rng.pick(prNumbers);
                const errKind = rng.pick(["transient", "rate_limit", "auth"] as const);
                transientErrorFor.set(num, new GhError(errKind, `injected ${errKind}`));
                trace.push(`ghErr(${num},${errKind})`);
                inflightPolls.push(service.pollNow(urlOf(num)));
                await vi.advanceTimersByTimeAsync(0);
              } else if (roll < 78) {
                failNextSends = 1 + rng.int(2);
                trace.push(`failSends(${failNextSends})`);
              } else if (roll < 86) {
                const active = stored.watches.filter((w) => w.status === "active");
                if (active.length > 0) {
                  const w = rng.pick(active);
                  if (rng.bool(0.5) && w.prs.length > 1) {
                    const pr = rng.pick(w.prs);
                    trace.push(`stopPr(${w.id})`);
                    await service.stop(w.id, "stopped", pr);
                  } else {
                    trace.push(`stop(${w.id})`);
                    cancelledWatchIds.add(w.id);
                    await service.stop(w.id, "stopped");
                  }
                }
              } else if (roll < 92) {
                const dt = rng.pick([5_000, 10_500, 31_000, 61_000]);
                currentClock += dt;
                trace.push(`tick(${dt})`);
                await vi.advanceTimersByTimeAsync(dt);
              } else if (roll < 96) {
                trace.push("restart");
                await flushAllGates();
                await saveState(stateFile, stored);
                const reloaded = await loadState(stateFile);
                assertInvariant(
                  reloaded.watches.length === stored.watches.length,
                  ctx(),
                  `schema round-trip dropped watches: stored=${stored.watches.length} reloaded=${reloaded.watches.length}`,
                );
                await service.dispose();
                stored = reloaded;
                service = await bootService();
              } else {
                const liveAgents = agents.filter((a) => activeThreads.has(a));
                if (liveAgents.length > 1) {
                  const target = rng.pick(liveAgents);
                  const otherWatchesBefore = stored.watches
                    .filter((w) => w.agentId !== target)
                    .map((w) => [w.id, w.status]);
                  activeThreads.delete(target);
                  archivedOrDeleted.add(target);
                  if (rng.bool(0.5)) {
                    trace.push(`archive(${target})`);
                    await service.stopForAgent(target, "archived");
                  } else {
                    trace.push(`delete(${target})`);
                    await service.deleteForAgent(target);
                  }
                  const otherWatchesAfter = stored.watches
                    .filter((w) => w.agentId !== target)
                    .map((w) => [w.id, w.status]);
                  assertInvariant(
                    JSON.stringify(otherWatchesBefore) === JSON.stringify(otherWatchesAfter),
                    ctx(),
                    `teardown of ${target} mutated another agent's watches`,
                  );
                }
              }

              await vi.advanceTimersByTimeAsync(100);
              checkStoreAndServiceInvariants(ctx());
            }

            await flushAllGates();
            failNextSends = 0;

            for (const a of agents) {
              activeThreads.delete(a);
              archivedOrDeleted.add(a);
              if (rng.bool(0.5)) await service.stopForAgent(a, "archived");
              else await service.deleteForAgent(a);
            }
            await flushAllGates();

            const fetchesBeforeQuiet = fetches.length;
            const sendsBeforeQuiet = sentMessageIds.size;
            await vi.advanceTimersByTimeAsync(15 * 60_000);

            const quietCtx = `seed=${seed} post-teardown trace=${trace.slice(-10).join(",")}`;
            assertInvariant(
              sendViolations.length === 0,
              quietCtx,
              `wake delivery invariant violations: ${sendViolations.join("; ")}`,
            );
            assertInvariant(
              fetches.length === fetchesBeforeQuiet,
              quietCtx,
              `poller kept fetching after all watches became terminal (${fetches.length - fetchesBeforeQuiet} extra fetches)`,
            );
            assertInvariant(
              sentMessageIds.size === sendsBeforeQuiet,
              quietCtx,
              `service delivered wakes after all agents were archived/deleted`,
            );

            await saveState(stateFile, stored);
            const finalLoaded = await loadState(stateFile);
            assertInvariant(
              finalLoaded.watches.every((w: Watch) => w.status === "ended"),
              quietCtx,
              `reloaded store contained active watch after full teardown`,
            );
            totalDeliveries += sentMessageIds.size;
          } finally {
            while (fetchGates.length > 0) fetchGates.shift()?.release();
            while (sendGates.length > 0) sendGates.shift()?.release();
            await Promise.allSettled(inflightPolls);
            await service.dispose();
          }
        });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    expect(totalSteps).toBe(SEEDS.length * STEPS_PER_SEED);
    expect(totalDeliveries).toBeGreaterThan(0);
  });
});
