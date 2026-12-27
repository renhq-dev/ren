import {
  batch,
  createMemo,
  createSignal,
  createUniqueId,
  Index,
  onCleanup,
  Show,
  untrack,
  useContext,
  type JSX,
} from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import ArrowRightToLine from "lucide-solid/icons/arrow-right-to-line";
import { t } from "../../lib/i18n/runtime";
import {
  predictionActionForKey,
  submitModeForKey,
  suggestionActionForKey,
} from "../../lib/composer/composerKeys";
import { bindComposerInputLifecycle } from "../../lib/composer/composerInputLifecycle";
import { createAnimationFrames } from "../../lib/platform/clock";
import type { DeliveryMode } from "../../lib/composer/composerDelivery";
import type { previewDictation } from "../../lib/voice/dictation";
import { isFileNameListing, readPastedFiles } from "../../lib/composer/fileAttachments";
import { PrimaryHostContext } from "../../lib/daemon/hostRef";
import { ignoreHeldKey, isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { bindEvent, createKeyedSignal } from "../../lib/interaction/reactive";
import {
  applyMentionSelection,
  coverTouchedMentions,
  createMentions,
  hydrateDraftFromWireText,
  reconcileMentionBindings,
  resolveAtomicMentionEdit,
  resolveMentionPaste,
  snapCaretOutsideMention,
  splitDraftMentions,
  trackMentionHistory,
  type DraftMentionBinding,
  type MentionCandidate,
  type TextEditRange,
  type TextRange,
} from "../../lib/composer/mentions";
import {
  createPromptRecall,
  type ReadSentPrompts,
  type RecallKey,
} from "../../lib/composer/promptRecall";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import {
  applySkill,
  findSkillTokens,
  type createSkills,
  type SkillEntry,
} from "../../lib/composer/skills";
import type { Box } from "../../lib/interaction/placement";
import { isTouchKeyboardOpen } from "../../lib/platform/viewport";
import { SkillPopover } from "./SkillPopover";
import { createComposerSizing } from "./composerSizing";
import { Button } from "../ui/Button";
import { Shimmer } from "../ui/Shimmer";
import { MentionPopover } from "./MentionPopover";
import slash from "./SlashToken.module.css";
import styles from "./Composer.module.css";

type DraftText = { text: string; mentions: DraftMentionBinding[] };

type ActiveSuggestion = {
  kind: "mention" | "skill";
  listId: string;
  count: number;
  index: number;
  key: string | null;
  label: string | null;
  empty: string;
};

type SuggestionAnnouncementState = {
  kind: "mention" | "skill";
  count: number;
  index: number;
  key: string | null;
  label: string | null;
  text: string;
};

function formatMentionAnnouncementLabel(candidate: MentionCandidate): string {
  return [candidate.title, candidate.contextLabel, candidate.disambiguator]
    .filter(Boolean)
    .join(", ");
}

export interface ComposerInputHandle {
  element: () => HTMLTextAreaElement | undefined;
  selection: () => TextRange | null;
  replace: (range: TextRange, inserted: string, next: DraftText, caret: number) => void;
  focus: () => void;
  focusRange: (start: number, end: number) => void;
  refocus: (toEnd: boolean, selectFrom?: number) => void;
  resize: () => void;
  settle: () => void;
  collapse: () => void;
  closeSuggestions: () => void;
  reset: () => void;
}

interface ComposerInputProps {
  ref: (handle: ComposerInputHandle) => void;
  text: string;
  mentions: DraftMentionBinding[];
  sessionKey: string | null;
  threadId: string | null;
  draftMode: boolean;
  focusKey: number;
  threads: readonly RenAgent[];
  locations: readonly RenWorkspace[];
  unreadThreadIds: ReadonlySet<string>;
  workingThreadIds: ReadonlySet<string>;
  waitingThreadIds?: ReadonlySet<string> | undefined;
  skills: ReturnType<typeof createSkills>;
  creating: boolean;
  recording: boolean;
  held: boolean;
  canQueue: boolean;
  menuOpen?: boolean;
  placeholder: string;
  prediction?: string | null;
  predictionKey?: string | null;
  preview: ReturnType<typeof previewDictation> | null;
  transcribing: boolean;
  listening: boolean;
  anchorRect: () => Box;
  readSentPrompts: ReadSentPrompts;
  onCommit: (text: string, mentions: DraftMentionBinding[]) => void;
  onFiles: (files: File[]) => void;
  onSubmit: (mode: DeliveryMode) => void;
  children: JSX.Element;
}

export function ComposerInput(props: ComposerInputProps) {
  const primaryHostId = useContext(PrimaryHostContext);
  const suggestionUid = createUniqueId();
  const mentionListId = `composer-mentions-${suggestionUid}`;
  const frames = createAnimationFrames();
  const skillListId = `composer-skills-${suggestionUid}`;
  const predictionHintId = `composer-prediction-${suggestionUid}`;
  let inputWrapEl: HTMLDivElement | undefined;
  let textareaEl: HTMLTextAreaElement | undefined;
  let mentionLayerEl: HTMLDivElement | undefined;
  let dictationLayerEl: HTMLDivElement | undefined;
  let dictationCaretEl: HTMLSpanElement | undefined;
  let dictationStatusEl: HTMLSpanElement | undefined;
  let inputFade: ScrollFadeHandle | undefined;
  let mentionFade: ScrollFadeHandle | undefined;
  const mentionHistory = new Map<string, DraftMentionBinding[]>();
  let insertedMentions: DraftMentionBinding[] | null = null;
  let lastSelection: TextRange | null = null;
  let settledCaret: number | null = null;

  const text = createMemo(() => props.text);
  const mentions = createMemo(() => props.mentions);
  const threadId = createMemo(() => props.threadId);
  const draftMode = createMemo(() => props.draftMode);
  const sessionKey = createMemo(() => props.sessionKey);
  const creating = createMemo(() => props.creating);
  const recording = createMemo(() => props.recording);
  const held = createMemo(() => props.held);
  const canQueue = createMemo(() => props.canQueue);
  const menuOpen = createMemo(() => Boolean(props.menuOpen));
  const prediction = createMemo(() => props.prediction ?? null);
  const predictionKey = createMemo(() => props.predictionKey ?? null);
  const skills = createMemo(() => props.skills);
  const skillMessage = createMemo(() => {
    const status = skills().loadState();
    if (status === "loading") return t("composer.skills.loading");
    if (status === "unavailable") return t("composer.skills.unavailable");
    return t("composer.skills.empty");
  });
  let resumeSkills: string | null = null;
  const retrySkills = () => {
    skills().retry();
    textareaEl?.focus({ preventScroll: true });
  };
  const slashRanges = createMemo(() => findSkillTokens(text(), skills().skills(), mentions()));
  const hasTokens = () => mentions().length > 0 || slashRanges().length > 0;

  const mentionList = createMentions({
    threads: () => props.threads,
    locations: () => props.locations,
    threadId,
    locked: creating,
    buildOptions: () => ({
      unreadIds: props.unreadThreadIds,
      workingThreadIds: props.workingThreadIds,
      waitingThreadIds: props.waitingThreadIds,
      primaryHostId: primaryHostId(),
    }),
  });
  const predictionScope = createMemo<{ session: string | null; key: string | null }>(
    (prev) => {
      const session = sessionKey();
      const nextKey = predictionKey();
      if (prev.session !== session) return { session, key: nextKey };
      return nextKey ? { session, key: nextKey } : prev;
    },
    { session: untrack(sessionKey), key: untrack(predictionKey) },
    { equals: (a, b) => a.session === b.session && a.key === b.key },
  );
  const [dismissedPrediction, setDismissedPrediction] = createKeyedSignal<
    {
      session: string | null;
      key: string | null;
      text: string;
    } | null,
    { session: string | null; key: string | null }
  >(predictionScope, () => null);
  const activePrediction = createMemo<string | null>(() => {
    if (text().length > 0 || creating() || recording() || mentionList.open() || skills().open()) {
      return null;
    }
    const pred = prediction();
    if (!pred) return null;
    const dismissed = dismissedPrediction();
    if (
      dismissed &&
      dismissed.session === sessionKey() &&
      dismissed.key === predictionKey() &&
      dismissed.text === pred
    ) {
      return null;
    }
    return pred;
  });
  const activeSuggestion = createMemo<ActiveSuggestion | null>(() => {
    if (mentionList.open()) {
      const items = mentionList.items();
      const idx = mentionList.selectedIndex();
      const item = idx >= 0 && idx < items.length ? items[idx] : undefined;
      return {
        kind: "mention",
        listId: mentionListId,
        count: items.length,
        index: item ? idx : -1,
        key: item ? item.id : null,
        label: item ? formatMentionAnnouncementLabel(item) : null,
        empty: t("composer.mentions.empty"),
      };
    }
    if (skills().open()) {
      const items = skills().items();
      const idx = skills().selectedIndex();
      const item = idx >= 0 && idx < items.length ? items[idx] : undefined;
      return {
        kind: "skill",
        listId: skillListId,
        count: items.length,
        index: item ? idx : -1,
        key: item ? item.name : null,
        label: item ? `/${item.name}` : null,
        empty: skillMessage(),
      };
    }
    return null;
  });
  const activeSuggestionListId = createMemo(() => activeSuggestion()?.listId);
  const [syncingSuggestions, setSyncingSuggestions] = createSignal(false);
  const suggestionAnnouncement = createMemo<SuggestionAnnouncementState | null>((prev) => {
    if (syncingSuggestions()) return prev ?? null;
    const active = activeSuggestion();
    if (!active) return null;
    if (
      prev &&
      prev.kind === active.kind &&
      prev.count === active.count &&
      prev.index === active.index &&
      prev.key === active.key &&
      prev.label === active.label &&
      (active.count > 0 || prev.text === active.empty)
    ) {
      return prev;
    }
    if (active.count === 0 || !active.label) {
      return {
        kind: active.kind,
        count: 0,
        index: -1,
        key: null,
        label: null,
        text: active.empty,
      };
    }
    const item = t("composer.suggestions.itemPosition", {
      label: active.label,
      index: active.index + 1,
      count: active.count,
    });
    const announceAvailability = !prev || prev.kind !== active.kind || prev.count === 0;
    const nextText = announceAvailability
      ? t(
          active.kind === "mention"
            ? "composer.suggestions.threadAvailable"
            : "composer.suggestions.skillAvailable",
          { count: active.count, item },
        )
      : item;
    return {
      kind: active.kind,
      count: active.count,
      index: active.index,
      key: active.key,
      label: active.label,
      text: prev?.text === nextText ? `${nextText}\u00A0` : nextText,
    };
  });
  const suggestionAnnouncementText = createMemo(() => suggestionAnnouncement()?.text ?? "");

  const closeSuggestions = () => {
    batch(() => {
      mentionList.close();
      skills().close();
    });
  };

  const captureSelection = (el?: HTMLTextAreaElement) => {
    const target = el ?? textareaEl;
    if (!target) return;
    lastSelection = {
      start: target.selectionStart,
      end: target.selectionEnd,
    };
  };

  const syncSuggestions = (
    value: string,
    caret: number,
    bindings: readonly DraftMentionBinding[],
  ) => {
    if (recording()) return;
    setSyncingSuggestions(true);
    try {
      mentionList.sync(value, caret, bindings);
      if (mentionList.trigger()) skills().close();
      else skills().sync(value, caret, bindings);
    } finally {
      setSyncingSuggestions(false);
    }
  };

  const syncSuggestionsFromSelection = (el: HTMLTextAreaElement) => {
    if (el.selectionStart === el.selectionEnd) {
      syncSuggestions(el.value, el.selectionStart, mentions());
    } else if (mentionList.trigger()) mentionList.close();
  };

  const selectRange = (el: HTMLTextAreaElement, start: number, end: number) => {
    el.setSelectionRange(start, end);
    lastSelection = { start, end };
  };

  const focusRange = (start: number, end: number) => {
    if (!textareaEl) return;
    textareaEl.focus({ preventScroll: true });
    selectRange(textareaEl, start, end);
    if (end === textareaEl.value.length) textareaEl.scrollTop = textareaEl.scrollHeight;
  };

  const sizing = createComposerSizing({
    text,
    previewActive: () => Boolean(props.preview),
    wrap: () => inputWrapEl,
    textarea: () => textareaEl,
    mentionLayer: () => mentionLayerEl,
    inputFade: () => inputFade,
    mentionFade: () => mentionFade,
  });

  const layered = createMemo(() => hasTokens() && !recording());

  const replace = (range: TextRange, inserted: string, next: DraftText, caret: number) => {
    const prev = { text: text(), mentions: mentions() };
    focusRange(range.start, range.end);
    if (document.activeElement === textareaEl && typeof document.execCommand === "function") {
      insertedMentions = next.mentions;
      document.execCommand("insertText", false, inserted);
      insertedMentions = null;
    }
    if (text() !== next.text) {
      trackMentionHistory(mentionHistory, prev.text, prev.mentions, next.text);
      props.onCommit(next.text, next.mentions);
    }
    sizing.clearComposing();
    closeSuggestions();
    focusRange(caret, caret);
    sizing.sync();
  };

  const selectMentionCandidate = (candidate: MentionCandidate) => {
    const trig = mentionList.trigger();
    if (!trig || creating()) return;
    const applied = applyMentionSelection(text(), trig, candidate, mentions());
    trackMentionHistory(mentionHistory, text(), mentions(), applied.text);
    props.onCommit(applied.text, applied.bindings);

    mentionList.close();
    lastSelection = { start: applied.caret, end: applied.caret };
    frames.replace(() => {
      sizing.sync();
      if (textareaEl) {
        textareaEl.focus({ preventScroll: true });
        textareaEl.setSelectionRange(applied.caret, applied.caret);
        sizing.followCaret();
      }
    });
  };

  const selectSkill = (skill: SkillEntry) => {
    const trig = skills().trigger();
    if (!trig || creating()) return;
    const applied = applySkill(text(), trig, skill);
    const nextMentions = reconcileMentionBindings(text(), applied.text, mentions(), {
      prevStart: trig.start,
      prevEnd: trig.end,
      nextCaret: trig.start + applied.inserted.length,
    });
    replace(trig, applied.inserted, { text: applied.text, mentions: nextMentions }, applied.caret);
  };

  const acceptPrediction = () => {
    const value = activePrediction();
    if (!value || creating() || recording()) return;
    replace({ start: 0, end: 0 }, value, { text: value, mentions: [] }, value.length);
  };

  const suggestionAnchor = () =>
    textareaEl && {
      element: textareaEl,
      rect: props.anchorRect,
    };

  const readSentPrompts = createMemo(() => props.readSentPrompts);
  const threads = createMemo(() => props.threads);
  const recallBlocked = createMemo(
    () =>
      recording() ||
      creating() ||
      held() ||
      menuOpen() ||
      Boolean(mentionList.trigger()) ||
      skills().open(),
  );
  const recall = createPromptRecall<DraftText>(recallBlocked);
  onCleanup(recall.reset);

  const recallInput = (el: HTMLTextAreaElement) => ({
    text: el.value,
    selectionStart: el.selectionStart,
    selectionEnd: el.selectionEnd,
  });

  const recallPrompt = (el: HTMLTextAreaElement, event: RecallKey): boolean => {
    const id = threadId();
    if (!id || recallBlocked()) return false;
    const input = recallInput(el);
    const read = readSentPrompts();
    const availableThreads = threads();
    let waiting = false;
    const step = recall.handleKey(event, input, (index) => {
      const history = read(id, index);
      const wire = history?.prompts.at(index);
      if (wire !== undefined) {
        const hydrated = hydrateDraftFromWireText(wire, availableThreads);
        return { text: hydrated.text, mentions: hydrated.bindings };
      }
      if (history?.pending) {
        waiting = true;
        recall.waitForPage(history.pending, input, () =>
          untrack(() => {
            if (
              threadId() === id &&
              document.activeElement === el &&
              el.value === input.text &&
              el.selectionStart === input.selectionStart &&
              el.selectionEnd === input.selectionEnd
            ) {
              recallPrompt(el, event);
            }
          }),
        );
      }
      return undefined;
    });
    if (!step) return waiting;
    const next = step.entry ?? { text: "", mentions: [] };
    recall.beginApply();
    try {
      replace({ start: 0, end: el.value.length }, next.text, next, next.text.length);
    } finally {
      recall.endApply();
    }
    return true;
  };

  bindComposerInputLifecycle({
    text,
    layered,
    sessionKey,
    threadId,
    draftMode,
    focusKey: () => props.focusKey,
    creating,
    preview: () => props.preview,
    transcribing: () => props.transcribing,
    textarea: () => textareaEl,
    dictationLayer: () => dictationLayerEl,
    dictationCaret: () => dictationCaretEl,
    dictationStatus: () => dictationStatusEl,
    syncMentionLayerScroll: sizing.syncMentionLayerScroll,
    scheduleSettle: sizing.scheduleSettle,
    clearComposing: sizing.clearComposing,
    closeSuggestions,
    clearSelection: () => {
      lastSelection = null;
    },
    clearMentionHistory: () => mentionHistory.clear(),
    resetRecall: () => recall.reset(),
    noteRecallEdit: () => recall.noteEdit(),
  });

  bindEvent(
    () => document,
    "selectionchange",
    () => {
      const el = textareaEl;
      if (!el || document.activeElement !== el) return;
      recall.checkSelection(recallInput(el));
      skills().followSelection(el.value, el.selectionStart, el.selectionEnd, mentions());
      if (el.selectionStart !== el.selectionEnd) return;
      const caret = el.selectionStart;
      settledCaret = snapCaretOutsideMention(caret, settledCaret, mentions());
      if (settledCaret !== caret) selectRange(el, settledCaret, settledCaret);
    },
  );

  untrack(() =>
    props.ref({
      element: () => textareaEl,
      selection: () =>
        textareaEl ? { start: textareaEl.selectionStart, end: textareaEl.selectionEnd } : null,
      replace,
      focus: () => textareaEl?.focus({ preventScroll: true }),
      focusRange,
      refocus: (toEnd, selectFrom) => {
        sizing.sync();
        if (!textareaEl) return;
        textareaEl.focus({ preventScroll: true });
        if (toEnd) {
          const pos = textareaEl.value.length;
          textareaEl.setSelectionRange(selectFrom ?? pos, pos);
          if (selectFrom === undefined) textareaEl.scrollTop = textareaEl.scrollHeight;
        }
        captureSelection();
      },
      resize: sizing.sync,
      settle: sizing.scheduleSettle,
      collapse: sizing.collapse,
      closeSuggestions,
      reset: () => {
        closeSuggestions();
        mentionHistory.clear();
        recall.reset();
        sizing.clearComposing();
      },
    }),
  );

  const segmentClass = (seg: { mention?: unknown; slash?: unknown }) =>
    seg.mention ? styles.mention : seg.slash ? slash.slash : undefined;

  return (
    <>
      <MentionPopover
        listId={mentionListId}
        open={mentionList.open()}
        anchor={suggestionAnchor}
        onClose={(reason) => mentionList.close({ dismiss: reason === "escape" })}
        items={mentionList.items()}
        query={mentionList.trigger()?.query ?? ""}
        selectedIndex={mentionList.selectedIndex()}
        selectionSource={mentionList.selectionSource()}
        currentThreadId={threadId()}
        onHoverIndex={mentionList.hover}
        onSelect={selectMentionCandidate}
      />
      <SkillPopover
        listId={skillListId}
        open={skills().open()}
        anchor={suggestionAnchor}
        empty={skillMessage()}
        onRetry={skills().loadState() === "unavailable" ? retrySkills : undefined}
        onClose={(reason) => {
          resumeSkills = reason === "dismiss" && skills().loadState() ? sessionKey() : null;
          skills().close({ dismiss: reason === "escape" });
        }}
        items={skills().items()}
        query={skills().trigger()?.query ?? ""}
        selectedIndex={skills().selectedIndex()}
        selectionSource={skills().selectionSource()}
        onHoverIndex={(index) => skills().hover(index)}
        onSelect={selectSkill}
      />
      <div class={styles.body}>
        {props.children}
        <div
          ref={(el) => {
            inputWrapEl = el;
          }}
          class={styles.inputWrap}
        >
          <Show when={!props.preview}>
            <div class={`${styles.input} ${styles.inputSizer}`} aria-hidden="true">
              {sizing.sizerText()}
            </div>
          </Show>
          <Show when={props.preview}>
            {(preview) => (
              <div
                ref={(el) => {
                  dictationLayerEl = el;
                  attachScrollFade(el, { size: SCROLL_FADE_SM });
                }}
                class={`${styles.input} ${styles.dictationLayer}`}
                style={{ "min-height": sizing.dictationMinHeight() }}
              >
                <Index each={preview().before}>
                  {(seg) => <span class={segmentClass(seg())}>{seg().text}</span>}
                </Index>
                <span class={styles.dictationSpoken}>{preview().spoken}</span>
                <span
                  ref={(el) => {
                    dictationCaretEl = el;
                  }}
                  class={`${styles.dictationCaret} ${
                    props.transcribing ? styles.dictationCaretHidden : ""
                  }`}
                  aria-hidden="true"
                />
                <DictationStatus
                  ref={(el) => {
                    dictationStatusEl = el;
                  }}
                  transcribing={props.transcribing}
                  overlay={props.listening}
                />
                <Show when={props.listening}>
                  <span
                    class={`${styles.dictationHint} ${
                      props.transcribing ? styles.dictationHintHidden : ""
                    }`}
                    aria-hidden="true"
                  >
                    {t("composer.input.listening")}
                  </span>
                </Show>
                <Index each={preview().after}>
                  {(seg) => <span class={segmentClass(seg())}>{seg().text}</span>}
                </Index>
                {"​"}
              </div>
            )}
          </Show>
          <Show when={layered()}>
            <div
              ref={(el) => {
                mentionLayerEl = el;
                mentionFade = attachScrollFade(el, {
                  size: SCROLL_FADE_SM,
                  observeMutations: false,
                });
                onCleanup(() => {
                  mentionLayerEl = undefined;
                  mentionFade = undefined;
                });
              }}
              class={`${styles.input} ${styles.mentionLayer}`}
              aria-hidden="true"
            >
              <Index each={splitDraftMentions(text(), mentions(), slashRanges())}>
                {(seg) => <span class={segmentClass(seg())}>{seg().text}</span>}
              </Index>
              {"\u200b"}
            </div>
          </Show>
          <textarea
            ref={(el) => {
              textareaEl = el;
              inputFade = attachScrollFade(el, {
                size: SCROLL_FADE_SM,
                observeMutations: false,
                framedFocus: true,
              });
            }}
            class={`${styles.input} ${styles.inputField} ${
              recording() ? styles.inputHidden : hasTokens() ? styles.inputLayered : ""
            }`}
            data-composer-input=""
            name="message"
            rows={1}
            placeholder={activePrediction() ? "" : props.placeholder}
            aria-label={t("composer.input.label")}
            aria-describedby={activePrediction() ? predictionHintId : undefined}
            aria-controls={activeSuggestionListId()}
            enterkeyhint="enter"
            disabled={creating()}
            readOnly={recording() || held()}
            inert={recording()}
            value={text()}
            onBeforeInput={(e) => {
              const el = e.currentTarget;
              captureSelection(el);
              if (e.isComposing) return;
              const range = resolveAtomicMentionEdit(
                el.value,
                mentions(),
                { start: el.selectionStart, end: el.selectionEnd },
                e.inputType,
              );
              if (!range) return;
              e.preventDefault();
              selectRange(el, range.start, range.end);
              const inserted = e.inputType === "insertLineBreak" ? "\n" : e.data;
              document.execCommand(inserted ? "insertText" : "delete", false, inserted ?? "");
            }}
            onPointerDown={() => {
              recall.cancelPending();
              settledCaret = null;
            }}
            onScroll={sizing.syncMentionLayerScroll}
            onCompositionStart={(e) => {
              recall.cancelPending();
              if (!draftMode() && (creating() || !threadId())) return;
              sizing.setComposingValue(e.currentTarget.value);
            }}
            onCompositionUpdate={(e) => {
              if (!draftMode() && (creating() || !threadId())) return;
              sizing.setComposingValue(e.currentTarget.value);
            }}
            onCompositionEnd={() => {
              sizing.clearComposing();
              sizing.scheduleSettle();
            }}
            onFocus={(e) => {
              const el = e.currentTarget;
              captureSelection(el);
              const resume = resumeSkills;
              resumeSkills = null;
              if (resume) {
                queueMicrotask(() => {
                  if (resume === sessionKey() && document.activeElement === el)
                    syncSuggestionsFromSelection(el);
                });
              }
            }}
            onBlur={() => recall.cancelPending()}
            onSelect={(e) => {
              captureSelection(e.currentTarget);
            }}
            onInput={(e) => {
              recall.cancelPending();
              const val = e.currentTarget.value;
              const caret = e.currentTarget.selectionStart;
              const editHint: TextEditRange | undefined = lastSelection
                ? { prevStart: lastSelection.start, prevEnd: lastSelection.end, nextCaret: caret }
                : undefined;
              lastSelection = { start: caret, end: e.currentTarget.selectionEnd };
              if (!draftMode() && (creating() || !threadId())) return;
              const known = trackMentionHistory(mentionHistory, text(), mentions(), val);
              const restored =
                typeof e.inputType === "string" && e.inputType.startsWith("history")
                  ? known
                  : undefined;
              const nextMentions =
                insertedMentions ??
                restored ??
                reconcileMentionBindings(text(), val, mentions(), editHint);
              props.onCommit(val, nextMentions);
              sizing.syncInput(val, e.isComposing);
              syncSuggestions(val, caret, nextMentions);
              sizing.followCaret();
            }}
            onClick={(e) => {
              captureSelection(e.currentTarget);
              syncSuggestionsFromSelection(e.currentTarget);
            }}
            onKeyUp={(e) => {
              captureSelection(e.currentTarget);
              if (e.key === "ArrowDown" || e.key === "PageDown" || e.key === "End") {
                sizing.followCaret();
              }
              if (
                e.key === "ArrowLeft" ||
                e.key === "ArrowRight" ||
                e.key === "Home" ||
                e.key === "End"
              ) {
                syncSuggestionsFromSelection(e.currentTarget);
              }
            }}
            onPaste={(e) => {
              captureSelection(e.currentTarget);
              const files = readPastedFiles(e.clipboardData);
              const pasted = e.clipboardData?.getData("text/plain") ?? "";
              if (files.length > 0 && isFileNameListing(pasted, files)) {
                e.preventDefault();
                props.onFiles(files);
                return;
              }
              const el = e.currentTarget;
              const range = coverTouchedMentions(
                { start: el.selectionStart, end: el.selectionEnd },
                mentions(),
              );
              selectRange(el, range.start, range.end);
              const paste = resolveMentionPaste(el.value, range, pasted, mentions(), props.threads);
              if (!paste && files.length === 0) return;
              e.preventDefault();
              insertedMentions = paste?.bindings ?? null;
              document.execCommand(
                "insertText",
                false,
                paste?.inserted ?? pasted.replace(/\r\n?/g, "\n"),
              );
              insertedMentions = null;
              if (files.length > 0) props.onFiles(files);
            }}
            onKeyDown={(e) => {
              if (held() || e.defaultPrevented) return;
              captureSelection(e.currentTarget);
              const action = suggestionActionForKey(e);
              const mention = mentionList.selected();
              if (mentionList.open()) {
                if (action && mentionList.items().length > 0) {
                  e.preventDefault();
                  if (action !== "accept") mentionList.move(action);
                  else if (mention) {
                    selectMentionCandidate(mention);
                    ignoreHeldKey(e.key);
                  }
                  return;
                }
                if (action === "accept" && e.key === "Enter") {
                  e.preventDefault();
                  return;
                }
              }
              const skill = skills().selected();
              if (skills().open()) {
                if (action && skill) {
                  e.preventDefault();
                  if (action !== "accept") skills().move(action);
                  else {
                    selectSkill(skill);
                    ignoreHeldKey(e.key);
                  }
                  return;
                }
                if (action === "accept" && e.key === "Enter") {
                  e.preventDefault();
                  return;
                }
              }
              const predictionAction = predictionActionForKey(
                e,
                Boolean(activePrediction()) && !menuOpen(),
              );
              if (predictionAction === "accept") {
                e.preventDefault();
                acceptPrediction();
                ignoreHeldKey(e.key);
                return;
              }
              if (predictionAction === "dismiss") {
                e.preventDefault();
                const current = activePrediction();
                if (current) {
                  setDismissedPrediction({
                    session: sessionKey(),
                    key: predictionKey(),
                    text: current,
                  });
                }
                return;
              }
              if (
                recallPrompt(e.currentTarget, {
                  key: e.key,
                  metaKey: e.metaKey,
                  ctrlKey: e.ctrlKey,
                  altKey: e.altKey,
                  shiftKey: e.shiftKey,
                  isComposing: isImeKeyEvent(e),
                })
              ) {
                e.preventDefault();
                return;
              }
              const mode = submitModeForKey(e, {
                touchKeyboard: isTouchKeyboardOpen(),
                canQueue: canQueue(),
              });
              if (!mode) return;
              e.preventDefault();
              ignoreHeldKey("Enter");
              props.onSubmit(mode);
            }}
          />
          <span
            class={styles.srOnly}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            data-suggestion-status=""
          >
            {suggestionAnnouncementText()}
          </span>
          <Show when={activePrediction()}>
            {(prediction) => (
              <>
                <span id={predictionHintId} class={styles.srOnly}>
                  {t("composer.input.suggestedReplyHint", { prediction: prediction() })}
                </span>
                <div class={styles.ghostLayer} data-prediction-ghost="">
                  <span class={styles.ghostText} aria-hidden="true">
                    {prediction()}
                  </span>
                  <Button
                    icon
                    size="sm"
                    variant="ghost"
                    class={styles.ghostAccept}
                    aria-label={t("composer.input.acceptSuggestion")}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={acceptPrediction}
                  >
                    <ArrowRightToLine size={16} strokeWidth={1.85} />
                  </Button>
                </div>
              </>
            )}
          </Show>
        </div>
      </div>
    </>
  );
}

interface DictationStatusProps {
  transcribing: boolean;
  overlay: boolean;
  ref?: (el: HTMLSpanElement) => void;
}

export function DictationStatus(props: DictationStatusProps) {
  return (
    <span
      ref={(el) => props.ref?.(el)}
      class={`${styles.dictationStatus} ${props.overlay ? styles.dictationStatusOverlay : ""}`}
      role="status"
    >
      <Show when={props.transcribing}>
        <span class={styles.transcribing}>
          <Shimmer active class={styles.transcribingLabel}>
            {() => t("composer.input.transcribing")}
          </Shimmer>
        </span>
      </Show>
    </span>
  );
}
