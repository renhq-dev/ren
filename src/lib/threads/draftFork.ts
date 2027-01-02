import type { HostId, HostKey } from "../daemon/hostRef";
import { createMemo, createSignal, type Accessor } from "solid-js";
import type { FileDraft } from "../composer/fileAttachments";
import { isForkTranscript } from "../composer/queue";
import type { DaemonStore } from "../daemon/daemon";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";
import {
  prepareForkAttachment,
  replaceForkAttachment,
  type ForkBoundary,
  type ForkContextAttachment,
  type ForkContextOptions,
} from "./threadActions";

export interface ForkSourceRef {
  threadId: HostKey;
  hostId: HostId | null;
  boundary?: ForkBoundary | undefined;
}

const ForkStatus = { Idle: "idle", Refreshing: "refreshing", Error: "error" } as const;

interface ForkDraftState {
  sourceTitle: string;
  ref: ForkSourceRef;
  scopeHint: { turnNumber: number | null; totalTurns: number | null };
  refresh:
    | { status: typeof ForkStatus.Idle }
    | { status: typeof ForkStatus.Refreshing }
    | { status: typeof ForkStatus.Error; message: string };
}

export interface ForkDraftContext {
  sourceTitle: string;
  sourceHostId?: HostId | null;
  turnNumber: number | null;
  totalTurns: number | null;
  text: string | null;
  refreshing: boolean;
  error: string | null;
  portable: boolean;
}

type Files = Omit<FileDraft, "error">;

export function createDraftFork(options: {
  files: Accessor<Files>;
  setFiles: (update: (files: Files) => Files) => void;
  setError: (value: string | null) => void;
  activeHostId: Accessor<HostId | null>;
  primaryHostId: Accessor<HostId | null>;
  buildForkContext: DaemonStore["buildForkContext"] | undefined;
}) {
  const { files, setFiles, setError, primaryHostId, activeHostId } = options;
  const [forkDraft, setForkDraft] = createSignal<ForkDraftState | null>(null);
  let forkRefreshSeq = 0;

  const positiveTurn = (value: number | null | undefined): number | null =>
    typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

  const forkAttachment = createMemo<ForkContextAttachment | null>(() => {
    const att = files().attachments.find(isForkTranscript);
    return att?.type === "text" ? att : null;
  });
  const forkSourceTitle = createMemo(() => forkDraft()?.sourceTitle ?? null);
  const forkSourceRef = createMemo(() => forkDraft()?.ref ?? null);
  const forkPending = createMemo(() => {
    const fork = forkDraft();
    return (
      fork !== null && (fork.refresh.status === ForkStatus.Refreshing || forkAttachment() === null)
    );
  });
  const clearForkState = () => {
    forkRefreshSeq++;
    setForkDraft(null);
  };
  const forkContext = createMemo<ForkDraftContext | null>(() => {
    const fork = forkDraft();
    if (!fork) return null;
    const { sourceTitle, ref, scopeHint, refresh } = fork;
    const att = forkAttachment();
    return {
      sourceTitle,
      sourceHostId: ref.hostId,
      turnNumber: positiveTurn(att?.forkSource?.turnNumber) ?? scopeHint.turnNumber,
      totalTurns: positiveTurn(att?.forkSource?.totalTurns) ?? scopeHint.totalTurns,
      text: att?.text ?? null,
      refreshing: refresh.status === ForkStatus.Refreshing,
      error: refresh.status === ForkStatus.Error ? refresh.message : null,
      portable: activeHostId() !== ref.hostId,
    };
  });
  const installForkAttachment = (
    sourceTitle: string,
    ref: ForkSourceRef,
    attachment: ForkContextAttachment,
    portable = false,
  ) => {
    const forked = prepareForkAttachment(
      attachment,
      sourceTitle,
      portable ? (ref.hostId ?? primaryHostId()) : undefined,
    );
    setForkDraft({
      sourceTitle,
      ref,
      scopeHint: {
        turnNumber: positiveTurn(forked.forkSource?.turnNumber),
        totalTurns: positiveTurn(forked.forkSource?.totalTurns),
      },
      refresh: { status: ForkStatus.Idle },
    });
    setFiles((prev) => ({
      ...prev,
      attachments: replaceForkAttachment(prev.attachments, forked),
    }));
  };

  const refreshForkForHost = (nextHost: HostId | null) => {
    const fork = forkDraft();
    if (!fork) return;
    const seq = ++forkRefreshSeq;
    const fail = (message: string) => {
      setForkDraft({ ...fork, refresh: { status: ForkStatus.Error, message } });
      setError(message);
    };
    const buildFork = options.buildForkContext;
    if (!buildFork) {
      fail(i18n().t("composer.fork.refreshError"));
      return;
    }
    setForkDraft({ ...fork, refresh: { status: ForkStatus.Refreshing } });
    const { ref, sourceTitle } = fork;
    const portable = nextHost !== ref.hostId;
    const requestOptions: ForkContextOptions = { ...ref.boundary, portable };
    void buildFork(ref.threadId, requestOptions).then(
      (attachment) => {
        if (seq !== forkRefreshSeq) return;
        installForkAttachment(sourceTitle, ref, attachment, portable);
      },
      (err: unknown) => {
        if (seq !== forkRefreshSeq) return;
        fail(errorText(err, { fallback: i18n().t("composer.fork.refreshError") }));
      },
    );
  };

  const retryForkContext = () => {
    const fork = forkDraft();
    if (!fork || fork.refresh.status === ForkStatus.Refreshing) return;
    setError(null);
    refreshForkForHost(activeHostId());
  };

  const startFork = (title: string, ref: ForkSourceRef, attachment: ForkContextAttachment) => {
    forkRefreshSeq++;
    installForkAttachment(title, ref, attachment);
  };

  const forkBlockedReason = () => {
    const refresh = forkDraft()?.refresh;
    if (refresh?.status === ForkStatus.Refreshing) return i18n().t("composer.fork.updatingContext");
    if (refresh?.status === ForkStatus.Error && forkAttachment() === null)
      return i18n().t("composer.fork.unavailable");
    return null;
  };
  return {
    forkSourceTitle,
    forkSourceRef,
    forkContext,
    forkPending,
    clearForkState,
    refreshForkForHost,
    retryForkContext,
    startFork,
    forkBlockedReason,
  };
}
