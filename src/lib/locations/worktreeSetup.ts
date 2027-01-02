import { asRecord, isRecord } from "@ren/protocol/ren/records";
import type { StoreAccessors } from "../storeAccessors";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { WorktreeSetupSnapshot } from "../daemon/client";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { isRemoteHostKey } from "../daemon/hostRef";
import { createKeyedSignal } from "../interaction/reactive";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

export type { WorktreeSetupSnapshot };

type WorktreeSetupCommand = WorktreeSetupSnapshot["detail"]["commands"][number];

const MAX_REN_CONFIG_BYTES = 256 * 1024;
const MISSING_FILE_RE = /ENOENT|no such file|file not found/i;
const utf8Decoder = new TextDecoder();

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
  if (!isRecord(parsed)) return { ok: false };
  const { setup, terminals } = asRecord(parsed.worktree) ?? {};
  const steps: readonly unknown[] = Array.isArray(setup) ? setup : [setup];
  const commands = steps.filter(
    (step): step is string => typeof step === "string" && step.trim() !== "",
  );
  if (Array.isArray(terminals)) {
    for (const entry of terminals) {
      const command = asRecord(entry)?.command;
      if (typeof command === "string" && command.trim()) commands.push(command.trim());
    }
  }
  return { ok: true, commands };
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
    badge: null,
    compactBadge: null,
    previewCommand: null,
    commands,
    blockedCommands: [],
    error,
    canRun: false,
  };
  if (status === "running") {
    if (commands.length === 0 && !context.reran) return null;
    const current =
      (commands.find((c) => c.status === "running") ?? commands.at(-1))?.command ?? null;
    return {
      ...base,
      title: translator.t("locations.setup.runningTitle"),
      detail: current,
      previewCommand: current,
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
    const source = snapshot.blockedSource;
    const number = typeof source?.number === "number" ? `#${source.number}` : null;
    const sourceBadge = [source?.headRepository.trim(), number].filter(Boolean).join(" ") || null;
    const blockedCommands =
      commands.length > 0
        ? commands.map((command) => command.command)
        : (context.blockedCommands ?? []);
    return {
      ...base,
      title: translator.t("locations.setup.blockedTitle"),
      badge: sourceBadge,
      compactBadge: number ?? sourceBadge,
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
  client: Accessor<Pick<RoutedRenDaemonClient, "observeWorktreeSetup" | "runWorktreeSetup"> | null>;
  clientEpoch: Accessor<number>;
  worktreeId: Accessor<string | null>;
  workspaceDirectory?: Accessor<string | null>;
  readFile?: Accessor<RoutedRenDaemonClient["readFile"] | null>;
}) {
  const worktree = createMemo(options.worktreeId);
  const [snapshot, setSnapshot] = createKeyedSignal<WorktreeSetupSnapshot | null, string | null>(
    worktree,
    () => null,
  );
  const [reran, setReran] = createKeyedSignal(worktree, () => false);
  const [starting, setStarting] = createKeyedSignal(worktree, () => false);
  const [rerunError, setRerunError] = createKeyedSignal<string | null, string | null>(
    worktree,
    () => null,
  );
  const [observeEpoch, setObserveEpoch] = createSignal(0);
  const [inspectEpoch, setInspectEpoch] = createSignal(0);
  const [dismissed, setDismissed] = createSignal<ReadonlyMap<string, string>>(new Map());

  const setDismissal = (worktreeId: string, status: string | null) =>
    setDismissed((prev) => {
      if (!status && !prev.has(worktreeId)) return prev;
      const next = new Map(prev);
      if (status) next.set(worktreeId, status);
      else next.delete(worktreeId);
      return next;
    });

  createEffect(
    () => [options.worktreeId(), options.client(), options.clientEpoch(), observeEpoch()] as const,
    ([worktreeId, client]) => {
      if (!worktreeId || !client) return undefined;
      let active = true;
      let unsub: () => void;
      try {
        unsub = client.observeWorktreeSetup(worktreeId, (next) => {
          if (!active) return;
          setSnapshot(next);
          if (next && untrack(dismissed).get(worktreeId) !== next.status) {
            setDismissal(worktreeId, null);
          }
        });
      } catch {
        return undefined;
      }
      return () => {
        active = false;
        unsub();
      };
    },
  );

  const inspection = createMemo(() => {
    const current = snapshot();
    if (current?.status !== "blocked") return null;
    const commands = current.detail.commands.map((command) => command.command);
    const configDirectory =
      options.workspaceDirectory?.()?.trim() || current.detail.worktreePath.trim();
    const readFile = options.readFile?.();
    options.clientEpoch();
    inspectEpoch();
    return { commands, configDirectory, readFile };
  });
  const [blockedConfig, setBlockedConfig] = createSignal((): BlockedConfigInspection => {
    const source = inspection();
    if (!source) return { kind: "idle" };
    if (source.commands.length) return { kind: "ready", commands: source.commands };
    if (!source.configDirectory || !source.readFile) return { kind: "unavailable", reason: null };
    return { kind: "loading" };
  });

  createEffect(inspection, (source) => {
    if (!source || source.commands.length || !source.readFile || !source.configDirectory)
      return undefined;
    const { readFile, configDirectory } = source;
    let active = true;
    void readFile(configDirectory, "ren.json", undefined, MAX_REN_CONFIG_BYTES).then(
      (result) => {
        if (!active) return;
        if (result.kind !== "text") {
          setBlockedConfig({ kind: "unavailable", reason: null });
          return;
        }
        const parsed = parseBlockedSetupConfig(utf8Decoder.decode(result.bytes));
        setBlockedConfig(
          parsed.ok
            ? { kind: "ready", commands: parsed.commands }
            : { kind: "unavailable", reason: null },
        );
      },
      (err: unknown) => {
        if (!active) return;
        const raw = asRecord(err)?.message ?? err;
        const message = typeof raw === "string" ? raw : "";
        if (MISSING_FILE_RE.test(message)) {
          setBlockedConfig({ kind: "ready", commands: [] });
          return;
        }
        setBlockedConfig({ kind: "unavailable", reason: errorText(err) });
      },
    );
    return () => {
      active = false;
    };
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
      await client.runWorktreeSetup(worktreeId);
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
