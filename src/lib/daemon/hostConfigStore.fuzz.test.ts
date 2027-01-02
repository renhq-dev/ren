import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { runSeeded } from "../../test/prng";
import type { RenDaemonClient } from "./client";
import { createHostConfigStore, type DaemonConfig } from "./hostConfigStore";

const SEEDS = Array.from({ length: 12 }, (_, i) => 0xc0f1_0001 + i * 3571);

type ConfigApi = Pick<RenDaemonClient["config"], "get" | "patch">;
type ConfigResponse = Awaited<ReturnType<ConfigApi["get"]>>;

const drain = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

class InjectedFuzzError extends Error {}

function absorbInjected(err: unknown): null {
  if (err instanceof InjectedFuzzError) return null;
  throw err;
}

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`HostConfigStore fuzz invariant failed (${context}): ${detail}`);
  }
}

function makeConfig(tag: string): DaemonConfig {
  return {
    mcp: { enabled: true },
    providers: {},
    metadataGeneration: { providers: [] },
    appendSystemPrompt: tag,
    ren: {
      threadTitles: { enabled: true },
      visuals: { enabled: true },
      mainCheckoutAutoUpdate: { enabled: true },
      promptPredictions: { enabled: true },
    },
  };
}

interface DeferredGet {
  id: number;
  seq: number;
  settled: boolean;
  resolve: (res: ConfigResponse) => void;
  reject: (err: Error) => void;
}

interface DeferredPatch {
  id: number;
  writeOrder: number;
  tag: string;
  settled: boolean;
  resolve: (res: ConfigResponse) => void;
  reject: (err: Error) => void;
}

interface SettledCapture {
  seqAtStart: number;
  result: Awaited<ReturnType<ReturnType<typeof createHostConfigStore>["capture"]>>;
}

describe("createHostConfigStore state-machine fuzz", () => {
  it("preserves coalescing, stale error guarding, monotonic patch order, and disconnect/reconnect recovery", async () => {
    let totalSteps = 0;

    for (const seed of SEEDS) {
      await runSeeded("hostConfigStore", seed, async (rng) => {
        const gets: DeferredGet[] = [];
        const patches: DeferredPatch[] = [];
        let getCounter = 0;
        let patchCounter = 0;
        let modelSeq = 0;
        let activeGetId: number | null = null;
        let lastCommittedPatchOrder = 0;
        let clearedAfterWrite = 0;
        const settledCaptures: SettledCapture[] = [];
        const activePromises: Promise<unknown>[] = [];

        const configApi: ConfigApi = {
          get: () =>
            new Promise<ConfigResponse>((resolve, reject) => {
              const id = ++getCounter;
              gets.push({ id, seq: modelSeq + 1, settled: false, resolve, reject });
            }),
          patch: (change) =>
            new Promise<ConfigResponse>((resolve, reject) => {
              const id = ++patchCounter;
              const tag = change.appendSystemPrompt ?? `patch-${id}`;
              patches.push({ id, writeOrder: id, tag, settled: false, resolve, reject });
            }),
        };

        const client: RenDaemonClient = { config: configApi } as never;
        const store = createHostConfigStore(client);
        const trace: string[] = [];

        for (let step = 0; step < 35; step++) {
          totalSteps++;
          const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
          const roll = rng.int(100);

          if (roll < 20) {
            const reuseLoaded = rng.bool();
            trace.push(`capture(${reuseLoaded})`);
            const beforeGets = gets.length;
            const hadActive = activeGetId !== null;
            const capPromise = store.capture({ reuseLoaded });
            const issuedNewGet = gets.length > beforeGets;
            if (hadActive) {
              assertInvariant(
                !issuedNewGet,
                ctx(),
                `capture({reuseLoaded:${reuseLoaded}}) failed to coalesce with in-flight get`,
              );
            } else if (reuseLoaded && store.loaded()) {
              assertInvariant(
                !issuedNewGet,
                ctx(),
                `capture({reuseLoaded:true}) ignored loaded config`,
              );
            } else {
              assertInvariant(issuedNewGet, ctx(), `capture did not issue a new get when idle`);
              modelSeq++;
              activeGetId = getCounter;
            }
            const captureSeq = modelSeq;
            activePromises.push(
              capPromise.then((result) => {
                settledCaptures.push({ seqAtStart: captureSeq, result });
                if (rng.bool(0.6)) result.commit();
                return result;
              }),
            );
          } else if (roll < 32) {
            trace.push("refresh");
            const beforeGets = gets.length;
            const hadActive = activeGetId !== null;
            const refPromise = store.forceRefresh().catch(absorbInjected);
            activePromises.push(refPromise);
            if (hadActive) {
              assertInvariant(
                gets.length === beforeGets,
                ctx(),
                `refresh failed to coalesce with in-flight get`,
              );
            } else {
              modelSeq++;
              activeGetId = getCounter;
            }
          } else if (roll < 48) {
            const tag = `patch-${patchCounter + 1}`;
            modelSeq++;
            activeGetId = null;
            const patchPromise = store.patch({ appendSystemPrompt: tag }).catch(absorbInjected);
            activePromises.push(patchPromise);
            trace.push(`patch(${tag})`);
          } else if (roll < 66) {
            const openGets = gets.filter((g) => !g.settled);
            if (openGets.length > 0) {
              const g = rng.pick(openGets);
              g.settled = true;
              const isCurrent = activeGetId === g.id && g.seq === modelSeq;
              const beforeCfg = store.config();
              const beforeErr = store.error();
              if (activeGetId === g.id) activeGetId = null;
              if (rng.bool(0.65)) {
                trace.push(`getOk(${g.id},cur=${isCurrent})`);
                g.resolve({ requestId: `req-get-${g.id}`, config: makeConfig(`get-${g.id}`) });
              } else {
                trace.push(`getFail(${g.id},cur=${isCurrent})`);
                g.reject(new InjectedFuzzError(`get-${g.id}-failed`));
              }
              await drain();
              if (!isCurrent) {
                assertInvariant(
                  store.config() === beforeCfg && store.error() === beforeErr,
                  ctx(),
                  `stale get ${g.id} mutated config or error`,
                );
              }
            }
          } else if (roll < 82) {
            const openPatches = patches.filter((p) => !p.settled);
            if (openPatches.length > 0) {
              const p = rng.pick(openPatches);
              p.settled = true;
              const beforeCfg = store.config();
              const shouldCommit =
                p.writeOrder >= lastCommittedPatchOrder && p.writeOrder > clearedAfterWrite;
              if (rng.bool(0.75)) {
                trace.push(`patchOk(${p.id},commit=${shouldCommit})`);
                p.resolve({ requestId: `req-patch-${p.id}`, config: makeConfig(p.tag) });
                await drain();
                if (shouldCommit) {
                  lastCommittedPatchOrder = p.writeOrder;
                  modelSeq++;
                  activeGetId = null;
                  assertInvariant(
                    store.config()?.appendSystemPrompt === p.tag && store.error() === null,
                    ctx(),
                    `patch ${p.tag} did not commit cleanly: cfg=${store.config()?.appendSystemPrompt} err=${store.error()}`,
                  );
                } else {
                  assertInvariant(
                    store.config() === beforeCfg,
                    ctx(),
                    `out-of-order or pre-clear patch ${p.tag} overwrote newer state`,
                  );
                }
              } else {
                trace.push(`patchFail(${p.id})`);
                p.reject(new InjectedFuzzError(`patch-${p.id}-failed`));
                await drain();
                assertInvariant(
                  store.config() === beforeCfg,
                  ctx(),
                  `failed patch ${p.id} mutated confirmed config`,
                );
              }
            }
          } else if (roll < 90) {
            const hadPending = activeGetId !== null;
            const reported = store.cancelPending();
            modelSeq++;
            activeGetId = null;
            trace.push(`cancelPending(${reported})`);
            assertInvariant(
              reported === hadPending,
              ctx(),
              `cancelPending returned ${reported}, expected ${hadPending}`,
            );
          } else if (roll < 95) {
            store.clear();
            flush();
            modelSeq++;
            clearedAfterWrite = patchCounter;
            lastCommittedPatchOrder = patchCounter;
            activeGetId = null;
            trace.push("clear");
            assertInvariant(
              store.config() === null && !store.loaded() && store.error() === null,
              ctx(),
              `clear did not reset config/loaded/error`,
            );
          } else if (settledCaptures.length > 0) {
            const old = rng.pick(settledCaptures);
            const beforeCfg = store.config();
            const beforeErr = store.error();
            const expectedCurrent = old.seqAtStart === modelSeq;
            trace.push(`lateCommit(cur=${expectedCurrent})`);
            assertInvariant(
              old.result.isCurrent() === expectedCurrent,
              ctx(),
              `capture.isCurrent()=${old.result.isCurrent()} disagreed with model expected=${expectedCurrent} (seqAtStart=${old.seqAtStart}, modelSeq=${modelSeq})`,
            );
            old.result.commit();
            flush();
            if (!expectedCurrent) {
              assertInvariant(
                store.config() === beforeCfg && store.error() === beforeErr,
                ctx(),
                `stale capture.commit() mutated state`,
              );
            }
          }

          await drain();
          assertInvariant(
            store.loaded() === (store.config() !== null),
            ctx(),
            `loaded() disagrees with config() !== null`,
          );
        }

        store.cancelPending();
        for (const g of gets) {
          if (!g.settled) {
            g.settled = true;
            g.reject(new InjectedFuzzError("disconnect"));
          }
        }
        for (const p of patches) {
          if (!p.settled) {
            p.settled = true;
            p.reject(new InjectedFuzzError("disconnect"));
          }
        }
        await Promise.all(activePromises);
        await drain();

        const recovered = store.forceRefresh();
        const latestGet = gets[gets.length - 1];
        assertInvariant(
          latestGet !== undefined && !latestGet.settled,
          `seed=${seed} reconnect`,
          `reconnect refresh did not open a fresh get`,
        );
        if (latestGet) {
          latestGet.settled = true;
          latestGet.resolve({
            requestId: `req-recover-${seed}`,
            config: makeConfig(`recovered-${seed}`),
          });
        }
        await recovered;
        assertInvariant(
          store.loaded() &&
            store.config()?.appendSystemPrompt === `recovered-${seed}` &&
            store.error() === null,
          `seed=${seed} reconnect`,
          `store did not recover cleanly after reconnect`,
        );
      });
    }

    expect(totalSteps).toBe(SEEDS.length * 35);
  });
});
