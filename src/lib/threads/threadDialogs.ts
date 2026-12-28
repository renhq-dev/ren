import { batch, createEffect, createMemo, createSignal } from "solid-js";
import type { RenAgent } from "@ren/client";
import { isRemoteHostKey, hostIdFromKey, type HostId, type HostKeyInput } from "../daemon/hostRef";
import { i18n } from "../i18n/runtime";
import type { ThreadLocationInfo } from "../locations/location";
import type { NewThreadStore } from "./newThreadStore";
import type { DaemonStore } from "../daemon/daemon";
import type { TerminalSignInSession } from "../terminals/terminalProtocol";
import { createTerminalsStore, draftTerminalScope } from "../terminals/terminalsStore";

export interface HarnessesEntryTarget {
  harnessId: string;
  verifyAccountId?: string;
}

export interface SignInAccountRequest extends TerminalSignInSession {
  command: string;
  homeDir: string | null;
}

interface ThreadDialogsOptions {
  daemon: Pick<
    DaemonStore,
    "connState" | "locations" | "projects" | "getClientForHost" | "hostPool" | "primaryHostId"
  >;
  newThread: Pick<NewThreadStore, "newThreadOpen" | "location" | "catalog">;
  readyThread: () => RenAgent | null;
  readyThreadId: () => HostKeyInput | undefined;
  threadLocation: () => ThreadLocationInfo | null;
  onVerifySignIn?: (page: HarnessesEntryTarget, hostId: HostId | null) => void;
}

export type ThreadDialogs = ReturnType<typeof createThreadDialogs>;

export function createThreadDialogs(options: ThreadDialogsOptions) {
  const { daemon } = options;
  const [pendingSignIn, setPendingSignIn] = createSignal<TerminalSignInSession | null>(null);
  const [terminalOpenedByKeyboard, setTerminalOpenedByKeyboard] = createSignal(false);
  const terminalMotion = createMemo<"none" | undefined>(() =>
    terminalOpenedByKeyboard() ? "none" : undefined,
  );
  let lastSignInAttempt: { request: SignInAccountRequest; targetHostId: HostId | null } | null =
    null;
  let terminalReturnFocusEl: HTMLElement | null = null;

  const terminals = createTerminalsStore({
    client: () => daemon.getClientForHost(null),
    connState: daemon.connState,
    threadId: options.readyThreadId,
    scope: () => {
      const location = options.threadLocation();
      if (location) {
        const locationId = options.readyThread()?.workspaceId ?? null;
        const hostId = hostIdFromKey(options.readyThread()?.id ?? null);
        return {
          locationId,
          cwd: location.rawCwd,
          ...(hostId ? { hostId } : {}),
        };
      }
      const draft = options.newThread;
      return draft.newThreadOpen() ? draftTerminalScope(draft.location(), draft.catalog()) : null;
    },
    locationSources: () => ({
      locations: daemon.locations().filter((w) => !isRemoteHostKey(w.id)),
      projects: daemon.projects(),
    }),
    remoteHosts: () => {
      const pool = daemon.hostPool;
      return pool.connectedChannels().map((channel) => ({
        hostId: channel.hostId,
        hostLabel: pool.hostLabelFor(channel.hostId),
        client: channel.client,
        locationSources: () => {
          const primaryId = pool.primaryHost()?.serverId ?? null;
          return {
            locations: daemon
              .locations()
              .filter(
                (w) =>
                  hostIdFromKey(w.id) === channel.hostId &&
                  (!primaryId || channel.hostId !== primaryId),
              ),
            projects: channel.projects(),
          };
        },
      }));
    },
    remoteHostPending: (hostId) => {
      const pool = daemon.hostPool;
      const peer = pool.hostById().get(hostId);
      return (
        !pool.loaded() ||
        Boolean(peer?.enabled && (peer.status === "online" || peer.status === "connecting"))
      );
    },
    remoteHostLabel: (hostId) => daemon.hostPool.hostLabelFor(hostId),
    primaryHostId: daemon.primaryHostId,
    primaryHostLabel: () => daemon.hostPool.hostLabelFor(null),
    multiHost: daemon.hostPool.multiHostActive,
  });

  createEffect(() => {
    daemon.hostPool.setHasRemoteTerminals(
      terminals.list().some((terminal) => isRemoteHostKey(terminal.id)),
    );
  });

  createEffect(() => {
    if (!terminals.isOpen() && pendingSignIn()) {
      lastSignInAttempt = null;
      setPendingSignIn(null);
    }
  });

  const openTerminal = (
    terminalId: HostKeyInput | null,
    returnFocusEl?: HTMLElement | null,
    byKeyboard = false,
  ) => {
    lastSignInAttempt = null;
    setPendingSignIn(null);
    if (!terminals.isOpen()) setTerminalOpenedByKeyboard(byKeyboard);
    terminalReturnFocusEl = returnFocusEl ?? null;
    terminals.open(terminalId);
  };

  const closeTerminal = () => {
    const pending = pendingSignIn();
    const targetHostId = lastSignInAttempt?.targetHostId ?? null;
    lastSignInAttempt = null;
    batch(() => {
      setPendingSignIn(null);
      terminals.close();
      if (pending) {
        options.onVerifySignIn?.(
          {
            harnessId: pending.parentHarnessId,
            ...(pending.accountId !== pending.parentHarnessId
              ? { verifyAccountId: pending.accountId }
              : {}),
          },
          targetHostId,
        );
      }
    });
  };

  const startSignIn = (request: SignInAccountRequest, targetHostId: HostId | null) => {
    lastSignInAttempt = { request, targetHostId };
    batch(() => {
      if (!terminals.isOpen()) setTerminalOpenedByKeyboard(false);
      setPendingSignIn({
        parentHarnessId: request.parentHarnessId,
        accountId: request.accountId,
        label: request.label,
      });
      const locs = terminals.locations(targetHostId);
      const targetCwd = request.homeDir ?? locs.home?.scope.cwd ?? locs.current?.scope.cwd ?? null;
      if (!targetCwd) {
        terminals.openDedicatedFailure(i18n().t("threads.signIn.noDirectory"));
        return;
      }
      const scope = (locs.home?.scope.cwd === targetCwd ? locs.home.scope : null) ??
        (locs.current?.scope.cwd === targetCwd ? locs.current.scope : null) ?? {
          locationId: null,
          cwd: targetCwd,
          projectId: null,
          ...(targetHostId ? { hostId: targetHostId } : {}),
        };
      terminals.runInTerminal(
        scope,
        request.command,
        i18n().t("threads.signIn.title", { label: request.label }),
      );
    });
  };

  const retrySignIn = () => {
    if (!lastSignInAttempt) return;
    startSignIn(lastSignInAttempt.request, lastSignInAttempt.targetHostId);
  };

  const closeForSettings = () => {
    lastSignInAttempt = null;
    setPendingSignIn(null);
    terminalReturnFocusEl = null;
    terminals.close();
  };

  return {
    terminals,
    terminalMotion,
    pendingSignIn,
    openTerminal,
    closeTerminal,
    terminalReturnFocus: () => (pendingSignIn() ? null : terminalReturnFocusEl),
    startSignIn,
    retrySignIn,
    closeForSettings,
  };
}
