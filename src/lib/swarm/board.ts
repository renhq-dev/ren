import type { SwarmMessage, SwarmPeer, SwarmRun } from "@ren/protocol/ren/swarm";
import type { Thread } from "../daemon/domain";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { daemonErrorText } from "../daemon/daemonRpc";
import { toHostKey, type HostId } from "../daemon/hostRef";
import { getThreadStatusKind } from "../daemon/threads";
import type { SwarmStore, SwarmTarget } from "./swarmStore";

export function peerState(
  peer: SwarmPeer,
  host: HostId | null,
  threads: readonly Thread[],
): NonNullable<SwarmPeer["activity"]> | "stopped" | "signed_off" {
  if (peer.status !== "active") return peer.status;
  if (peer.activity) return peer.activity;
  const thread = threads.find((item) => item.id === toHostKey(host, peer.agentId));
  const kind = thread && getThreadStatusKind(thread);
  const working = "working";
  return kind === "needs_input" || kind === "failed" || kind === "waiting" ? kind : working;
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
  const cursor = createMemo(() => messages().at(-1)?.id ?? 0);
  const behind = createMemo(() => cursor() < run().messageCount);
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
