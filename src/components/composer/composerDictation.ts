import type { ComposerDictationInput } from "../../lib/composer/composerController";
import { createMemo, createRoot, createSignal, onCleanup, untrack } from "solid-js";
import { isCoarsePointer } from "../../lib/platform/media";
import type * as DictationModule from "../../lib/dictation/dictation";
import type { DictationAnchor, DictationPhase } from "../../lib/dictation/dictation";
import { dictationAvailable } from "../../lib/dictation/hostDictation";
import { ignoreHeldKey } from "../../lib/interaction/inputGuards";
import { attachOverlay } from "../../lib/interaction/overlay";
import { bindObserver } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { haptic } from "../../lib/platform/platform";
import { onVisibilityChange } from "../../lib/platform/wake";
import { getDictationConfigStore } from "../../lib/dictation/dictationConfigStore";
import type * as DictationBarModule from "./DictationBar";
import type { DictationView } from "./DictationBar";

interface DictationRuntime {
  dictation: ReturnType<typeof DictationModule.createDictation>;
  createDictationAnchor: typeof DictationModule.createDictationAnchor;
  previewDictation: typeof DictationModule.previewDictation;
  Bar: typeof DictationBarModule.DictationBar | null;
}

export function createComposerDictation(
  input: ComposerDictationInput,
  loadBar?: () => Promise<typeof DictationBarModule.DictationBar>,
) {
  const dictationConfig = getDictationConfigStore();
  let byKeyboard = false;
  let disposed = false;
  let startEpoch = 0;
  let pendingStart = false;
  const [pending, setPending] = createSignal(false);
  let pendingCleanup: (() => void) | null = null;
  let disposeRuntime: (() => void) | null = null;
  let currentRuntime: DictationRuntime | null = null;
  let loading: Promise<DictationRuntime | null> | null = null;
  const [runtime, setRuntime] = createSignal<DictationRuntime | null>(null);

  const ready = () =>
    !input.locked() &&
    (dictationConfig.geminiActive() || (!input.offline() && Boolean(input.client())));

  const ensureRuntime = (): Promise<DictationRuntime | null> => {
    if (currentRuntime) return Promise.resolve(currentRuntime);
    if (loading) return loading;
    loading = Promise.all([
      import("../../lib/dictation/dictation"),
      import("../../lib/dictation/dictationLiveClient"),
      loadBar ? loadBar() : Promise.resolve(null),
    ])
      .then(([dictationMod, liveMod, Bar]) => {
        if (disposed) return null;
        const created = createRoot((dispose) => {
          disposeRuntime = dispose;
          const liveEngine = liveMod.createDictationLiveEngine();
          const dictation = dictationMod.createDictation({
            client: input.client,
            live: () => (dictationConfig.geminiActive() ? liveEngine : null),
            onTranscript: (transcript, anchor: DictationAnchor) => {
              if (dictationConfig.config().gemini.outOfCredit) void dictationConfig.load();
              if (input.locked() || anchor.targetKey !== input.sessionKey()) return;
              const spliced = dictationMod.spliceDictationText(input.draft(), anchor, transcript);
              if (!spliced) {
                input.field()?.focusRange(anchor.range.start, anchor.range.end);
                return;
              }
              input.field()?.replace(spliced.replaced, spliced.inserted, spliced, spliced.end);
            },
            onError: () => {
              input.onError(null);
              if (isCoarsePointer() && !byKeyboard) return;
              const activeEl = document.activeElement;
              const owned =
                !activeEl ||
                activeEl === document.body ||
                Boolean(input.dictationBar?.()?.contains(activeEl)) ||
                Boolean(input.toolbar?.()?.contains(activeEl));
              if (!owned) return;
              input.field()?.focus();
            },
            onNotice: () => input.onError(null),
            onQuota: () => void dictationConfig.load(),
          });
          dictationMod.bindDictationGuards(dictation, {
            sessionKey: input.sessionKey,
            held: input.held,
            locked: input.locked,
            offline: input.offline,
            offlineHostMessage: () => t("composer.dictation.connectionLost"),
            offlineHostPartialMessage: () => t("composer.dictation.connectionLostPartial"),
          });
          return {
            dictation,
            createDictationAnchor: dictationMod.createDictationAnchor,
            previewDictation: dictationMod.previewDictation,
            Bar,
          };
        });
        currentRuntime = created;
        setRuntime(created);
        return created;
      })
      .catch(() => null)
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  const clearPending = (inOwnedScope = false) => {
    pendingStart = false;
    pendingCleanup?.();
    pendingCleanup = null;
    if (!inOwnedScope) {
      setPending(false);
    } else if (!disposed) {
      queueMicrotask(() => {
        if (!disposed && !pendingStart) setPending(false);
      });
    }
  };

  onCleanup(() => {
    disposed = true;
    startEpoch++;
    clearPending(true);
    disposeRuntime?.();
    disposeRuntime = null;
    currentRuntime = null;
  });

  const phase = (): DictationPhase => runtime()?.dictation.phase() ?? "idle";
  const active = createMemo(() => phase() !== "idle");
  const transcribing = createMemo(() => {
    const rt = runtime();
    return rt ? rt.dictation.phase() === "transcribing" && rt.dictation.engine() !== "live" : false;
  });

  const preview = createMemo<ReturnType<typeof DictationModule.previewDictation> | null>(() => {
    const rt = runtime();
    const anchor = rt?.dictation.anchor();
    if (!rt || !anchor) return null;
    return rt.previewDictation(input.draft(), anchor, rt.dictation.partial(), input.skills());
  });

  const listening = () =>
    active() && !(runtime()?.dictation.partial() ?? "") && input.draft().text.length === 0;

  const view = (): DictationView | null => {
    const rt = runtime();
    if (!rt) return null;
    const current = rt.dictation.phase();
    if (current === "idle") return null;
    return {
      phase: current,
      live: rt.dictation.engine() === "live",
      listening: listening(),
      seconds: rt.dictation.seconds(),
      waveform: rt.dictation.waveform(),
    };
  };

  const shouldFocusFinish = () => {
    const activeEl = document.activeElement;
    return (
      byKeyboard &&
      (!activeEl ||
        activeEl === document.body ||
        activeEl === input.field()?.element() ||
        Boolean(input.toolbar?.()?.contains(activeEl)))
    );
  };

  const cancelPending = (inOwnedScope = false) => {
    if (!pendingStart) return;
    startEpoch++;
    clearPending(inOwnedScope);
  };

  const toggle = (viaKeyboard = true) => {
    if (active()) {
      if (viaKeyboard) ignoreHeldKey("Enter");
      if (phase() === "recording") haptic("commit");
      void currentRuntime?.dictation.finish();
      return;
    }
    if (pendingStart) {
      if (viaKeyboard) ignoreHeldKey("Enter");
      cancelPending();
      return;
    }
    if (input.held()) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const targetKey = input.sessionKey();
    const selection = input.field()?.selection();
    if (!dictationAvailable() || !ready() || !targetKey || !selection) return;
    if (viaKeyboard) ignoreHeldKey("Enter");
    const existing = currentRuntime;
    existing?.dictation.dismissNotice();
    input.onStart();
    input.onError(null);
    byKeyboard = viaKeyboard;
    haptic("record");
    if (existing) {
      void existing.dictation.start(
        existing.createDictationAnchor(targetKey, input.draft(), selection),
      );
      return;
    }
    const epoch = ++startEpoch;
    clearPending();
    pendingStart = true;
    setPending(true);
    const detachEscape = attachOverlay({
      modal: false,
      contains: () => true,
      onClose: (reason) => {
        if (reason === "escape") discard();
      },
    });
    const detachVisibility =
      typeof document !== "undefined" && typeof document.addEventListener === "function"
        ? onVisibilityChange((hidden) => {
            if (hidden) cancelPending();
          })
        : () => {};
    pendingCleanup = () => {
      detachEscape();
      detachVisibility();
    };
    void ensureRuntime().then((rt) => {
      if (disposed || startEpoch !== epoch) return;
      clearPending();
      if (!rt) {
        input.onError(t("composer.dictation.micStartFailed"));
        return;
      }
      if (
        (typeof document !== "undefined" && document.visibilityState === "hidden") ||
        !dictationAvailable() ||
        input.held() ||
        input.locked() ||
        input.sessionKey() !== targetKey ||
        !ready()
      ) {
        return;
      }
      const range = input.field()?.selection();
      if (range) void rt.dictation.start(rt.createDictationAnchor(targetKey, input.draft(), range));
    });
  };

  const discard = () => {
    cancelPending();
    const rt = currentRuntime;
    if (!rt) return;
    const anchor = rt.dictation.anchor();
    if (active()) haptic("confirm");
    rt.dictation.cancel();
    if (anchor && !isCoarsePointer())
      input.field()?.focusRange(anchor.range.start, anchor.range.end);
  };

  bindObserver(active, () =>
    attachOverlay({
      modal: false,
      contains: () => true,
      onClose: (reason) => {
        if (reason === "escape") discard();
      },
    }),
  );

  let lastSessionKey = untrack(input.sessionKey);
  bindObserver(input.sessionKey, (key) => {
    if (key === lastSessionKey) return;
    lastSessionKey = key;
    cancelPending(true);
    currentRuntime?.dictation.dismissNotice();
  });

  bindObserver(input.held, () => {
    cancelPending(true);
  });

  bindObserver(input.locked, () => {
    cancelPending(true);
  });

  return {
    phase,
    active,
    pending,
    busy: () => pending() || active(),
    transcribing,
    ready,
    preview,
    listening,
    view,
    bar: () => runtime()?.Bar ?? null,
    notice: () => runtime()?.dictation.notice() ?? null,
    dismissNotice: () => currentRuntime?.dictation.dismissNotice() ?? false,
    shouldFocusFinish,
    toggle,
    discard,
    blocksClick: (event: MouseEvent) => currentRuntime?.dictation.blocksClick(event) ?? false,
  };
}
