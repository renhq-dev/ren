import { createSignal, type Accessor } from "solid-js";
import type { SentMessage } from "../composer/draftStore";
import type { ReadSentPrompts } from "../composer/promptRecall";
import type { LatestReply } from "../settings/promptPredictions";
import type { TimelineItem } from "../timeline/timeline";
import type { TimelinePluginGate } from "./timelinePreload";
import { t } from "../i18n/runtime";

export type TimelineWarmCheck = (
  items: readonly TimelineItem[],
  threadKey: string | null,
  plugins?: TimelinePluginGate,
) => boolean;

export interface ComposerHandle {
  toggleDictation: () => void;
  stopThread: (threadId: string) => Promise<void>;
  sendText: (threadId: string, text: string) => Promise<void>;
  restoreMessage: (threadId: string, message: SentMessage) => void;
  canAppendDraft: (threadId: string, text?: string) => boolean;
  appendDraft: (threadId: string, text: string) => boolean;
  armLaunchGlide: () => void;
  flushHeight: () => void;
  draftOptionsSettled: () => boolean;
}

export interface TimelineHandle {
  focusSearch: () => void;
  readSentPrompts: ReadSentPrompts;
  forwardWheel: (e: WheelEvent) => void;
  atBottom: Accessor<boolean>;
  floatingNoticeOpen: Accessor<boolean>;
  offlinePaneOpen: Accessor<boolean>;
  latestReply: Accessor<LatestReply | null>;
}

export function createStageControls() {
  const [composer, setComposer] = createSignal<ComposerHandle | null>(null);
  const [timeline, setTimeline] = createSignal<TimelineHandle | null>(null);
  const [draftMounted, setDraftMounted] = createSignal(false);
  const [readyTimelineThreadId, onReadyTimelineChange] = createSignal<string | null>(null);
  let exitCanvas: (() => void) | null = null;
  let timelineWarm: TimelineWarmCheck | null = null;

  return {
    composer,
    setComposer,
    timeline,
    setTimeline,
    draftMounted,
    readyTimelineThreadId,
    onReadyTimelineChange,
    setTimelineWarm: (check: TimelineWarmCheck) => {
      timelineWarm = check;
    },
    isTimelineWarm: (
      items: readonly TimelineItem[],
      threadKey: string | null,
      plugins?: TimelinePluginGate,
    ) => (timelineWarm ? timelineWarm(items, threadKey, plugins) : false),
    mountDraft: () => {
      setDraftMounted(true);
      return () => setDraftMounted(false);
    },
    setExitCanvas: (exit: (() => void) | null) => {
      exitCanvas = exit;
    },
    armLaunch: () => {
      exitCanvas?.();
      composer()?.armLaunchGlide();
    },
    sendText: (threadId: string, text: string) =>
      composer()?.sendText(threadId, text) ??
      Promise.reject(new Error(t("chrome.errors.notConnected"))),
    stopThread: (id: string) => composer()?.stopThread(id),
    toggleDictation: () => composer()?.toggleDictation(),
  };
}
