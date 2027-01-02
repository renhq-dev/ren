import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n/runtime";
import { liveQuotaFallbackMessage, type DictationAnchor } from "../../lib/dictation/dictation";
import type * as DictationModule from "../../lib/dictation/dictation";
import type { DraftMentionBinding } from "../../lib/composer/mentionWire";
import type { RenDaemonClient } from "../../lib/daemon/client";
import { createHostConfigStore, setPrimaryHostConfigStore } from "../../lib/daemon/hostConfigStore";
import { createComposerDictation } from "./composerDictation";

const fake = vi.hoisted(() => ({
  options: null as null | {
    onTranscript: (transcript: string, anchor: DictationAnchor) => void;
    onError: (message: string) => void;
    onNotice?: (message: string) => void;
  },
  start: vi.fn(async (_anchor: unknown) => {}),
  cancel: vi.fn(),
  setPhase: (_phase: "idle" | "recording" | "transcribing") => {},
  setPartial: (_partial: string) => {},
  setWaveform: (_waveform: readonly number[]) => {},
  setSeconds: (_seconds: number) => {},
  setNotice: (_resolver: (() => string) | null) => {},
}));

vi.mock("../../lib/dictation/dictation", async (importOriginal) => {
  const actual = await importOriginal<typeof DictationModule>();
  const { createSignal: signal } = await import("solid-js");
  return {
    ...actual,
    createDictation: (options: typeof fake.options) => {
      fake.options = options;
      const [phase, setPhase] = signal("idle");
      const [partial, setPartial] = signal("");
      const [waveform, setWaveform] = signal([]);
      const [seconds, setSeconds] = signal(0);
      const [noticeResolver, setNoticeResolver] = signal<(() => string) | null>(null);
      fake.setPhase = setPhase;
      fake.setPartial = setPartial;
      fake.setWaveform = setWaveform;
      fake.setSeconds = setSeconds;
      fake.setNotice = (resolver) => setNoticeResolver(() => resolver);
      return {
        phase,
        engine: () => null,
        anchor: () => null,
        partial,
        waveform,
        seconds,
        notice: () => noticeResolver()?.() ?? null,
        dismissNotice: () => {
          if (!noticeResolver()) return false;
          setNoticeResolver(null);
          return true;
        },
        start: fake.start,
        finish: vi.fn(),
        cancel: fake.cancel,
        blocksClick: () => false,
      };
    },
  };
});
vi.mock("../../lib/dictation/dictationSupport", () => ({
  canDictate: () => true,
}));
const overlays = vi.hoisted(() => ({
  active: new Set<(reason: string) => void>(),
}));
vi.mock("../../lib/interaction/overlay", () => ({
  attachOverlay: vi.fn((opts: { onClose: (reason: string) => void }) => {
    overlays.active.add(opts.onClose);
    return () => {
      overlays.active.delete(opts.onClose);
    };
  }),
}));
vi.mock("../../lib/dictation/dictationConfigStore", () => ({
  getDictationConfigStore: () => ({
    geminiActive: () => false,
    engineKnown: () => true,
    config: () => ({ engine: "host", gemini: {} }),
  }),
}));

let dispose = () => {};
afterEach(() => {
  dispose();
  fake.start.mockClear();
  fake.cancel.mockClear();
  fake.setPhase("idle");
  fake.setPartial("");
  fake.setWaveform([]);
  fake.setSeconds(0);
  fake.setNotice(null);
  flush();
  setPrimaryHostConfigStore(null);
});

function setup(draft: { text: string; mentions: DraftMentionBinding[] }, caret: number) {
  const field = {
    element: () => undefined,
    selection: () => ({ start: caret, end: caret }),
    replace: vi.fn(),
    focus: vi.fn(),
    focusRange: vi.fn(),
    refocus: vi.fn(),
    resize: vi.fn(),
    settle: vi.fn(),
    collapse: vi.fn(),
    closeSuggestions: vi.fn(),
    reset: vi.fn(),
  };
  const onStart = vi.fn();
  const onError = vi.fn();
  const mounted = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [sessionKey, setSessionKey] = createSignal<string | null>("a");
    const [locked, setLocked] = createSignal(false);
    const [held, setHeld] = createSignal(false);
    const dictation = createComposerDictation({
      client: () => ({}) as never,
      sessionKey,
      locked,
      held,
      offline: () => false,
      draft: () => draft,
      skills: () => null,
      field: () => field,
      onStart,
      onError,
    });
    return { dictation, field, onStart, onError, setSessionKey, setLocked, setHeld };
  });
  flush();
  return mounted;
}

describe("createComposerDictation", () => {
  it("anchors a cold start to the current field and committed draft after loading", async () => {
    const draft = { text: "old", mentions: [] };
    const { dictation, field } = setup(draft, 0);
    dictation.toggle();
    flush();
    expect(dictation.busy()).toBe(true);
    draft.text = "new text";
    field.selection = () => ({ start: 4, end: 8 });
    await vi.waitFor(() =>
      expect(fake.start).toHaveBeenCalledExactlyOnceWith({
        targetKey: "a",
        text: "new text",
        range: { start: 4, end: 8 },
      }),
    );
  });

  it("splices a transcript for the current session across the anchored mention", async () => {
    const text = "ping @Alpha now";
    const t = setup({ text, mentions: [{ start: 5, end: 11, label: "Alpha", threadId: "a1" }] }, 7);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
    const anchor = fake.start.mock.calls[0]?.[0] as DictationAnchor;
    expect(anchor.range).toEqual({ start: 5, end: 11 });
    fake.options!.onTranscript("hello", anchor);
    expect(t.field.replace).toHaveBeenCalledTimes(1);
    const replaceCall = t.field.replace.mock.calls[0];
    if (!replaceCall) throw new Error("expected replace call");
    const [replaced, inserted, next] = replaceCall;
    expect(replaced).toEqual({ start: 5, end: 11 });
    expect(next.text.slice(0, 5)).toBe("ping ");
    expect(next.text).toContain(inserted.trim());
    expect(next.mentions).toEqual([]);
  });

  it("refuses to start while voice dictation is Off, and starts once the host turns it back on", async () => {
    const primary = createHostConfigStore({
      config: {
        get: async () => ({ config: { features: { dictation: { enabled: false } } } }),
        patch: async (patch: { features?: { dictation?: { enabled?: boolean } } }) => ({
          config: {
            features: { dictation: { enabled: Boolean(patch.features?.dictation?.enabled) } },
          },
        }),
      },
    } as unknown as RenDaemonClient);
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    flush();
    const t = setup({ text: "hello", mentions: [] }, 5);
    t.dictation.toggle(true);
    expect(fake.start).not.toHaveBeenCalled();
    await primary.patch({ features: { dictation: { enabled: true } } });
    flush();
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
  });

  it("cancels on a session change and rejects a late transcript anchored to the old session", async () => {
    const text = "hello";
    const t = setup({ text, mentions: [] }, 5);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
    const anchor = fake.start.mock.calls[0]?.[0] as DictationAnchor;

    t.setSessionKey("b");
    flush();
    expect(fake.cancel).toHaveBeenCalledTimes(1);

    fake.options!.onTranscript("stale words", anchor);
    expect(t.field.replace).not.toHaveBeenCalled();
    expect(t.field.focusRange).not.toHaveBeenCalled();

    fake.options!.onTranscript("fresh words", { ...anchor, targetKey: "b" });
    expect(t.field.replace).toHaveBeenCalledTimes(1);
  });

  it("cancels when the composer locks, drops a late transcript, and refuses to start while locked", async () => {
    const t = setup({ text: "hello", mentions: [] }, 5);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
    const anchor = fake.start.mock.calls[0]?.[0] as DictationAnchor;

    t.setLocked(true);
    flush();
    expect(fake.cancel).toHaveBeenCalledTimes(1);

    fake.options!.onTranscript("late words", anchor);
    expect(t.field.replace).not.toHaveBeenCalled();
    expect(t.field.focusRange).not.toHaveBeenCalled();

    t.dictation.toggle(true);
    expect(fake.start).toHaveBeenCalledTimes(1);
    expect(t.dictation.ready()).toBe(false);

    t.setLocked(false);
    flush();
    expect(fake.cancel).toHaveBeenCalledTimes(1);
    fake.options!.onTranscript("fresh words", anchor);
    expect(t.field.replace).toHaveBeenCalledTimes(1);
  });

  it("cancels and refuses to start while the composer holds the previous thread", async () => {
    const t = setup({ text: "hello", mentions: [] }, 5);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
    t.setHeld(true);
    flush();
    expect(fake.cancel).toHaveBeenCalledTimes(1);
    t.dictation.toggle(true);
    expect(fake.start).toHaveBeenCalledTimes(1);
    t.setHeld(false);
    flush();
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(2));
  });

  it("keeps an empty draft listening through recording and transcribing until live words arrive", async () => {
    const t = setup({ text: "", mentions: [] }, 0);
    expect(t.dictation.listening()).toBe(false);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));

    fake.setPhase("recording");
    flush();
    expect(t.dictation.listening()).toBe(true);

    fake.setPartial("hello there");
    flush();
    expect(t.dictation.listening()).toBe(false);
    fake.setPartial("");

    fake.setPhase("transcribing");
    flush();
    expect(t.dictation.listening()).toBe(true);

    fake.setPhase("idle");
    flush();
    expect(t.dictation.listening()).toBe(false);
  });

  it("keeps the captured waveform and final time in the row while transcribing", async () => {
    const t = setup({ text: "", mentions: [] }, 0);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
    const levels = [0.2, 0.8, 0.5];
    fake.setPhase("recording");
    fake.setWaveform(levels);
    fake.setSeconds(8);
    fake.setPhase("transcribing");
    flush();
    expect(t.dictation.view()).toEqual({
      phase: "transcribing",
      live: false,
      listening: true,
      seconds: 8,
      waveform: levels,
    });
  });

  it("never shows the listening hint inside existing text", async () => {
    const t = setup({ text: "hello", mentions: [] }, 5);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
    fake.setPhase("recording");
    flush();
    expect(t.dictation.listening()).toBe(false);
  });

  it("focuses Finish when dictation starts via keyboard from the toolbar mic button", () => {
    const micBtn = {};
    const toolbar = { contains: (node: unknown) => node === micBtn };
    vi.stubGlobal("document", { body: {}, activeElement: micBtn });
    try {
      const dictation = createRoot((disposeRoot) => {
        dispose = disposeRoot;
        const sessionKey = (): string | null => "a";
        const locked = () => false;
        const held = () => false;
        return createComposerDictation({
          client: () => ({}) as never,
          sessionKey,
          locked,
          held,
          offline: () => false,
          draft: () => ({ text: "", mentions: [] }),
          skills: () => null,
          field: () => ({
            element: () => undefined,
            selection: () => ({ start: 0, end: 0 }),
            replace: vi.fn(),
            focus: vi.fn(),
            focusRange: vi.fn(),
            refocus: vi.fn(),
            resize: vi.fn(),
            settle: vi.fn(),
            collapse: vi.fn(),
            closeSuggestions: vi.fn(),
            reset: vi.fn(),
          }),
          toolbar: () => toolbar as unknown as HTMLElement,
          onStart: vi.fn(),
          onError: vi.fn(),
        });
      });
      dictation.toggle(true);
      expect(dictation.shouldFocusFinish()).toBe(true);
      dictation.toggle(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("restores composer focus when startup fails while the dictation bar owns focus, without stealing outside focus", async () => {
    const finishBtn = {};
    const outsideBtn = {};
    const bar = { contains: (node: unknown) => node === finishBtn };
    const doc = { body: {}, activeElement: finishBtn as unknown };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", {
      matchMedia: (q: string) => ({ matches: q === "(pointer: coarse)" }),
    });
    const focus = vi.fn();
    try {
      const dictation = createRoot((disposeRoot) => {
        dispose = disposeRoot;
        const sessionKey = (): string | null => "a";
        const locked = () => false;
        const held = () => false;
        return createComposerDictation({
          client: () => ({}) as never,
          sessionKey,
          locked,
          held,
          offline: () => false,
          draft: () => ({ text: "", mentions: [] }),
          skills: () => null,
          field: () => ({
            element: () => undefined,
            selection: () => ({ start: 0, end: 0 }),
            replace: vi.fn(),
            focus,
            focusRange: vi.fn(),
            refocus: vi.fn(),
            resize: vi.fn(),
            settle: vi.fn(),
            collapse: vi.fn(),
            closeSuggestions: vi.fn(),
            reset: vi.fn(),
          }),
          dictationBar: () => bar as unknown as HTMLElement,
          onStart: vi.fn(),
          onError: vi.fn(),
        });
      });

      dictation.toggle(true);
      await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
      fake.options!.onError("Microphone permission denied");
      expect(focus).toHaveBeenCalledTimes(1);

      doc.activeElement = outsideBtn;
      fake.options!.onError("Microphone permission denied");
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("latches ignoreHeldKey('Enter') on keyboard dictation start until keyup", async () => {
    const win = new EventTarget();
    vi.stubGlobal("window", win);
    try {
      const t = setup({ text: "hello", mentions: [] }, 5);
      t.dictation.toggle(true);
      await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));

      const repeatEnter = Object.assign(new Event("keydown", { cancelable: true }), {
        key: "Enter",
        repeat: true,
      });
      win.dispatchEvent(repeatEnter);
      expect(repeatEnter.defaultPrevented).toBe(true);

      win.dispatchEvent(Object.assign(new Event("keyup"), { key: "Enter" }));
      const nextRepeat = Object.assign(new Event("keydown", { cancelable: true }), {
        key: "Enter",
        repeat: true,
      });
      win.dispatchEvent(nextRepeat);
      expect(nextRepeat.defaultPrevented).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("re-evaluates dictation notices and errors reactively on live locale switch", async () => {
    const t = setup({ text: "hello", mentions: [] }, 5);
    t.dictation.toggle(true);
    await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(1));
    fake.setNotice(liveQuotaFallbackMessage);
    flush();
    const english = t.dictation.notice();
    expect(english).toContain("Gemini's API key");

    try {
      const switched = await setLocale("en-XA");
      flush();
      expect(switched.ok).toBe(true);
      expect(t.dictation.notice()).not.toBe(english);
    } finally {
      await setLocale("en");
      flush();
    }

    expect(t.dictation.notice()).toBe(english);
    expect(t.dictation.dismissNotice()).toBe(true);
    flush();
    expect(t.dictation.notice()).toBeNull();
  });

  it("cancels a cold dictation start on Escape or visibility hide before the chunk resolves", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    try {
      let resolveBar!: (bar: never) => void;
      const loadBar = vi.fn(() => new Promise<never>((resolve) => (resolveBar = resolve)));
      const onError = vi.fn();
      const dictation = createRoot((disposeRoot) => {
        dispose = disposeRoot;
        return createComposerDictation(
          {
            client: () => ({}) as never,
            sessionKey: () => "a",
            locked: () => false,
            held: () => false,
            offline: () => false,
            draft: () => ({ text: "", mentions: [] }),
            skills: () => null,
            field: () => ({
              element: () => undefined,
              selection: () => ({ start: 0, end: 0 }),
              replace: vi.fn(),
              focus: vi.fn(),
              focusRange: vi.fn(),
              refocus: vi.fn(),
              resize: vi.fn(),
              settle: vi.fn(),
              collapse: vi.fn(),
              closeSuggestions: vi.fn(),
              reset: vi.fn(),
            }),
            onStart: vi.fn(),
            onError,
          },
          loadBar,
        );
      });
      flush();

      dictation.toggle(true);
      expect(overlays.active.size).toBe(1);
      for (const close of overlays.active) close("escape");
      expect(overlays.active.size).toBe(0);
      resolveBar((() => null) as never);
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.start).not.toHaveBeenCalled();

      dispose();
      let resolveBar2!: (bar: never) => void;
      const loadBar2 = vi.fn(() => new Promise<never>((resolve) => (resolveBar2 = resolve)));
      const dictation2 = createRoot((disposeRoot) => {
        dispose = disposeRoot;
        return createComposerDictation(
          {
            client: () => ({}) as never,
            sessionKey: () => "a",
            locked: () => false,
            held: () => false,
            offline: () => false,
            draft: () => ({ text: "", mentions: [] }),
            skills: () => null,
            field: () => ({
              element: () => undefined,
              selection: () => ({ start: 0, end: 0 }),
              replace: vi.fn(),
              focus: vi.fn(),
              focusRange: vi.fn(),
              refocus: vi.fn(),
              resize: vi.fn(),
              settle: vi.fn(),
              collapse: vi.fn(),
              closeSuggestions: vi.fn(),
              reset: vi.fn(),
            }),
            onStart: vi.fn(),
            onError,
          },
          loadBar2,
        );
      });
      flush();

      dictation2.toggle(true);
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      resolveBar2((() => null) as never);
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.start).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalledWith(expect.any(String));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports an error and never opens the mic when the DictationBar chunk fails to load", async () => {
    const onError = vi.fn();
    const dictation = createRoot((disposeRoot) => {
      dispose = disposeRoot;
      return createComposerDictation(
        {
          client: () => ({}) as never,
          sessionKey: () => "a",
          locked: () => false,
          held: () => false,
          offline: () => false,
          draft: () => ({ text: "", mentions: [] }),
          skills: () => null,
          field: () => ({
            element: () => undefined,
            selection: () => ({ start: 0, end: 0 }),
            replace: vi.fn(),
            focus: vi.fn(),
            focusRange: vi.fn(),
            refocus: vi.fn(),
            resize: vi.fn(),
            settle: vi.fn(),
            collapse: vi.fn(),
            closeSuggestions: vi.fn(),
            reset: vi.fn(),
          }),
          onStart: vi.fn(),
          onError,
        },
        () => Promise.reject(new Error("chunk failed")),
      );
    });
    flush();

    dictation.toggle(true);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("The microphone couldn't start."));
    expect(fake.start).not.toHaveBeenCalled();
    expect(dictation.active()).toBe(false);
  });
});
