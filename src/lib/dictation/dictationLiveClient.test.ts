import { createRoot, createSignal, flush as flushSolid } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { i18n, setLocale } from "../i18n/runtime";
import {
  bindDictationGuards,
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
  liveLostPartialMessage,
  liveUnreachableMessage,
  dictationLiveUrl,
} from "./dictationLiveClient";
import { must } from "../../test/assert";

class FakeSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING;
  bufferedAmount = 0;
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

function setup({
  host = true,
  reconnectDelaysMs = [400, 1200] as readonly number[],
  now = () => Date.now(),
} = {}) {
  const sockets: FakeSocket[] = [];
  const audio: { handlers?: AudioCaptureHandlers } = {};
  const networkWakeHandlers = new Set<() => void>();
  const watchNetwork = (handler: () => void) => {
    networkWakeHandlers.add(handler);
    return () => {
      networkWakeHandlers.delete(handler);
    };
  };
  const triggerNetworkWake = () => {
    for (const handler of Array.from(networkWakeHandlers)) handler();
  };
  const stop = vi.fn(async () => {});
  const onTranscript = vi.fn();
  const onError = vi.fn();
  const onNotice = vi.fn();
  const onQuota = vi.fn();
  const hostBytes: number[] = [];
  const daemon = {
    startDictationStream: vi.fn(async (_id: string, _format: string) => {}),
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
    liveReconnectDelaysMs: reconnectDelaysMs,
    onNetworkWake: watchNetwork,
    live: () =>
      createDictationLiveEngine({
        url: () => "ws://ren.test/api/voice-live",
        onNetworkWake: watchNetwork,
        now,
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
    triggerNetworkWake,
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

  it("flushes a short take finished before ready and releases the pending final when reconnects fail", async () => {
    const t = setup({ reconnectDelaysMs: [] });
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
        const t = setup({ reconnectDelaysMs: [] });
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
      const t = setup({ reconnectDelaysMs: [] });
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

  it("reconnects transparently mid-recording, keeps prior transcript, and replays only un-transcribed tail audio", async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ reconnectDelaysMs: [400, 1200] });
      const opening = t.dictation.start(t.anchor);
      await Promise.resolve();
      const first = must(t.sockets[0]);
      first.open();
      first.serve({ type: "ready" });
      await opening;

      t.speak(0.3);
      first.serve({ type: "partial", text: "We got a bug" });
      flushSolid();
      expect(t.dictation.partial()).toBe("We got a bug");

      t.speak(0.2);
      first.drop();
      flushSolid();
      expect(t.dictation.phase()).toBe("recording");
      expect(t.dictation.partial()).toBe("We got a bug");
      expect(t.onError).not.toHaveBeenCalled();

      t.speak(0.1);
      await vi.advanceTimersByTimeAsync(400);
      expect(t.sockets).toHaveLength(2);
      const second = must(t.sockets[1]);
      second.open();
      second.serve({ type: "ready" });
      await Promise.resolve();

      const replayedSamples = second.audio().reduce((sum, chunk) => sum + chunk.length, 0);
      expect(replayedSamples).toBe(16000 * 0.3);

      second.serve({ type: "partial", text: "on Tailscale iOS" });
      flushSolid();
      expect(t.dictation.partial()).toBe("We got a bug on Tailscale iOS");

      const finishing = t.dictation.finish();
      await vi.advanceTimersByTimeAsync(0);
      second.serve({ type: "final", text: "on Tailscale iOS." });
      await finishing;

      expect(t.onTranscript).toHaveBeenCalledExactlyOnceWith(
        "We got a bug on Tailscale iOS.",
        t.anchor,
      );
      expect(t.onError).not.toHaveBeenCalled();
      expect(t.dictation.phase()).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });

  it("wakes reconnect immediately on finish or network recovery and salvages partial text if all retries fail", async () => {
    vi.useFakeTimers();
    try {
      const recovered = setup({ reconnectDelaysMs: [400, 1200] });
      const openRecovered = recovered.dictation.start(recovered.anchor);
      await Promise.resolve();
      const r0 = must(recovered.sockets[0]);
      r0.open();
      r0.serve({ type: "ready" });
      await openRecovered;
      recovered.speak(0.2);
      r0.serve({ type: "partial", text: "First sentence." });
      recovered.speak(0.2);
      r0.drop();

      const finishRecovered = recovered.dictation.finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(recovered.sockets).toHaveLength(2);
      const r1 = must(recovered.sockets[1]);
      r1.open();
      r1.serve({ type: "ready" });
      await vi.advanceTimersByTimeAsync(0);
      r1.serve({ type: "final", text: "Second sentence." });
      await finishRecovered;
      expect(recovered.onTranscript).toHaveBeenCalledExactlyOnceWith(
        "First sentence. Second sentence.",
        recovered.anchor,
      );
      expect(recovered.onError).not.toHaveBeenCalled();

      const salvaged = setup({ reconnectDelaysMs: [400] });
      const openSalvaged = salvaged.dictation.start(salvaged.anchor);
      await Promise.resolve();
      const s0 = must(salvaged.sockets[0]);
      s0.open();
      s0.serve({ type: "ready" });
      await openSalvaged;
      salvaged.speak(0.2);
      s0.serve({ type: "partial", text: "Keep this part" });
      s0.drop();
      salvaged.triggerNetworkWake();
      expect(salvaged.sockets).toHaveLength(2);
      must(salvaged.sockets[1]).drop();
      await vi.advanceTimersByTimeAsync(0);
      flushSolid();

      expect(salvaged.onTranscript).toHaveBeenCalledExactlyOnceWith(
        "Keep this part",
        salvaged.anchor,
      );
      expect(salvaged.onError).toHaveBeenCalledExactlyOnceWith(liveLostPartialMessage());
      expect(salvaged.dictation.notice()).toBe(liveLostPartialMessage());
      expect(salvaged.dictation.phase()).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });

  it("detects wedged sockets via bufferedAmount stalls and network-wake ping probes", async () => {
    vi.useFakeTimers();
    try {
      let clock = 1000;
      const stalled = setup({ reconnectDelaysMs: [400], now: () => clock });
      const openStalled = stalled.dictation.start(stalled.anchor);
      await Promise.resolve();
      const s0 = must(stalled.sockets[0]);
      s0.open();
      s0.serve({ type: "ready" });
      await openStalled;
      s0.serve({ type: "partial", text: "Before stall" });

      s0.bufferedAmount = 70 * 1024;
      stalled.speak(0.1);
      clock += 2000;
      s0.bufferedAmount = 0;
      stalled.speak(0.1);
      expect(stalled.sockets).toHaveLength(1);

      s0.bufferedAmount = 70 * 1024;
      for (let i = 0; i < 40; i++) stalled.speak(0.04);
      clock += 4000;
      for (let i = 0; i < 3; i++) stalled.speak(0.04);
      await vi.advanceTimersByTimeAsync(400);
      expect(stalled.sockets).toHaveLength(2);
      const s1 = must(stalled.sockets[1]);
      s1.open();
      s1.serve({ type: "ready" });
      await Promise.resolve();
      const replayedAfterStall = s1.audio().reduce((sum, chunk) => sum + chunk.length, 0);
      expect(replayedAfterStall).toBe(Math.floor((43 * 640 + 3200) / 1600) * 1600);
      stalled.dictation.cancel();

      const probed = setup({ reconnectDelaysMs: [400] });
      const openProbed = probed.dictation.start(probed.anchor);
      await Promise.resolve();
      const p0 = must(probed.sockets[0]);
      p0.open();
      p0.serve({ type: "ready" });
      await openProbed;

      probed.triggerNetworkWake();
      expect(p0.texts()).toEqual([{ type: "ping" }]);
      p0.serve({ type: "pong" });
      await vi.advanceTimersByTimeAsync(3500);
      expect(probed.sockets).toHaveLength(1);

      probed.triggerNetworkWake();
      expect(p0.texts()).toEqual([{ type: "ping" }, { type: "ping" }]);
      await vi.advanceTimersByTimeAsync(3000);
      await vi.advanceTimersByTimeAsync(400);
      expect(probed.sockets).toHaveLength(2);
      probed.dictation.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it("salvages prior partial text on non-recoverable errors and failed quota fallback, but discards on explicit cancel", async () => {
    const rl = setup();
    await rl.begin();
    must(rl.sockets[0]).serve({ type: "ready" });
    must(rl.sockets[0]).serve({ type: "partial", text: "Spoken before limit" });
    must(rl.sockets[0]).serve({ type: "error", message: "rate limit", code: "rate-limit" });
    expect(rl.onTranscript).toHaveBeenCalledExactlyOnceWith("Spoken before limit", rl.anchor);
    expect(rl.onError).toHaveBeenCalledExactlyOnceWith(
      "rate limit Kept what was transcribed so far.",
    );

    const fb = setup();
    fb.daemon.startDictationStream.mockRejectedValueOnce(new Error("Host offline"));
    await fb.begin();
    must(fb.sockets[0]).serve({ type: "ready" });
    fb.speak(0.2);
    must(fb.sockets[0]).serve({ type: "partial", text: "Spoken before quota" });
    must(fb.sockets[0]).serve({ type: "error", message: OUT_OF_CREDIT, code: "quota" });
    await flush();
    expect(fb.onTranscript).toHaveBeenCalledExactlyOnceWith("Spoken before quota", fb.anchor);
    expect(fb.onError).toHaveBeenCalledExactlyOnceWith(
      `${OUT_OF_CREDIT} Host offline Kept what was transcribed so far.`,
    );

    const canceled = setup();
    await canceled.begin();
    must(canceled.sockets[0]).serve({ type: "ready" });
    must(canceled.sockets[0]).serve({ type: "partial", text: "Drop me" });
    canceled.dictation.cancel();
    expect(canceled.onTranscript).not.toHaveBeenCalled();
    expect(canceled.onError).not.toHaveBeenCalled();
  });

  it("replays unsent queued and socket-buffered samples after a delayed partial, and salvages quota fallback on offline guard", async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ reconnectDelaysMs: [400] });
      const opening = t.dictation.start(t.anchor);
      await Promise.resolve();
      const first = must(t.sockets[0]);
      first.open();
      first.serve({ type: "ready" });
      await opening;

      t.speak(0.2);
      first.bufferedAmount = 6400;
      t.speak(0.16);
      first.serve({ type: "partial", text: "Earlier words" });
      first.drop();
      await vi.advanceTimersByTimeAsync(400);
      expect(t.sockets).toHaveLength(2);
      const second = must(t.sockets[1]);
      second.open();
      second.serve({ type: "ready" });
      await Promise.resolve();
      const finishing = t.dictation.finish();
      await vi.advanceTimersByTimeAsync(0);
      const replayed = second.audio().reduce((sum, chunk) => sum + chunk.length, 0);
      expect(replayed).toBe(960 + 3200);
      second.serve({ type: "final", text: "tail words" });
      await finishing;
      expect(t.onTranscript).toHaveBeenCalledExactlyOnceWith("Earlier words tail words", t.anchor);

      const longOpen = setup({ reconnectDelaysMs: [400, 400] });
      const openLong = longOpen.dictation.start(longOpen.anchor);
      await Promise.resolve();
      const l0 = must(longOpen.sockets[0]);
      l0.open();
      l0.serve({ type: "ready" });
      await openLong;
      l0.drop();
      await vi.advanceTimersByTimeAsync(400);
      expect(longOpen.sockets).toHaveLength(2);
      longOpen.speak(25);
      must(longOpen.sockets[1]).drop();
      await vi.advanceTimersByTimeAsync(400);
      expect(longOpen.sockets).toHaveLength(3);
      const l2 = must(longOpen.sockets[2]);
      l2.open();
      l2.serve({ type: "ready" });
      await Promise.resolve();
      const sentSamples = l2.audio().reduce((sum, chunk) => sum + chunk.length, 0);
      expect(sentSamples).toBe(16000 * 25);
      longOpen.dictation.cancel();

      const finishDrop = setup({ reconnectDelaysMs: [400] });
      const openFinishDrop = finishDrop.dictation.start(finishDrop.anchor);
      await Promise.resolve();
      const f0 = must(finishDrop.sockets[0]);
      f0.open();
      f0.serve({ type: "ready" });
      await openFinishDrop;
      finishDrop.speak(4);
      const finishingDrop = finishDrop.dictation.finish();
      await vi.advanceTimersByTimeAsync(0);
      f0.serve({ type: "partial", text: "First phrase" });
      f0.drop();
      await vi.advanceTimersByTimeAsync(400);
      expect(finishDrop.sockets).toHaveLength(2);
      const f1 = must(finishDrop.sockets[1]);
      f1.open();
      f1.serve({ type: "ready" });
      await vi.advanceTimersByTimeAsync(0);
      const finishReplayed = f1.audio().reduce((sum, chunk) => sum + chunk.length, 0);
      expect(finishReplayed).toBe(16000 * 4);
      f1.serve({ type: "final", text: "First phrase and the remaining speech." });
      await finishingDrop;
      expect(finishDrop.onTranscript).toHaveBeenCalledExactlyOnceWith(
        "First phrase and the remaining speech.",
        finishDrop.anchor,
      );
      expect(finishDrop.onError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }

    let hostEvents: { onPartial?: (payload: { dictationId: string; text: string }) => void } = {};
    const fb = setup();
    fb.daemon.subscribeDictationEvents.mockImplementation(((events: typeof hostEvents) => {
      hostEvents = events;
      return () => {};
    }) as never);
    const [isOffline, setIsOffline] = createSignal(false);
    const disposeGuard = createRoot((dispose) => {
      bindDictationGuards(fb.dictation, {
        sessionKey: () => "a",
        held: () => false,
        locked: () => false,
        offline: isOffline,
        offlineHostMessage: "Lost",
        offlineHostPartialMessage: "Lost but kept.",
      });
      return dispose;
    });
    try {
      await fb.begin();
      must(fb.sockets[0]).serve({ type: "ready" });
      fb.speak(0.2);
      must(fb.sockets[0]).serve({
        type: "partial",
        text: "First sentence. Second sentence. Third sentence.",
      });
      must(fb.sockets[0]).serve({ type: "error", message: OUT_OF_CREDIT, code: "quota" });
      flushSolid();
      expect(fb.dictation.engine()).toBe("host");
      const hostStreamId = fb.daemon.startDictationStream.mock.calls[0]?.[0] ?? "";
      hostEvents.onPartial?.({ dictationId: hostStreamId, text: "First sentence." });
      flushSolid();
      setIsOffline(true);
      flushSolid();
      expect(fb.onTranscript).toHaveBeenCalledExactlyOnceWith(
        "First sentence. Second sentence. Third sentence.",
        fb.anchor,
      );
      expect(fb.onError).toHaveBeenCalledExactlyOnceWith("Lost but kept.");
    } finally {
      disposeGuard();
    }
  });
});
