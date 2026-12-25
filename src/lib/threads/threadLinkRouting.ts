import type { RenAgent } from "@ren/client";
import type { ThreadPeekSummary } from "../../components/thread/ThreadPeekDialog";
import type { createDaemonStore } from "../daemon/daemon";
import { hostHarnessCatalog } from "../harnesses/harnesses";
import { isRemoteHostKey, hostIdFromKey, toHostKey } from "../daemon/hostRef";
import type { HostScope } from "../daemon/hostScope";
import { focusOpenedThread } from "./mainFocus";
import { formatMentionContext } from "../composer/mentions";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { createNewThreadStore } from "./newThreadStore";
import {
  describeThreadTarget,
  isFullThreadId,
  resolveThreadRef,
  type ThreadLinkHandler,
} from "./threadLinks";
import type { ThreadNavigation } from "./threadNavigation";
import {
  resolvePeekTarget,
  routeThreadLink,
  type ThreadLookup,
  type ThreadPeek,
} from "./threadPeek";
import { getThreadStatusKind } from "./threads";

interface ThreadLinkRoutingOptions {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    "threads" | "selectedId" | "hostPool" | "getHostContext" | "getClientForThread"
  >;
  navigation: Pick<
    ThreadNavigation,
    "sidebarNodeMap" | "isSelectable" | "routeThreadId" | "selectThread"
  >;
  visibleLocations: ReturnType<typeof createNewThreadStore>["visibleLocations"];
  peek: ThreadPeek;
  threadLookup: ThreadLookup;
  unreadThreadIds: () => ReadonlySet<string>;
  primaryCatalog: () => readonly HarnessCatalogEntry[];
  loadedScopes: readonly Pick<HostScope, "hostId" | "catalog">[];
  recordReturn: (originId: string | null, threadId: string) => void;
  afterSwitch: (run: () => void) => void;
  closeSettings: () => void;
}

export function createThreadLinkRouting(options: ThreadLinkRoutingOptions) {
  const { daemon, navigation, peek, threadLookup } = options;

  const catalogFor = (threadId: string): readonly HarnessCatalogEntry[] => {
    const hostId = hostIdFromKey(threadId);
    if (daemon.getHostContext(hostId).isPrimary) return options.primaryCatalog();
    const scope = options.loadedScopes.find((candidate) => candidate.hostId() === hostId);
    if (scope) return scope.catalog();
    const client = daemon.getClientForThread(threadId);
    return client ? hostHarnessCatalog(client).getCached() : [];
  };

  const summarizeThread = (thread: RenAgent): ThreadPeekSummary => {
    const node = navigation.sidebarNodeMap().get(thread.id);
    const location =
      node?.location ??
      options.visibleLocations().find((candidate) => candidate.id === thread.workspaceId) ??
      null;
    const host = daemon.getHostContext(hostIdFromKey(thread.id));
    return {
      statusKind:
        node?.ownStatus ?? getThreadStatusKind(thread, options.unreadThreadIds().has(thread.id)),
      context: formatMentionContext(thread, location, null).contextLabel || null,
      ...resolvePeekTarget({
        harnessId: thread.provider,
        modelId: thread.model,
        isPrimary: host.isPrimary,
        catalog: catalogFor(thread.id),
        alternateAccounts: host.alternateAccounts,
      }),
    };
  };

  const openThread = (id: string) => {
    const origin = navigation.routeThreadId();
    const held = document.activeElement !== null && document.activeElement !== document.body;
    peek.promote(
      () => {
        options.recordReturn(origin, id);
        navigation.selectThread(id, true);
        options.closeSettings();
      },
      held ? () => options.afterSwitch(focusOpenedThread) : undefined,
    );
  };

  const resolve = (ref: string, sourceHostId?: string | null) => {
    const resolved = resolveThreadRef(ref, daemon.threads());
    if (resolved) return resolved;
    if (sourceHostId && !isRemoteHostKey(ref)) {
      return toHostKey(sourceHostId, ref, daemon.hostPool.primaryHost()?.serverId ?? null);
    }
    return ref;
  };

  const linkHandler: ThreadLinkHandler = {
    resolve,
    follow: (ref, intent, sourceHostId, byKeyboard) => {
      const route = routeThreadLink({
        ref: resolve(ref, sourceHostId),
        intent,
        threads: daemon.threads(),
        isSelectable: navigation.isSelectable,
        stageThreadId: daemon.selectedId(),
        peeking: peek.threadId() !== null,
      });
      if (route.kind === "open") openThread(route.threadId);
      else if (route.kind === "peek") {
        if (byKeyboard) peek.peek(route.threadId, true);
        else peek.peek(route.threadId);
      } else if (route.kind === "close") peek.close();
    },
    describe: (ref, sourceHostId) => {
      const id = resolve(ref, sourceHostId);
      const listed = daemon.threads().find((candidate) => candidate.id === id) ?? null;
      const lookable = !listed && isFullThreadId(id);
      if (lookable) queueMicrotask(() => threadLookup.request(id));
      const thread = listed ?? (lookable ? (threadLookup.get(id) ?? null) : null);
      const summary = thread && !thread.archivedAt ? summarizeThread(thread) : null;
      return describeThreadTarget({
        thread,
        statusKind: summary?.statusKind ?? "idle",
        context: summary?.context ?? null,
        pending: lookable && threadLookup.get(id) === undefined,
      });
    },
  };

  return { linkHandler, openThread, summarizeThread };
}
