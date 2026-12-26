import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizeSidebarState,
  type SidebarSortMode,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { afterEach, describe, expect, it } from "vitest";
import { createSidebarStore } from "./store.js";

const SEEDS = Array.from({ length: 12 }, (_, i) => 0x51de_0001 + i * 7919);
const SORT_MODES: readonly SidebarSortMode[] = ["attention", "recent", "name"];
const PROVIDERS = ["claude", "codex", "gemini", "antigravity", null] as const;

interface SeededRng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createRng(seed: number): SeededRng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number) => Math.floor(next() * maxExclusive);
  const bool = (probability = 0.5) => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("Empty pick list");
    return item;
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) throw new Error(`Sidebar fuzz invariant failed (${context}): ${detail}`);
}

function randomPayload(rng: SeededRng, rev: number): Record<string, unknown> {
  const folderCount = rng.int(4);
  const folders = Array.from({ length: folderCount }, (_, idx) => ({
    id: `f${rng.int(5)}-${idx}`,
    name: rng.bool(0.1) ? "   " : `Folder ${rng.int(20)}`,
  }));
  const folderIds = folders.map((f) => f.id);
  const agentFolders: Record<string, string> = {};
  for (let i = 0; i < rng.int(4); i++) {
    const target = folderIds.length > 0 && rng.bool(0.75) ? rng.pick(folderIds) : "orphan-folder";
    agentFolders[`a${rng.int(6)}`] = target;
  }
  const pinnedIds = Array.from({ length: rng.int(5) }, () =>
    rng.bool(0.15) ? "" : `a${rng.int(6)}`,
  );
  const unreadIds = Array.from({ length: rng.int(5) }, () => `a${rng.int(6)}`);
  return {
    version: 1,
    rev,
    folders,
    agentFolders,
    pinnedIds,
    unreadIds,
    sortMode: rng.bool(0.15) ? "bogus" : rng.pick(SORT_MODES),
    lastProvider: rng.pick(PROVIDERS),
    recentDestinations: [
      { kind: "workspace", workspaceId: `ws-${rng.int(3)}`, label: `WS ${rng.int(10)}` },
      { kind: "directory", directoryPath: `/tmp/d${rng.int(3)}` },
    ],
    providerPrefs: {
      claude: { modelId: `m-${rng.int(3)}`, thinkingOptionId: rng.bool() ? "high" : null },
    },
    usagePins: [`p${rng.int(4)}`, `p${rng.int(4)}`],
  };
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ren-sidebar-fuzz-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("sidebar store stateful fuzzing", () => {
  it("preserves strictly monotonic rev, stale-rev rejection, subscriber consistency, and atomic files across interleaved mutations", async () => {
    let totalCommitted = 0;

    for (const seed of SEEDS) {
      const rng = createRng(seed);
      const dir = await makeTempDir();
      const file = join(dir, "sidebar.json");
      const store = createSidebarStore(file);

      interface SubTracker {
        active: boolean;
        revs: number[];
        last: SidebarState | null;
        unsubscribe: () => void;
      }

      const subscribers: SubTracker[] = [];
      const addSubscriber = async () => {
        const tracker: SubTracker = {
          active: true,
          revs: [],
          last: null,
          unsubscribe: () => undefined,
        };
        const unsubscribe = await store.subscribe((state) => {
          assertInvariant(tracker.active, `seed=${seed}`, "unsubscribed listener called");
          const prev = tracker.revs.at(-1);
          assertInvariant(
            prev === undefined || state.rev > prev,
            `seed=${seed}`,
            `subscriber rev regressed: ${String(prev)} -> ${state.rev}`,
          );
          tracker.revs.push(state.rev);
          tracker.last = structuredClone(state);
        });
        tracker.unsubscribe = () => {
          tracker.active = false;
          unsubscribe();
        };
        subscribers.push(tracker);
      };

      await addSubscriber();

      let committedWrites = 0;
      let highestObservedRev = 0;

      for (let round = 0; round < 14; round++) {
        const baseline = await store.read();
        const roundCtx = `seed=${seed} round=${round}`;
        assertInvariant(
          baseline.rev === committedWrites,
          roundCtx,
          `rev=${baseline.rev} !== committedWrites=${committedWrites}`,
        );
        assertInvariant(
          baseline.rev >= highestObservedRev,
          roundCtx,
          `rev regressed below ${highestObservedRev}`,
        );
        highestObservedRev = baseline.rev;

        const batchSize = 3 + rng.int(4);
        const tasks: Array<Promise<void>> = [];

        for (let k = 0; k < batchSize; k++) {
          const op = rng.int(100);
          const ctx = `${roundCtx} op=${k}`;
          if (op < 30) {
            const shouldChange = rng.bool(0.7);
            const shouldFail = !shouldChange && rng.bool(0.35);
            const shouldYield = rng.bool(0.3);
            const pinId = `a${rng.int(8)}`;
            const folderId = `f${rng.int(4)}`;
            tasks.push(
              store
                .mutate(async (state) => {
                  if (shouldYield) await new Promise((r) => setImmediate(r));
                  if (shouldFail) throw new Error("injected mutate error");
                  if (shouldChange) {
                    if (rng.bool(0.5)) {
                      state.pinnedIds.push(pinId);
                    } else {
                      state.folders.push({ id: folderId, name: `Name ${round}-${k}` });
                      state.agentFolders[pinId] = folderId;
                    }
                    state.sortMode = rng.pick(SORT_MODES);
                    return { changed: true, result: state.rev + 1 };
                  }
                  return { changed: false, result: state.rev };
                })
                .then(
                  () => {
                    assertInvariant(!shouldFail, ctx, "expected mutate failure");
                    if (shouldChange) committedWrites += 1;
                  },
                  (err) => {
                    assertInvariant(shouldFail, ctx, `unexpected mutate failure: ${String(err)}`);
                  },
                ),
            );
          } else if (op < 58) {
            const revChoice = rng.int(4);
            const targetRev =
              revChoice === 0
                ? baseline.rev
                : revChoice === 1
                  ? Math.max(0, baseline.rev - 1 - rng.int(2))
                  : revChoice === 2
                    ? baseline.rev + 1 + rng.int(3)
                    : baseline.rev;
            const payload = randomPayload(rng, targetRev) as { rev: number };
            const isGuaranteedStale = targetRev < baseline.rev;
            tasks.push(
              store.save(payload).then((res) => {
                if (isGuaranteedStale) {
                  assertInvariant(!res.saved, ctx, `stale rev ${targetRev} must not save`);
                }
                if (res.saved) {
                  committedWrites += 1;
                  assertInvariant(
                    res.state.rev > targetRev,
                    ctx,
                    `saved rev ${res.state.rev} not > ${targetRev}`,
                  );
                } else {
                  assertInvariant(
                    res.state.rev >= baseline.rev,
                    ctx,
                    `returned rev ${res.state.rev} < baseline ${baseline.rev}`,
                  );
                }
              }),
            );
          } else if (op < 78) {
            tasks.push(
              store.read().then((state) => {
                assertInvariant(state.version === 1, ctx, `bad version ${state.version}`);
                assertInvariant(
                  state.rev >= baseline.rev,
                  ctx,
                  `read rev ${state.rev} < baseline ${baseline.rev}`,
                );
              }),
            );
          } else if (op < 90) {
            tasks.push(addSubscriber());
          } else {
            const active = subscribers.filter((s) => s.active);
            if (active.length > 1) {
              rng.pick(active).unsubscribe();
            }
          }
        }

        await Promise.all(tasks);

        const afterRound = await store.read();
        assertInvariant(
          afterRound.rev === committedWrites,
          roundCtx,
          `committed rev mismatch ${afterRound.rev} !== ${committedWrites}`,
        );
        if (committedWrites > 0) {
          const rawText = await readFile(file, "utf8");
          const diskNormalized = normalizeSidebarState(JSON.parse(rawText));
          assertInvariant(
            JSON.stringify(diskNormalized) === JSON.stringify(afterRound),
            roundCtx,
            "disk normalized state diverged from store.read()",
          );
          const entries = await readdir(dir);
          assertInvariant(
            entries.length === 1 && entries[0] === "sidebar.json",
            roundCtx,
            `stray files: ${entries.join(",")}`,
          );
          if (process.platform !== "win32") {
            const mode = (await stat(file)).mode & 0o777;
            assertInvariant(mode === 0o600, roundCtx, `expected 0o600 got 0o${mode.toString(8)}`);
          }
          for (const sub of subscribers) {
            if (sub.active) {
              assertInvariant(
                JSON.stringify(sub.last) === JSON.stringify(diskNormalized),
                roundCtx,
                "active subscriber drifted from disk state",
              );
            }
          }
        }
      }

      if (committedWrites > 0) {
        const staleRev = committedWrites - 1;
        const beforeStale = await readFile(file, "utf8");
        const staleResult = await store.save({
          ...(randomPayload(rng, staleRev) as { rev: number }),
          rev: staleRev,
        });
        assertInvariant(!staleResult.saved, `seed=${seed}`, "stale save unexpectedly succeeded");
        assertInvariant(
          staleResult.state.rev === committedWrites,
          `seed=${seed}`,
          `stale save returned wrong rev ${staleResult.state.rev}`,
        );
        assertInvariant(
          (await readFile(file, "utf8")) === beforeStale,
          `seed=${seed}`,
          "stale save clobbered disk",
        );
      }

      totalCommitted += committedWrites;
      for (const sub of subscribers) {
        if (sub.active) sub.unsubscribe();
      }
    }

    expect(totalCommitted).toBeGreaterThan(0);
  });

  it("refuses to clobber corrupt or non-object JSON files and leaves no stray temp files", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sidebar.json");
    const store = createSidebarStore(file);

    for (const payload of ["{ broken", "[]", "null", "42", '"text"', "true"]) {
      await writeFile(file, payload, "utf8");
      await expect(store.read(), payload).rejects.toThrow(/JSON|object|Unexpected|property/i);
      await expect(
        store.mutate(() => ({ changed: true, result: null })),
        payload,
      ).rejects.toThrow(/JSON|object|Unexpected|property/i);
      await expect(store.save({ rev: 0 }), payload).rejects.toThrow(
        /JSON|object|Unexpected|property/i,
      );
      expect(await readFile(file, "utf8"), payload).toBe(payload);
      expect(await readdir(dir), payload).toEqual(["sidebar.json"]);
    }
  });
});
