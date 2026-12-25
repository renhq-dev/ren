import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import type { RenDaemonClient } from "../daemon/daemon";
import { subscribeWithRenewal } from "../daemon/subscriptionRenewal";
import { errorText } from "../errorText";

type SetupObservation = ReturnType<DaemonClient["observeWorkspaceSetup"]>;
export type WorktreeSetupSnapshot = NonNullable<Awaited<SetupObservation["ready"]>["snapshot"]>;
type WorktreeSetupCommand = WorktreeSetupSnapshot["detail"]["commands"][number];

interface WorktreeSetupBannerState {
  status: WorktreeSetupSnapshot["status"];
  title: string;
  badge: string | null;
  detail: string | null;
  commands: WorktreeSetupCommand[];
  error: string | null;
  rerunLabel: string | null;
}

export const FINISHED_LINGER_MS = 6000;

export function observeWorktreeSetup(
  daemon: Pick<DaemonClient, "observeWorkspaceSetup" | "subscribeConnectionStatus">,
  worktreeId: string,
  onSnapshot: (snapshot: WorktreeSetupSnapshot | null) => void,
): () => void {
  return subscribeWithRenewal(daemon, (lost) => {
    const sub = daemon.observeWorkspaceSetup(worktreeId);
    const off = sub.subscribe({
      snapshot: (res) => onSnapshot(res.snapshot),
      update: (msg) => {
        if (msg.type !== "workspace_setup_progress") return;
        if (msg.payload.workspaceId === worktreeId) onSnapshot(msg.payload);
      },
      error: () => lost(),
    });
    return () => {
      off();
      void sub.release().catch(() => {});
    };
  });
}

export function cleanSetupLog(log: string | undefined): string {
  return (log ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n")
    .trim();
}

function formatBlockedSource(source: WorktreeSetupSnapshot["blockedSource"]): string | null {
  if (!source) return null;
  const repo = source.headRepository.trim() || null;
  const num = typeof source.number === "number" ? `#${source.number}` : null;
  if (repo && num) return `${repo} ${num}`;
  return repo ?? num;
}

export function describeWorktreeSetup(
  snapshot: WorktreeSetupSnapshot | null,
  context: { reran: boolean },
): WorktreeSetupBannerState | null {
  if (!snapshot) return null;
  const { status, error } = snapshot;
  const { commands } = snapshot.detail;
  const base = { status, badge: null as string | null, commands, error, rerunLabel: null };
  if (status === "running") {
    if (commands.length === 0 && !context.reran) return null;
    const current = commands.find((c) => c.status === "running") ?? commands.at(-1);
    return { ...base, title: "Setting up worktree…", detail: current?.command ?? null };
  }
  if (status === "completed") {
    return context.reran ? { ...base, title: "Setup finished", detail: null } : null;
  }
  if (status === "blocked") {
    const sourceBadge = formatBlockedSource(snapshot.blockedSource);
    return {
      ...base,
      title: "Setup didn't run",
      badge: sourceBadge,
      detail: sourceBadge
        ? "Automatic setup doesn't run on external forks until you confirm."
        : "Automatic setup was held back until you confirm.",
      rerunLabel: "Run setup",
    };
  }
  const failed = commands.find((c) => c.status === "failed");
  const exitBadge = failed?.exitCode != null ? `Exit ${failed.exitCode}` : "Failed";
  return {
    ...base,
    title: "Worktree setup failed",
    badge: exitBadge,
    detail: failed ? `Stopped while running ${failed.command}.` : "Worktree setup couldn't finish.",
    rerunLabel: "Rerun setup",
  };
}

export function createWorktreeSetupStore(options: {
  client: Accessor<Pick<RenDaemonClient, "observeWorkspaceSetup" | "runWorkspaceSetup"> | null>;
  clientEpoch: Accessor<number>;
  worktreeId: Accessor<string | null>;
}) {
  const [latest, setLatest] = createSignal<{
    worktreeId: string;
    snapshot: WorktreeSetupSnapshot | null;
  } | null>(null);
  const [reran, setReran] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  const [rerunError, setRerunError] = createSignal<string | null>(null);
  const [wantsLog, setExpanded] = createSignal(false);
  const [observeEpoch, setObserveEpoch] = createSignal(0);
  const [dismissed, setDismissed] = createSignal<ReadonlyMap<string, string>>(new Map());

  const snapshot = () => {
    const current = latest();
    return current?.worktreeId === options.worktreeId() ? (current.snapshot ?? null) : null;
  };

  const setDismissal = (worktreeId: string, status: string | null) =>
    setDismissed((prev) => {
      if (!status && !prev.has(worktreeId)) return prev;
      const next = new Map(prev);
      if (status) next.set(worktreeId, status);
      else next.delete(worktreeId);
      return next;
    });

  createEffect(
    on(options.worktreeId, () =>
      batch(() => {
        setLatest(null);
        setReran(false);
        setStarting(false);
        setRerunError(null);
        setExpanded(false);
      }),
    ),
  );

  createEffect(() => {
    const worktreeId = options.worktreeId();
    const client = options.client();
    options.clientEpoch();
    observeEpoch();
    if (!worktreeId || !client) return;
    onCleanup(
      client.observeWorkspaceSetup(worktreeId, (next) =>
        batch(() => {
          setLatest({ worktreeId, snapshot: next });
          if (next && untrack(dismissed).get(worktreeId) !== next.status) {
            setDismissal(worktreeId, null);
          }
        }),
      ),
    );
  });

  const dismiss = () => {
    const worktreeId = options.worktreeId();
    const status = snapshot()?.status;
    if (!worktreeId || !status) return;
    batch(() => {
      setDismissal(worktreeId, status);
      setReran(false);
      setExpanded(false);
    });
  };

  const banner = createMemo(() => {
    const current = snapshot();
    const worktreeId = options.worktreeId();
    if (!current || !worktreeId || dismissed().get(worktreeId) === current.status) return null;
    return describeWorktreeSetup(current, { reran: reran() });
  });

  const expanded = () => {
    const current = banner();
    return (
      wantsLog() && current !== null && (current.commands.length > 0 || Boolean(current.error))
    );
  };

  createEffect(() => {
    if (banner()?.status !== "completed" || expanded()) return;
    const timer = setTimeout(() => setReran(false), FINISHED_LINGER_MS);
    onCleanup(() => clearTimeout(timer));
  });

  const rerun = async () => {
    const worktreeId = options.worktreeId();
    const client = options.client();
    if (!worktreeId || !client || starting()) return;
    const isCurrent = () => options.worktreeId() === worktreeId;
    batch(() => {
      setStarting(true);
      setRerunError(null);
      setReran(true);
      setExpanded(false);
      setDismissal(worktreeId, null);
    });
    try {
      await client.runWorkspaceSetup(worktreeId);
      if (isCurrent()) setObserveEpoch((n) => n + 1);
    } catch (err) {
      if (!isCurrent()) return;
      batch(() => {
        setReran(false);
        setRerunError(errorText(err));
      });
    } finally {
      if (isCurrent()) setStarting(false);
    }
  };

  return {
    worktreeId: options.worktreeId,
    banner,
    starting,
    rerunError,
    expanded,
    setExpanded,
    dismiss,
    rerun,
  };
}

export type WorktreeSetupStore = ReturnType<typeof createWorktreeSetupStore>;
