import { batch, createEffect, createMemo, createSignal, on } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { HarnessesEntryPage } from "../../components/settings/SettingsDialog";
import type { TerminalSignInSession } from "../../components/terminals/TerminalDialog";
import { createDeferredClose } from "../interaction/dialog";
import { isRemoteHostKey, hostIdFromKey } from "../daemon/hostRef";
import type { ThreadLocationInfo } from "../locations/location";
import type { createNewThreadStore } from "./newThreadStore";
import type { createDaemonStore, HarnessSubagentInfo } from "../daemon/daemon";
import { createTerminalsStore, draftTerminalScope } from "../terminals/terminalsStore";

export interface SignInAccountRequest {
  parentHarnessId: string;
  accountId: string;
  label: string;
  command: string;
  homeDir: string | null;
}

interface ThreadDialogsOptions {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    "connState" | "locations" | "projects" | "getClientForThread" | "getClientForHost" | "hostPool"
  >;
  newThread: Pick<
    ReturnType<typeof createNewThreadStore>,
    "newThreadOpen" | "location" | "catalog"
  >;
  readyThread: () => RenAgent | null;
  readyThreadId: () => string | undefined;
  threadLocation: () => ThreadLocationInfo | null;
  harnessSubagents: () => readonly HarnessSubagentInfo[];
  onVerifySignIn?: (page: HarnessesEntryPage, hostId: string | null) => void;
}

const focusedElement = () =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

export type ThreadDialogs = ReturnType<typeof createThreadDialogs>;

export function createThreadDialogs(options: ThreadDialogsOptions) {
  const { daemon } = options;
  const [selectedSubagentId, setSelectedSubagentId] = createSignal<string | null>(null);
  const [subagentOwnerThreadId, setSubagentOwnerThreadId] = createSignal<string | null>(null);
  const [subagentRestoreFocus, setSubagentRestoreFocus] = createSignal(true);
  const [subagentOpenedByKeyboard, setSubagentOpenedByKeyboard] = createSignal(false);
  const [pendingSignIn, setPendingSignIn] = createSignal<TerminalSignInSession | null>(null);
  const [terminalOpenedByKeyboard, setTerminalOpenedByKeyboard] = createSignal(false);
  const terminalMotion = createMemo<"none" | undefined>(() =>
    terminalOpenedByKeyboard() ? "none" : undefined,
  );
  let lastSignInAttempt: { request: SignInAccountRequest; targetHostId: string | null } | null =
    null;
  const subagentClose = createDeferredClose();
  let subagentReturnFocusEl: HTMLElement | null = null;
  let terminalReturnFocusEl: HTMLElement | null = null;

  const openSubagent = (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard = false,
  ) => {
    subagentClose.cancel();
    subagentReturnFocusEl = returnFocusEl ?? focusedElement();
    batch(() => {
      setSubagentOpenedByKeyboard(byKeyboard);
      setSubagentRestoreFocus(true);
      setSubagentOwnerThreadId(options.readyThreadId() ?? null);
      setSelectedSubagentId(subagentId);
    });
  };
  const closeSubagent = () => {
    subagentClose.cancel();
    subagentReturnFocusEl = null;
    batch(() => {
      setSubagentRestoreFocus(true);
      setSubagentOwnerThreadId(null);
      setSelectedSubagentId(null);
    });
  };

  createEffect(
    on(
      options.readyThreadId,
      (threadId) => {
        if (!selectedSubagentId()) return;
        if (subagentOwnerThreadId() === (threadId ?? null)) {
          subagentClose.cancel();
          return;
        }
        subagentClose.schedule(() => {
          subagentReturnFocusEl = null;
          batch(() => {
            setSubagentRestoreFocus(false);
            setSubagentOwnerThreadId(null);
            setSelectedSubagentId(null);
          });
        });
      },
      { defer: true },
    ),
  );

  const liveSubagent = createMemo(() => {
    const id = selectedSubagentId();
    if (!id || subagentOwnerThreadId() !== (options.readyThreadId() ?? null)) return null;
    return options.harnessSubagents().find((s) => s.id === id) ?? null;
  });
  const selectedSubagent = createMemo<HarnessSubagentInfo | null>((prev) => {
    if (!selectedSubagentId()) return null;
    const live = liveSubagent();
    if (live) return live;
    return subagentOwnerThreadId() !== (options.readyThreadId() ?? null) ? prev : null;
  }, null);
  const subagentParentThreadId = createMemo(
    () => subagentOwnerThreadId() ?? options.readyThreadId() ?? "",
  );
  const subagentClient = createMemo(() => daemon.getClientForThread(subagentParentThreadId()));
  createEffect(() => {
    if (selectedSubagentId() && !selectedSubagent()) closeSubagent();
  });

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
    primaryHostId: () => daemon.hostPool.primaryHost()?.serverId ?? null,
    primaryHostLabel: () => daemon.hostPool.hostLabelFor(null),
    multiHost: daemon.hostPool.multiHost,
  });

  createEffect(() => {
    if (!terminals.isOpen() && pendingSignIn()) {
      lastSignInAttempt = null;
      setPendingSignIn(null);
    }
  });

  const openTerminal = (
    terminalId: string | null,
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

  const startSignIn = (request: SignInAccountRequest, targetHostId: string | null) => {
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
        terminals.openDedicatedFailure("Couldn't find a directory to start sign-in.");
        return;
      }
      const scope = (locs.home && locs.home.scope.cwd === targetCwd ? locs.home.scope : null) ??
        (locs.current?.scope.cwd === targetCwd ? locs.current.scope : null) ?? {
          locationId: null,
          cwd: targetCwd,
          projectId: null,
          ...(targetHostId ? { hostId: targetHostId } : {}),
        };
      terminals.runInTerminal(scope, request.command, `Sign in to ${request.label}`);
    });
  };

  const retrySignIn = () => {
    if (!lastSignInAttempt) return;
    startSignIn(lastSignInAttempt.request, lastSignInAttempt.targetHostId);
  };

  const closeForSettings = () => {
    lastSignInAttempt = null;
    setPendingSignIn(null);
    closeSubagent();
    terminalReturnFocusEl = null;
    terminals.close();
  };

  return {
    selectedSubagent,
    subagentParentThreadId,
    subagentClient,
    subagentRestoreFocus,
    subagentOpenedByKeyboard,
    openSubagent,
    closeSubagent,
    subagentReturnFocus: () => subagentReturnFocusEl,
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
