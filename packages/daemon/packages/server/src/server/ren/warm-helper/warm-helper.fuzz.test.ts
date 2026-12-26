import { isDeepStrictEqual } from "node:util";
import { asRecord } from "@ren/protocol/ren/records";
import { describe, expect, it } from "vitest";
import { readJsonReply } from "./json-helper.js";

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
