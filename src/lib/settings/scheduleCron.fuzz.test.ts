import { describe, expect, it } from "vitest";
import { validateCronExpression as validateProtocolCronExpression } from "@ren/protocol/schedule/cron-expression";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  applyCadencePreset,
  describeCadence,
  describeCronPreview,
  detectCadencePreset,
  foreignTimeZone,
  isValidTimeZone,
  normalizeCronExpression,
  parseCronCadence,
  validateCronExpression,
  type CadencePreset,
} from "./scheduleCron";

const CRON_SEEDS = Array.from({ length: 30 }, (_, i) => 0x2c01_0001 + i * 7919);
const TZ_SEEDS = Array.from({ length: 15 }, (_, i) => 0x4a77_0001 + i * 6271);

const FIELD_BOUNDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 6 },
] as const;

const WHITESPACE_TOKENS = [" ", "  ", "\t", "\n", "\r\n", "\u00a0", "\u2003", " \t "] as const;

const ADVERSARIAL_TOKENS = [
  "*",
  "*/0",
  "*/1",
  "*/2",
  "*/5",
  "*/15",
  "*/60",
  "*/99999999999999999999",
  `*/${"9".repeat(320)}`,
  "0-59/0",
  "0-59/1",
  "0-59/05",
  "0-59/60",
  "5/2",
  "0/15",
  "*/2/3",
  "5-2",
  "17-9",
  "0",
  "1",
  "6",
  "7",
  "12",
  "13",
  "23",
  "24",
  "29",
  "30",
  "31",
  "32",
  "59",
  "60",
  "-1",
  "0-7",
  "1-32",
  "0-31",
  "0-12",
  "1-13",
  "0-24",
  "0-60",
  "1-2-3",
  "00",
  "09",
  "99999999999999999999",
  "9007199254740992",
  "9007199254740993",
  "MON",
  "mon-fri",
  "JAN",
  "sun",
  "@daily",
  "@hourly",
  "?",
  "L",
  "1W",
  "1#2",
  "*,1",
  "1,*",
  ",",
  "1,,2",
  "1,",
  ",1",
  "",
  "\0",
  "\x1b[31m0",
  "😀",
  "日本語",
] as const;

const VALID_TIME_ZONES = [
  "UTC",
  "Etc/UTC",
  "GMT",
  "America/New_York",
  "Europe/Madrid",
  "Asia/Tokyo",
  "Asia/Kolkata",
  "Asia/Calcutta",
  "Pacific/Kiritimati",
  "Etc/GMT+12",
] as const;

const INVALID_TIME_ZONES = [
  "",
  " ",
  "  UTC  ",
  "UTC+99",
  "UTC+05:00",
  "+00:00",
  "+05:00",
  "-03:30",
  "+24:00",
  "-25:00",
  "../etc/UTC",
  "America/../UTC",
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "Not/A_Real_Zone",
  "Europe/Madrid\0",
  "UTC\n",
  "America/New_York ",
  "Mars/Olympus_Mons",
  "😀/Zone",
  "a".repeat(2048),
] as const;

const PRESETS: readonly CadencePreset[] = ["hourly", "daily", "weekdays", "custom"];

const PREVIEW_CONTEXT = {
  timeZone: "Europe/Madrid",
  locale: "en-GB",
};

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`scheduleCron fuzz invariant failed (${context}): ${detail}`);
  }
}

function isRealCalendarDate(month: number, day: number): boolean {
  const date = new Date(Date.UTC(2024, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function randomValidField(rng: SeededPrng, min: number, max: number): string {
  const roll = rng.int(100);
  if (roll < 25) return "*";
  if (roll < 42) {
    const step = 1 + rng.int(max - min + 5);
    return `*/${step}`;
  }
  if (roll < 62) {
    const value = min + rng.int(max - min + 1);
    return rng.bool(0.15) ? String(value).padStart(2, "0") : String(value);
  }
  if (roll < 82) {
    const a = min + rng.int(max - min + 1);
    const b = a + rng.int(max - a + 1);
    if (rng.bool(0.4)) {
      const step = 1 + rng.int(Math.max(1, b - a + 3));
      return `${a}-${b}/${step}`;
    }
    return `${a}-${b}`;
  }
  const count = 1 + rng.int(4);
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    const a = min + rng.int(max - min + 1);
    if (rng.bool(0.3)) {
      const b = a + rng.int(max - a + 1);
      parts.push(`${a}-${b}`);
    } else {
      parts.push(String(a));
    }
  }
  return parts.join(",");
}

function randomMalformedField(rng: SeededPrng, min: number, max: number): string {
  const roll = rng.int(100);
  if (roll < 55) return rng.pick(ADVERSARIAL_TOKENS);
  if (roll < 70) {
    const a = min + rng.int(max - min + 1);
    const b = Math.max(0, a - 1 - rng.int(5));
    return `${a}-${b}`;
  }
  if (roll < 82) {
    const over = max + 1 + rng.int(40);
    return rng.bool(0.5) ? String(over) : `${min}-${over}`;
  }
  if (roll < 92) {
    const v = min + rng.int(max - min + 1);
    const step = rng.pick(["0", "00", "-1", "99999999999999999999", "abc", ""]);
    return rng.bool(0.5) ? `*/${step}` : `${v}/${step}`;
  }
  return `${randomValidField(rng, min, max)},${rng.pick(ADVERSARIAL_TOKENS)}`;
}

function randomExpression(rng: SeededPrng): string {
  const mode = rng.int(100);
  const sep = () => (rng.bool(0.75) ? " " : rng.pick(WHITESPACE_TOKENS));
  const pad = (s: string) =>
    rng.bool(0.25) ? `${rng.pick(WHITESPACE_TOKENS)}${s}${rng.pick(WHITESPACE_TOKENS)}` : s;

  if (mode < 20) {
    const dayPattern = rng.pick([
      "* *",
      "* 1-5",
      "* 0,6",
      `* ${rng.int(7)}`,
      `* 1,3,5`,
      `${1 + rng.int(28)} *`,
      `1,15 *`,
      `${1 + rng.int(28)} ${1 + rng.int(12)}`,
    ]);
    const timePattern = rng.pick([
      `* *`,
      `*/${rng.pick([2, 5, 10, 15, 30])} *`,
      `${rng.int(60)} *`,
      `${rng.int(60)} 9-17`,
      `*/15 9-17`,
      `0 */${rng.pick([2, 4, 6, 8, 12])}`,
      `${rng.int(60)} ${rng.int(24)}`,
      `0,30 9,17`,
      `0,15,30,45 9,10`,
    ]);
    const parts = `${timePattern} ${dayPattern} *`.split(" ").slice(0, 5);
    return pad(parts.join(sep()));
  }
  if (mode < 44) {
    const fields = FIELD_BOUNDS.map(({ min, max }) => randomValidField(rng, min, max));
    return pad(fields.join(sep()));
  }
  if (mode < 52) {
    const impossibleMonth = rng.pick([2, 4, 6, 9, 11]);
    const impossibleDay = impossibleMonth === 2 ? rng.pick([30, 31]) : 31;
    const dow = rng.pick(["*", "*/2", "1-5", "0-6", "1"]);
    return pad(
      [
        randomValidField(rng, 0, 59),
        randomValidField(rng, 0, 23),
        String(impossibleDay),
        String(impossibleMonth),
        dow,
      ].join(sep()),
    );
  }
  if (mode < 80) {
    const fields = FIELD_BOUNDS.map(({ min, max }) =>
      rng.bool(0.45) ? randomMalformedField(rng, min, max) : randomValidField(rng, min, max),
    );
    return pad(fields.join(sep()));
  }
  if (mode < 92) {
    const count = rng.pick([0, 1, 2, 3, 4, 6, 7, 12]);
    const fields = Array.from({ length: count }, (_, i) => {
      const b = FIELD_BOUNDS[i % FIELD_BOUNDS.length]!;
      return rng.bool(0.5)
        ? randomValidField(rng, b.min, b.max)
        : randomMalformedField(rng, b.min, b.max);
    });
    return pad(fields.join(sep()));
  }
  const len = rng.int(40);
  const alphabet =
    "0123456789*-/, \t\n\r\0?:@#abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ😀日";
  let raw = "";
  for (let i = 0; i < len; i++) {
    raw += alphabet[rng.int(alphabet.length)] ?? "";
  }
  return raw;
}

describe("scheduleCron adversarial fuzz", () => {
  it("never throws and keeps validateCronExpression, parseCronCadence, protocol parser, and presets consistent", async () => {
    let totalInputs = 0;
    let validCount = 0;
    let invalidCount = 0;
    let parsedCount = 0;
    let unsupportedCount = 0;

    for (const seed of CRON_SEEDS) {
      await runSeeded("scheduleCron.parser", seed, (rng) => {
        for (let step = 0; step < 250; step++) {
          const expr = randomExpression(rng);
          const tz = rng.bool(0.7) ? rng.pick(VALID_TIME_ZONES) : rng.pick(INVALID_TIME_ZONES);
          const ctx = `seed=${seed} step=${step} expr=${JSON.stringify(expr)} tz=${JSON.stringify(tz)}`;
          totalInputs++;

          const normalized = normalizeCronExpression(expr);
          assertInvariant(
            normalizeCronExpression(normalized) === normalized,
            ctx,
            `normalizeCronExpression not idempotent: ${JSON.stringify(normalized)}`,
          );
          assertInvariant(
            normalized === normalized.trim() && !/\s{2,}/.test(normalized),
            ctx,
            `normalizeCronExpression left untrimmed or repeated whitespace: ${JSON.stringify(normalized)}`,
          );

          const validationError = validateCronExpression(expr);
          const normalizedValidationError = validateCronExpression(normalized);
          assertInvariant(
            (validationError === null) === (normalizedValidationError === null),
            ctx,
            `validation disagreed after normalization: raw=${JSON.stringify(validationError)} norm=${JSON.stringify(normalizedValidationError)}`,
          );

          const parsed = parseCronCadence(expr);
          const parsedNorm = parseCronCadence(normalized);
          assertInvariant(
            parsed.kind === parsedNorm.kind,
            ctx,
            `parseCronCadence kind disagreed after normalization: raw=${parsed.kind} norm=${parsedNorm.kind}`,
          );

          const protocolError = validateProtocolCronExpression(expr);
          if (protocolError !== null) {
            assertInvariant(
              validationError !== null,
              ctx,
              `frontend accepted structurally invalid cron rejected by protocol (${protocolError})`,
            );
            assertInvariant(
              parsed.kind === "unsupported",
              ctx,
              `parseCronCadence parsed structurally invalid cron rejected by protocol (${protocolError})`,
            );
          }

          const preview = describeCronPreview(expr, tz, PREVIEW_CONTEXT);
          const described = describeCadence(
            { type: "cron", expression: expr, timezone: tz },
            "en-GB",
          );
          assertInvariant(
            typeof described === "string",
            ctx,
            `describeCadence did not return a string`,
          );

          if (validationError !== null) {
            invalidCount++;
            assertInvariant(
              parsed.kind === "unsupported",
              ctx,
              `validateCronExpression rejected (${validationError}) but parseCronCadence returned parsed`,
            );
            assertInvariant(
              preview === null,
              ctx,
              `describeCronPreview returned ${JSON.stringify(preview)} for invalid cron`,
            );
          } else {
            validCount++;
          }

          if (parsed.kind === "parsed") {
            parsedCount++;
            assertInvariant(
              validationError === null,
              ctx,
              `parseCronCadence returned parsed but validateCronExpression failed: ${validationError}`,
            );
            assertInvariant(
              protocolError === null,
              ctx,
              `parseCronCadence returned parsed but protocol parser failed: ${protocolError}`,
            );
            assertInvariant(
              typeof preview === "string" && preview.length > 0,
              ctx,
              `describeCronPreview returned empty/null for valid parsed cron`,
            );
            if (parsed.day.kind === "annual_date") {
              assertInvariant(
                isRealCalendarDate(parsed.day.month, parsed.day.day),
                ctx,
                `annual_date parsed impossible date ${parsed.day.month}/${parsed.day.day}`,
              );
            }
            if (parsed.time.kind === "at_times") {
              assertInvariant(parsed.time.times.length > 0, ctx, `at_times returned empty list`);
              for (const entry of parsed.time.times) {
                assertInvariant(
                  entry.hour >= 0 && entry.hour <= 23 && entry.minute >= 0 && entry.minute <= 59,
                  ctx,
                  `at_times out of range: ${JSON.stringify(entry)}`,
                );
              }
            } else if (
              parsed.time.kind === "every_n_minutes" ||
              parsed.time.kind === "minute_range" ||
              parsed.time.kind === "every_n_hours"
            ) {
              assertInvariant(
                Number.isInteger(parsed.time.step) && parsed.time.step > 0,
                ctx,
                `non-positive or non-integer step: ${parsed.time.step}`,
              );
            }
          } else {
            unsupportedCount++;
            assertInvariant(
              preview === null,
              ctx,
              `describeCronPreview returned non-null for unsupported cron`,
            );
          }

          const detected = detectCadencePreset(expr);
          assertInvariant(
            PRESETS.includes(detected),
            ctx,
            `detectCadencePreset returned unexpected preset: ${detected}`,
          );

          for (const preset of PRESETS) {
            const applied = applyCadencePreset(expr, preset);
            if (preset === "custom") {
              assertInvariant(applied === expr, ctx, `applyCadencePreset("custom") mutated input`);
              continue;
            }
            assertInvariant(
              validateCronExpression(applied) === null,
              ctx,
              `applyCadencePreset(${preset}) produced invalid cron ${JSON.stringify(applied)}`,
            );
            assertInvariant(
              validateProtocolCronExpression(applied) === null,
              ctx,
              `applyCadencePreset(${preset}) rejected by protocol: ${JSON.stringify(applied)}`,
            );
            assertInvariant(
              detectCadencePreset(applied) === preset,
              ctx,
              `applyCadencePreset(${preset}) -> ${JSON.stringify(applied)} did not round-trip (detected ${detectCadencePreset(applied)})`,
            );
            assertInvariant(
              parseCronCadence(applied).kind === "parsed",
              ctx,
              `applyCadencePreset(${preset}) -> ${JSON.stringify(applied)} not parsed`,
            );
            assertInvariant(
              Boolean(describeCronPreview(applied, "UTC", PREVIEW_CONTEXT)),
              ctx,
              `describeCronPreview returned null for preset ${preset} (${applied})`,
            );
          }
        }
      });
    }

    expect(totalInputs).toBe(7500);
    expect(validCount).toBeGreaterThan(1000);
    expect(invalidCount).toBeGreaterThan(1000);
    expect(parsedCount).toBeGreaterThan(500);
    expect(unsupportedCount).toBeGreaterThan(1000);
  });

  it("fuzzes isValidTimeZone and foreignTimeZone without throws or prototype pollution", async () => {
    let validHits = 0;
    let invalidHits = 0;

    for (const seed of TZ_SEEDS) {
      await runSeeded("scheduleCron.timezone", seed, (rng) => {
        for (let step = 0; step < 200; step++) {
          const roll = rng.int(100);
          let zone: string;
          let expected: boolean | null = null;
          if (roll < 35) {
            zone = rng.pick(VALID_TIME_ZONES);
            expected = true;
          } else if (roll < 75) {
            zone = rng.pick(INVALID_TIME_ZONES);
            expected = false;
          } else {
            const parts = [
              rng.pick(["", "America", "Europe", "Etc", "..", "__proto__", "UTC", "GMT", "😀"]),
              rng.pick(["", "/", "+", "-", ":", "\\", "\0", " "]),
              rng.pick(["", "New_York", "UTC", "99", "05:00", "constructor", "etc/UTC", "999"]),
            ];
            zone = parts.join("");
          }
          const ctx = `seed=${seed} step=${step} zone=${JSON.stringify(zone)}`;
          const valid = isValidTimeZone(zone);
          if (expected !== null) {
            assertInvariant(
              valid === expected,
              ctx,
              `expected isValidTimeZone=${expected}, got ${valid}`,
            );
          }
          if (valid) {
            assertInvariant(
              !/^[+-]/.test(zone),
              ctx,
              `isValidTimeZone accepted non-IANA offset string ${JSON.stringify(zone)}`,
            );
            const resolved = new Intl.DateTimeFormat("en-US", {
              timeZone: zone,
            }).resolvedOptions().timeZone;
            assertInvariant(
              !/^[+-]/.test(resolved),
              ctx,
              `isValidTimeZone accepted offset-resolved zone ${JSON.stringify(resolved)}`,
            );
          }
          if (valid) validHits++;
          else invalidHits++;

          const foreign = foreignTimeZone(
            { type: "cron", expression: "0 9 * * *", timezone: zone },
            { timeZone: rng.pick(VALID_TIME_ZONES) },
          );
          assertInvariant(
            foreign === null || typeof foreign === "string",
            ctx,
            `foreignTimeZone returned unexpected value`,
          );
          const preview = describeCronPreview("0 9 * * *", zone, PREVIEW_CONTEXT);
          assertInvariant(
            typeof preview === "string" && preview.length > 0,
            ctx,
            `describeCronPreview failed for timezone ${JSON.stringify(zone)}`,
          );
        }
      });
    }

    expect(validHits).toBeGreaterThan(500);
    expect(invalidHits).toBeGreaterThan(500);
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("rejects overflow steps and impossible annual dates consistently across validator and cadence parser", () => {
    for (const overflow of [
      "*/99999999999999999999 * * * *",
      `*/${"9".repeat(320)} * * * *`,
      "0-59/9007199254740993 * * * *",
      "0 0-23/99999999999999999999 * * *",
    ]) {
      expect(validateCronExpression(overflow), overflow).not.toBeNull();
      expect(validateProtocolCronExpression(overflow), overflow).not.toBeNull();
      expect(parseCronCadence(overflow), overflow).toEqual({ kind: "unsupported", raw: overflow });
    }

    expect(validateCronExpression("0-59/9007199254740992 * * * *")).toBeNull();
    expect(validateProtocolCronExpression("0-59/9007199254740992 * * * *")).toBeNull();
    expect(isValidTimeZone("+05:00")).toBe(false);
    expect(isValidTimeZone("-03:30")).toBe(false);
    expect(isValidTimeZone("Etc/GMT+12")).toBe(true);

    for (const impossible of [
      "0 9 30 2 *",
      "0 9 31 2 *",
      "0 9 31 4 *",
      "0 9 31 6 *",
      "0 9 31 9 *",
      "0 9 31 11 *",
    ]) {
      expect(validateCronExpression(impossible), impossible).not.toBeNull();
      expect(parseCronCadence(impossible), impossible).toEqual({
        kind: "unsupported",
        raw: impossible,
      });
      expect(describeCadence({ type: "cron", expression: impossible }, "en-GB"), impossible).toBe(
        impossible,
      );
      expect(describeCronPreview(impossible, "UTC", PREVIEW_CONTEXT), impossible).toBeNull();
    }

    expect(validateCronExpression("0 9 29 2 *")).toBeNull();
    expect(parseCronCadence("0 9 29 2 *")).toEqual({
      kind: "parsed",
      day: { kind: "annual_date", month: 2, day: 29 },
      time: { kind: "at_times", times: [{ hour: 9, minute: 0 }] },
    });
  });
});
