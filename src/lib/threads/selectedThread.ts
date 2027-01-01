import { createMemo, type Accessor } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import type { DaemonStore } from "../daemon/daemon";
import { hostIdFromKey, isRemoteHostKey } from "../daemon/hostRef";
import type { StageSwitch } from "../timeline/stageSwitch";
import type { NewThreadStore } from "./newThreadStore";

interface SelectedThreadOptions {
  daemon: Pick<DaemonStore, "selectedId" | "connState" | "hostPool">;
  newThread: Pick<NewThreadStore, "visibleThreads" | "visibleLocations" | "newThreadOpen">;
}

export function createSelectedThread(options: SelectedThreadOptions) {
  const { daemon, newThread } = options;
  const lookup = (key: string | null) =>
    newThread.visibleThreads().find((item) => item.id === key) ?? null;
  const liveTarget = createMemo(() => lookup(daemon.selectedId()));

  function createView({ id, draft }: { id: Accessor<string | null>; draft: Accessor<boolean> }) {
    const liveThread = createMemo(() =>
      id() === daemon.selectedId() ? liveTarget() : lookup(id()),
    );
    const remoteHostId = createMemo(() => (draft() ? null : hostIdFromKey(id())));
    const peer = createMemo(() => {
      const host = remoteHostId();
      return host ? daemon.hostPool.peerSnapshot(host, daemon.connState() === "connected") : null;
    });
    const hostOffline = createMemo(
      () => daemon.connState() === "connected" && peer()?.route === null,
    );
    const retainedRemote = createMemo<{
      thread: RenAgent;
      location: RenWorkspace | null;
    } | null>((prev) => {
      const key = id();
      if (!key || !isRemoteHostKey(key)) return null;
      const live = liveThread();
      if (live) {
        const location = live.workspaceId
          ? (newThread.visibleLocations().find((w) => w.id === live.workspaceId) ?? null)
          : null;
        if (prev?.thread === live && prev.location === location) return prev;
        return { thread: live, location };
      }
      return prev?.thread.id === key ? prev : null;
    });
    const thread = createMemo(() => {
      const live = liveThread();
      if (live) return live;
      const retained = retainedRemote();
      const away = hostOffline() || peer()?.protectSelection;
      if (retained && retained.thread.id === id() && away) {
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

  const target = createView({ id: daemon.selectedId, draft: newThread.newThreadOpen });
  function present(stage: StageSwitch) {
    const id = createMemo(() => stage.presented().threadId);
    const draft = createMemo(() => stage.presented().kind === "draft");
    const view = createView({ id, draft });
    return {
      id,
      draft,
      thread: stage.createRetained(view.thread),
      location: stage.createRetained(view.location),
      remoteHostId: view.remoteHostId,
    };
  }
  return { target, present };
}
