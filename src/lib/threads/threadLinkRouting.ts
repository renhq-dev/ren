import type { Thread } from "../daemon/domain";
import type { DaemonStore } from "../daemon/daemon";
import { isFullThreadId, threadRefKey, resolveThreadRef } from "../daemon/threadLinks";
import { formatOfflineHostNotice } from "../daemon/hostsAdmin";
import { getThreadStatusKind } from "../daemon/threads";
import { hostHarnessCatalog } from "../harnesses/harnesses";
import {
  crossHostLabel,
  hostIdFromKey,
  relativeHost,
  toHostKey,
  type HostId,
} from "../daemon/hostRef";
import type { HostScope } from "../harnesses/hostScope";
import { focusOpenedThread } from "./mainFocus";
import { formatMentionContext } from "../composer/mentionPicker";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { NewThreadStore } from "./newThreadStore";
import { describeThreadTarget, RESOLVED_THREAD, type ThreadLinkHandler } from "./threadLinks";
import type { ThreadNavigation } from "./threadNavigation";
import {
  previewConnectionNotice,
  resolvePeekTarget,
  routeThreadLink,
  type ThreadLookup,
  type ThreadPeek,
  type ThreadPeekSummary,
} from "./threadPeek";

interface ThreadLinkRoutingOptions {
  daemon: Pick<
    DaemonStore,
    "connState" | "threads" | "selectedId" | "hostPool" | "getHostContext" | "getClientForHost"
  >;
  navigation: Pick<
    ThreadNavigation,
    "sidebarNodeMap" | "isSelectable" | "routeThreadId" | "selectThread"
  >;
  visibleLocations: NewThreadStore["visibleLocations"];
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

  const catalogForHost = (hostId: HostId | null): readonly HarnessCatalogEntry[] => {
    if (daemon.getHostContext(hostId).isPrimary) return options.primaryCatalog();
    const scope = options.loadedScopes.find((candidate) => candidate.hostId() === hostId);
    if (scope) return scope.catalog();
    const client = daemon.getClientForHost(hostId);
    return client ? hostHarnessCatalog(client).getCached() : [];
  };

  const summarizeThread = (thread: Thread): ThreadPeekSummary => {
    const node = navigation.sidebarNodeMap().get(thread.id);
    const location =
      node?.location ??
      options.visibleLocations().find((candidate) => candidate.id === thread.workspaceId) ??
      null;
    const hostId = hostIdFromKey(thread.id);
    const host = daemon.getHostContext(hostId);
    return {
      statusKind:
        node?.ownStatus ?? getThreadStatusKind(thread, options.unreadThreadIds().has(thread.id)),
      context: formatMentionContext(thread, location, null).contextLabel || null,
      ...resolvePeekTarget({
        harnessId: thread.provider,
        modelId: thread.model,
        isPrimary: host.isPrimary,
        catalog: catalogForHost(hostId),
        alternateAccounts: host.alternateAccounts,
      }),
    };
  };

  const openThread = (id: string, onPresented?: () => void) => {
    const origin = navigation.routeThreadId();
    const held = document.activeElement !== null && document.activeElement !== document.body;
    const land = onPresented ?? (held ? focusOpenedThread : undefined);
    peek.promote(
      () => {
        options.recordReturn(origin, id);
        navigation.selectThread(id, true);
        options.closeSettings();
      },
      land ? () => options.afterSwitch(land) : undefined,
    );
  };

  const resolve: ThreadLinkHandler["resolve"] = (ref, source) => {
    const primaryHostId = daemon.hostPool.primaryHost()?.serverId ?? null;
    if (source === RESOLVED_THREAD) {
      return threadRefKey(ref, { primaryHostId });
    }
    const origin = {
      primaryHostId,
      sourceHostId: source,
    };
    return resolveThreadRef(ref, daemon.threads(), origin) ?? threadRefKey(ref, origin);
  };

  const linkHandler: ThreadLinkHandler = {
    resolve,
    follow: (ref, intent, source, byKeyboard) => {
      const route = routeThreadLink({
        threadId: resolve(ref, source),
        intent,
        isSelectable: navigation.isSelectable,
        stageThreadId: daemon.selectedId(),
        peeking: peek.open(),
      });
      if (route.kind === "open") openThread(route.threadId);
      else if (route.kind === "peek") {
        if (byKeyboard) peek.peek(route.threadId, true);
        else peek.peek(route.threadId);
      } else if (route.kind === "close") peek.close();
    },
    describe: (ref, source) => {
      const id = resolve(ref, source);
      const listed = daemon.threads().find((candidate) => candidate.id === id) ?? null;
      const hostId = relativeHost(hostIdFromKey(id), daemon.hostPool.primaryHost()?.serverId);
      const notice = !listed && previewConnectionNotice(daemon.connState());
      if (notice) return { title: notice, detail: "", glyph: null };
      if (!listed && hostId) {
        const { host, route } = daemon.hostPool.peerSnapshot(hostId);
        if (!route) {
          const title = formatOfflineHostNotice(
            daemon.hostPool.hostLabelFor(hostId),
            host,
            Date.now(),
            false,
          );
          return { title, detail: "", glyph: null };
        }
      }
      const lookable = !listed && isFullThreadId(id);
      if (lookable) queueMicrotask(() => threadLookup.request(id));
      const thread = listed ?? (lookable ? (threadLookup.get(id) ?? null) : null);
      const summary = thread && !thread.archivedAt ? summarizeThread(thread) : null;
      const originKey =
        source === RESOLVED_THREAD || source === undefined
          ? daemon.selectedId()
          : toHostKey(source, "origin");
      const linkHostLabel = crossHostLabel(id, originKey, daemon.hostPool.hostLabelFor);
      return {
        ...describeThreadTarget({
          thread,
          statusKind: summary?.statusKind ?? "idle",
          context: summary?.context ?? null,
          pending: lookable && threadLookup.get(id) === undefined,
        }),
        ...(linkHostLabel ? { hostId: hostId ?? null, hostLabel: linkHostLabel } : {}),
      };
    },
  };

  return { linkHandler, openThread, summarizeThread, catalogForHost };
}
