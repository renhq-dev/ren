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
import type { WorktreeSetupSnapshot } from "../daemon/client";
import type { RenDaemonClient } from "../daemon/daemon";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

export type { WorktreeSetupSnapshot };

type WorktreeSetupCommand = WorktreeSetupSnapshot["detail"]["commands"][number];

export interface WorktreeSetupState {
  status: WorktreeSetupSnapshot["status"];
  title: string;
  badge: string | null;
  compactBadge: string | null;
  detail: string | null;
  previewCommand: string | null;
  commands: WorktreeSetupCommand[];
  error: string | null;
  canRun: boolean;
}

const ANSI_ESCAPE_RE = new RegExp(
  `${String.fromCharCode(0x1b)}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${String.fromCharCode(0x07)}${String.fromCharCode(0x1b)}]*(?:${String.fromCharCode(0x07)}|${String.fromCharCode(0x1b)}\\\\))`,
  "g",
);

export function cleanSetupLog(log: string | undefined): string {
  return (log ?? "")
    .replace(ANSI_ESCAPE_RE, "")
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

function formatCompactBlockedSource(source: WorktreeSetupSnapshot["blockedSource"]): string | null {
  if (!source) return null;
  if (typeof source.number === "number") return `#${source.number}`;
  return source.headRepository.trim() || null;
}

export function describeWorktreeSetup(
  snapshot: WorktreeSetupSnapshot | null,
  context: { reran: boolean },
  translator: Translator = i18n(),
): WorktreeSetupState | null {
  if (!snapshot) return null;
  const { status, error } = snapshot;
  const { commands } = snapshot.detail;
  const base = {
    status,
    badge: null as string | null,
    compactBadge: null as string | null,
    previewCommand: null as string | null,
    commands,
    error,
    canRun: false,
  };
  if (status === "running") {
    if (commands.length === 0 && !context.reran) return null;
    const current = commands.find((c) => c.status === "running") ?? commands.at(-1);
    return {
      ...base,
      title: translator.t("locations.setup.runningTitle"),
      detail: current?.command ?? null,
      previewCommand: current?.command ?? null,
    };
  }
  if (status === "completed") {
    if (commands.length === 0 && !error) return null;
    return {
      ...base,
      title: translator.t("locations.setup.completedTitle"),
      detail: null,
    };
  }
  if (status === "blocked") {
    const sourceBadge = formatBlockedSource(snapshot.blockedSource);
    return {
      ...base,
      title: translator.t("locations.setup.blockedTitle"),
      badge: sourceBadge,
      compactBadge: formatCompactBlockedSource(snapshot.blockedSource),
      detail: sourceBadge
        ? translator.t("locations.setup.blockedExternalForkDetail")
        : translator.t("locations.setup.blockedDetail"),
      previewCommand: commands[0]?.command ?? null,
      canRun: true,
    };
  }
  const failed = commands.find((c) => c.status === "failed");
  const exitBadge =
    failed?.exitCode != null
      ? translator.t("locations.setup.exitCodeBadge", { code: String(failed.exitCode) })
      : translator.t("locations.setup.failedBadge");
  return {
    ...base,
    title: translator.t("locations.setup.failedTitle"),
    badge: exitBadge,
    compactBadge: exitBadge,
    detail: failed
      ? translator.t("locations.setup.failedCommandDetail", { command: failed.command })
      : translator.t("locations.setup.failedDetail"),
    previewCommand: failed?.command ?? null,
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
    if (!worktreeId || (status !== "failed" && status !== "blocked")) return;
    setDismissal(worktreeId, status);
  };

  const state = createMemo(() => {
    const current = snapshot();
    if (!current || !options.worktreeId()) return null;
    return describeWorktreeSetup(current, { reran: reran() }, i18n());
  });

  const folded = createMemo(() => {
    const current = state();
    const worktreeId = options.worktreeId();
    if (!current || !worktreeId) return false;
    if (current.status !== "failed" && current.status !== "blocked") return false;
    return dismissed().get(worktreeId) === current.status;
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
    state,
    folded,
    starting,
    rerunError,
    dismiss,
    rerun,
  };
}

export type WorktreeSetupStore = ReturnType<typeof createWorktreeSetupStore>;
