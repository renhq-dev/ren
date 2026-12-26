import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  PromptPredictionEntry,
  PromptPredictions,
  PromptPredictionsEvent,
} from "@ren/protocol/ren/prompt-predictions";
import { afterEach, describe, expect, it } from "vitest";
import {
  createHabitPair,
  type HabitPair,
  MAX_HABIT_EXAMPLES,
  MAX_HABIT_PAIRS,
  MAX_SAME_THREAD_HABITS,
  normalizeComparable,
  readHabits,
  recordHabit,
  selectHabitExamples,
} from "./habits.js";
import { createPredictionStore, MAX_THREADS } from "./store.js";

const MAX_SAME_REPLY = 2;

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
  if (!condition) throw new Error(`Predictions fuzz invariant failed (${context}): ${detail}`);
}

function mutateCase(rng: SeededRng, value: string): string {
  let out = "";
  for (const ch of value) out += rng.bool(0.45) ? ch.toUpperCase() : ch.toLowerCase();
  return out;
}

function randomAlphaNum(rng: SeededRng, len: number): string {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
  let out = "";
  for (let i = 0; i < len; i++) out += chars.charAt(rng.int(chars.length));
  return out;
}

function randomAdversarialSecretOrEnvelope(rng: SeededRng, allowMultiline: boolean): string {
  const kind = rng.int(12);
  const body = randomAlphaNum(rng, 10 + rng.int(10));
  switch (kind) {
    case 0:
      return `${mutateCase(rng, "AIza")}Sy${body}`;
    case 1:
      return `${mutateCase(rng, "sk-")}${body}`;
    case 2:
      return `${mutateCase(rng, rng.pick(["ghp_", "gho_", "ghs_", "ghu_", "ghr_"]))}${body}`;
    case 3:
      return `${mutateCase(rng, "github_pat_")}${body}`;
    case 4:
      return `${mutateCase(rng, rng.pick(["xoxb-", "xoxp-"]))}${body}`;
    case 5:
      return `${mutateCase(rng, "AKIA")}${body.toUpperCase().slice(0, 16)}`;
    case 6:
      return `${mutateCase(rng, "eyJ")}${body}.${randomAlphaNum(rng, 8)}`;
    case 7: {
      const ws = rng.pick([" ", "  ", "\t"]);
      return `${mutateCase(rng, "Bearer")}${ws}${body}`;
    }
    case 8: {
      const prefix = rng.pick(["", "DB_", "OPENAI_", "AUTH_", "APP_"]);
      const key = mutateCase(
        rng,
        rng.pick(["password", "passwd", "secret", "token", "api_key", "api-key", "apikey"]),
      );
      const [openWrap, closeWrap] = rng.pick([
        ["", ""],
        ['"', '"'],
        ["'", "'"],
        ["`", "`"],
        ["**", "**"],
        ["__", "__"],
        ["“", "”"],
        ["[", "]"],
      ] as const);
      const sep = rng.pick(["=", ":", " = ", ": "]);
      const valQuote =
        openWrap === '"' || openWrap === "'" ? openWrap : openWrap === "“" ? "“" : "";
      const valClose = valQuote === "“" ? "”" : valQuote;
      return `${openWrap}${prefix}${key}${closeWrap}${sep}${valQuote}${body}${valClose}`;
    }
    case 9: {
      const sep = allowMultiline ? rng.pick([" ", "\t", "\n"]) : rng.pick([" ", "\t"]);
      return `${mutateCase(rng, "-----BEGIN")}${sep}${rng.pick(["PRIVATE KEY-----", "RSA PRIVATE KEY-----", "OPENSSH PRIVATE KEY-----"])}`;
    }
    case 10:
      return `<${mutateCase(rng, "ren-message")} kind="agent-message" id="m1"/>`;
    default:
      return `<${mutateCase(rng, "ren-message")}>ping</ren-message>`;
  }
}

function wrapPayload(rng: SeededRng, payload: string): string {
  const wrappers = [
    ["", ""],
    ["use ", " please"],
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
    ["key:", "!"],
    ["_", "_"],
    ["prefix: ", ", done."],
  ] as const;
  const [before, after] = rng.pick(wrappers);
  return `${before}${payload}${after}`;
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ren-predictions-fuzz-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("prompt predictions habits and store fuzzing", () => {
  it("never persists adversarial secrets or ren-message envelopes across 320 seeded mutations", async () => {
    const seed = 0xfa17_0436;
    const rng = createRng(seed);
    const dir = await makeTempDir();
    const habitsFile = join(dir, "habits.json");
    const thread = { id: "t-sec", cwd: "/repo" };

    for (let i = 0; i < 320; i++) {
      const inAssistant = rng.bool(0.5);
      const payload = randomAdversarialSecretOrEnvelope(rng, inAssistant);
      const wrapped = wrapPayload(rng, payload);
      const userText = inAssistant ? "ship it" : wrapped;
      const assistantText = inAssistant
        ? `${rng.bool(0.4) ? "Context:\n" : ""}${wrapped}\nProceed?`
        : "Should I proceed?";
      const ctx = `[habits-secret-fuzz seed=${seed} case=${i} inAssistant=${inAssistant}] ${wrapped}`;
      const pair = createHabitPair(thread, {
        assistantText,
        userText,
        userSeqEnd: i + 1,
      });
      expect(pair, ctx).toBeNull();
      if (pair) {
        await recordHabit(habitsFile, pair);
      }
    }

    const benign = createHabitPair(thread, {
      assistantText: "Ready to ship?",
      userText: "ship it",
      userSeqEnd: 999,
    });
    expect(benign).not.toBeNull();
    if (benign) await recordHabit(habitsFile, benign);

    const persisted = await readHabits(habitsFile);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.userReply).toBe("ship it");
    expect(await readdir(dir)).toEqual(["habits.json"]);
  });

  it("pins regressions for quoted credentials, underscore-prefixed env secrets, multiline PEM headers, and assistant ren-message envelopes", () => {
    const thread = { id: "t-reg", cwd: "/repo" };
    for (const text of [
      '{"token":"demoValue123"}',
      '{"DB_PASSWORD":"demoValue456"}',
      "{'api_key': 'secret123'}",
      "`password` = hunter2",
      "**Token**: demoValue123",
      "“api_key”: “demoValue789”",
      "__DB_PASSWORD__ = hunter2",
      "DB_PASSWORD=hunter2",
      "OPENAI_API_KEY=plainvalue123",
      "AUTH_TOKEN: mytoken123",
      "JWT_SECRET=topsecret",
      "auth_Bearer mytoken123",
      "-----BEGIN\tPRIVATE KEY-----",
    ]) {
      expect(
        createHabitPair(thread, { assistantText: "Next?", userText: text, userSeqEnd: 1 }),
        text,
      ).toBeNull();
      expect(
        createHabitPair(thread, {
          assistantText: `Output: ${text}\nContinue?`,
          userText: "yes",
          userSeqEnd: 1,
        }),
        `assistant:${text}`,
      ).toBeNull();
    }

    expect(
      createHabitPair(thread, {
        assistantText: "Key:\n-----BEGIN\nPRIVATE KEY-----\nUse this?",
        userText: "yes",
        userSeqEnd: 2,
      }),
    ).toBeNull();

    expect(
      createHabitPair(thread, {
        assistantText: 'Saw <ren-message kind="agent-message"/> from captain. Continue?',
        userText: "yes",
        userSeqEnd: 3,
      }),
    ).toBeNull();
  });

  it("enforces MAX_HABIT_EXAMPLES, MAX_SAME_THREAD_HABITS, MAX_SAME_REPLY, and tier priority across 200 seeded pools", () => {
    const seed = 0x5e1e_0436;
    const rng = createRng(seed);
    const replyPool = [
      "a",
      "A.",
      "`a`",
      "ship it",
      "SHIP IT!",
      "1a, 2b",
      "yeet",
      "yes",
      "fix tests",
      "run lint",
      "b",
      "hold",
    ];
    const threadIds = ["t0", "t1", "t2", "t3", "t4", "t5"];
    const cwds = ["/repo-a", "/repo-b", "/repo-c"];

    for (let run = 0; run < 200; run++) {
      const target = { id: rng.pick(threadIds), cwd: rng.pick(cwds) };
      const count = rng.int(MAX_HABIT_PAIRS + 15);
      const pairs: HabitPair[] = Array.from({ length: count }, (_, idx) => ({
        id: `p:${idx}`,
        threadId: rng.pick(threadIds),
        cwd: rng.pick(cwds),
        assistantEnding: `Prompt ${idx}?`,
        userReply: rng.pick(replyPool),
        recordedAt: new Date(Date.UTC(2026, 11, 20, 0, 0, idx)).toISOString(),
      }));

      const selected = selectHabitExamples(pairs, target);
      const ctx = `[select-fuzz seed=${seed} run=${run} count=${count}]`;

      expect(selected.length, ctx).toBeLessThanOrEqual(MAX_HABIT_EXAMPLES);

      let sameThreadCount = 0;
      const replyCounts = new Map<string, number>();
      let prevTier = -1;

      for (const item of selected) {
        const tier = item.threadId === target.id ? 0 : item.cwd === target.cwd ? 1 : 2;
        expect(tier, `${ctx} tier regression`).toBeGreaterThanOrEqual(prevTier);
        prevTier = tier;

        if (item.threadId === target.id) sameThreadCount += 1;
        const key = normalizeComparable(item.userReply) || item.userReply;
        const nextCount = (replyCounts.get(key) ?? 0) + 1;
        replyCounts.set(key, nextCount);
        expect(nextCount, `${ctx} duplicate reply ${key}`).toBeLessThanOrEqual(MAX_SAME_REPLY);
      }

      expect(sameThreadCount, ctx).toBeLessThanOrEqual(MAX_SAME_THREAD_HABITS);
    }
  });

  it("bounds createPredictionStore to MAX_THREADS and reconstructs exact persisted snapshots from emitted diffs", async () => {
    const seed = 0x92ed_0436;
    const rng = createRng(seed);
    const dir = await makeTempDir();
    const file = join(dir, "prompt-predictions.json");
    const store = createPredictionStore(file);

    interface Subscriber {
      active: boolean;
      reconstructed: PromptPredictions;
      unsubscribe: () => void;
    }

    const subscribers: Subscriber[] = [];
    const applyEvent = (state: PromptPredictions, event: PromptPredictionsEvent): void => {
      if (event.type === "snapshot") {
        for (const key of Object.keys(state)) delete state[key];
        for (const [id, entry] of Object.entries(event.entries)) {
          Object.defineProperty(state, id, {
            value: structuredClone(entry),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return;
      }
      for (const [id, entry] of Object.entries(event.changes)) {
        if (entry === null) {
          delete state[id];
        } else {
          Object.defineProperty(state, id, {
            value: structuredClone(entry),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
    };

    const addSubscriber = async () => {
      const sub: Subscriber = {
        active: true,
        reconstructed: {},
        unsubscribe: () => undefined,
      };
      const unsubscribe = await store.subscribe((event) => {
        expect(sub.active, "unsubscribed listener called").toBe(true);
        applyEvent(sub.reconstructed, event);
      });
      sub.unsubscribe = () => {
        sub.active = false;
        unsubscribe();
      };
      subscribers.push(sub);
    };

    await addSubscriber();

    const prototypeThreadIds = ["__proto__", "toString", "constructor", "valueOf"];
    const baseTime = Date.UTC(2026, 11, 20, 0, 0, 0);

    for (let step = 0; step < MAX_THREADS + 25; step++) {
      const batchSize = 1 + rng.int(3);
      const writes: Array<Promise<void>> = [];

      for (let b = 0; b < batchSize; b++) {
        const idRoll = rng.int(100);
        const threadId =
          idRoll < 4
            ? rng.pick(prototypeThreadIds)
            : idRoll < 75
              ? `t-${step}-${b}`
              : `t-${rng.int(Math.max(1, step))}-0`;
        const tsOffset = rng.bool(0.12) ? -rng.int(500_000) : step * 1_000 + b * 10 + rng.int(100);
        const updatedAt = rng.bool(0.04)
          ? "not-a-date"
          : new Date(baseTime + tsOffset).toISOString();
        const entry: PromptPredictionEntry = {
          turnKey: `e:${step}:${b}`,
          predictions: rng.bool(0.7) ? [`reply ${step}-${b}`] : [],
          updatedAt,
        };
        writes.push(store.write(threadId, entry));
      }

      if (step % 25 === 0) {
        writes.push(addSubscriber());
      } else if (step % 37 === 0) {
        const active = subscribers.filter((s) => s.active);
        if (active.length > 1) rng.pick(active).unsubscribe();
      }

      await Promise.all(writes);

      if (step % 20 === 0 || step === MAX_THREADS + 24) {
        const persisted = JSON.parse(await readFile(file, "utf8")) as PromptPredictions;
        const count = Object.keys(persisted).length;
        const ctx = `seed=${seed} step=${step}`;
        assertInvariant(count <= MAX_THREADS, ctx, `exceeded MAX_THREADS (${count})`);
        for (const sub of subscribers) {
          if (sub.active) {
            assertInvariant(
              isDeepStrictEqual(sub.reconstructed, persisted),
              ctx,
              "subscriber diff drift",
            );
          }
        }
      }
    }

    const finalPersisted = JSON.parse(await readFile(file, "utf8")) as PromptPredictions;
    expect(Object.keys(finalPersisted)).toHaveLength(MAX_THREADS);
    expect(await readdir(dir)).toEqual(["prompt-predictions.json"]);
    if (process.platform !== "win32") {
      const mode = (await stat(file)).mode & 0o777;
      assertInvariant(mode === 0o600, `seed=${seed}`, `expected 0o600 got 0o${mode.toString(8)}`);
    }
    for (const sub of subscribers) {
      if (sub.active) sub.unsubscribe();
    }
  });

  it("evicts invalid timestamps first and emits enumerable deletion diffs for __proto__ and Object.prototype keys", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "prompt-predictions.json");
    const store = createPredictionStore(file);
    const events: PromptPredictionsEvent[] = [];
    const reconstructed: PromptPredictions = {};
    const unsubscribe = await store.subscribe((event) => {
      events.push(event);
      if (event.type === "snapshot") {
        for (const key of Object.keys(reconstructed)) delete reconstructed[key];
        for (const [id, entry] of Object.entries(event.entries)) {
          Object.defineProperty(reconstructed, id, {
            value: structuredClone(entry),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return;
      }
      for (const [id, entry] of Object.entries(event.changes)) {
        if (entry === null) {
          delete reconstructed[id];
        } else {
          Object.defineProperty(reconstructed, id, {
            value: structuredClone(entry),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
    });

    const baseTime = Date.UTC(2026, 11, 20, 0, 0, 0);
    await store.write("__proto__", {
      turnKey: "e:proto",
      predictions: ["a"],
      updatedAt: new Date(baseTime).toISOString(),
    });
    await store.write("toString", {
      turnKey: "e:tostring",
      predictions: ["b"],
      updatedAt: new Date(baseTime + 1_000).toISOString(),
    });
    for (let i = 0; i < 3; i++) {
      await store.write(`bad-date-${i}`, {
        turnKey: `e:bad:${i}`,
        predictions: ["bad"],
        updatedAt: "not-a-date",
      });
    }
    for (let i = 0; i < MAX_THREADS; i++) {
      await store.write(`valid-${i}`, {
        turnKey: `e:valid:${i}`,
        predictions: [`p-${i}`],
        updatedAt: new Date(baseTime + 10_000 + i * 1_000).toISOString(),
      });
    }

    const persisted = JSON.parse(await readFile(file, "utf8")) as PromptPredictions;
    expect(Object.keys(persisted)).toHaveLength(MAX_THREADS);
    expect(Object.hasOwn(persisted, "__proto__")).toBe(false);
    expect(Object.hasOwn(persisted, "toString")).toBe(false);
    expect(Object.keys(persisted).filter((k) => k.startsWith("bad-date-"))).toEqual([]);
    expect(isDeepStrictEqual(reconstructed, persisted)).toBe(true);
    expect(
      events.some(
        (ev) =>
          ev.type === "update" &&
          Object.entries(ev.changes).some(([key, value]) => key === "__proto__" && value === null),
      ),
    ).toBe(true);
    unsubscribe();
  });
});
