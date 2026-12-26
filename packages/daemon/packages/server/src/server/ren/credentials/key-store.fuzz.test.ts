import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { API_KEY_HARNESSES, type ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { afterEach, describe, expect, it, vi } from "vitest";
import { antigravityApiSettingsFile } from "./antigravity-settings.js";
import { createKeyStore, readStoredKey } from "./key-store.js";

const SEEDS = Array.from({ length: 8 }, (_, i) => 0xce4d_0001 + i * 7919);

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
  if (!condition) throw new Error(`Key-store fuzz invariant failed (${context}): ${detail}`);
}

function makeSecret(rng: SeededRng, index: number, short = false): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
  const prefix = short ? "k" : `sk-fuzz-${index}-`;
  const len = short ? 4 + rng.int(3) : 14 + rng.int(12);
  let body = "";
  for (let i = 0; i < len; i++) {
    body += alphabet.charAt(rng.int(alphabet.length));
  }
  return `${prefix}${body}`;
}

async function checkDirCleanAndPrivate(dir: string, ctx: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const allowed = new Set(["key", "mode"]);
  for (const entry of entries) {
    assertInvariant(allowed.has(entry), ctx, `stray file ${entry}`);
    if (process.platform !== "win32") {
      const mode = (await stat(path.join(dir, entry))).mode & 0o777;
      assertInvariant(mode === 0o600, ctx, `${entry} mode 0o${mode.toString(8)} !== 0o600`);
    }
  }
  if (process.platform !== "win32") {
    const dirMode = (await stat(dir)).mode & 0o777;
    assertInvariant(dirMode === 0o700, ctx, `dir mode 0o${dirMode.toString(8)} !== 0o700`);
  }
}

const tempDirs: string[] = [];

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ren-keystore-fuzz-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("credentials key store fuzzing", () => {
  it.each(API_KEY_HARNESSES)(
    "preserves 0o600 mode, atomic serialized mutations, and zero secret leaks for %s",
    async (harness: ApiKeyHarness) => {
      let totalOps = 0;

      for (const seed of SEEDS) {
        const rng = createRng(seed);
        const root = await makeRoot();
        const stateDir = path.join(root, "state");
        const homeDir = path.join(root, "home");
        vi.stubEnv("REN_STATE_DIR", stateDir);
        vi.stubEnv("HOME", homeDir);

        const rejectedSecrets = new Map<string, number | "network" | "timeout">();
        const allSecrets = new Set<string>();

        vi.stubGlobal(
          "fetch",
          vi.fn<typeof fetch>(async (_url, init) => {
            const headers = (init?.headers ?? {}) as Record<string, string>;
            const sentKey = headers["x-goog-api-key"] ?? headers["x-api-key"] ?? "";
            if (rng.bool(0.35)) {
              await new Promise((r) => setImmediate(r));
            }
            const failure = rejectedSecrets.get(sentKey);
            if (failure === "network") {
              throw new Error(`ECONNREFUSED while sending ${sentKey}`);
            }
            if (failure === "timeout") {
              throw new DOMException(`timeout for ${sentKey}`, "TimeoutError");
            }
            if (typeof failure === "number") {
              const payload = rng.bool(0.5)
                ? JSON.stringify({ error: { message: `Invalid key ${sentKey} (${sentKey})` } })
                : JSON.stringify({ error: `Rejected ${sentKey}` });
              return new Response(payload, { status: failure });
            }
            return new Response("{}");
          }),
        );

        const store = createKeyStore(harness);
        let seq = 0;
        const expected: { key: string | null; mode: "key" | "subscription" } = {
          key: null,
          mode: "subscription",
        };

        for (let round = 0; round < 10; round++) {
          const batchSize = 3 + rng.int(4);
          const tasks: Array<Promise<void>> = [];

          for (let k = 0; k < batchSize; k++) {
            totalOps += 1;
            const op = rng.int(100);
            const ctx = `${harness} seed=${seed} round=${round} op=${k}`;

            if (op < 40) {
              const short = rng.bool(0.15);
              const secret = makeSecret(rng, ++seq, short);
              allSecrets.add(secret);
              const failRoll = rng.int(10);
              if (failRoll === 0) {
                rejectedSecrets.set(secret, rng.pick([400, 401, 403, 404, 429, 500, 503]));
              } else if (failRoll === 1) {
                rejectedSecrets.set(secret, "network");
              } else if (failRoll === 2) {
                rejectedSecrets.set(secret, "timeout");
              }
              const padded = rng.bool(0.3) ? `  ${secret}\n` : secret;
              tasks.push(
                store.save(padded).then(
                  (view) => {
                    assertInvariant(
                      !rejectedSecrets.has(secret),
                      ctx,
                      "rejected key unexpectedly saved",
                    );
                    expected.key = secret;
                    const expectedHint = secret.length >= 8 ? `…${secret.slice(-4)}` : null;
                    assertInvariant(
                      view.hasKey && view.hint === expectedHint,
                      ctx,
                      `save returned stale view: ${JSON.stringify(view)}`,
                    );
                    const serialized = JSON.stringify(view);
                    for (const known of allSecrets) {
                      if (known.length >= 8) {
                        assertInvariant(!serialized.includes(known), ctx, "view leaked secret");
                      }
                    }
                  },
                  (err) => {
                    const msg = err instanceof Error ? err.message : String(err);
                    const inspected = inspect(err, { depth: 4 });
                    assertInvariant(!msg.includes(secret), ctx, `error leaked secret: ${msg}`);
                    assertInvariant(
                      !inspected.includes(secret),
                      ctx,
                      `inspected error leaked secret: ${inspected}`,
                    );
                    for (const known of allSecrets) {
                      if (known.length >= 8) {
                        assertInvariant(!msg.includes(known), ctx, "error leaked prior secret");
                        assertInvariant(
                          !inspected.includes(known),
                          ctx,
                          "inspected error leaked prior secret",
                        );
                      }
                    }
                  },
                ),
              );
            } else if (op < 60) {
              const targetMode = rng.pick(["key", "subscription"] as const);
              tasks.push(
                store.setMode(targetMode).then(
                  (res) => {
                    expected.mode = targetMode;
                    assertInvariant(
                      res.mode === targetMode && (res.mode !== "key" || res.hasKey),
                      ctx,
                      `inconsistent setMode result: ${JSON.stringify(res)}`,
                    );
                  },
                  (err) => {
                    const msg = err instanceof Error ? err.message : String(err);
                    assertInvariant(
                      msg === "Save an API key first.",
                      ctx,
                      `unexpected setMode error: ${msg}`,
                    );
                  },
                ),
              );
            } else if (op < 75) {
              tasks.push(
                store.remove().then((res) => {
                  expected.key = null;
                  expected.mode = "subscription";
                  assertInvariant(
                    !res.hasKey &&
                      res.mode === "subscription" &&
                      res.hint === null &&
                      res.keySince === null,
                    ctx,
                    `remove returned inconsistent view: ${JSON.stringify(res)}`,
                  );
                }),
              );
            } else {
              tasks.push(
                Promise.all([store.view(), readStoredKey(harness)]).then(([view]) => {
                  const serialized = JSON.stringify(view);
                  for (const known of allSecrets) {
                    if (known.length >= 8) {
                      assertInvariant(!serialized.includes(known), ctx, "view leaked secret");
                    }
                  }
                }),
              );
            }
          }

          await Promise.all(tasks);
          const roundCtx = `${harness} seed=${seed} round=${round}`;
          const disk = await readStoredKey(harness);
          assertInvariant(
            disk.key === expected.key && disk.mode === expected.mode,
            roundCtx,
            `disk state ${JSON.stringify(disk)} !== expected ${JSON.stringify(expected)}`,
          );
          const currentView = await store.view();
          const expectedHint =
            expected.key && expected.key.length >= 8 ? `…${expected.key.slice(-4)}` : null;
          assertInvariant(
            currentView.hasKey === (expected.key !== null) &&
              currentView.mode === expected.mode &&
              currentView.hint === expectedHint,
            roundCtx,
            `view ${JSON.stringify(currentView)} diverged from disk state`,
          );
          await checkDirCleanAndPrivate(path.join(stateDir, harness), roundCtx);
        }

        const finalSecret = makeSecret(rng, ++seq);
        await store.save(finalSecret);
        const modeOn = await store.setMode("key");
        expect(modeOn.mode).toBe("key");
        expect(modeOn.hasKey).toBe(true);
        expect(await readStoredKey(harness)).toEqual({ key: finalSecret, mode: "key" });

        const removed = await store.remove();
        expect(removed).toEqual({
          hasKey: false,
          hint: null,
          mode: "subscription",
          keySince: null,
          changed: true,
        });
        expect(await readStoredKey(harness)).toEqual({ key: null, mode: "subscription" });
        await checkDirCleanAndPrivate(path.join(stateDir, harness), `${harness} seed=${seed}`);

        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }

      expect(totalOps).toBeGreaterThan(0);
    },
  );

  it("handles corrupt or non-object JSON settings and invalid key/mode files without leaking secrets or temp files", async () => {
    const root = await makeRoot();
    const stateDir = path.join(root, "state");
    const homeDir = path.join(root, "home");
    vi.stubEnv("REN_STATE_DIR", stateDir);
    vi.stubEnv("HOME", homeDir);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response("{}")),
    );

    const settingsFile = antigravityApiSettingsFile(homeDir);
    await mkdir(path.dirname(settingsFile), { recursive: true });
    const store = createKeyStore("antigravity");

    for (const corrupt of ["{ broken", "[]", "null", "123", '"hello"', "true", "[1,2]"]) {
      const secret = "AIzaSySecretKeyForCorruptSettings1234";
      await writeFile(settingsFile, corrupt, "utf8");
      let message = "";
      try {
        await store.save(secret);
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message, corrupt).toContain("Couldn't update");
      expect(message, corrupt).not.toContain(secret);
      expect(await readFile(settingsFile, "utf8"), corrupt).toBe(corrupt);
      expect(await readdir(path.dirname(settingsFile)), corrupt).toEqual(["settings.json"]);
      expect(await store.view(), corrupt).toMatchObject({ hasKey: false, mode: "subscription" });
    }

    await writeFile(settingsFile, JSON.stringify({ theme: "dark" }), "utf8");
    await mkdir(path.join(stateDir, "antigravity"), { recursive: true });
    await writeFile(path.join(stateDir, "antigravity", "mode"), "{not-a-mode}\n", { mode: 0o644 });
    expect(await readStoredKey("antigravity")).toEqual({ key: null, mode: "subscription" });

    const validKey = "AIzaSyValidKeyAfterRecovery1234";
    await writeFile(path.join(stateDir, "antigravity", "key"), "old-loose-key-0000\n", {
      mode: 0o644,
    });
    const saved = await store.save(validKey);
    expect(saved).toMatchObject({ hasKey: true, hint: "…1234", mode: "subscription" });
    const enabled = await store.setMode("key");
    expect(enabled).toMatchObject({ hasKey: true, hint: "…1234", mode: "key", changed: true });
    await checkDirCleanAndPrivate(path.join(stateDir, "antigravity"), "after recovery");
  });
});
