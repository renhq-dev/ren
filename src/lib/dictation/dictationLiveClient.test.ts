import { flush as flushSolid } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { i18n, setLocale } from "../i18n/runtime";
import {
  createDictation,
  createDictationAnchor,
  liveQuotaFallbackMessage,
  previewDictation,
} from "./dictation";
import type { AudioCaptureHandlers } from "./dictationAudio";
import {
  createDictationLiveEngine,
  LIVE_CHUNK_SAMPLES,
  liveLostMessage,
  liveUnreachableMessage,
  dictationLiveUrl,
} from "./dictationLiveClient";
import { must } from "../../test/assert";

class FakeSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING;
  sent: (string | Int16Array)[] = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
  }
  send(data: string | Int16Array) {
    this.sent.push(typeof data === "string" ? data : Int16Array.from(data));
  }
  close() {
    this.readyState = WebSocket.CLOSED;
  }
  open() {
    this.readyState = WebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }
  serve(msg: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(msg) }));
  }
  drop() {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }
  texts() {
    return this.sent.filter((i): i is string => typeof i === "string").map((i) => JSON.parse(i));
  }
  audio() {
    return this.sent.filter((i): i is Int16Array => typeof i !== "string");
  }
}
const flush = () => new Promise((r) => setTimeout(r));
const OUT_OF_CREDIT =
  "Gemini's API key is out of credit. Add credit in Google AI Studio, or switch Voice dictation to Host.";

function setup({ host = true } = {}) {
  const sockets: FakeSocket[] = [];
  const audio: { handlers?: AudioCaptureHandlers } = {};
  const stop = vi.fn(async () => {});
  const onTranscript = vi.fn();
  const onError = vi.fn();
  const onNotice = vi.fn();
  const onQuota = vi.fn();
  const hostBytes: number[] = [];
  const daemon = {
    startDictationStream: vi.fn(async () => {}),
    sendDictationStreamChunk: vi.fn(
      async (_id: string, _seq: number, d: string) => void hostBytes.push(atob(d).length),
    ),
    finishDictationStream: vi.fn(async () => ({ text: "Transcribed on the host." })),
    cancelDictationStream: vi.fn(),
    subscribeDictationEvents: vi.fn(() => () => {}),
  };
  const dictation = createDictation({
    client: () => (host ? (daemon as never) : null),
    onNotice,
    onQuota,
    live: () =>
      createDictationLiveEngine({
        url: () => "ws://ren.test/api/voice-live",
        socket: (u) => {
          const s = new FakeSocket(u);
          sockets.push(s);
          return s as unknown as WebSocket;
        },
      }),
    onTranscript,
    onError,
    openCapture: (h) => ((audio.handlers = h), { ready: Promise.resolve(), stop }),
  });
  const draft = {
    text: "ping @Alpha now",
    mentions: [{ start: 5, end: 11, label: "Alpha", threadId: "a1" }],
  };
  const anchor = createDictationAnchor("a", draft, { start: 15, end: 15 });
  const speak = (sec: number) =>
    audio.handlers!.onSamples(new Float32Array(16000 * sec).fill(0.1), 16000);
  const begin = async () => {
    void dictation.start(anchor);
    await flush();
    must(sockets[0]).open();
  };
  return {
    dictation,
    sockets,
    draft,
    anchor,
    speak,
    begin,
    stop,
    onTranscript,
    onError,
    onNotice,
    onQuota,
    daemon,
    hostBytes,
  };
}

describe("dictationLiveClient & Gemini Live dictation", () => {
  it("closes a silent take immediately while connecting and ignores a late ready", async () => {
    const t = setup();
    const opening = t.dictation.start(t.anchor);
    await Promise.resolve();
    const socket = must(t.sockets[0]);
    expect(socket.readyState).toBe(WebSocket.CONNECTING);
    await t.dictation.finish();
    socket.serve({ type: "ready" });
    await opening;
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(t.dictation.phase()).toBe("idle");
    expect(t.onTranscript).toHaveBeenCalledExactlyOnceWith("", t.anchor);
    expect(t.onError).not.toHaveBeenCalled();
  });

  it("flushes a short take finished before ready and releases the pending final on a drop", async () => {
    const t = setup();
    await t.begin();
    const socket = must(t.sockets[0]);
    t.speak(0.05);
    const finishing = t.dictation.finish();
    await flush();
    expect(socket.texts()).toEqual([]);
    socket.serve({ type: "ready" });
    await flush();
    expect(socket.audio().map((chunk) => chunk.length)).toEqual([800]);
    expect(socket.texts()).toEqual([{ type: "finish" }]);
    socket.drop();
    await finishing;
    expect(t.dictation.phase()).toBe("idle");
    expect(t.onError).toHaveBeenCalledExactlyOnceWith(liveLostMessage());
    expect(t.onTranscript).not.toHaveBeenCalled();
  });

  it("rejects a final before ready without delivering unsolicited text", async () => {
    const t = setup();
    const opening = t.dictation.start(t.anchor);
    await Promise.resolve();
    const socket = must(t.sockets[0]);
    socket.open();
    socket.serve({ type: "partial", text: "early" });
    expect(t.dictation.partial()).toBe("");
    socket.serve({ type: "final", text: "unexpected" });
    await opening;
    expect(t.onTranscript).not.toHaveBeenCalled();
    expect(t.onError).toHaveBeenCalledExactlyOnceWith(liveUnreachableMessage());
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  });

  it.each(["open", "finish"])(
    "releases a stalled %s even after malformed messages",
    async (phase) => {
      vi.useFakeTimers();
      try {
        const t = setup();
        const opening = t.dictation.start(t.anchor);
        await Promise.resolve();
        const socket = must(t.sockets[0]);
        socket.open();
        t.speak(0.2);
        if (phase === "finish") {
          socket.serve({ type: "ready" });
          await opening;
        }
        expect(vi.getTimerCount()).toBe(phase === "open" ? 1 : 0);
        const finishing = t.dictation.finish();
        await vi.advanceTimersByTimeAsync(0);
        socket.serve({ type: "final", text: null });
        socket.dispatchEvent(new MessageEvent("message", { data: "{" }));
        await vi.advanceTimersByTimeAsync(30_000);
        await Promise.all([opening, finishing]);
        expect(t.onError).toHaveBeenCalledExactlyOnceWith(
          phase === "open" ? liveUnreachableMessage() : liveLostMessage(),
        );
        expect(t.dictation.phase()).toBe("idle");
        expect(socket.readyState).toBe(WebSocket.CLOSED);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("buffers audio until ready, streams 100ms chunks + partials, commits final, and cancels cleanly", async () => {
    const t = setup();
    await t.begin();
    t.speak(0.25);
    expect(must(t.sockets[0]).audio()).toEqual([]);
    must(t.sockets[0]).serve({ type: "ready" });
    await flush();
    expect(
      must(t.sockets[0])
        .audio()
        .map((c) => c.length),
    ).toEqual([LIVE_CHUNK_SAMPLES, LIVE_CHUNK_SAMPLES]);
    must(t.sockets[0]).serve({ type: "partial", text: "and ship it" });
    flushSolid();
    expect(previewDictation(t.draft, t.anchor, t.dictation.partial()).spoken).toBe("and ship it");
    void t.dictation.finish();
    await flush();
    must(t.sockets[0]).serve({ type: "final", text: "And ship it." });
    await flush();
    expect([t.onTranscript.mock.calls, t.dictation.phase(), must(t.sockets[0]).readyState]).toEqual(
      [[["And ship it.", t.anchor]], "idle", WebSocket.CLOSED],
    );

    const c = setup();
    await c.begin();
    must(c.sockets[0]).serve({ type: "ready" });
    c.dictation.cancel();
    must(c.sockets[0]).serve({ type: "final", text: "drop" });
    await flush();
    expect([must(c.sockets[0]).texts(), c.onTranscript.mock.calls.length]).toEqual([
      [{ type: "cancel" }],
      0,
    ]);
  });

  it("settles a canceled finish without delivering a delayed transcript", async () => {
    const t = setup();
    await t.begin();
    const socket = must(t.sockets[0]);
    socket.serve({ type: "ready" });
    await flush();
    t.speak(0.2);
    const finishing = t.dictation.finish();
    await flush();
    expect(socket.texts()).toEqual([{ type: "finish" }]);
    t.dictation.cancel();
    socket.serve({ type: "final", text: "late" });
    await finishing;
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(t.onTranscript).not.toHaveBeenCalled();
    expect(t.onError).not.toHaveBeenCalled();
  });

  it("reports connection drops before/after ready and falls back to host dictation on quota mid-take without retrying Gemini", async () => {
    for (const [ready, msg] of [
      [false, liveUnreachableMessage()],
      [true, liveLostMessage()],
    ] as const) {
      const t = setup();
      await t.begin();
      if (ready) must(t.sockets[0]).serve({ type: "ready" });
      must(t.sockets[0]).drop();
      await flush();
      expect(t.onError).toHaveBeenCalledExactlyOnceWith(msg);
    }

    const fb = setup();
    await fb.begin();
    must(fb.sockets[0]).serve({ type: "ready" });
    fb.speak(0.3);
    must(fb.sockets[0]).serve({ type: "error", message: OUT_OF_CREDIT, code: "quota" });
    flushSolid();
    expect([fb.dictation.engine(), fb.onQuota.mock.calls.length]).toEqual(["host", 1]);
    await flush();
    fb.speak(0.1);
    await fb.dictation.finish();
    expect(fb.hostBytes.reduce((s, n) => s + n, 0) / 2 / 16000).toBeCloseTo(0.4, 3);
    expect([
      fb.onTranscript.mock.calls[0]?.[0],
      fb.onNotice.mock.calls[0]?.[0],
      fb.onError.mock.calls.length,
    ]).toEqual(["Transcribed on the host.", liveQuotaFallbackMessage(), 0]);

    const rl = setup();
    await rl.begin();
    must(rl.sockets[0]).serve({ type: "ready" });
    must(rl.sockets[0]).serve({ type: "error", message: "rate limit", code: "rate-limit" });
    expect([
      rl.daemon.startDictationStream.mock.calls.length,
      rl.onError.mock.calls[0]?.[0],
    ]).toEqual([0, "rate limit"]);

    await setLocale("en-XA");
    try {
      const localizedRl = setup();
      await localizedRl.begin();
      must(localizedRl.sockets[0]).serve({ type: "ready" });
      must(localizedRl.sockets[0]).serve({
        type: "error",
        message: "Gemini rate limit reached. Try again shortly",
        code: "rate-limit",
        reason: "voice.gemini_rate_limit",
      });
      expect(localizedRl.daemon.startDictationStream.mock.calls.length).toBe(0);
      expect(localizedRl.onError.mock.calls[0]?.[0]).toBe(
        i18n().t("errors.dictation.geminiRateLimit"),
      );

      const localizedFb = setup();
      localizedFb.daemon.startDictationStream.mockRejectedValueOnce(new Error("Not connected"));
      await localizedFb.begin();
      must(localizedFb.sockets[0]).serve({ type: "ready" });
      localizedFb.speak(0.2);
      must(localizedFb.sockets[0]).serve({
        type: "error",
        message: OUT_OF_CREDIT,
        code: "quota",
        reason: "voice.gemini_quota",
      });
      await flush();
      expect(localizedFb.onError.mock.calls[0]?.[0]).toBe(
        `${i18n().t("errors.dictation.geminiQuota")} ${i18n().t("errors.common.notConnected")}`,
      );
    } finally {
      await setLocale("en");
    }
  });

  it("builds WS URL from page scheme and settles pending open/finish on cancel/release", async () => {
    expect([
      dictationLiveUrl({ protocol: "https:", host: "ren.ts.net" }),
      dictationLiveUrl({ protocol: "http:", host: "127.0.0.1:5173" }),
    ]).toEqual(["wss://ren.ts.net/api/voice-live", "ws://127.0.0.1:5173/api/voice-live"]);
    const engine = createDictationLiveEngine({
      url: () => "ws://ren.test/api/voice-live",
      socket: (u) => new FakeSocket(u) as unknown as WebSocket,
    });
    const live = engine({ onPartial: vi.fn(), onError: vi.fn() });
    const open = live.open();
    live.cancel();
    await expect(open).rejects.toThrow("Live dictation was canceled.");
  });
});
