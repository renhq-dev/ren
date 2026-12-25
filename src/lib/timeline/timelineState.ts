import type { RenAgent } from "@ren/client";
import type { RenThreadHandle } from "../daemon/client";
import type { DaemonConnState } from "../daemon/daemon";
import type { StageGate } from "./stageSwitch";
import type {
  TimelineCursor,
  TimelineItem,
  TimelineOptimisticStore,
  TimelineRetirement,
} from "./timeline";
import type { TimelineTurnFloor } from "./turns";

export type TimelinePhase =
  | { kind: "idle" }
  | {
      kind: "switching";
      leaving: boolean;
      renderedThreadId: string | null;
      wasReady: boolean;
      error: string | null;
    }
  | {
      kind: "loading";
      renderedThreadId: string | null;
      fetching: boolean;
    }
  | {
      kind: "ready";
      renderedThreadId: string;
    }
  | {
      kind: "error";
      renderedThreadId: string;
      error: string;
      wasReady: boolean;
    };

export type TimelinePhaseEvent =
  | { type: "reset" }
  | { type: "show-thread"; threadId: string | null; error: string | null }
  | { type: "start-loading"; threadId: string }
  | { type: "stop-loading" }
  | { type: "mark-ready"; threadId: string }
  | { type: "start-switching" }
  | { type: "start-leaving" }
  | { type: "cancel-switching" }
  | { type: "show-error"; threadId: string; error: string }
  | { type: "set-error"; error: string | null };

export function phaseRenderedThreadId(phase: TimelinePhase): string | null {
  return phase.kind === "idle" ? null : phase.renderedThreadId;
}

export function phaseIsReady(phase: TimelinePhase): boolean {
  if (phase.kind === "ready") return true;
  if (phase.kind === "error" || phase.kind === "switching") return phase.wasReady;
  return false;
}

export function phaseIsLoading(phase: TimelinePhase): boolean {
  return phase.kind === "loading" && phase.fetching;
}

export function phaseIsSwitching(phase: TimelinePhase): boolean {
  return phase.kind === "switching";
}

export function phaseIsLeaving(phase: TimelinePhase): boolean {
  return phase.kind === "switching" && phase.leaving;
}

export function phaseLoadError(phase: TimelinePhase): string | null {
  if (phase.kind === "error" || phase.kind === "switching") return phase.error;
  return null;
}

export function reduceTimelinePhase(prev: TimelinePhase, event: TimelinePhaseEvent): TimelinePhase {
  switch (event.type) {
    case "reset":
      return prev.kind === "idle" ? prev : { kind: "idle" };
    case "show-thread": {
      if (event.threadId === null) return prev.kind === "idle" ? prev : { kind: "idle" };
      const ready = phaseIsReady(prev);
      if (event.error !== null) {
        if (
          prev.kind === "error" &&
          prev.renderedThreadId === event.threadId &&
          prev.error === event.error &&
          prev.wasReady === ready
        ) {
          return prev;
        }
        return {
          kind: "error",
          renderedThreadId: event.threadId,
          error: event.error,
          wasReady: ready,
        };
      }
      if (ready) {
        if (prev.kind === "ready" && prev.renderedThreadId === event.threadId) return prev;
        return { kind: "ready", renderedThreadId: event.threadId };
      }
      const fetching = prev.kind === "loading" ? prev.fetching : false;
      if (
        prev.kind === "loading" &&
        prev.renderedThreadId === event.threadId &&
        prev.fetching === fetching
      ) {
        return prev;
      }
      return {
        kind: "loading",
        renderedThreadId: event.threadId,
        fetching,
      };
    }
    case "start-loading":
      if (prev.kind === "loading" && prev.renderedThreadId === event.threadId && prev.fetching) {
        return prev;
      }
      return { kind: "loading", renderedThreadId: event.threadId, fetching: true };
    case "stop-loading":
      return prev.kind === "loading" && prev.fetching ? { ...prev, fetching: false } : prev;
    case "mark-ready": {
      const error = phaseLoadError(prev);
      if (error !== null && phaseRenderedThreadId(prev) === event.threadId) {
        if (prev.kind === "error" && prev.wasReady) return prev;
        return { kind: "error", renderedThreadId: event.threadId, error, wasReady: true };
      }
      if (prev.kind === "switching") {
        return prev.wasReady ? prev : { ...prev, wasReady: true };
      }
      if (prev.kind === "ready" && prev.renderedThreadId === event.threadId) return prev;
      return { kind: "ready", renderedThreadId: event.threadId };
    }
    case "start-switching":
      if (prev.kind === "switching") {
        return prev.leaving ? { ...prev, leaving: false } : prev;
      }
      return {
        kind: "switching",
        leaving: false,
        renderedThreadId: phaseRenderedThreadId(prev),
        wasReady: phaseIsReady(prev),
        error: phaseLoadError(prev),
      };
    case "start-leaving":
      return prev.kind === "switching" && !prev.leaving ? { ...prev, leaving: true } : prev;
    case "cancel-switching": {
      if (prev.kind !== "switching") return prev;
      if (prev.renderedThreadId === null) return { kind: "idle" };
      if (prev.error !== null) {
        return {
          kind: "error",
          renderedThreadId: prev.renderedThreadId,
          error: prev.error,
          wasReady: prev.wasReady,
        };
      }
      return prev.wasReady
        ? { kind: "ready", renderedThreadId: prev.renderedThreadId }
        : { kind: "loading", renderedThreadId: prev.renderedThreadId, fetching: false };
    }
    case "show-error":
      if (
        prev.kind === "error" &&
        prev.renderedThreadId === event.threadId &&
        prev.error === event.error &&
        prev.wasReady
      ) {
        return prev;
      }
      return {
        kind: "error",
        renderedThreadId: event.threadId,
        error: event.error,
        wasReady: true,
      };
    case "set-error": {
      if (prev.kind === "idle") return prev;
      if (prev.kind === "switching") {
        return prev.error === event.error ? prev : { ...prev, error: event.error };
      }
      if (event.error !== null) {
        if (prev.renderedThreadId === null) return prev;
        return {
          kind: "error",
          renderedThreadId: prev.renderedThreadId,
          error: event.error,
          wasReady: phaseIsReady(prev),
        };
      }
      if (prev.kind !== "error") return prev;
      return prev.wasReady
        ? { kind: "ready", renderedThreadId: prev.renderedThreadId }
        : { kind: "loading", renderedThreadId: prev.renderedThreadId, fetching: false };
    }
    default:
      return prev;
  }
}

export type OlderPageState =
  | { kind: "exhausted" }
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string };

export type OlderPageEvent =
  | { type: "reset" }
  | { type: "sync-availability"; hasOlder: boolean }
  | { type: "start-load" }
  | { type: "finish-load"; hasOlder: boolean }
  | { type: "fail-load"; message: string }
  | { type: "clear-error"; hasOlder: boolean };

export function reduceOlderPage(prev: OlderPageState, event: OlderPageEvent): OlderPageState {
  switch (event.type) {
    case "reset":
      return prev.kind === "exhausted" ? prev : { kind: "exhausted" };
    case "sync-availability":
      if (!event.hasOlder) return { kind: "exhausted" };
      return prev.kind === "exhausted" ? { kind: "idle" } : prev;
    case "start-load":
      return { kind: "loading" };
    case "finish-load":
      if (prev.kind !== "loading") return prev;
      return event.hasOlder ? { kind: "idle" } : { kind: "exhausted" };
    case "fail-load":
      return { kind: "error", message: event.message };
    case "clear-error":
      if (prev.kind !== "error") return prev;
      return event.hasOlder ? { kind: "idle" } : { kind: "exhausted" };
    default:
      return prev;
  }
}

export interface PendingLiveEntry {
  item: TimelineItem;
  epoch: string;
  seq: number;
  allowAppend: boolean;
}

export interface LoadSession {
  threadId: string;
  isCurrent: () => boolean;
  creating: boolean;
  subscribed: boolean;
  landing: "waiting" | "arrived" | "extended";
  live: boolean;
  error: string | null;
  behind: boolean;
}

export interface EarlyTail {
  turnEpoch: number;
  page: ReturnType<RenThreadHandle["timeline"]["refetch"]>;
}

export interface TimelineSessionView {
  measure: (items: readonly TimelineItem[], threadId: string) => Promise<void>;
  requestFrame: (run: () => void) => number;
  cancelFrame: (id: number) => void;
  reveal: (
    isCurrent: () => boolean,
    shown: () => void,
    arrive: boolean,
    fromOpacity?: number,
  ) => void;
  grace: (ms?: number) => void;
  stick: () => void;
  write: () => void;
  beforeWrite?: () => void;
  sync: () => void;
  follow: () => void;
  isStuck: () => boolean;
  holdOffset: (update: () => void) => void;
  holdReadingAnchor?: (update: () => void) => void;
  landLive?: (threadId: string, items: readonly TimelineItem[], snapshot?: boolean) => () => void;
  reset: () => void;
}

export interface TimelineBufferState {
  current: LoadSession | null;
  pendingLive: PendingLiveEntry[];
  newTurnBoundary: boolean;
  bufferedOlder: TimelineItem[];
  olderCursor: TimelineCursor | null;
  hasNetworkOlder: boolean;
  expandedOlder: boolean;
  slicedOnReopen: boolean;
  pagedOlder: boolean;
  showingFallback: boolean;
  connDrops: number;
  confirmedEpoch: string;
  confirmedMaxSeq: number;
  activeRefetch: ((missedEvents?: boolean) => Promise<void>) | null;
  unsub: (() => void) | null;
}

export interface LoadRunState {
  refetchSeq: number;
  pendingRefetch: number;
  activeRefetches: number;
  turnEpoch: number;
  initialDone: boolean;
  retriedInitial: boolean;
  earlyTail: EarlyTail | null;
  pendingRetirements: TimelineRetirement[];
  earlyEvents: PendingLiveEntry[];
  recentLive: PendingLiveEntry[];
}

export interface TimelineSessionCore {
  state: TimelineBufferState;
  view: TimelineSessionView;
  stage: StageGate;
  connState: () => DaemonConnState | undefined;
  threadStatus: () => RenAgent["status"] | null | undefined;
  optimistic: () => TimelineOptimisticStore | undefined;
  items: () => TimelineItem[];
  setItems: (next: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[])) => void;
  phase: () => TimelinePhase;
  dispatchPhase: (event: TimelinePhaseEvent) => void;
  olderPage: () => OlderPageState;
  dispatchOlder: (event: OlderPageEvent) => void;
  renderedThreadId: () => string | null;
  ready: () => boolean;
  switching: () => boolean;
  leaving: () => boolean;
  streamBusy: () => boolean;
  setStreamBusy: (value: boolean) => void;
  streamingItemKey: () => string | null;
  setStreamingItemKey: (value: string | null) => void;
  setLiveTurnStartMs: (value: number | null) => void;
  setTurnFloor: (
    next: TimelineTurnFloor | null | ((prev: TimelineTurnFloor | null) => TimelineTurnFloor | null),
  ) => void;
  setHydratingSnapshot: (value: boolean) => void;
  setHandoffPending: (value: boolean) => void;
  setBehind: (value: boolean) => void;
  setHistoryVersion: (value: string) => void;
  incrementTurnCompletions: () => void;
  hasAnyOlder: () => boolean;
  fullCachedItems: (visible: TimelineItem[]) => TimelineItem[];
  getDroppedAt: () => number | null;
  onReadyChange: (threadId: string | null) => void;
  onTurnStatusChange: (status: RenAgent["status"]) => void;
}
