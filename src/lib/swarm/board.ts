import type { SwarmMessage, SwarmPeer, SwarmRun } from "@ren/protocol/ren/swarm";
import type { Thread } from "../daemon/domain";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { daemonErrorText } from "../daemon/daemonRpc";
import { toHostKey, type HostId } from "../daemon/hostRef";
import { getThreadStatusKind } from "../daemon/threads";
import type { SwarmStore, SwarmTarget } from "./swarmStore";

export type PeerState = NonNullable<SwarmPeer["activity"]> | "stalled" | "stopped" | "signed_off";

export function peerState(
  peer: SwarmPeer,
  host: HostId | null,
  threads: readonly Thread[],
): PeerState {
  if (peer.status !== "active") return peer.status;
  if (peer.activity === "needs_input" || peer.activity === "failed") return peer.activity;
  if (peer.stalledSince && (!peer.activity || peer.activity === "working")) return "stalled";
  if (peer.activity) return peer.activity;
  const thread = threads.find((item) => item.id === toHostKey(host, peer.agentId));
  const kind = thread && getThreadStatusKind(thread);
  const working = "working";
  return kind === "needs_input" || kind === "failed" || kind === "waiting" ? kind : working;
}

function inlineGoal(run: SwarmRun): string | null {
  return "goal" in run && typeof run.goal === "string" ? run.goal : null;
}

export interface BoardActions {
  pending: Accessor<"post" | "stop" | null>;
  setPending: (action: "post" | "stop" | null) => void;
}

export function createBoard(
  store: SwarmStore,
  { hostId, runId }: SwarmTarget,
  run: Accessor<SwarmRun>,
  { pending, setPending }: BoardActions,
) {
  const online = createMemo(() => store.available(hostId));
  const [messages, setMessages] = createSignal<SwarmMessage[]>([]);
  const [failure, setFailure] = createSignal("");
  const [retry, setRetry] = createSignal(0);
  const [fetchedGoal, setFetchedGoal] = createSignal<string | null>(
    untrack(() => store.cachedGoal(hostId, runId)),
  );
  const [checkedWorktree, setCheckedWorktree] = createSignal<boolean | null>(null);
  const [goalFailed, setGoalFailed] = createSignal(false);
  const cursor = createMemo(() => messages().at(-1)?.id ?? 0);
  const behind = createMemo(() => cursor() < run().messageCount);
  const embeddedGoal = createMemo(() => inlineGoal(run()));
  const goal = createMemo(() => embeddedGoal() ?? fetchedGoal());
  createEffect(
    () => (online() && embeddedGoal() === null ? { runId, retry: retry() } : null),
    (request) => {
      if (!request) return undefined;
      let active = true;
      setGoalFailed(false);
      void untrack(() => store.getGoal(hostId, request.runId)).then(
        (detail) => {
          if (!active) return;
          setFetchedGoal(detail.goal);
          if (detail.worktreeAvailable !== undefined) {
            setCheckedWorktree(detail.worktreeAvailable);
          }
        },
        () => {
          if (active) setGoalFailed(true);
        },
      );
      return () => {
        active = false;
      };
    },
  );
  createEffect(
    () => (online() && behind() ? { cursor: cursor(), retry: retry() } : null),
    (request) => {
      if (!request) return undefined;
      let active = true;
      setFailure("");
      void untrack(() => store.getMessages(hostId, runId, request.cursor)).then(
        (page) => {
          if (!active) return;
          setMessages((prev) => [...prev, ...page.messages]);
        },
        (err: unknown) => {
          if (active) setFailure(daemonErrorText(err));
        },
      );
      return () => {
        active = false;
      };
    },
  );

  const worktreeAvailable = createMemo<boolean | null>(() => {
    const current = run();
    if (current.worktreeAvailable === false) return false;
    const checked = checkedWorktree();
    if (checked !== null) return checked;
    if (current.status !== "active" && embeddedGoal() === null && online() && !goalFailed()) {
      return null;
    }
    return true;
  });

  const [draft, setDraft] = createSignal("");
  const [error, setError] = createSignal("");
  const active = createMemo(() => run().status === "active");
  const writable = createMemo(() => online() && active() && !pending());
  const sendable = createMemo(() => writable() && Boolean(draft().trim()));
  const perform = async (action: "post" | "stop") => {
    if (!writable() || (action === "post" && !sendable())) return;
    setPending(action);
    setError("");
    try {
      if (action === "stop") await store.stop(hostId, runId);
      else {
        await store.postNote(hostId, runId, draft());
        setDraft("");
      }
    } catch (err) {
      setError(daemonErrorText(err));
    } finally {
      setPending(null);
    }
  };
  const feed = createMemo(() => messages().filter((message) => message.kind !== "commit"));
  return {
    messages: feed,
    goal,
    worktreeAvailable,
    online,
    active,
    behind,
    failure,
    retry: () => setRetry((n) => n + 1),
    draft,
    setDraft,
    pending,
    error,
    writable,
    sendable,
    post: () => perform("post"),
    stop: () => perform("stop"),
  };
}
