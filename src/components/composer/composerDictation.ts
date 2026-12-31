import { createMemo, type Accessor } from "solid-js";
import { isCoarsePointer } from "../../lib/platform/media";
import type { DraftContent } from "../../lib/composer/composerDrafts";
import {
  bindDictationGuards,
  createDictation,
  createDictationAnchor,
  previewDictation,
  spliceDictationText,
} from "../../lib/voice/dictation";
import { dictationAvailable } from "../../lib/voice/hostDictation";
import { ignoreHeldKey } from "../../lib/interaction/inputGuards";
import { attachOverlay } from "../../lib/interaction/overlay";
import { bindObserver } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import type { RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import type { SkillEntry } from "../../lib/composer/skills";
import { haptic } from "../../lib/platform/platform";
import { getVoiceConfigStore } from "../../lib/voice/voiceConfigStore";
import { createVoiceLiveEngine } from "../../lib/voice/voiceLiveClient";
import type { DictationView } from "./DictationBar";
import type { ComposerInputHandle } from "./ComposerInput";

export function createComposerDictation(input: {
  client: Accessor<RoutedRenDaemonClient | null>;
  sessionKey: Accessor<string | null>;
  locked: Accessor<boolean>;
  held: Accessor<boolean>;
  offline: Accessor<boolean>;
  draft: () => DraftContent;
  skills: () => readonly SkillEntry[] | null;
  field: () => ComposerInputHandle | undefined;
  toolbar?: () => HTMLElement | undefined;
  dictationBar?: () => HTMLElement | undefined;
  onStart: () => void;
  onError: (message: string | null) => void;
}) {
  const voice = getVoiceConfigStore();
  let byKeyboard = false;

  const ready = () =>
    !input.locked() && (voice.geminiActive() || (!input.offline() && Boolean(input.client())));

  const liveEngine = createVoiceLiveEngine();
  const dictation = createDictation({
    client: input.client,
    live: () => (voice.geminiActive() ? liveEngine : null),
    onTranscript: (transcript, anchor) => {
      if (voice.config().gemini.outOfCredit) void voice.load();
      if (input.locked() || anchor.targetKey !== input.sessionKey()) return;
      const spliced = spliceDictationText(input.draft(), anchor, transcript);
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
    onQuota: () => void voice.load(),
  });

  const active = createMemo(() => dictation.phase() !== "idle");
  const transcribing = createMemo(
    () => dictation.phase() === "transcribing" && dictation.engine() !== "live",
  );

  const preview = createMemo(() => {
    const anchor = dictation.anchor();
    if (!anchor) return null;
    return previewDictation(input.draft(), anchor, dictation.partial(), input.skills());
  });

  const listening = () => active() && !dictation.partial() && input.draft().text.length === 0;

  const view = (): DictationView | null => {
    const phase = dictation.phase();
    if (phase === "idle") return null;
    return {
      phase,
      live: dictation.engine() === "live",
      listening: listening(),
      seconds: dictation.seconds(),
      waveform: dictation.waveform(),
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

  const toggle = (viaKeyboard = true) => {
    if (active()) {
      if (viaKeyboard) ignoreHeldKey("Enter");
      if (dictation.phase() === "recording") haptic("commit");
      void dictation.finish();
      return;
    }
    if (input.held()) return;
    const targetKey = input.sessionKey();
    const selection = input.field()?.selection();
    if (!dictationAvailable() || !ready() || !targetKey || !selection) return;
    if (viaKeyboard) ignoreHeldKey("Enter");
    dictation.dismissNotice();
    input.onStart();
    input.onError(null);
    byKeyboard = viaKeyboard;
    haptic("record");
    void dictation.start(createDictationAnchor(targetKey, input.draft(), selection));
  };

  const discard = () => {
    const anchor = dictation.anchor();
    if (active()) haptic("confirm");
    dictation.cancel();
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

  bindDictationGuards(dictation, {
    sessionKey: input.sessionKey,
    held: input.held,
    locked: input.locked,
    offline: input.offline,
    offlineHostMessage: () => t("composer.dictation.connectionLost"),
  });

  bindObserver(input.sessionKey, () => {
    dictation.dismissNotice();
  });

  return {
    phase: dictation.phase,
    active,
    transcribing,
    ready,
    preview,
    listening,
    view,
    notice: dictation.notice,
    dismissNotice: dictation.dismissNotice,
    shouldFocusFinish,
    toggle,
    discard,
    blocksClick: dictation.blocksClick,
  };
}
