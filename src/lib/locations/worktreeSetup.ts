import type { StoreAccessors } from "../storeAccessors";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { WorktreeSetupSnapshot } from "../daemon/client";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { isRemoteHostKey } from "../daemon/hostRef";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

export type { WorktreeSetupSnapshot };

type WorktreeSetupCommand = WorktreeSetupSnapshot["detail"]["commands"][number];

const MAX_REN_CONFIG_BYTES = 256 * 1024;
const MISSING_FILE_RE = /ENOENT|no such file|file not found/i;

export type BlockedConfigInspection =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; commands: readonly string[] }
  | { kind: "unavailable"; reason: string | null };

export interface WorktreeSetupState {
  status: WorktreeSetupSnapshot["status"];
  title: string;
  badge: string | null;
  compactBadge: string | null;
  detail: string | null;
  previewCommand: string | null;
  commands: WorktreeSetupCommand[];
  blockedCommands: readonly string[];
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

export function parseBlockedSetupConfig(
  raw: string,
): { ok: true; commands: string[] } | { ok: false } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return { ok: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false };
  }
  const worktree = (parsed as Record<string, unknown>).worktree;
  if (worktree === undefined) return { ok: true, commands: [] };
  if (!worktree || typeof worktree !== "object" || Array.isArray(worktree)) {
    return { ok: true, commands: [] };
  }
  const { setup, terminals } = worktree as Record<string, unknown>;
  const commands: string[] = [];
  if (typeof setup === "string") {
    if (setup.trim().length > 0) commands.push(setup);
  } else if (Array.isArray(setup)) {
    for (const item of setup) {
      if (typeof item === "string" && item.trim().length > 0) commands.push(item);
    }
  }
  if (Array.isArray(terminals)) {
    for (const entry of terminals) {
      if (!entry || typeof entry !== "object") continue;
      const command = (entry as Record<string, unknown>).command;
      if (typeof command === "string" && command.trim().length > 0) {
        commands.push(command.trim());
      }
    }
  }
  return { ok: true, commands };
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
  context: { reran: boolean; blockedCommands?: readonly string[] },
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
    blockedCommands: [] as readonly string[],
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
    const blockedCommands =
      commands.length > 0
        ? commands.map((command) => command.command)
        : (context.blockedCommands ?? []);
    return {
      ...base,
      title: translator.t("locations.setup.blockedTitle"),
      badge: sourceBadge,
      compactBadge: formatCompactBlockedSource(snapshot.blockedSource),
      detail: sourceBadge
        ? translator.t("locations.setup.blockedExternalForkDetail")
        : translator.t("locations.setup.blockedDetail"),
      previewCommand: blockedCommands[0] ?? null,
      blockedCommands,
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
  client: Accessor<Pick<
    RoutedRenDaemonClient,
    "observeWorkspaceSetup" | "runWorkspaceSetup"
  > | null>;
  clientEpoch: Accessor<number>;
  worktreeId: Accessor<string | null>;
  workspaceDirectory?: Accessor<string | null>;
  readFile?: Accessor<RoutedRenDaemonClient["readFile"] | null>;
}) {
  const [latest, setLatest] = createSignal<{
    worktreeId: string;
    snapshot: WorktreeSetupSnapshot | null;
  } | null>(null);
  const [reran, setReran] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  const [rerunError, setRerunError] = createSignal<string | null>(null);
  const [observeEpoch, setObserveEpoch] = createSignal(0);
  const [inspectEpoch, setInspectEpoch] = createSignal(0);
  const [dismissed, setDismissed] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [blockedConfig, setBlockedConfig] = createSignal<BlockedConfigInspection>({ kind: "idle" });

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

  createEffect(options.worktreeId, () => {
    setLatest(null);
    setReran(false);
    setStarting(false);
    setRerunError(null);
    setBlockedConfig({ kind: "idle" });
  });

  createEffect(
    () => [options.worktreeId(), options.client(), options.clientEpoch(), observeEpoch()] as const,
    ([worktreeId, client]) => {
      if (!worktreeId || !client) return undefined;
      let unsub: () => void;
      try {
        unsub = client.observeWorkspaceSetup(worktreeId, (next) => {
          setLatest({ worktreeId, snapshot: next });
          if (next && untrack(dismissed).get(worktreeId) !== next.status) {
            setDismissal(worktreeId, null);
          }
        });
      } catch {
        return undefined;
      }
      return unsub;
    },
  );

  let inspectToken = 0;
  createEffect(
    () => {
      const worktreeId = options.worktreeId();
      const current = snapshot();
      const workspaceDirectory = options.workspaceDirectory?.()?.trim() ?? "";
      const readFile = options.readFile?.() ?? null;
      options.clientEpoch();
      inspectEpoch();
      return { worktreeId, current, workspaceDirectory, readFile };
    },
    ({ worktreeId, current, workspaceDirectory, readFile }) => {
      const token = ++inspectToken;
      if (!worktreeId || current?.status !== "blocked") {
        setBlockedConfig({ kind: "idle" });
        return undefined;
      }
      if (current.detail.commands.length > 0) {
        setBlockedConfig({
          kind: "ready",
          commands: current.detail.commands.map((command) => command.command),
        });
        return undefined;
      }
      const configDirectory = workspaceDirectory || current.detail.worktreePath.trim();
      if (!configDirectory || !readFile) {
        setBlockedConfig({ kind: "unavailable", reason: null });
        return undefined;
      }
      setBlockedConfig({ kind: "loading" });
      void readFile(configDirectory, "ren.json", undefined, MAX_REN_CONFIG_BYTES).then(
        (result) => {
          if (inspectToken !== token || options.worktreeId() !== worktreeId) return;
          if (result.kind !== "text") {
            setBlockedConfig({ kind: "unavailable", reason: null });
            return;
          }
          const parsed = parseBlockedSetupConfig(new TextDecoder().decode(result.bytes));
          setBlockedConfig(
            parsed.ok
              ? { kind: "ready", commands: parsed.commands }
              : { kind: "unavailable", reason: null },
          );
        },
        (err: unknown) => {
          if (inspectToken !== token || options.worktreeId() !== worktreeId) return;
          const raw = (err as { message?: unknown } | null)?.message ?? err;
          const message = typeof raw === "string" ? raw : "";
          if (MISSING_FILE_RE.test(message)) {
            setBlockedConfig({ kind: "ready", commands: [] });
            return;
          }
          setBlockedConfig({ kind: "unavailable", reason: errorText(err) });
        },
      );
      return () => {
        inspectToken++;
      };
    },
  );

  const dismiss = () => {
    const worktreeId = options.worktreeId();
    const status = snapshot()?.status;
    if (!worktreeId || (status !== "failed" && status !== "blocked")) return;
    setDismissal(worktreeId, status);
  };

  const state = createMemo(() => {
    const current = snapshot();
    if (!current || !options.worktreeId()) return null;
    const inspected = blockedConfig();
    return describeWorktreeSetup(
      current,
      {
        reran: reran(),
        ...(inspected.kind === "ready" ? { blockedCommands: inspected.commands } : {}),
      },
      i18n(),
    );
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
    if (!worktreeId || starting()) return;
    const client = options.client();
    if (!client) {
      setRerunError(
        i18n().t(
          isRemoteHostKey(worktreeId) ? "errors.common.hostOffline" : "errors.common.notConnected",
        ),
      );
      return;
    }
    const isCurrent = () => options.worktreeId() === worktreeId;
    setStarting(true);
    setRerunError(null);
    setReran(true);
    setDismissal(worktreeId, null);
    try {
      await client.runWorkspaceSetup(worktreeId);
      if (isCurrent()) setObserveEpoch((n) => n + 1);
    } catch (err) {
      if (!isCurrent()) return;
      setReran(false);
      setRerunError(errorText(err));
    } finally {
      if (isCurrent()) setStarting(false);
    }
  };

  const refreshBlockedConfig = () => {
    if (untrack(snapshot)?.status === "blocked" && untrack(blockedConfig).kind !== "loading") {
      setInspectEpoch((n) => n + 1);
    }
  };

  return {
    worktreeId: options.worktreeId,
    state,
    folded,
    blockedConfig,
    refreshBlockedConfig,
    starting,
    rerunError,
    dismiss,
    rerun,
  };
}

export type WorktreeSetupStore = StoreAccessors<ReturnType<typeof createWorktreeSetupStore>>;
