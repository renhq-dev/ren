import type { RenAgent } from "@ren/client";
import { onVisibilityChange } from "../platform/wake";

export const ACTIVE_IDLE_WINDOW_MS = 60_000;

type AttentionFields = Pick<RenAgent, "status" | "requiresAttention" | "attentionReason"> & {
  pendingPermissions?: RenAgent["pendingPermissions"];
};

export interface PeekPresence {
  threadId: string;
  atBottom: boolean;
  topmost: boolean;
}

export interface AutoReadInput {
  hasBooted: boolean;
  threadId: string | null;
  selectedId: string | null;
  newThreadOpen: boolean;
  visible: boolean;
  focused: boolean;
  atBottom: boolean;
  modalOpen: boolean;
  recentInput: boolean;
  attention: AttentionFields;
  peek?: PeekPresence | null;
}

export function hasFinishedAttention(thread: AttentionFields): boolean {
  return (
    thread.requiresAttention === true &&
    thread.attentionReason === "finished" &&
    (thread.pendingPermissions?.length ?? 0) === 0 &&
    thread.status !== "error"
  );
}

export function canAutoClearAttention(input: AutoReadInput): boolean {
  const present =
    input.hasBooted &&
    input.threadId !== null &&
    input.visible &&
    input.focused &&
    input.recentInput &&
    hasFinishedAttention(input.attention);
  if (!present) return false;
  const { peek } = input;
  if (peek) return input.threadId === peek.threadId && peek.atBottom && peek.topmost;
  return (
    input.threadId === input.selectedId &&
    !input.newThreadOpen &&
    input.atBottom &&
    !input.modalOpen
  );
}

interface TimelineBottomState {
  ready: boolean;
  failed: boolean;
  recovering: boolean;
  searching: boolean;
  atLatest: boolean;
}

export function timelineAtBottom(state: TimelineBottomState): boolean {
  return state.ready && !state.failed && !state.recovering && !state.searching && state.atLatest;
}

type PresenceEventTarget = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export interface PresenceTrackerOptions {
  doc: PresenceEventTarget & Pick<Document, "visibilityState" | "hasFocus">;
  win: PresenceEventTarget;
  onChange: () => void;
  now?: () => number;
}

interface PresenceTracker {
  visible: () => boolean;
  focused: () => boolean;
  recentInput: () => boolean;
  dispose: () => void;
}

const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
const WINDOW_EVENTS = ["focus", "blur"] as const;

export function createPresenceTracker(options: PresenceTrackerOptions): PresenceTracker {
  const { doc, win, onChange, now = Date.now } = options;
  let lastInputAt: number | null = null;

  const isActive = (at: number) => lastInputAt !== null && at - lastInputAt < ACTIVE_IDLE_WINDOW_MS;

  const onInput = () => {
    const at = now();
    const wasActive = isActive(at);
    lastInputAt = at;
    if (!wasActive) onChange();
  };
  const onPresence = () => onChange();

  const inputListener = { capture: true, passive: true } as const;
  for (const type of INPUT_EVENTS) win.addEventListener(type, onInput, inputListener);
  for (const type of WINDOW_EVENTS) win.addEventListener(type, onPresence);
  const stopVisibility = onVisibilityChange(onPresence, { document: doc });

  return {
    visible: () => doc.visibilityState === "visible",
    focused: () => doc.hasFocus(),
    recentInput: () => isActive(now()),
    dispose: () => {
      for (const type of INPUT_EVENTS) win.removeEventListener(type, onInput, inputListener);
      for (const type of WINDOW_EVENTS) win.removeEventListener(type, onPresence);
      stopVisibility();
    },
  };
}

type GuardedThread = Pick<RenAgent, "id" | "requiresAttention" | "attentionTimestamp">;

interface AttentionClearGuard {
  begin: (threadId: string, attentionTimestamp: string | null | undefined) => () => void;
  masks: (thread: GuardedThread) => boolean;
}

function attentionMs(timestamp: string | null | undefined): number {
  const ms = timestamp ? Date.parse(timestamp) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

export function createAttentionClearGuard(): AttentionClearGuard {
  const inFlight = new Map<string, { clearedAt: number }>();
  return {
    begin(threadId, attentionTimestamp) {
      const previous = inFlight.get(threadId)?.clearedAt ?? Number.NEGATIVE_INFINITY;
      const entry = { clearedAt: Math.max(previous, attentionMs(attentionTimestamp)) };
      inFlight.set(threadId, entry);
      return () => {
        if (inFlight.get(threadId) === entry) inFlight.delete(threadId);
      };
    },
    masks(thread) {
      const entry = inFlight.get(thread.id);
      return (
        entry !== undefined &&
        thread.requiresAttention === true &&
        attentionMs(thread.attentionTimestamp) <= entry.clearedAt
      );
    },
  };
}

export function withoutAttention<T extends Pick<RenAgent, "requiresAttention" | "attentionReason">>(
  thread: T,
): T {
  return { ...thread, requiresAttention: false, attentionReason: null };
}
