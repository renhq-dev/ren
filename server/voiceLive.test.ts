import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalRoutes } from "./localRoutes.ts";
import {
  createVoiceLive,
  GEMINI_AUDIO_END,
  GEMINI_LIVE_URL,
  geminiSetup,
  readGeminiEvent,
  type UpstreamHandlers,
  type VoiceLiveLogEvent,
} from "./voiceLive.ts";
import { GEMINI_QUOTA_MESSAGE, GEMINI_RATE_LIMIT_MESSAGE } from "./voiceService.ts";

const KEY = "AIzaSyLIVETESTKEY00SUMA";
const PREPAY_DEPLETED =
  "Your prepayment credits are depleted. Please go to AI Studio at https://aistudio.google.com/projects to manage your project and billing.";

interface FakeUpstream {
  url: string;
  apiKey: string;
  sent: string[];
  closed: boolean;
  handlers: UpstreamHandlers;
  emit: (message: unknown) => void;
  backlog: number;
  audioEnded: Promise<void>;
}

interface Client {
  socket: WebSocket;
  messages: Record<string, unknown>[];
  closed: Promise<number>;
}

const setupComplete = { setupComplete: {} };
const interim = (text: string) => ({ serverContent: { interimInputTranscription: { text } } });
const final = (text: string) => ({
  serverContent: { inputTranscription: { text, languageCode: "en" } },
});
const generationComplete = { serverContent: { generationComplete: true } };

describe("/api/voice-live", () => {
  let tmpRoot: string;
  let server: http.Server;
  let port: number;
  let upstreams: FakeUpstream[];
  let closeRoutes: () => void;
  let env: Record<string, string | undefined>;

  const writeConfig = (config: unknown) =>
    fsp.writeFile(path.join(tmpRoot, "voice.json"), JSON.stringify(config), { mode: 0o600 });

  const connect = (
    headers: Record<string, string> = { Origin: `http://127.0.0.1:${port}` },
  ): Client => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/voice-live`, {
      headers,
    } as unknown as string[]);
    socket.binaryType = "arraybuffer";
    const messages: Record<string, unknown>[] = [];
    socket.addEventListener("message", (event) => messages.push(JSON.parse(String(event.data))));
    const closed = new Promise<number>((resolve) =>
      socket.addEventListener("close", (event) => resolve(event.code)),
    );
    return { socket, messages, closed };
  };

  const firstUpstream = (): FakeUpstream => {
    const upstream = upstreams[0];
    if (!upstream) throw new Error("Expected an upstream connection");
    return upstream;
  };

  const ready = async (client: Client): Promise<FakeUpstream> => {
    await vi.waitFor(() => expect(upstreams).toHaveLength(1));
    const upstream = firstUpstream();
    upstream.handlers.onOpen();
    upstream.emit(setupComplete);
    await vi.waitFor(() => expect(client.messages).toContainEqual({ type: "ready" }));
    return upstream;
  };

  const view = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/voice-config`);
    return ((await res.json()) as { gemini: { outOfCredit?: boolean } }).gemini.outOfCredit;
  };

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-voice-live-"));
    await writeConfig({ engine: "gemini", gemini: { apiKey: KEY } });
    upstreams = [];
    env = {};
    const routes = createLocalRoutes({
      stateDir: tmpRoot,
      env,
      allowedImageRoots: [tmpRoot],
      openLocal: null,
      bundleManifest: {
        bundleId: "t",
        builtAt: "2026-01-01T00:00:00.000Z",
        minNativeApi: 1,
        appVersion: "0",
      },
      voiceLiveConnect: (url, apiKey, handlers) => {
        const audioEnded = Promise.withResolvers<void>();
        const upstream: FakeUpstream = {
          url,
          apiKey,
          sent: [],
          closed: false,
          handlers,
          emit: (message) => handlers.onMessage(JSON.stringify(message)),
          backlog: 0,
          audioEnded: audioEnded.promise,
        };
        upstreams.push(upstream);
        return {
          send: (text) => {
            upstream.sent.push(text);
            if (text === GEMINI_AUDIO_END) audioEnded.resolve();
          },
          close: () => {
            upstream.closed = true;
          },
          backlog: () => upstream.backlog,
        };
      },
    });
    closeRoutes = routes.close;
    server = http.createServer((req, res) => routes.middleware(req, res, () => res.end()));
    server.on("upgrade", (req, socket, head) => {
      if (!routes.upgrade(req, socket, head, [])) socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    vi.useRealTimers();
    closeRoutes();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it.each([
    ["no Origin", {}],
    ["a cross-site Origin", { Origin: "https://evil.test" }],
    [
      "an http Origin behind https",
      { Origin: "http://127.0.0.1:PORT", "X-Forwarded-Proto": "https" },
    ],
  ])("refuses the upgrade with %s", async (_name, headers) => {
    const resolved = Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [key, value.replace("PORT", String(port))]),
    );
    const client = connect(resolved);
    expect(await client.closed).toBe(1006);
    expect(upstreams).toHaveLength(0);
  });

  it("opens Gemini with the key only in the connect call and streams setup, audio, and partials", async () => {
    const client = connect();
    const upstream = await ready(client);
    expect(upstream.url).toBe(GEMINI_LIVE_URL);
    expect(upstream.url).not.toContain(KEY);
    expect(upstream.apiKey).toBe(KEY);
    expect(upstream.sent[0]).toBe(geminiSetup("gemini-transcribe-live-1"));
    expect(JSON.parse(upstream.sent[0] ?? "")).toEqual({
      setup: {
        model: "models/gemini-transcribe-live-1",
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: {},
      },
    });

    const pcm = Buffer.from(Int16Array.from([1, -2, 3, -4]).buffer);
    client.socket.send(pcm);
    client.socket.send(Buffer.from([1, 2, 3]));
    await vi.waitFor(() => expect(upstream.sent).toHaveLength(2));
    expect(JSON.parse(upstream.sent[1] ?? "")).toEqual({
      realtimeInput: { audio: { data: pcm.toString("base64"), mimeType: "audio/pcm;rate=16000" } },
    });

    upstream.emit(interim("Please"));
    upstream.emit(interim("Please rename"));
    upstream.emit(final("Please rename the parser."));
    upstream.emit(interim("Then"));
    upstream.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_END" } });
    await vi.waitFor(() => expect(client.messages).toHaveLength(5));
    expect(client.messages.slice(1)).toEqual([
      { type: "partial", text: "Please" },
      { type: "partial", text: "Please rename" },
      { type: "partial", text: "Please rename the parser." },
      { type: "partial", text: "Please rename the parser. Then" },
    ]);
    expect(JSON.stringify(client.messages)).not.toContain(KEY);
  });

  it("flushes on finish and answers with the final once Gemini completes the turn", async () => {
    const client = connect();
    const upstream = await ready(client);
    upstream.emit(interim("add a test for the empty"));
    await vi.waitFor(() => expect(client.messages).toHaveLength(2));
    client.socket.send(JSON.stringify({ type: "finish" }));
    await upstream.audioEnded;
    expect(upstream.sent).toContain(GEMINI_AUDIO_END);
    upstream.emit(final("Add a test for the empty input case."));
    upstream.emit(generationComplete);
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({
      type: "final",
      text: "Add a test for the empty input case.",
    });
    expect(upstream.closed).toBe(true);
  });

  it("settles quickly after finish when nothing is pending", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const client = connect();
    const upstream = await ready(client);
    upstream.emit(final("Done talking."));
    await vi.waitFor(() => expect(client.messages).toHaveLength(2));
    client.socket.send(JSON.stringify({ type: "finish" }));
    await upstream.audioEnded;
    expect(upstream.sent).toContain(GEMINI_AUDIO_END);
    await vi.advanceTimersByTimeAsync(600);
    expect(upstream.closed).toBe(true);
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({ type: "final", text: "Done talking." });
  });

  it("waits for a first transcription that lands after Done when nothing was confirmed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const client = connect();
    const upstream = await ready(client);
    client.socket.send(JSON.stringify({ type: "finish" }));
    await upstream.audioEnded;
    expect(upstream.sent).toContain(GEMINI_AUDIO_END);
    await vi.advanceTimersByTimeAsync(900);
    expect(upstream.closed).toBe(false);
    upstream.emit(final("Short one."));
    await vi.advanceTimersByTimeAsync(600);
    expect(upstream.closed).toBe(true);
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({ type: "final", text: "Short one." });
  });

  it("holds the settle while Gemini hears trailing speech after a finished segment", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const client = connect();
    const upstream = await ready(client);
    upstream.emit(final("First part."));
    await vi.waitFor(() => expect(client.messages).toHaveLength(2));
    client.socket.send(JSON.stringify({ type: "finish" }));
    await upstream.audioEnded;
    expect(upstream.sent).toContain(GEMINI_AUDIO_END);
    upstream.emit({ serverContent: {}, voiceActivity: { type: "ACTIVITY_START" } });
    await vi.advanceTimersByTimeAsync(1700);
    expect(upstream.closed).toBe(false);
    upstream.emit(final("Second part."));
    await vi.advanceTimersByTimeAsync(600);
    expect(upstream.closed).toBe(true);
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({ type: "final", text: "First part. Second part." });
  });

  it("ends the session when Gemini stops draining audio", async () => {
    const client = connect();
    const upstream = await ready(client);
    upstream.backlog = 2 * 1024 * 1024;
    client.socket.send(Buffer.from(Int16Array.from([1, 2]).buffer));
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({
      type: "error",
      message: "Gemini isn't keeping up. Try again shortly.",
      reason: "voice.gemini_slow",
    });
    expect(upstream.sent).toHaveLength(1);
    expect(upstream.closed).toBe(true);
  });

  it("closes both sides on cancel and when the client goes away", async () => {
    const first = connect();
    const upstream = await ready(first);
    first.socket.send(JSON.stringify({ type: "cancel" }));
    expect(await first.closed).toBe(1000);
    expect(upstream.closed).toBe(true);
    expect(first.messages.some((message) => message.type === "final")).toBe(false);

    upstreams = [];
    const second = connect();
    const other = await ready(second);
    second.socket.close();
    await vi.waitFor(() => expect(other.closed).toBe(true));
  });

  it("keeps the words when Gemini closes normally mid-stream", async () => {
    const client = connect();
    const upstream = await ready(client);
    upstream.emit(final("Keep this."));
    upstream.handlers.onClose(1000, "");
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({ type: "final", text: "Keep this." });
  });

  it.each([
    [
      1007,
      `API key not valid. ${KEY}`,
      {
        type: "error",
        message: "Gemini rejected the API key",
        reason: "voice.gemini_key_rejected",
      },
    ],
    [
      1008,
      "models/x is not found for API version v1beta, or is not supported for bidiGenerateContent.",
      {
        type: "error",
        message: "Gemini can't stream live with gemini-transcribe-live-1.",
        reason: "voice.model_cannot_stream_default",
        params: { model: "gemini-transcribe-live-1" },
      },
    ],
    [
      1006,
      "",
      { type: "error", message: "Couldn't reach Gemini", reason: "voice.gemini_unreachable" },
    ],
    [
      1011,
      "Internal error encountered.",
      {
        type: "error",
        message: "Gemini ended the session: Internal error encountered.",
        reason: "voice.session_ended_detail",
        params: { detail: "Internal error encountered." },
      },
    ],
  ])("explains an upstream close %i without leaking the key", async (code, reason, expected) => {
    const client = connect();
    await vi.waitFor(() => expect(upstreams).toHaveLength(1));
    firstUpstream().handlers.onClose(code, reason);
    expect(await client.closed).toBe(1000);
    expect(client.messages).toEqual([expected]);
  });

  it("codes an out-of-credit close, flags the view, and clears it after the next good take", async () => {
    const client = connect();
    const upstream = await ready(client);
    upstream.handlers.onClose(1011, PREPAY_DEPLETED.slice(0, 120));
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({
      type: "error",
      message: GEMINI_QUOTA_MESSAGE,
      code: "quota",
      reason: "voice.gemini_quota",
    });
    expect(await view()).toBe(true);

    upstreams = [];
    const empty = connect();
    const emptyUpstream = await ready(empty);
    empty.socket.send(JSON.stringify({ type: "finish" }));
    await emptyUpstream.audioEnded;
    expect(emptyUpstream.sent).toContain(GEMINI_AUDIO_END);
    emptyUpstream.emit(generationComplete);
    expect(await empty.closed).toBe(1000);
    expect(empty.messages.at(-1)).toEqual({ type: "final", text: "" });
    expect(await view()).toBe(true);

    upstreams = [];
    const again = connect();
    const next = await ready(again);
    next.emit(final("Back again."));
    next.emit(generationComplete);
    again.socket.send(JSON.stringify({ type: "finish" }));
    expect(await again.closed).toBe(1000);
    expect(await view()).toBeUndefined();
  });

  it("clears out-of-credit when a session sends audio and completes without speech", async () => {
    const first = connect();
    const firstUpstream = await ready(first);
    firstUpstream.handlers.onClose(1011, PREPAY_DEPLETED.slice(0, 120));
    expect(await first.closed).toBe(1000);
    expect(await view()).toBe(true);

    upstreams = [];
    const second = connect();
    const secondUpstream = await ready(second);
    second.socket.send(Buffer.from(Int16Array.from([1, -2, 3, -4]).buffer));
    await vi.waitFor(() => expect(secondUpstream.sent).toHaveLength(2));
    second.socket.send(JSON.stringify({ type: "finish" }));
    await secondUpstream.audioEnded;
    expect(secondUpstream.sent).toContain(GEMINI_AUDIO_END);
    secondUpstream.emit(generationComplete);
    expect(await second.closed).toBe(1000);
    expect(await view()).toBeUndefined();
  });

  it("explains a refused model before reading credit words into its name", async () => {
    await writeConfig({ engine: "gemini", gemini: { apiKey: KEY, model: "gemini-prepay" } });
    const client = connect();
    await vi.waitFor(() => expect(upstreams).toHaveLength(1));
    firstUpstream().handlers.onClose(
      1008,
      "models/gemini-prepay is not found for API version v1beta",
    );
    expect(await client.closed).toBe(1000);
    expect(client.messages).toEqual([
      {
        type: "error",
        message: "gemini-prepay can't stream live. Try gemini-transcribe-live-1.",
        reason: "voice.model_cannot_stream",
        params: { model: "gemini-prepay", fallbackModel: "gemini-transcribe-live-1" },
      },
    ]);
  });

  it("codes a rate-limited close without flagging the view", async () => {
    const client = connect();
    await vi.waitFor(() => expect(upstreams).toHaveLength(1));
    firstUpstream().handlers.onClose(
      1011,
      "You exceeded your current quota, please check your plan and billing details.",
    );
    expect(await client.closed).toBe(1000);
    expect(client.messages).toEqual([
      {
        type: "error",
        message: GEMINI_RATE_LIMIT_MESSAGE,
        code: "rate-limit",
        reason: "voice.gemini_rate_limit",
      },
    ]);
    expect(await view()).toBeUndefined();
  });

  it("refuses without Gemini selected or without a key, before calling Gemini", async () => {
    await writeConfig({ engine: "host", gemini: { apiKey: KEY } });
    const daemon = connect();
    await daemon.closed;
    expect(daemon.messages).toEqual([
      {
        type: "error",
        message: "Choose Gemini Live in Settings first.",
        reason: "voice.choose_gemini_first",
      },
    ]);
    await writeConfig({ engine: "gemini" });
    const keyless = connect();
    await keyless.closed;
    expect(keyless.messages).toEqual([
      {
        type: "error",
        message: "Add a Gemini API key first.",
        reason: "voice.add_api_key_first",
      },
    ]);
    expect(upstreams).toHaveLength(0);
  });

  it("uses GEMINI_API_KEY from the environment when no key is saved", async () => {
    await writeConfig({ engine: "gemini" });
    env.GEMINI_API_KEY = "env-live-key-ENVK";
    const client = connect();
    const upstream = await ready(client);
    expect(upstream.apiKey).toBe("env-live-key-ENVK");
  });

  it("caps concurrent sessions", async () => {
    const clients = Array.from({ length: 4 }, () => connect());
    await vi.waitFor(() => expect(upstreams).toHaveLength(4));
    const extra = connect();
    expect(await extra.closed).toBe(1006);
    for (const client of clients) client.socket.close();
  });

  it("closes with 1009 and tears down upstream when a client message exceeds 64 KiB", async () => {
    const client = connect();
    const upstream = await ready(client);
    client.socket.send(new Uint8Array(64 * 1024 + 2));
    expect(await client.closed).toBe(1009);
    await vi.waitFor(() => expect(upstream.closed).toBe(true));
    expect(upstream.sent).toHaveLength(1);
  });

  it("rejects a malformed WebSocket upgrade handshake before opening upstream", async () => {
    const rawHandshake = async (version: string, key: string) => {
      const socket = net.connect(port, "127.0.0.1");
      const chunks: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      const ended = new Promise<void>((resolve) => socket.on("close", () => resolve()));
      await new Promise<void>((resolve) => socket.on("connect", () => resolve()));
      socket.write(
        `GET /api/voice-live HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: ${version}\r\nSec-WebSocket-Key: ${key}\r\n\r\n`,
      );
      await ended;
      return Buffer.concat(chunks).toString("utf8");
    };

    const badKey = await rawHandshake("13", "short");
    expect(badKey).toContain("400");
    expect(badKey).not.toContain("101");

    const legacyVersion = await rawHandshake("8", "dGhlIHNhbXBsZSBub25jZQ==");
    expect(legacyVersion).toContain("400");
    expect(legacyVersion).not.toContain("101");
    expect(upstreams).toHaveLength(0);
  });

  it("rejects messages exceeding 256 fragments without forwarding them", async () => {
    const maskedFrame = (opcode: number, payload: Buffer, fin: boolean) => {
      const mask = Buffer.from([1, 2, 3, 4]);
      const head = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | payload.length]);
      const body = Buffer.from(payload);
      for (let i = 0; i < body.length; i++) body[i] = body.readUInt8(i) ^ mask.readUInt8(i & 3);
      return Buffer.concat([head, mask, body]);
    };

    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    const ended = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    await new Promise<void>((resolve) => socket.on("connect", () => resolve()));
    socket.write(
      `GET /api/voice-live HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
    );
    await vi.waitFor(() => expect(Buffer.concat(chunks).toString()).toContain("101"));
    await vi.waitFor(() => expect(upstreams).toHaveLength(1));
    const upstream = firstUpstream();
    upstream.handlers.onOpen();
    upstream.emit(setupComplete);

    const fragments = [
      maskedFrame(0x2, Buffer.from([1, 2]), false),
      ...Array.from({ length: 256 }, () => maskedFrame(0x0, Buffer.alloc(0), false)),
      maskedFrame(0x0, Buffer.alloc(0), true),
    ];
    socket.write(Buffer.concat(fragments));
    await ended;
    await vi.waitFor(() => expect(upstream.closed).toBe(true));
    expect(upstream.sent).toHaveLength(1);
  });

  it("destroys a stalled client socket after the 1s close timeout on shutdown", async () => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    const ended = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    await new Promise<void>((resolve) => socket.on("connect", () => resolve()));
    socket.write(
      `GET /api/voice-live HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
    );
    await vi.waitFor(() => expect(Buffer.concat(chunks).toString()).toContain("101"));
    await vi.waitFor(() => expect(upstreams).toHaveLength(1));

    const started = performance.now();
    closeRoutes();
    await ended;
    expect(performance.now() - started).toBeLessThan(2500);
    expect(firstUpstream().closed).toBe(true);
  });

  it("answers client ping with pong and flushes final transcript on server shutdown", async () => {
    const client = connect();
    const upstream = await ready(client);
    client.socket.send(JSON.stringify({ type: "ping" }));
    await vi.waitFor(() => expect(client.messages).toContainEqual({ type: "pong" }));

    upstream.emit(final("Saved before restart."));
    await vi.waitFor(() =>
      expect(client.messages).toContainEqual({ type: "partial", text: "Saved before restart." }),
    );
    closeRoutes();
    expect(await client.closed).toBe(1000);
    expect(client.messages.at(-1)).toEqual({ type: "final", text: "Saved before restart." });
    expect(upstream.closed).toBe(true);
  });

  it("terminates a silent dead client after missing keepalive pings and logs structured events without secrets", async () => {
    const logs: VoiceLiveLogEvent[] = [];
    const voiceLive = createVoiceLive({
      read: async () => ({ engine: "gemini", gemini: { apiKey: KEY } }),
      env: {},
      pingIntervalMs: 40,
      onLog: (event) => logs.push(event),
      connect: (_url, _key, handlers) => {
        queueMicrotask(() => {
          handlers.onOpen();
          handlers.onMessage(JSON.stringify(setupComplete));
        });
        return { send: () => {}, close: () => {}, backlog: () => 0 };
      },
    });
    const pingServer = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    pingServer.on("upgrade", (req, socket, head) => {
      voiceLive.accept(req, socket, head);
    });
    await new Promise<void>((resolve) => pingServer.listen(0, "127.0.0.1", resolve));
    const pingPort = (pingServer.address() as net.AddressInfo).port;

    try {
      const raw = net.connect(pingPort, "127.0.0.1");
      raw.resume();
      const ended = new Promise<void>((resolve) => raw.on("close", () => resolve()));
      await new Promise<void>((resolve) => raw.on("connect", () => resolve()));
      raw.write(
        `GET /api/voice-live HTTP/1.1\r\nHost: 127.0.0.1:${pingPort}\r\nOrigin: http://127.0.0.1:${pingPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
      );
      await ended;
      expect(logs.some((entry) => entry.event === "client_ping_timeout")).toBe(true);
      expect(JSON.stringify(logs)).not.toContain(KEY);
    } finally {
      voiceLive.close();
      pingServer.closeAllConnections();
      await new Promise<void>((resolve) => pingServer.close(() => resolve()));
    }
  });
});

describe("readGeminiEvent", () => {
  it("reads setup, interim, final, and completion, treating a missing final text as empty", () => {
    expect(readGeminiEvent(JSON.stringify(setupComplete))).toMatchObject({ setupComplete: true });
    expect(readGeminiEvent(JSON.stringify(interim("hi")))).toMatchObject({
      interim: "hi",
      final: null,
    });
    expect(
      readGeminiEvent(JSON.stringify({ serverContent: { inputTranscription: {} } })),
    ).toMatchObject({ final: "" });
    expect(readGeminiEvent(JSON.stringify(generationComplete))).toMatchObject({
      turnComplete: true,
    });
    expect(
      readGeminiEvent(
        JSON.stringify({
          serverContent: {},
          voiceActivity: { type: "ACTIVITY_START", audioOffset: "0.2s" },
        }),
      ),
    ).toMatchObject({ activity: "start" });
    expect(readGeminiEvent("not json")).toBeNull();
  });
});
