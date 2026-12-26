import fsp from "node:fs/promises";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSeeded, type SeededPrng } from "../src/test/prng.ts";
import {
  createVoiceLive,
  isVoiceLivePath,
  readGeminiEvent,
  type UpstreamHandlers,
} from "./voiceLive.ts";
import { classifyGeminiFailure, createVoiceService, scrubSecrets } from "./voiceService.ts";

const SEEDS = Array.from({ length: 24 }, (_, i) => 0x6200_0001 + i * 3313);
const ALPHANUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
const SPECIAL_KEY_CHARS = "+/=&?%:@\"'\\";

function assertInvariant(condition: boolean, detail: string): void {
  if (!condition) throw new Error(`server/voice fuzz invariant failed: ${detail}`);
}

async function withInput<T>(input: unknown, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const serialized = JSON.stringify(input);
    if (detail.includes("input=")) throw err;
    throw new Error(`${detail} (input=${serialized})`, { cause: err });
  }
}

function randomToken(rng: SeededPrng, length: number, includeSpecial = false): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    if (includeSpecial && i > 0 && i < length - 1 && rng.bool(0.18)) {
      out += SPECIAL_KEY_CHARS[rng.int(SPECIAL_KEY_CHARS.length)] ?? "+";
    } else {
      out += ALPHANUM[rng.int(ALPHANUM.length)] ?? "A";
    }
  }
  return out;
}

function randomSecret(rng: SeededPrng): string {
  const kind = rng.pick(["aiza", "aiza-special", "opaque", "bearer"] as const);
  if (kind === "aiza") return `AIzaSy${randomToken(rng, 22 + rng.int(14))}`;
  if (kind === "aiza-special") return `AIzaSy${randomToken(rng, 18 + rng.int(10), true)}`;
  if (kind === "opaque") return `sk_${randomToken(rng, 16 + rng.int(16), rng.bool(0.5))}`;
  return `tok.${randomToken(rng, 14 + rng.int(12))}.${randomToken(rng, 12)}`;
}

function buildSecretEmbeddingMessage(
  rng: SeededPrng,
  knownSecrets: readonly string[],
  unlistedSecrets: readonly string[],
): string {
  const lines: string[] = [];
  const allSecrets = [
    ...knownSecrets.map((secret) => ({ secret, known: true })),
    ...unlistedSecrets.map((secret) => ({ secret, known: false })),
  ];

  for (const { secret, known } of allSecrets) {
    const form = rng.pick([
      "raw",
      "query",
      "encoded-query",
      "header",
      "header-quoted",
      "bearer",
      "json-camel",
      "json-snake",
      "stack-trace",
      "repeated",
    ] as const);

    const safeForUnlisted = (value: string) => value.replace(/["'\\\s&#<>)\]]/g, "X");
    const token = known ? secret : safeForUnlisted(secret);

    if (form === "raw") {
      lines.push(known ? `Upstream rejected key ${secret} at request` : `Failed for ${token}`);
    } else if (form === "query") {
      const value = known && rng.bool(0.5) ? encodeURIComponent(secret) : token;
      lines.push(
        `GET https://generativelanguage.googleapis.com/v1beta/models?key=${value}&alt=json`,
      );
    } else if (form === "encoded-query") {
      const encoded = encodeURIComponent(known ? secret : token);
      const lowerEncoded = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
      const value = rng.bool(0.5) ? encoded : lowerEncoded;
      lines.push(`redirect=https%3A%2F%2Fapi.example%2Fv1%3Fkey%3D${value}%26foo%3D1`);
    } else if (form === "header") {
      lines.push(`x-goog-api-key: ${token}`);
    } else if (form === "header-quoted") {
      lines.push(`X-Goog-Api-Key: "${token}"`);
    } else if (form === "bearer") {
      lines.push(`Authorization: Bearer ${token}`);
    } else if (form === "json-camel") {
      lines.push(`{"error":"denied","apiKey":${JSON.stringify(known ? secret : token)}}`);
    } else if (form === "json-snake") {
      lines.push(`{"api_key":${JSON.stringify(known ? secret : token)},"code":401}`);
    } else if (form === "stack-trace") {
      lines.push(
        `Error: upstream fail with x-goog-api-key: ${token}\n    at fetch (https://api.test/v1?key=${known ? encodeURIComponent(secret) : token})\n    at processTicks`,
      );
    } else {
      lines.push(`first=${token} second=Bearer ${token} third=${token}`);
    }
  }
  return lines.join("\n");
}

function randomJsonValue(rng: SeededPrng, depth: number): unknown {
  if (depth <= 0) {
    return rng.pick([
      null,
      true,
      false,
      0,
      1,
      -1,
      3.14,
      "",
      "hello",
      "ACTIVITY_START",
      "ACTIVITY_END",
      "__proto__",
      "constructor",
    ]);
  }
  const kind = rng.int(7);
  if (kind === 0) return randomJsonValue(rng, 0);
  if (kind === 1) {
    const len = rng.int(6);
    return Array.from({ length: len }, () => randomJsonValue(rng, depth - 1));
  }
  const keys = [
    "setupComplete",
    "serverContent",
    "interimInputTranscription",
    "inputTranscription",
    "turnComplete",
    "generationComplete",
    "voiceActivity",
    "type",
    "text",
    "audio",
    "data",
    "__proto__",
    "constructor",
    "prototype",
    "toString",
    "valueOf",
  ];
  const obj: Record<string, unknown> = {};
  const count = 1 + rng.int(5);
  for (let i = 0; i < count; i++) {
    const key = rng.pick(keys);
    Object.defineProperty(obj, key, {
      value: randomJsonValue(rng, depth - 1),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return obj;
}

function randomVoicePath(rng: SeededPrng): string | undefined {
  if (rng.bool(0.08)) return undefined;
  const fixed = [
    "",
    "/",
    "/api/voice-live",
    "/api/voice-live?foo=1",
    "/api/voice-live?a=1&b=2#frag",
    "/api/voice-live/",
    "/api/voice-live/extra",
    "/api/voice-live2",
    "/API/VOICE-LIVE",
    "/api/%76oice-live",
    "/api/voice-live%00",
    "/api/voice-live\r\nX-Injected: 1",
    "//evil.test/api/voice-live",
    "/\\evil.test/api/voice-live",
    "https://evil.test/api/voice-live",
    "http://localhost/api/voice-live",
    "ws://localhost/api/voice-live",
    "javascript:alert(1)",
    "/api/voice-live/../voice-live",
    "/foo/../api/voice-live",
  ];
  if (rng.bool(0.75)) return rng.pick(fixed);
  const prefix = rng.pick(["", "/", "//evil.test", "/\\evil.test", "https://evil.test"]);
  const seg = rng.pick(["/api/voice-live", "/api/voice-live/sub", "/api/other"]);
  const suffix = rng.pick(["", `?k=${rng.int(100)}`, "#h", "\r\nX: 1"]);
  return `${prefix}${seg}${suffix}`;
}

describe("server/voice adversarial fuzz", () => {
  let tmpRoot = "";

  beforeAll(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-voice-fuzz-"));
  });

  afterAll(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("scrubSecrets never leaks generated raw or encoded secret tokens and bounds output", async () => {
    let checked = 0;
    for (const seed of SEEDS) {
      await runSeeded("voice-scrub", seed, async (rng) => {
        for (let step = 0; step < 35; step++) {
          checked += 1;
          const primaryKey = randomSecret(rng);
          const secondaryKey = randomSecret(rng);
          const prefixShadow = primaryKey.slice(0, 6);
          const unlistedAiza = `AIzaSy${randomToken(rng, 24)}`;
          const unlistedToken = `secretTok_${randomToken(rng, 18)}`;

          const secretsList = rng.bool(0.5)
            ? [prefixShadow, primaryKey, secondaryKey, null, undefined, "abc"]
            : [primaryKey, secondaryKey];

          const msg = buildSecretEmbeddingMessage(rng, [primaryKey, secondaryKey], [unlistedAiza]);
          const extraStructured = [
            `?key=${unlistedToken}`,
            `x-goog-api-key: ${unlistedToken}`,
            `Bearer ${unlistedToken}`,
            `{"apiKey":"${unlistedToken}"}`,
          ].join(" ");
          const fullInput = rng.bool(0.25)
            ? `${"x".repeat(230)}${primaryKey}\n${msg}\n${extraStructured}`
            : `${msg}\n${extraStructured}`;

          await withInput({ step, fullInput, secretsList }, () => {
            const scrubbed = scrubSecrets(fullInput, secretsList);
            const ctx = `step=${step} scrubbed=${JSON.stringify(scrubbed)}`;

            assertInvariant(scrubbed.length <= 240, `exceeded 240 chars on ${ctx}`);
            assertInvariant(!/[\r\n]/.test(scrubbed), `uncollapsed newline on ${ctx}`);

            for (const secret of [primaryKey, secondaryKey, unlistedAiza, unlistedToken]) {
              assertInvariant(!scrubbed.includes(secret), `leaked raw secret ${secret} in ${ctx}`);
              assertInvariant(
                !scrubbed.includes(secret.slice(0, 10)),
                `leaked secret prefix ${secret.slice(0, 10)} in ${ctx}`,
              );
              const encoded = encodeURIComponent(secret);
              assertInvariant(
                !scrubbed.includes(encoded),
                `leaked URL-encoded secret ${encoded} in ${ctx}`,
              );
              const lowerEncoded = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
              assertInvariant(
                !scrubbed.includes(lowerEncoded),
                `leaked lowercase URL-encoded secret ${lowerEncoded} in ${ctx}`,
              );
            }
          });
        }
      });
    }
    expect(checked).toBe(SEEDS.length * 35);
  });

  it("classifyGeminiFailure and VoiceService.test never leak secrets in failures", async () => {
    const file = path.join(tmpRoot, "voice.json");
    let checked = 0;

    for (const seed of SEEDS.slice(0, 12)) {
      await runSeeded("voice-classify-and-test", seed, async (rng) => {
        for (let step = 0; step < 10; step++) {
          checked += 1;
          const apiKey = `AIzaSy${randomToken(rng, 22, rng.bool(0.5))}`;
          const unlistedAiza = `AIzaSy${randomToken(rng, 22)}`;
          const httpStatus = rng.pick([400, 401, 402, 403, 404, 429, 500, 503]);
          const wording = rng.pick([
            `Invalid key ${apiKey}`,
            `Your prepayment credits are depleted for ${apiKey}`,
            `RESOURCE_EXHAUSTED quota exceeded ?key=${encodeURIComponent(apiKey)}`,
            `x-goog-api-key: ${apiKey} rejected`,
            `Bearer ${unlistedAiza} unauthorized`,
            `{"apiKey":${JSON.stringify(apiKey)}} bad`,
          ]);
          await withInput({ step, httpStatus, wording, apiKey, unlistedAiza }, async () => {
            const code = classifyGeminiFailure({
              message: wording,
              httpStatus,
              ...(rng.bool(0.3) ? { status: "RESOURCE_EXHAUSTED" } : {}),
              ...(rng.bool(0.3) ? { closeCode: 1011 } : {}),
            });
            assertInvariant(
              code === null || code === "quota" || code === "rate-limit",
              `invalid failure code ${String(code)}`,
            );

            const service = createVoiceService({
              file,
              env: { GEMINI_API_KEY: apiKey },
              fetch: async () =>
                new Response(JSON.stringify({ error: { message: wording } }), {
                  status: httpStatus,
                  headers: { "Content-Type": "application/json" },
                }),
            });
            const result = await service.test({});
            assertInvariant(!result.ok, `expected test failure for status=${httpStatus}`);
            const serialized = JSON.stringify(result);
            assertInvariant(
              !serialized.includes(apiKey),
              `test result leaked apiKey: ${serialized}`,
            );
            assertInvariant(
              !serialized.includes(encodeURIComponent(apiKey)),
              `test result leaked encoded apiKey: ${serialized}`,
            );
            assertInvariant(
              !serialized.includes(unlistedAiza),
              `test result leaked unlisted key: ${serialized}`,
            );
          });
        }
      });
    }
    expect(checked).toBe(12 * 10);
  });

  it("readGeminiEvent handles malformed, deeply nested, prototype-polluting, and huge payloads safely", async () => {
    let checked = 0;
    const deepNested = `${'{"serverContent":'.repeat(1200)}{}${"}".repeat(1200)}`;
    const hugeArray = JSON.stringify({
      serverContent: { inputTranscription: { text: "ok" } },
      extra: Array.from({ length: 10000 }, (_, i) => i),
    });
    const invalidBase64 = JSON.stringify({
      serverContent: {
        modelTurn: {
          parts: [{ inlineData: { mimeType: "audio/pcm", data: "!!!not-base64===" } }],
        },
        inputTranscription: { text: "hello" },
      },
    });
    const fixedPayloads = [
      "",
      "{",
      "null",
      "[]",
      "42",
      '"str"',
      "true",
      deepNested,
      hugeArray,
      invalidBase64,
      '{"__proto__":{"setupComplete":{},"serverContent":{"inputTranscription":{"text":"pwn"}}}}',
      '{"constructor":{"prototype":{"setupComplete":{}}}}',
      '{"serverContent":{"inputTranscription":{"text":123},"interimInputTranscription":["bad"],"turnComplete":"yes"}}',
    ];

    for (const payload of fixedPayloads) {
      const event = readGeminiEvent(payload);
      if (event !== null) {
        assertInvariant(typeof event.setupComplete === "boolean", "bad setupComplete");
        assertInvariant(event.interim === null || typeof event.interim === "string", "bad interim");
        assertInvariant(event.final === null || typeof event.final === "string", "bad final");
        assertInvariant(typeof event.turnComplete === "boolean", "bad turnComplete");
        assertInvariant(
          event.activity === null || event.activity === "start" || event.activity === "end",
          "bad activity",
        );
      }
    }

    for (const seed of SEEDS) {
      await runSeeded("voice-gemini-event", seed, async (rng) => {
        for (let step = 0; step < 40; step++) {
          checked += 1;
          let raw: string;
          if (rng.bool(0.25)) {
            const valid = JSON.stringify(randomJsonValue(rng, 4));
            const cut = rng.int(Math.max(1, valid.length));
            raw = valid.slice(0, cut);
          } else {
            raw = JSON.stringify(randomJsonValue(rng, 4));
          }
          await withInput({ step, raw }, () => {
            const event = readGeminiEvent(raw);
            if (event === null) return;
            const ctx = `step=${step} event=${JSON.stringify(event)}`;
            assertInvariant(
              typeof event.setupComplete === "boolean",
              `bad setupComplete on ${ctx}`,
            );
            assertInvariant(
              event.interim === null || typeof event.interim === "string",
              `bad interim on ${ctx}`,
            );
            assertInvariant(
              event.final === null || typeof event.final === "string",
              `bad final on ${ctx}`,
            );
            assertInvariant(typeof event.turnComplete === "boolean", `bad turnComplete on ${ctx}`);
            assertInvariant(
              event.activity === null || event.activity === "start" || event.activity === "end",
              `bad activity on ${ctx}`,
            );
          });
        }
      });
    }
    expect(checked).toBe(SEEDS.length * 40);
  });

  it("isVoiceLivePath accepts only origin-form /api/voice-live paths", async () => {
    let checked = 0;
    for (const seed of SEEDS) {
      await runSeeded("voice-live-path", seed, async (rng) => {
        for (let step = 0; step < 30; step++) {
          checked += 1;
          const candidate = randomVoicePath(rng);
          await withInput({ step, candidate }, () => {
            const actual = isVoiceLivePath(candidate);
            let expected = false;
            if (
              typeof candidate === "string" &&
              candidate.startsWith("/") &&
              !/^\/[/\\]/.test(candidate) &&
              !/[\r\n]/.test(candidate)
            ) {
              try {
                const parsed = new URL(candidate, "http://localhost");
                expected =
                  parsed.origin === "http://localhost" && parsed.pathname === "/api/voice-live";
              } catch {
                expected = false;
              }
            }
            assertInvariant(actual === expected, `expected=${expected} got=${actual}`);
          });
        }
      });
    }
    expect(checked).toBe(SEEDS.length * 30);
  });

  it("createVoiceLive session handles adversarial upstream frames, client frames, and secret-bearing close reasons safely", async () => {
    const apiKey = "AIzaSy+LIVEFUZZ/KEY=998877";
    let onConnected: ((handlers: UpstreamHandlers) => void) | null = null;
    let onUpstreamSend: ((text: string) => void) | null = null;
    const voiceLive = createVoiceLive({
      read: async () => ({ engine: "gemini", gemini: { apiKey } }),
      env: {},
      connect: (_url, _key, handlers) => {
        onConnected?.(handlers);
        onConnected = null;
        return {
          send: (text) => {
            onUpstreamSend?.(text);
          },
          close: () => {},
          backlog: () => 0,
        };
      },
    });
    const server = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    server.on("upgrade", (req, socket, head) => {
      voiceLive.accept(req, socket, head);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as net.AddressInfo).port;
    let sessionsChecked = 0;
    let totalForwardedAudio = 0;

    try {
      for (const seed of SEEDS.slice(0, 6)) {
        await runSeeded("voice-live-session", seed, async (rng) => {
          sessionsChecked += 1;
          const upstreamSent: string[] = [];
          let resolveAudioCount: (() => void) | null = null;
          let expectedAudioFrames = 0;
          onUpstreamSend = (text) => {
            upstreamSent.push(text);
            if (text.includes('"realtimeInput"') && expectedAudioFrames > 0) {
              const audioSeen = upstreamSent.filter((msg) =>
                msg.includes('"realtimeInput"'),
              ).length;
              if (audioSeen >= expectedAudioFrames) {
                resolveAudioCount?.();
                resolveAudioCount = null;
              }
            }
          };

          const connected = new Promise<UpstreamHandlers>((resolve) => {
            onConnected = resolve;
          });
          const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice-live`);
          const received: string[] = [];
          let resolveReady: (() => void) | null = null;
          const ready = new Promise<void>((resolve) => {
            resolveReady = resolve;
          });
          ws.addEventListener("message", (event) => {
            const payload = String(event.data);
            received.push(payload);
            if (payload === '{"type":"ready"}') {
              resolveReady?.();
              resolveReady = null;
            }
          });
          const closed = new Promise<number>((resolve) => {
            ws.addEventListener("close", (event) => resolve(event.code));
          });

          const sessionInput = {
            upstreamInputs: [] as string[],
            clientInputs: [] as (string | number)[],
            closeReason: "",
          };

          await withInput(sessionInput, async () => {
            const handlers = await connected;
            handlers.onOpen();
            handlers.onMessage(JSON.stringify({ setupComplete: {} }));
            await ready;
            assertInvariant(ws.readyState === WebSocket.OPEN, "client socket not OPEN after ready");

            let validPcmSent = 0;
            for (let step = 0; step < 12; step++) {
              const upstreamFrame = rng.bool(0.3)
                ? "{broken json"
                : JSON.stringify(randomJsonValue(rng, 3));
              sessionInput.upstreamInputs.push(upstreamFrame);
              handlers.onMessage(upstreamFrame);

              if (step === 0 || rng.bool(0.5)) {
                const byteLen = step === 0 ? 4 : rng.pick([0, 1, 3, 4, 8]);
                sessionInput.clientInputs.push(byteLen);
                if (byteLen > 0 && byteLen % 2 === 0) validPcmSent += 1;
                ws.send(new Uint8Array(byteLen));
              } else {
                const textFrame = rng.pick(["{bad", '{"type":"unknown"}', "123", "null"]);
                sessionInput.clientInputs.push(textFrame);
                ws.send(textFrame);
              }
            }

            expectedAudioFrames = validPcmSent;
            const audioFlushed = new Promise<void>((resolve, reject) => {
              const already = upstreamSent.filter((msg) => msg.includes('"realtimeInput"')).length;
              if (already >= validPcmSent) {
                resolve();
                return;
              }
              const timer = setTimeout(
                () => reject(new Error("timed out waiting for audio frames")),
                2000,
              );
              resolveAudioCount = () => {
                clearTimeout(timer);
                resolve();
              };
            });
            await audioFlushed;
            const forwardedAudio = upstreamSent.filter((msg) =>
              msg.includes('"realtimeInput"'),
            ).length;
            totalForwardedAudio += forwardedAudio;

            const closeReason = rng.pick([
              `Upstream rejected ${apiKey}`,
              `Bad URL ?key=${encodeURIComponent(apiKey)}&x=1`,
              `Bearer ${apiKey} rejected`,
              `x-goog-api-key: ${apiKey}`,
              `{"apiKey":${JSON.stringify(apiKey)}}`,
            ]);
            sessionInput.closeReason = closeReason;

            assertInvariant(
              forwardedAudio === validPcmSent && validPcmSent > 0,
              `expected ${validPcmSent} forwarded PCM frames, got ${forwardedAudio}`,
            );
            handlers.onClose(1011, closeReason);

            await closed;
            const joined = received.join("\n");
            assertInvariant(!joined.includes(apiKey), `live session leaked raw key: ${joined}`);
            assertInvariant(
              !joined.includes(encodeURIComponent(apiKey)),
              `live session leaked encoded key: ${joined}`,
            );
            assertInvariant(
              !joined.includes(apiKey.slice(0, 10)),
              `live session leaked key prefix: ${joined}`,
            );
          });
        });
      }
    } finally {
      onUpstreamSend = null;
      voiceLive.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(sessionsChecked).toBe(6);
    expect(totalForwardedAudio).toBeGreaterThanOrEqual(6);
  });

  it("regressions: scrubs URL-encoded, JSON-escaped, substring-shadowed, and unlisted credential patterns, and rejects non-origin-form voice-live paths", () => {
    const trickyKey = "AIzaSy+abc/def=123456";
    const encoded = encodeURIComponent(trickyKey);
    expect(scrubSecrets(`failed ?key=${encoded}`, [trickyKey])).not.toContain(encoded);
    expect(scrubSecrets(`failed ?key=${encoded.toLowerCase()}`, [trickyKey])).not.toContain(
      encoded.toLowerCase(),
    );

    const quotedKey = 'key"with\\quote1234';
    const jsonMsg = JSON.stringify({ error: `bad ${quotedKey}` });
    expect(scrubSecrets(jsonMsg, [quotedKey])).not.toContain("with");

    const shadowed = scrubSecrets("failed AIzaSyFullSecretToken12345", [
      "AIza",
      "AIzaSyFullSecretToken12345",
    ]);
    expect(shadowed).toBe("failed …");

    expect(scrubSecrets("Bearer my-secret-jwt.token.here", [])).toBe("Bearer …");
    expect(scrubSecrets("x-goog-api-key: raw-header-secret", [])).toBe("x-goog-api-key: …");
    expect(scrubSecrets('x-goog-api-key: "quoted-header-secret"', [])).toBe('x-goog-api-key: "…"');
    expect(scrubSecrets('{"apiKey":"unlisted-json-secret"}', [])).toBe('{"apiKey":"…"}');
    expect(scrubSecrets("https://host/v1?key=unlisted-query-secret&a=1", [])).toBe(
      "https://host/v1?key=…&a=1",
    );
    expect(scrubSecrets("raw AIzaSyUnlistedGoogleKey987654321 here", [])).toBe("raw … here");

    expect(isVoiceLivePath("/api/voice-live")).toBe(true);
    expect(isVoiceLivePath("/api/voice-live?v=1")).toBe(true);
    expect(isVoiceLivePath("https://evil.test/api/voice-live")).toBe(false);
    expect(isVoiceLivePath("//evil.test/api/voice-live")).toBe(false);
    expect(isVoiceLivePath("/\\evil.test/api/voice-live")).toBe(false);
    expect(isVoiceLivePath("/api/voice-live\r\nX-Test: 1")).toBe(false);
  });
});
