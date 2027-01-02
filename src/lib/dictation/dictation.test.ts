import { createRoot, createSignal, flush as flushSolid } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/runtime";
import {
  bindDictationGuards,
  createDictation,
  createDictationAnchor,
  createWaveform,
  DICTATION_FORMAT,
  encodePcm16Base64,
  formatDictationTime,
  previewDictation,
  spliceDictationText,
  WAVEFORM_BARS,
} from "./dictation";
import { canDictate } from "./dictationSupport";
import {
  createDownsampler,
  describeMicrophoneError,
  MicrophoneError,
  openMicrophone,
  type AudioCaptureHandlers,
} from "./dictationAudio";
import type { DraftMentionBinding } from "../composer/mentionWire";
import type { DictationEventHandlers } from "../daemon/daemon";
import { must } from "../../test/assert";

const downsampleToPcm16 = (samples: Float32Array, inputRate: number) =>
  createDownsampler(inputRate)(samples, true);
const tone = (frequency: number, rate: number, seconds = 0.25, gain = 0.5) =>
  Float32Array.from(
    { length: Math.round(rate * seconds) },
    (_, i) => gain * Math.sin((2 * Math.PI * frequency * i) / rate),
  );
const settled = (pcm: Int16Array) => pcm.subarray(200, pcm.length - 200);
const rms = (pcm: Int16Array) =>
  Math.sqrt(pcm.reduce((sum, v) => sum + (v / 32768) ** 2, 0) / pcm.length);
const decodeBytes = (base64: string) => Array.from(atob(base64), (c) => c.charCodeAt(0));
const flush = () => new Promise((resolve) => setTimeout(resolve));

function deferred<T>() {
  const pending = Promise.withResolvers<T>();
  pending.promise.catch(() => {});
  return pending;
}

describe("audio DSP, encoding, waveform, and availability", () => {
  it.each([48000, 44100, 24000, 8000])(
    "preserves 1 kHz tone from %i Hz and batches identically",
    (rate) => {
      const samples = tone(1000, rate);
      const whole = downsampleToPcm16(samples, rate);
      const expected = downsampleToPcm16(tone(1000, 16000), 16000);
      expect(whole.length).toBe(expected.length);
      expect(
        settled(whole).reduce(
          (m, v, i) => Math.max(m, Math.abs(v - must(settled(expected)[i]))),
          0,
        ),
      ).toBeLessThan(330);
    },
  );

  it.each([48000, 44100])("attenuates 12 kHz aliasing from %i Hz", (rate) => {
    expect(rms(settled(downsampleToPcm16(tone(12000, rate), rate)))).toBeLessThan(0.005);
  });

  it("clamps overdriven audio, encodes little-endian PCM16 slices, and updates waveform across sample rates", () => {
    expect([...downsampleToPcm16(Float32Array.of(0, 1, -1, 2, -2), 16000)]).toEqual([
      0, 32767, -32768, 32767, -32768,
    ]);
    expect(decodeBytes(encodePcm16Base64(Int16Array.of(1, -2, 32767, -32768)))).toEqual([
      0x01, 0x00, 0xfe, 0xff, 0xff, 0x7f, 0x00, 0x80,
    ]);
    expect(decodeBytes(encodePcm16Base64(Int16Array.of(9, 8, 7).subarray(1, 2)))).toEqual([8, 0]);

    const slow = createWaveform(4, 0.075);
    const fast = createWaveform(4, 0.075);
    slow.push(new Float32Array(16000 * 0.3).fill(0.05), 16000);
    fast.push(new Float32Array(48000 * 0.3).fill(0.05), 48000);
    expect(fast.levels()).toEqual(slow.levels());
    expect([0, 7, 62, 600].map(formatDictationTime)).toEqual(["0:00", "0:07", "1:02", "10:00"]);
    expect(
      canDictate({
        isSecureContext: false,
        navigator: { mediaDevices: { getUserMedia: async () => ({}) as MediaStream } },
      }),
    ).toBe(false);
    expect(
      describeMicrophoneError(Object.assign(new Error("raw"), { name: "NotAllowedError" })),
    ).toMatch(/blocked/);
  });
});

describe("openMicrophone", () => {
  type TapProcessor = {
    port: { onmessage?: (e: { data: unknown }) => void; postMessage: (d: unknown) => void };
    process: (inputs: Float32Array[][]) => boolean;
  };
  let tapProcessorClass: (new () => TapProcessor) | null = null;

  async function loadTapProcessor(): Promise<new () => TapProcessor> {
    if (tapProcessorClass) return tapProcessorClass;
    const registered: { ctor: (new () => TapProcessor) | null } = { ctor: null };
    class WorkletProcessor {
      port = { postMessage: () => {} };
    }
    vi.stubGlobal("AudioWorkletProcessor", WorkletProcessor);
    vi.stubGlobal("registerProcessor", (name: string, ctor: new () => TapProcessor) => {
      if (name === "ren-dictation-tap") registered.ctor = ctor;
    });
    await import("./dictationTap.worklet.js");
    if (!registered.ctor) throw new Error("tap worklet did not register");
    tapProcessorClass = registered.ctor;
    return registered.ctor;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function openFake({ answersFlush = true, rate = 48000, rejectRate = false } = {}) {
    vi.stubGlobal("sampleRate", rate);
    const requested: (number | undefined)[] = [];
    let createProcessor!: () => TapProcessor;
    let processor!: TapProcessor;
    const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const close = vi.fn(async () => {});
    const portClose = vi.fn();
    const node = { connect: () => {}, disconnect: vi.fn() };
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) },
    });
    vi.stubGlobal(
      "AudioContext",
      class {
        sampleRate: number;
        constructor(options?: AudioContextOptions) {
          requested.push(options?.sampleRate);
          this.sampleRate = rejectRate ? (options?.sampleRate ?? rate) : rate;
        }
        destination = node;
        audioWorklet = {
          addModule: async (url: string) => {
            expect(url).toMatch(/dictationTap\.worklet\.js/);
            expect(url).not.toMatch(/^(?:blob|data):/);
            const Processor = await loadTapProcessor();
            createProcessor = () => new Processor();
          },
        };
        resume = async () => {};
        close = close;
        createMediaStreamSource = () => {
          if (rejectRate && this.sampleRate !== rate)
            throw new DOMException("Rate mismatch", "NotSupportedError");
          return node;
        };
      },
    );
    vi.stubGlobal(
      "AudioWorkletNode",
      class {
        connect = node.connect;
        disconnect = node.disconnect;
        port = {
          close: portClose,
          postMessage: (data: unknown) => {
            if (answersFlush) queueMicrotask(() => processor.port.onmessage!({ data }));
          },
        };
        constructor() {
          processor = createProcessor();
          processor.port.postMessage = (data) =>
            queueMicrotask(() =>
              (this.port as unknown as { onmessage: (e: { data: unknown }) => void }).onmessage({
                data: structuredClone(data),
              }),
            );
        }
      },
    );
    const batches: Float32Array[] = [];
    const microphone = openMicrophone({
      onSamples: (s, sampleRate) => {
        expect(sampleRate).toBe(rate);
        batches.push(s);
      },
      onEnded: () => {},
    });
    await microphone.ready;
    return {
      microphone,
      requested,
      batches,
      track,
      close,
      portClose,
      disconnect: node.disconnect,
      render: (frames: number) => {
        for (let i = 0; i < frames; i += 128)
          processor.process([[new Float32Array(128).fill((i + 128) / 4096)]]);
      },
    };
  }

  it("closes the audio context on denial and drops a stream granted after cancellation", async () => {
    const permission = deferred<MediaStream>();
    const close = vi.fn(async () => {});
    const getUserMedia = vi.fn(() => permission.promise).mockRejectedValueOnce(new Error("denied"));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal(
      "AudioContext",
      class {
        resume = async () => {};
        close = close;
      },
    );
    const handlers = { onSamples: vi.fn(), onEnded: vi.fn() };
    await expect(openMicrophone(handlers).ready).rejects.toBeInstanceOf(MicrophoneError);
    expect(close).toHaveBeenCalledOnce();
    const capture = openMicrophone(handlers);
    await capture.stop();
    const stop = vi.fn();
    permission.resolve({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await capture.ready;
    expect(close).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("does not create a tap when cancelled while loading its module", async () => {
    const module = deferred<void>();
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    const addModule = vi.fn(() => module.promise);
    const worklet = vi.fn();
    vi.stubGlobal("AudioWorkletNode", worklet);
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) },
    });
    vi.stubGlobal(
      "AudioContext",
      class {
        audioWorklet = { addModule };
        createMediaStreamSource = () => ({ disconnect: vi.fn() });
        resume = async () => {};
        close = async () => {};
      },
    );
    const capture = openMicrophone({ onSamples: vi.fn(), onEnded: () => void capture.stop() });
    await Promise.resolve();
    expect(addModule).toHaveBeenCalledOnce();
    track.dispatchEvent(new Event("ended"));
    expect(track.stop).toHaveBeenCalledOnce();
    module.resolve();
    await capture.ready;
    expect(worklet).not.toHaveBeenCalled();
  });

  it("cancels an outstanding flush and releases both nodes and the port once", async () => {
    const t = await openFake({ answersFlush: false });
    vi.useFakeTimers();
    try {
      const flushing = t.microphone.stop({ flush: true });
      await t.microphone.stop();
      expect(vi.getTimerCount()).toBe(0);
      await flushing;
      expect(t.track.stop).toHaveBeenCalledOnce();
      expect(t.portClose).toHaveBeenCalledOnce();
      expect(t.disconnect).toHaveBeenCalledTimes(2);
      expect(t.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers 16 kHz audio in 40 ms batches and flushes the remaining frames", async () => {
    const capture = await openFake({ rate: 16000 });
    expect(capture.requested).toEqual([16000]);
    capture.render(768);
    await capture.microphone.stop({ flush: true });
    expect(capture.batches.map((batch) => batch.length)).toEqual([640, 128]);
  });

  it("reuses the microphone at the default rate when the browser rejects cross-rate capture", async () => {
    const capture = await openFake({ rejectRate: true });
    expect(capture.requested).toEqual([16000, undefined]);
    expect(capture.close).toHaveBeenCalledOnce();
    expect(capture.track.stop).not.toHaveBeenCalled();
    capture.render(2048);
    await capture.microphone.stop({ flush: true });
    expect(capture.batches[0]?.length).toBe(2048);
    expect(capture.close).toHaveBeenCalledTimes(2);
    expect(capture.track.stop).toHaveBeenCalledOnce();
  });

  it("flushes tail on stop({flush:true}), drops on discard, and closes when worklet ignores flush", async () => {
    const flushed = await openFake();
    flushed.render(2048 + 384);
    await flushed.microphone.stop({ flush: true });
    expect([flushed.batches.map((b) => b.length), flushed.close.mock.calls.length]).toEqual([
      [2048, 384],
      1,
    ]);

    const dropped = await openFake();
    dropped.render(384);
    void dropped.microphone.stop();
    await flush();
    expect([dropped.batches, dropped.close.mock.calls.length]).toEqual([[], 1]);

    const stuck = await openFake({ answersFlush: false });
    await stuck.microphone.stop({ flush: true });
    expect(stuck.close).toHaveBeenCalledOnce();
  });

  it("removes track ended listeners on stop and clears the flush timeout when flush wins", async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    const flushed = await openFake();
    expect(flushed.track.addEventListener).toHaveBeenCalledTimes(1);
    const [eventName, handler] = must(flushed.track.addEventListener.mock.calls[0]);
    expect(eventName).toBe("ended");

    setTimeoutSpy.mockClear();
    clearTimeoutSpy.mockClear();
    await flushed.microphone.stop({ flush: true });

    expect(flushed.track.removeEventListener).toHaveBeenCalledWith("ended", handler);
    const flushTimerCall = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 100);
    expect(flushTimerCall).toBeGreaterThanOrEqual(0);
    const flushTimerHandle = setTimeoutSpy.mock.results[flushTimerCall]?.value;
    expect(clearTimeoutSpy).toHaveBeenCalledWith(flushTimerHandle);

    const discarded = await openFake();
    const [, discardHandler] = must(discarded.track.addEventListener.mock.calls[0]);
    await discarded.microphone.stop();
    expect(discarded.track.removeEventListener).toHaveBeenCalledWith("ended", discardHandler);
  });
});

describe("spliceDictationText & previewDictation", () => {
  const mention = (text: string, label: string): DraftMentionBinding => {
    const start = text.indexOf(`@${label}`);
    return { start, end: start + label.length + 1, label, threadId: "abc1234" };
  };
  const insert = (
    marked: string,
    transcript: string,
    mentions: readonly DraftMentionBinding[] = [],
  ) => {
    const start = marked.indexOf("|");
    const end = marked.lastIndexOf("|");
    const text = marked.replaceAll("|", "");
    const draft = { text, mentions };
    return spliceDictationText(
      draft,
      createDictationAnchor("a", draft, { start, end: start === end ? end : end - 1 }),
      transcript,
    );
  };

  it("handles spacing, punctuation, selection replacement, mention shifting/replacement, and stale-anchor append", () => {
    expect(insert("Fix|today", "this")?.text).toBe("Fix this today");
    expect(insert("Fix|, please", "this")?.text).toBe("Fix this, please");
    expect(insert("Use |the old| parser", "a new")?.text).toBe("Use a new parser");
    expect(insert("Fix |this|", " \n ")).toBeNull();

    const text = "Ask @Sidebar about @Router";
    const mentions = [mention(text, "Sidebar"), mention(text, "Router")];
    const shifted = insert("Ask @Sidebar| about @Router", "and the team", mentions)!;
    expect(shifted.mentions.map((m) => shifted.text.slice(m.start, m.end))).toEqual([
      "@Sidebar",
      "@Router",
    ]);
    const replaced = insert("Ask @Si|deb|ar now", "everyone", [
      mention("Ask @Sidebar now", "Sidebar"),
    ])!;
    expect([replaced.text, replaced.mentions]).toEqual(["Ask everyone now", []]);

    const anchor = createDictationAnchor("a", { text: "Old", mentions: [] }, { start: 0, end: 3 });
    expect(spliceDictationText({ text: "Restored", mentions: [] }, anchor, "more")?.text).toBe(
      "Restored more",
    );

    const draft = {
      text: "/compact @Sidebar",
      mentions: [mention("/compact @Sidebar", "Sidebar")],
    };
    const preview = previewDictation(
      draft,
      createDictationAnchor("a", draft, { start: 9, end: 9 }),
      "ship",
      [{ name: "compact", description: "", argumentHint: "" }],
    );
    expect(preview.spoken).toBe("ship");
    expect(preview.before[0]).toMatchObject({ text: "/compact", slash: true });
    expect(preview.after[1]).toMatchObject({ text: "@Sidebar", mention: true });
  });
});

describe("createDictation", () => {
  function setup({ offline = false } = {}) {
    const microphone = deferred<void>();
    const accepted = deferred<void>();
    const final = deferred<{ dictationId: string; text: string }>();
    const handlers: { audio?: AudioCaptureHandlers; events?: DictationEventHandlers } = {};
    const stopMicrophone = vi.fn(async () => {});
    const unsubscribe = vi.fn();
    const onTranscript = vi.fn();
    const onError = vi.fn();
    const client = {
      startDictationStream: vi.fn((_id?: string, _fmt?: unknown) => accepted.promise),
      sendDictationStreamChunk: vi.fn(async (_id: string, _seq: number) => {}),
      finishDictationStream: vi.fn(() => final.promise),
      cancelDictationStream: vi.fn(() => {
        if (offline) throw new Error("Not connected");
      }),
      subscribeDictationEvents: (events: DictationEventHandlers) => {
        handlers.events = events;
        return unsubscribe;
      },
    };
    const dictation = createDictation({
      client: () => client,
      onTranscript,
      onError,
      openCapture: (audio) => {
        handlers.audio = audio;
        return { ready: microphone.promise, stop: stopMicrophone };
      },
    });
    const anchor = createDictationAnchor(
      "a",
      { text: "Draft", mentions: [] },
      { start: 5, end: 5 },
    );
    const speak = (seconds: number) =>
      handlers.audio!.onSamples(new Float32Array(16000 * seconds).fill(0.1), 16000);
    const record = async () => {
      void dictation.start(anchor);
      microphone.resolve();
      await flush();
      accepted.resolve();
      await flush();
    };
    const streamId = () => client.startDictationStream.mock.calls[0]?.[0] ?? "";
    const sentSeqs = () => client.sendDictationStreamChunk.mock.calls.map((c) => c[1]);
    return {
      dictation,
      client,
      handlers,
      microphone,
      accepted,
      final,
      anchor,
      onTranscript,
      onError,
      stopMicrophone,
      unsubscribe,
      speak,
      record,
      streamId,
      sentSeqs,
    };
  }

  it("cancels the active session when sending an audio chunk fails", async () => {
    const t = setup();
    await t.record();
    t.client.sendDictationStreamChunk.mockRejectedValueOnce(new Error("Send failed"));
    t.speak(0.5);
    await flush();
    expect(t.onError).toHaveBeenCalledExactlyOnceWith("Send failed");
    expect(t.client.cancelDictationStream).toHaveBeenCalledWith(t.streamId());
    expect(t.dictation.phase()).toBe("idle");
  });

  it("discards pending and active sessions on hide and disposal, then removes the guard", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    const t = setup();
    const dispose = createRoot((dispose) => {
      bindDictationGuards(t.dictation, {
        sessionKey: () => "a",
        held: () => false,
        locked: () => false,
        offline: () => false,
        offlineHostMessage: "offline",
      });
      return dispose;
    });
    try {
      const starting = t.dictation.start(t.anchor);
      flushSolid();
      const change = (state: string) => {
        doc.visibilityState = state;
        doc.dispatchEvent(new Event("visibilitychange"));
      };
      change("hidden");
      flushSolid();
      t.microphone.resolve();
      await starting;
      expect(t.client.startDictationStream).not.toHaveBeenCalled();
      change("visible");
      await t.record();
      flushSolid();
      change("hidden");
      flushSolid();
      expect(t.dictation.phase()).toBe("idle");
      change("visible");
      await t.record();
      flushSolid();
      dispose();
      expect(t.stopMicrophone).toHaveBeenCalledTimes(3);
      expect(t.unsubscribe).toHaveBeenCalledTimes(3);
      await t.record();
      flushSolid();
      change("hidden");
      flushSolid();
      expect(t.dictation.phase()).toBe("recording");
      t.dictation.cancel();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("streams chunks, handles partials, buffers pre-accept audio, delivers transcript, and guards post-end pointer clicks", async () => {
    const t = setup();
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    void t.dictation.start(t.anchor);
    t.microphone.resolve();
    await flush();
    t.speak(0.5);
    expect(t.sentSeqs()).toEqual([]);
    t.accepted.resolve();
    await flush();
    expect(t.client.startDictationStream).toHaveBeenCalledWith(t.streamId(), DICTATION_FORMAT);
    expect(t.dictation.waveform()).toHaveLength(WAVEFORM_BARS);

    t.handlers.events!.onPartial!({ dictationId: "other", text: "wrong" });
    flushSolid();
    expect(t.dictation.partial()).toBe("");
    t.handlers.events!.onPartial!({ dictationId: t.streamId(), text: "hello" });
    flushSolid();
    expect(t.dictation.partial()).toBe("hello");

    void t.dictation.finish();
    await flush();
    now.mockReturnValue(2000);
    t.final.resolve({ dictationId: t.streamId(), text: "Hello there." });
    await flush();
    expect(t.onTranscript).toHaveBeenCalledExactlyOnceWith("Hello there.", t.anchor);
    expect([
      t.dictation.blocksClick({ timeStamp: 2100, detail: 1 }),
      t.dictation.blocksClick({ timeStamp: 2100, detail: 0 }),
      t.dictation.blocksClick({ timeStamp: 2350, detail: 1 }),
    ]).toEqual([true, false, false]);
    expect([t.dictation.phase(), t.unsubscribe.mock.calls.length]).toEqual(["idle", 1]);
    now.mockRestore();
  });

  it("handles empty finish, cancel during start/record/transcribe, single error reporting, offline cancel, and mic unplug", async () => {
    const empty = setup();
    await empty.record();
    await empty.dictation.finish();
    expect([
      empty.client.finishDictationStream.mock.calls.length,
      empty.onTranscript.mock.calls[0]?.[0],
    ]).toEqual([0, ""]);

    const late = setup();
    await late.record();
    late.speak(0.2);
    void late.dictation.finish();
    await flush();
    late.dictation.cancel();
    late.final.resolve({ dictationId: late.streamId(), text: "Late" });
    await flush();
    expect([late.onTranscript.mock.calls.length, late.onError.mock.calls.length]).toEqual([0, 0]);

    const err = setup();
    await err.record();
    err.handlers.events!.onError!({ dictationId: err.streamId(), error: "Crash", retryable: true });
    err.handlers.events!.onError!({ dictationId: err.streamId(), error: "Crash", retryable: true });
    expect(err.onError).toHaveBeenCalledExactlyOnceWith("Crash");

    const offline = setup({ offline: true });
    await offline.record();
    offline.dictation.cancel("Connection lost");
    flushSolid();
    expect([offline.onError.mock.calls[0]?.[0], offline.dictation.phase()]).toEqual([
      "Connection lost",
      "idle",
    ]);

    const offlineSalvage = setup({ offline: true });
    const [isOffline, setIsOffline] = createSignal(false);
    const disposeGuard = createRoot((dispose) => {
      bindDictationGuards(offlineSalvage.dictation, {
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
      await offlineSalvage.record();
      offlineSalvage.handlers.events!.onPartial!({
        dictationId: offlineSalvage.streamId(),
        text: "Committed segment",
      });
      flushSolid();
      setIsOffline(true);
      flushSolid();
      expect(offlineSalvage.onTranscript).toHaveBeenCalledExactlyOnceWith(
        "Committed segment",
        offlineSalvage.anchor,
      );
      expect(offlineSalvage.onError).toHaveBeenCalledExactlyOnceWith("Lost but kept.");
    } finally {
      disposeGuard();
    }

    const unplug = setup();
    await unplug.record();
    unplug.speak(0.4);
    unplug.handlers.audio!.onEnded();
    await flush();
    expect(unplug.client.finishDictationStream).toHaveBeenCalledWith(unplug.streamId(), 1);
  });

  it("updates dictation.notice() reactively on live locale switch for microphone errors", async () => {
    const micErr = new MicrophoneError(
      Object.assign(new Error("denied"), { name: "NotAllowedError" }),
    );
    const onError = vi.fn();
    const dictation = createDictation({
      client: () =>
        ({
          startDictationStream: vi.fn(async () => {}),
          sendDictationStreamChunk: vi.fn(async () => {}),
          finishDictationStream: vi.fn(async () => ({ text: "" })),
          cancelDictationStream: vi.fn(async () => {}),
          subscribeDictationEvents: () => () => {},
        }) as never,
      onTranscript: vi.fn(),
      onError,
      openCapture: () => ({
        ready: Promise.reject(micErr),
        stop: async () => {},
      }),
    });

    await dictation.start(
      createDictationAnchor("t1", { text: "", mentions: [] }, { start: 0, end: 0 }),
    );
    const english = dictation.notice();
    expect(english).toBe(
      "Microphone access is blocked. Allow microphone access in your browser or system settings, then retry.",
    );
    expect(onError).toHaveBeenCalledExactlyOnceWith(english);

    try {
      const switched = await setLocale("en-XA");
      expect(switched.ok).toBe(true);
      expect(dictation.notice()).not.toBe(english);
    } finally {
      await setLocale("en");
    }

    expect(dictation.notice()).toBe(english);
    expect(dictation.dismissNotice()).toBe(true);
    flushSolid();
    expect(dictation.notice()).toBeNull();
  });
});
