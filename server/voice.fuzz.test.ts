import fsp from "node:fs/promises";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createVoiceLive,
  isVoiceLivePath,
  readGeminiEvent,
  type UpstreamHandlers,
} from "./voiceLive.ts";
import { classifyGeminiFailure, createVoiceService, scrubSecrets } from "./voiceService.ts";

describe("server/voice adversarial boundary checks", () => {
  let tmpRoot = "";

  beforeAll(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-voice-fuzz-"));
  });

  afterAll(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("scrubSecrets never leaks raw, URL-encoded, JSON-escaped, prefix-shadowed, or unlisted secrets and bounds output", () => {
    const trickyKey = "AIzaSy+abc/def=123456";
    const secondaryKey = "sk_SecondOpaqueSecret987654321";
    const encoded = encodeURIComponent(trickyKey);
    const lowerEncoded = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
    const quotedKey = 'key"with\\quote1234';
    const unlistedAiza = "AIzaSyUnlistedGoogleKey987654321";

    for (const msg of [
      `Upstream rejected key ${trickyKey} and fallback ${secondaryKey} at request`,
      `GET https://generativelanguage.googleapis.com/v1beta/models?key=${encoded}&alt=json`,
      `redirect=https%3A%2F%2Fapi.example%2Fv1%3Fkey%3D${lowerEncoded}%26foo%3D1`,
      `x-goog-api-key: ${trickyKey}`,
      `X-Goog-Api-Key: "${trickyKey}"`,
      `Authorization: Bearer ${trickyKey}`,
      `{"error":"denied","apiKey":${JSON.stringify(trickyKey)}}`,
      `{"api_key":${JSON.stringify(trickyKey)},"code":401}`,
      `Error: fail\n    at fetch (https://api.test/v1?key=${encoded})\n    at processTicks`,
      `${"x".repeat(230)}${trickyKey}\nsecond=${secondaryKey}`,
    ]) {
      const scrubbed = scrubSecrets(msg, [
        trickyKey.slice(0, 6),
        trickyKey,
        secondaryKey,
        null,
        undefined,
      ]);
      expect(scrubbed.length).toBeLessThanOrEqual(240);
      expect(scrubbed).not.toMatch(/[\r\n]/);
      expect(scrubbed).not.toContain(trickyKey);
      expect(scrubbed).not.toContain(trickyKey.slice(0, 10));
      expect(scrubbed).not.toContain(secondaryKey);
      expect(scrubbed).not.toContain(secondaryKey.slice(0, 10));
      expect(scrubbed).not.toContain(encoded);
      expect(scrubbed).not.toContain(lowerEncoded);
    }

    const jsonMsg = JSON.stringify({ error: `bad ${quotedKey}` });
    expect(scrubSecrets(jsonMsg, [quotedKey])).not.toContain("with");
    expect(
      scrubSecrets("failed AIzaSyFullSecretToken12345", ["AIza", "AIzaSyFullSecretToken12345"]),
    ).toBe("failed …");

    expect(scrubSecrets("Bearer my-secret-jwt.token.here", [])).toBe("Bearer …");
    expect(scrubSecrets("x-goog-api-key: raw-header-secret", [])).toBe("x-goog-api-key: …");
    expect(scrubSecrets('x-goog-api-key: "quoted-header-secret"', [])).toBe('x-goog-api-key: "…"');
    expect(scrubSecrets('{"apiKey":"unlisted-json-secret"}', [])).toBe('{"apiKey":"…"}');
    expect(scrubSecrets("https://host/v1?key=unlisted-query-secret&a=1", [])).toBe(
      "https://host/v1?key=…&a=1",
    );
    expect(scrubSecrets(`raw ${unlistedAiza} here`, [])).toBe("raw … here");
  });

  it("classifyGeminiFailure and VoiceService.test never leak secrets in failures", async () => {
    const file = path.join(tmpRoot, "voice.json");
    const apiKey = "AIzaSy+TESTKEY/ABC=1234567890";
    const unlistedAiza = "AIzaSyUnlistedKey998877665544";
    const cases = [
      [400, `Invalid key ${apiKey}`],
      [401, `Bearer ${unlistedAiza} unauthorized`],
      [402, `Your prepayment credits are depleted for ${apiKey}`],
      [403, `x-goog-api-key: ${apiKey} rejected`],
      [404, `{"apiKey":${JSON.stringify(apiKey)}} bad`],
      [429, `RESOURCE_EXHAUSTED quota exceeded ?key=${encodeURIComponent(apiKey)}`],
      [500, `Upstream crash ${apiKey}`],
      [503, `Unavailable ${unlistedAiza}`],
    ] as const;

    for (const [httpStatus, wording] of cases) {
      const code = classifyGeminiFailure({
        message: wording,
        httpStatus,
        ...(httpStatus === 429 ? { status: "RESOURCE_EXHAUSTED" } : {}),
      });
      expect([null, "quota", "rate-limit"]).toContain(code);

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
      expect(result.ok).toBe(false);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(apiKey);
      expect(serialized).not.toContain(encodeURIComponent(apiKey));
      expect(serialized).not.toContain(unlistedAiza);
    }
  });

  it("readGeminiEvent handles malformed, truncated, deeply nested, prototype-polluting, and huge payloads safely", () => {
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
    const payloads = [
      "",
      "{",
      '{"serverContent":{"inputTransc',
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
      '{"serverContent":{"inputTranscription":{"text":123},"interimInputTranscription":["bad"],"turnComplete":"yes","voiceActivity":{"type":"UNKNOWN"}}}',
    ];

    for (const payload of payloads) {
      const event = readGeminiEvent(payload);
      expect(
        event === null ||
          (typeof event.setupComplete === "boolean" &&
            (event.interim === null || typeof event.interim === "string") &&
            (event.final === null || typeof event.final === "string") &&
            typeof event.turnComplete === "boolean" &&
            (event.activity === null || event.activity === "start" || event.activity === "end")),
      ).toBe(true);
    }
  });

  it("isVoiceLivePath accepts only origin-form /api/voice-live paths", () => {
    for (const valid of [
      "/api/voice-live",
      "/api/voice-live?foo=1",
      "/api/voice-live?a=1&b=2#frag",
      "/api/voice-live/../voice-live",
      "/foo/../api/voice-live",
    ]) {
      expect(isVoiceLivePath(valid), valid).toBe(true);
    }

    for (const invalid of [
      undefined,
      "",
      "/",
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
    ]) {
      expect(isVoiceLivePath(invalid), String(invalid)).toBe(false);
    }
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

    try {
      for (const closeReason of [
        `Upstream rejected ${apiKey}`,
        `Bad URL ?key=${encodeURIComponent(apiKey)}&x=1`,
        `Bearer ${apiKey} rejected`,
        `x-goog-api-key: ${apiKey}`,
        `{"apiKey":${JSON.stringify(apiKey)}}`,
      ]) {
        const upstreamSent: string[] = [];
        let resolveAudioCount: (() => void) | null = null;
        onUpstreamSend = (text) => {
          upstreamSent.push(text);
          if (upstreamSent.filter((msg) => msg.includes('"realtimeInput"')).length >= 2) {
            resolveAudioCount?.();
            resolveAudioCount = null;
          }
        };

        const connected = new Promise<UpstreamHandlers>((resolve) => {
          onConnected = resolve;
        });
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice-live`);
        const received: string[] = [];
        const ready = new Promise<void>((resolve) => {
          ws.addEventListener("message", (event) => {
            const payload = String(event.data);
            received.push(payload);
            if (payload === '{"type":"ready"}') resolve();
          });
        });
        const closed = new Promise<number>((resolve) => {
          ws.addEventListener("close", (event) => resolve(event.code));
        });

        const handlers = await connected;
        handlers.onOpen();
        handlers.onMessage(JSON.stringify({ setupComplete: {} }));
        await ready;
        expect(ws.readyState).toBe(WebSocket.OPEN);

        handlers.onMessage("{broken json");
        handlers.onMessage('{"__proto__":{"serverContent":{"inputTranscription":{"text":"x"}}}}');
        handlers.onMessage(
          JSON.stringify({ serverContent: { voiceActivity: { type: "ACTIVITY_START" } } }),
        );

        ws.send(new Uint8Array(0));
        ws.send(new Uint8Array(1));
        ws.send(new Uint8Array(3));
        ws.send("{bad");
        ws.send('{"type":"unknown"}');
        ws.send("null");
        ws.send("123");
        ws.send(new Uint8Array(4));
        ws.send(new Uint8Array(8));

        await new Promise<void>((resolve, reject) => {
          if (upstreamSent.filter((msg) => msg.includes('"realtimeInput"')).length >= 2) {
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

        expect(upstreamSent.filter((msg) => msg.includes('"realtimeInput"'))).toHaveLength(2);
        handlers.onClose(1011, closeReason);
        await closed;

        const joined = received.join("\n");
        expect(joined).not.toContain(apiKey);
        expect(joined).not.toContain(encodeURIComponent(apiKey));
        expect(joined).not.toContain(apiKey.slice(0, 10));
      }
    } finally {
      onUpstreamSend = null;
      voiceLive.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
