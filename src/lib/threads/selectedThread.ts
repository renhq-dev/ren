import { createMemo } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import type { createDaemonStore } from "../daemon/daemon";
import { hostIdFromKey, isRemoteHostKey } from "../daemon/hostRef";
import type { createNewThreadStore } from "./newThreadStore";

interface SelectedThreadOptions {
  daemon: Pick<ReturnType<typeof createDaemonStore>, "selectedId" | "connState" | "hostPool">;
  newThread: Pick<
    ReturnType<typeof createNewThreadStore>,
    "visibleThreads" | "visibleLocations" | "newThreadOpen"
  >;
}

export function createSelectedThread(options: SelectedThreadOptions) {
  const { daemon, newThread } = options;
  const liveThread = createMemo(
    () => newThread.visibleThreads().find((a) => a.id === daemon.selectedId()) ?? null,
  );
  const remoteHostId = createMemo<string | null>(() =>
    newThread.newThreadOpen() ? null : hostIdFromKey(daemon.selectedId()),
  );
  const hostOffline = createMemo(() => {
    const hostId = remoteHostId();
    if (!hostId || daemon.connState() !== "connected") return false;
    return daemon.hostPool.getChannel(hostId) === null;
  });
  const hostPending = createMemo(() => {
    const hostId = remoteHostId();
    return hostId !== null && daemon.hostPool.isPeerPending(hostId);
  });
  const retainedRemote = createMemo<{
    thread: RenAgent;
    location: RenWorkspace | null;
  } | null>((prev) => {
    const id = daemon.selectedId();
    if (!id || !isRemoteHostKey(id)) return null;
    const live = liveThread();
    if (live) {
      const location = live.workspaceId
        ? (newThread.visibleLocations().find((w) => w.id === live.workspaceId) ?? null)
        : null;
      if (prev && prev.thread === live && prev.location === location) return prev;
      return { thread: live, location };
    }
    return prev && prev.thread.id === id ? prev : null;
  }, null);
  const thread = createMemo(() => {
    const live = liveThread();
    if (live) return live;
    const retained = retainedRemote();
    const away = hostOffline() || hostPending();
    if (retained && retained.thread.id === daemon.selectedId() && away) {
      return retained.thread;
    }
    return null;
  });
  const location = createMemo(() => {
    const locationId = thread()?.workspaceId;
    if (!locationId) return null;
    const live = newThread.visibleLocations().find((w) => w.id === locationId);
    if (live) return live;
    const retained = retainedRemote();
    return retained && retained.location?.id === locationId ? retained.location : null;
  });

  return { thread, location, remoteHostId, hostOffline };
}
