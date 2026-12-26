import { isDeepStrictEqual } from "node:util";
import type { RenApi } from "@ren/client";
import { asRecord } from "@ren/protocol/ren/records";
import { describe, expect, it, vi } from "vitest";
import {
  describeCandidate,
  type HelperCandidate,
  readJsonReply,
  runJsonHelperWithFallback,
} from "./json-helper.js";
import {
  createLimitSkips,
  isBillingAuthError,
  isUsageLimitError,
  LIMIT_COOLDOWN_MS,
  limitKey,
  skipReasonForError,
  skipReasonForIdleOutput,
} from "./limits.js";
import { createWarmHelper } from "./warm-helper.js";

interface SeededRng {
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
  return { next, int, bool, pick };
}

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) throw new Error(`Warm helper fuzz invariant failed (${context}): ${detail}`);
}

function randomNoise(rng: SeededRng, maxLen: number): string {
  const alphabet = [
    "a",
    "b",
    " ",
    "\n",
    "\r",
    "\t",
    "{",
    "}",
    "[",
    "]",
    '"',
    "\\",
    "`",
    ":",
    ",",
    "\x00",
    "\x07",
    "\x1b",
    "\x7f",
    "🚀",
  ];
  const len = rng.int(maxLen + 1);
  let out = "";
  for (let i = 0; i < len; i++) out += rng.pick(alphabet);
  return out;
}

function readTitleField(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;
  return typeof record.title === "string" ? record.title : null;
}

describe("readJsonReply adversarial fuzzing", () => {
  it("never throws, never pollutes Object.prototype, and extracts embedded JSON across 450 seeded outputs", () => {
    const rng = createRng(0x4a53_4f4e);
    const baselineProtoKeys = Object.getOwnPropertyNames(Object.prototype);
    let extracted = 0;
    let rejected = 0;

    const hugeCases: Array<[string, string | null]> = [
      ["{".repeat(120_000), null],
      ["}".repeat(120_000), null],
      ['{"a":'.repeat(25_000), null],
      [`${"x".repeat(80_000)}{"title":"tail-ok"}${"}".repeat(100)}`, "tail-ok"],
      [
        `\`\`\`json\n${"{".repeat(40_000)}\n\`\`\`\n{"title":"after-huge-fence"}`,
        "after-huge-fence",
      ],
      [`${"[".repeat(5_000)}${"]".repeat(5_000)}`, null],
    ];
    for (const [huge, expected] of hugeCases) {
      expect(readJsonReply(huge, readTitleField)).toBe(expected);
    }

    for (let i = 0; i < 450; i++) {
      const mode = rng.int(10);
      const token = `ok-${i}-${rng.pick([
        "plain",
        'with "quote" and } brace',
        "backticks ``` inside",
        "slash \\\\ end",
        "emoji 🚀",
      ])}`;
      const payload = JSON.stringify({ title: token });
      let raw: string | null | undefined;
      let expectValid = false;

      switch (mode) {
        case 0:
          raw = `\`\`\`json\n${payload}\n\`\`\``;
          expectValid = true;
          break;
        case 1:
          raw = `\`\`\`text\nnot {json}\n\`\`\`\n\`\`\`JSON\n${payload}\n\`\`\`\ntrailing } prose`;
          expectValid = true;
          break;
        case 2:
          raw = `{"meta":"ignored","n":${i}} some {prose} ${payload} trailing }`;
          expectValid = true;
          break;
        case 3:
          raw = `User wrote "unclosed quote and {brace.\n${payload}\nDone }`;
          expectValid = true;
          break;
        case 4:
          raw = `{"__proto__":{"polluted":true,"title":"pwned"},"constructor":{"prototype":{"polluted":true}},"title":${JSON.stringify(token)}}`;
          expectValid = true;
          break;
        case 5:
          raw = `{"__proto__":{"polluted":true,"title":"pwned"},"constructor":"bad","prototype":"bad"}`;
          expectValid = false;
          break;
        case 6:
          raw = `${randomNoise(rng, 40)}${payload.slice(0, Math.max(1, rng.int(payload.length)))}${randomNoise(rng, 20)}`;
          expectValid = false;
          break;
        case 7:
          raw = `\`\`\`\n\`\`\`json\n${payload}\n\`\`\`\n\`\`\``;
          expectValid = true;
          break;
        case 8:
          raw = rng.bool(0.2)
            ? undefined
            : rng.pick([null, "", "   \n\t  ", "null", "[]", "123", '"just a string"']);
          expectValid = false;
          break;
        default:
          raw = randomNoise(rng, 96);
          expectValid = false;
          break;
      }

      const result = readJsonReply(raw, readTitleField);
      const ctx = `case=${i} mode=${mode}`;
      if (expectValid) {
        assertInvariant(
          result === token,
          ctx,
          `expected ${JSON.stringify(token)}, got ${JSON.stringify(result)}`,
        );
        extracted += 1;
      } else {
        assertInvariant(
          result === null || typeof result === "string",
          ctx,
          `unexpected result ${String(result)}`,
        );
        if (result === null) rejected += 1;
      }

      assertInvariant(
        !Object.prototype.hasOwnProperty.call(Object.prototype, "polluted"),
        ctx,
        "Object.prototype polluted",
      );
      assertInvariant(
        isDeepStrictEqual(Object.getOwnPropertyNames(Object.prototype), baselineProtoKeys),
        ctx,
        "Object.prototype keys mutated",
      );
    }

    expect(extracted).toBeGreaterThan(150);
    expect(rejected).toBeGreaterThan(100);
  });

  it("pins regressions for multiple objects, stray prose braces, unclosed quotes, backticks in strings, and __proto__ stripping", () => {
    expect(readJsonReply('Note {draft} -> {"title": "sidebar eta"}', readTitleField)).toBe(
      "sidebar eta",
    );
    expect(readJsonReply('{"other": 1}\n{"title": "sidebar eta"}', readTitleField)).toBe(
      "sidebar eta",
    );
    expect(readJsonReply('{"title": "a}b"} trailing }', readTitleField)).toBe("a}b");
    expect(
      readJsonReply('Prose with "unclosed quote\n{"title": "recovered"}', readTitleField),
    ).toBe("recovered");
    expect(readJsonReply('```json\n{"title": "fix ``` fence"}\n```', readTitleField)).toBe(
      "fix ``` fence",
    );
    expect(
      readJsonReply('```text\n{bad}\n```\n```json\n{"title": "second fence"}\n```', readTitleField),
    ).toBe("second fence");

    expect(readJsonReply('{"metadata":{"title":"draft"}} {"title":"final"}', readTitleField)).toBe(
      "final",
    );
    expect(
      readJsonReply(
        '```json\n{"metadata":{"title":"draft"}}\n```\n{"title":"final"}',
        readTitleField,
      ),
    ).toBe("final");
    expect(readJsonReply('{"__proto__":{"title":"draft"}}', readTitleField)).toBeNull();
    expect(
      readJsonReply('```json\n{"__proto__":{"title":"draft"}}\n```', readTitleField),
    ).toBeNull();
    expect(
      readJsonReply('```json\n[{"title":"draft"}]\n```\n{"title":"final"}', readTitleField),
    ).toBe("final");
    expect(readJsonReply('[{"title":"draft"}] {"title":"final"}', readTitleField)).toBe("final");
    const deepSibling = `${"[".repeat(5_000)}${"]".repeat(5_000)}`;
    expect(
      readJsonReply(`{"__proto__":{"title":"draft"},"d":${deepSibling}}`, readTitleField),
    ).toBeNull();
    expect(
      readJsonReply(
        `{"__proto__":{"title":"draft"},"d":${deepSibling}} {"title":"final"}`,
        readTitleField,
      ),
    ).toBe("final");
    expect(readJsonReply('{"broken": foo {"title":"recovered"}}', readTitleField)).toBe(
      "recovered",
    );

    let captured: unknown = null;
    readJsonReply('{"__proto__":{"polluted":true},"title":"safe"}', (value) => {
      captured = value;
      return readTitleField(value);
    });
    expect(asRecord(captured)).not.toBeNull();
    expect(Object.hasOwn(captured as object, "__proto__")).toBe(false);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

describe("limits and runJsonHelperWithFallback adversarial fuzzing", () => {
  it("fuzzes limit classifiers and createLimitSkips across clock advances, backwards jumps, non-finite timestamps, and repeated keys", () => {
    const rng = createRng(0x4c49_4d49);
    const usageSamples = [
      "You've hit your weekly limit · resets Dec 20",
      "Claude AI usage limit reached|1797770400",
      "5-hour limit reached · resets 3pm",
      "429 RESOURCE_EXHAUSTED",
      "QUOTA_EXHAUSTED on backend",
      "You have exhausted your quota for today",
    ];
    const billingSamples = [
      "Claude Code can't use your Claude subscription",
      "Your plan has ended",
      "Your credit balance is too low",
      "Not logged in · Please run /login",
      "Invalid API key provided",
      "401 Unauthorized",
      "402 Payment Required",
      '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
    ];
    const benignSamples = [
      "",
      "Turn timed out",
      "500 Internal Server Error",
      '{"title":"fix not logged in banner"',
      '{"predictions":["handle RESOURCE_EXHAUSTED"]',
      `[${"error ".repeat(500)}unterminated`,
      "a".repeat(20_000),
    ];

    for (let i = 0; i < 300; i++) {
      const pickKind = rng.int(4);
      const text =
        pickKind === 0
          ? rng.pick(usageSamples)
          : pickKind === 1
            ? rng.pick(billingSamples)
            : pickKind === 2
              ? rng.pick(benignSamples)
              : randomNoise(rng, 120);

      const u = isUsageLimitError(text);
      const b = isBillingAuthError(text);
      const reason = skipReasonForError(text);
      const expectedReason = u ? "usage limit" : b ? "billing/auth error" : null;
      assertInvariant(
        reason === expectedReason,
        `classify i=${i}`,
        `expected ${String(expectedReason)}, got ${String(reason)}`,
      );

      const idleReason = skipReasonForIdleOutput(text);
      assertInvariant(
        idleReason === null || idleReason === reason,
        `idle i=${i}`,
        `idleReason ${String(idleReason)} != reason ${String(reason)}`,
      );
    }

    const skips = createLimitSkips();
    const oracle = new Map<string, { recordedAt: number; until: number; reason: string }>();
    const providers = ["claude", "codex", "antigravity", "opencode", "gemini", "__proto__"];
    let nowMs = Date.parse("2026-12-20T00:00:00.000Z");

    for (let step = 0; step < 400; step++) {
      const key = limitKey(`${rng.pick(providers)}/${rng.pick(["mini", "haiku", "flash"])}`);
      const deltaRoll = rng.int(10);
      if (deltaRoll === 0) {
        nowMs -= 1 + rng.int(LIMIT_COOLDOWN_MS * 2);
      } else if (deltaRoll === 1) {
        nowMs += LIMIT_COOLDOWN_MS;
      } else if (deltaRoll === 2) {
        nowMs += LIMIT_COOLDOWN_MS - 1;
      } else {
        nowMs += rng.int(Math.floor(LIMIT_COOLDOWN_MS / 2));
      }

      const op = rng.int(4);
      const ctx = `skips step=${step} key=${key} now=${nowMs}`;
      const pruneOracle = () => {
        for (const [k, v] of oracle) {
          if (v.until <= nowMs || nowMs < v.recordedAt) oracle.delete(k);
        }
      };
      if (op === 0) {
        const err = rng.bool(0.5) ? rng.pick(usageSamples) : rng.pick(billingSamples);
        const until = skips.record(key, err, nowMs);
        const expectedReason = skipReasonForError(err);
        assertInvariant(
          until === nowMs + LIMIT_COOLDOWN_MS,
          ctx,
          `unexpected until ${String(until)}`,
        );
        assertInvariant(expectedReason !== null, ctx, "expected non-null reason");
        if (expectedReason) {
          pruneOracle();
          oracle.set(key, {
            recordedAt: nowMs,
            until: nowMs + LIMIT_COOLDOWN_MS,
            reason: expectedReason,
          });
        }
      } else if (op === 1) {
        const reason = rng.bool(0.5) ? "usage limit" : "billing/auth error";
        const until = skips.recordReason(key, reason, nowMs);
        assertInvariant(until === nowMs + LIMIT_COOLDOWN_MS, ctx, `unexpected until ${until}`);
        pruneOracle();
        oracle.set(key, {
          recordedAt: nowMs,
          until: nowMs + LIMIT_COOLDOWN_MS,
          reason,
        });
      } else if (op === 2) {
        assertInvariant(
          skips.record(key, "Turn timed out", nowMs) === null,
          ctx,
          "non-limit recorded",
        );
      } else {
        const entry = oracle.get(key);
        const expected =
          entry && nowMs >= entry.recordedAt && nowMs < entry.until
            ? { until: entry.until, reason: entry.reason }
            : null;
        if (!expected) oracle.delete(key);
        assertInvariant(
          isDeepStrictEqual(skips.skipped(key, nowMs), expected),
          ctx,
          `skipped mismatch`,
        );
        assertInvariant(
          skips.skippedUntil(key, nowMs) === (expected?.until ?? null),
          ctx,
          `skippedUntil mismatch`,
        );
      }
    }

    for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(skips.record("claude", usageSamples[0] ?? "", badNow)).toBeNull();
      expect(skips.skipped("claude", badNow)).toBeNull();
      expect(skips.skippedUntil("claude", badNow)).toBeNull();
    }

    const repeatSkips = createLimitSkips();
    let repeatClock = 1_000_000;
    for (let i = 0; i < 2_000; i++) {
      repeatClock += 1_000;
      repeatSkips.recordReason("claude", "usage limit", repeatClock);
    }
    expect(repeatSkips.size).toBe(1);

    const stepMs = Math.floor(LIMIT_COOLDOWN_MS / 10);
    for (let i = 0; i < 200; i++) {
      repeatClock += stepMs;
      repeatSkips.recordReason(`ephemeral-${i}`, "usage limit", repeatClock);
      repeatSkips.recordReason("claude", "usage limit", repeatClock);
    }
    expect(repeatSkips.size).toBeLessThanOrEqual(11);

    repeatClock += LIMIT_COOLDOWN_MS;
    repeatSkips.recordReason("claude", "usage limit", repeatClock);
    expect(repeatSkips.size).toBe(1);
    expect(repeatSkips.skippedUntil("ephemeral-0", repeatClock)).toBeNull();
    expect(repeatSkips.skippedUntil("claude", repeatClock)).toBe(repeatClock + LIMIT_COOLDOWN_MS);
  });

  it("fuzzes runJsonHelperWithFallback across candidate chains, cooldowns, clock skews, and aborts", async () => {
    const rng = createRng(0x4641_4c4c);
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const providerPool: HelperCandidate[] = [
      { provider: "claude", model: "haiku" },
      { provider: "codex", model: "mini" },
      { provider: "antigravity", model: "hydrogen" },
      { provider: "opencode", model: "fast" },
    ];

    try {
      let totalCreated = 0;
      for (let run = 0; run < 60; run++) {
        let nowMs = Date.parse("2026-12-20T00:00:00.000Z") + run * 10_000_000;
        const deleted = new Set<string>();
        const createdIds: string[] = [];
        const helper = createWarmHelper({
          logPrefix: "[fuzz]",
          timeoutMs: 5_000,
          maxUses: 1 + rng.int(4),
          deleteThread: async (id) => {
            deleted.add(id);
          },
          now: () => nowMs,
        });

        for (let turn = 0; turn < 5; turn++) {
          const jump = rng.int(5);
          if (jump === 0) nowMs -= 60_000;
          else if (jump === 1) nowMs += LIMIT_COOLDOWN_MS;
          else nowMs += rng.int(60_000);

          const count = 1 + rng.int(providerPool.length);
          const candidates: HelperCandidate[] = [];
          for (let c = 0; c < count; c++) {
            candidates.push(rng.pick(providerPool));
          }

          const controller = new AbortController();
          const preAborted = rng.bool(0.15);
          if (preAborted) controller.abort();
          const abortAtIndex = !preAborted && rng.bool(0.25) ? rng.int(candidates.length) : -1;

          const invokedProviders: string[] = [];
          let callCounter = 0;
          const ren = {
            agents: {
              create: vi.fn(async (input: { config: { provider: string } }) => {
                const idx = callCounter;
                callCounter += 1;
                invokedProviders.push(input.config.provider);
                const id = `h-${run}-${turn}-${idx}`;
                createdIds.push(id);
                totalCreated += 1;

                if (idx === abortAtIndex) {
                  controller.abort();
                }

                const outcomeRoll = rng.int(6);
                const reply = async () => {
                  if (outcomeRoll === 0) {
                    return { status: "idle", lastMessage: `{"title":"win-${run}-${turn}"}` };
                  }
                  if (outcomeRoll === 1) {
                    return {
                      status: "error",
                      lastMessage: null,
                      error: "You've hit your weekly limit · resets tomorrow",
                    };
                  }
                  if (outcomeRoll === 2) {
                    return {
                      status: "error",
                      lastMessage: null,
                      error: "401 Unauthorized",
                    };
                  }
                  if (outcomeRoll === 3) {
                    return { status: "idle", lastMessage: "not json" };
                  }
                  if (outcomeRoll === 4) {
                    throw new Error("transient network error");
                  }
                  return { status: "idle", lastMessage: "[System Error] RESOURCE_EXHAUSTED" };
                };

                return {
                  id,
                  waitForFinish: reply,
                  run: () => reply(),
                  archive: async () => ({}),
                };
              }),
            },
          } as unknown as RenApi;

          const skippedBefore = new Set(
            candidates
              .filter((c) => helper.skippedUntil(describeCandidate(c)) !== null)
              .map((c) => limitKey(describeCandidate(c))),
          );

          const result = await runJsonHelperWithFallback(
            ren,
            helper,
            {
              candidates,
              feature: "fuzz",
              title: "fuzz helper",
              logPrefix: "[fuzz]",
              systemPrompt: "sys",
              schema: { type: "object" },
              prompt: `p-${turn}`,
              parse: (raw) => readJsonReply(raw, readTitleField),
            },
            controller.signal,
          );

          const ctx = `fallback run=${run} turn=${turn}`;
          if (preAborted) {
            assertInvariant(result === null, ctx, "pre-aborted run returned non-null");
            assertInvariant(invokedProviders.length === 0, ctx, "pre-aborted run invoked provider");
          }
          if (abortAtIndex >= 0 && invokedProviders.length > abortAtIndex) {
            assertInvariant(
              invokedProviders.length === abortAtIndex + 1,
              ctx,
              `continued past abort: ${invokedProviders.length} > ${abortAtIndex + 1}`,
            );
            assertInvariant(result === null, ctx, "aborted run returned non-null");
          }
          for (const called of invokedProviders) {
            assertInvariant(
              !skippedBefore.has(limitKey(called)),
              ctx,
              `invoked cooled-down provider ${called}`,
            );
          }
        }

        await helper.dispose();
        for (const id of createdIds) {
          assertInvariant(deleted.has(id), `dispose run=${run}`, `leaked helper ${id}`);
        }
      }
      expect(totalCreated).toBeGreaterThan(50);
    } finally {
      consoleErr.mockRestore();
      consoleLog.mockRestore();
    }
  });
});
